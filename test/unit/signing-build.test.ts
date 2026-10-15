import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readSigningConfig } from '../../build/signing-list'
import { signingFixture } from '../helpers/signing-fixture'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    for (const name of ['root.pub', 'signing-list.json']) if (existsSync(join(dir, name))) unlinkSync(join(dir, name))
    rmdirSync(dir)
  }
})
const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), 'adv-signing-build-'))
  dirs.push(dir)
  return dir
}
it('release 缺根公钥或内嵌清单时失败，不生成替代文件', async () => {
  const dir = directory()
  expect(await readSigningConfig(dir, 'debug')).toEqual({})
  await expect(readSigningConfig(dir, 'release')).rejects.toThrow('发布未就绪')
  expect(existsSync(join(dir, 'root.pub'))).toBe(false)
  writeFileSync(join(dir, 'root.pub'), (await signingFixture()).root)
  await expect(readSigningConfig(dir, 'release')).rejects.toThrow('缺少内嵌签名清单')
})
it('构建期校验公钥与完整签名清单，篡改清单即失败', async () => {
  const dir = directory()
  const fixture = await signingFixture()
  writeFileSync(join(dir, 'root.pub'), fixture.root + '\n')
  writeFileSync(join(dir, 'signing-list.json'), JSON.stringify(fixture.baseline))
  expect(await readSigningConfig(dir, 'release')).toEqual({ rootKey: fixture.root, embedded: fixture.baseline })
  fixture.baseline.list.seq++
  writeFileSync(join(dir, 'signing-list.json'), JSON.stringify(fixture.baseline))
  await expect(readSigningConfig(dir, 'debug')).rejects.toThrow('核验失败')
})
