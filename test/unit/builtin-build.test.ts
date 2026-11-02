// 构建期内置包扫描（附录 D Q42）：构建算出的归档 hash 必须与装载器 inspect 的结果一致。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readBuiltinPacks } from '../../build/builtin-packs'
import { inspect } from '../../src/core/kernel/inspect'
import { builtinForm } from '../../src/core/kernel/packs/reader'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function writePack(root: string, dirName: string, files: FileMap) {
  for (const [p, bytes] of Object.entries(files)) {
    const full = join(root, dirName, ...p.split('/'))
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, bytes)
  }
}

describe('构建期内置包扫描', () => {
  it('仓库原创示例的清单完整，能按内置包规则核验', async () => {
    const pack = readBuiltinPacks('builtin').find((pack) => pack.id === 'framework.sample')!
    expect(pack).toBeDefined()
    const result = await inspect(await builtinForm.open({ files: pack.files }))
    expect(result.ok && result.kind === 'unit' && result.unit.archiveHash).toBe(pack.archiveHash)
  })
  it('归档 hash 与装载器一致', async () => {
    const root = mkdtempSync(join(tmpdir(), 'adv-builtin-'))
    dirs.push(root)
    const files = await makeUnit({ ...baseManifest, id: 'core.skin', kind: 'resourcepack', ir: '^1' }, { 'assets/core/text/title.txt': '标题' })
    writePack(root, 'core.skin', files)
    const [pack] = readBuiltinPacks(root)
    const r = await inspect(await builtinForm.open({ files }))
    expect(r.ok && r.kind === 'unit' && r.unit.archiveHash).toBe(pack!.archiveHash)
  })
  it('代码单元、目录名与 ID 不符、files 与实际不符 → 构建失败', async () => {
    const root = mkdtempSync(join(tmpdir(), 'adv-builtin-'))
    dirs.push(root)
    writePack(root, 'core.code', await makeUnit({ ...baseManifest, id: 'core.code', kind: 'plugin', entry: 'code/index.js', budget: {} }, { 'code/index.js': 'x' }))
    expect(() => readBuiltinPacks(root)).toThrow('数据包或资源包')
    rmSync(join(root, 'core.code'), { recursive: true })
    writePack(root, 'wrong.name', await makeUnit({ ...baseManifest, id: 'core.skin', kind: 'resourcepack', ir: '^1' }))
    expect(() => readBuiltinPacks(root)).toThrow('目录名')
    rmSync(join(root, 'wrong.name'), { recursive: true })
    const files = await makeUnit({ ...baseManifest, id: 'core.skin', kind: 'resourcepack', ir: '^1' }, { 'assets/core/text/a.txt': 'a' })
    files['assets/core/text/extra.txt'] = new TextEncoder().encode('未登记')
    writePack(root, 'core.skin', files)
    expect(() => readBuiltinPacks(root)).toThrow('files')
  })
})
