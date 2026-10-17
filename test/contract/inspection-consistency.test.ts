// 核验到使用之间的文件变化：签名、归档 hash 和实际消费的字节必须对应同一份内容（§15.3、UA1）。
import { afterEach, expect, it } from 'vitest'
import { builtinForm, directoryForm } from '../../src/core/kernel/packs/reader'
import { inspect } from '../../src/core/kernel/inspect'
import { sha256 } from '../../src/shared/hash'
import { toBytes } from '../../src/shared/bytes'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { bytesAccess } from '../../src/shared/zip'
import { buildZip } from '../helpers/zip-writer'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const manifest = { ...baseManifest, kind: 'plugin', entry: 'code/index.js', budget: {} }
const original = 'export function apply() {}'

it.each([true, false])('验签后入口被替换：signed=%s，不向宿主交付未经核验的代码', async signed => {
  const files = await makeUnit(manifest, { 'code/index.js': original }, signed ? await newKeyPair() : undefined)
  let codeReads = 0
  let imports = 0
  const host = testHost()
  h = await startKernel({ channel: signed ? 'release' : 'debug', host: {
    ...host, importModule: async (code, label) => { imports++; return host.importModule(code, label) },
  } })
  const result = await h.control.load({ form: 'directory', source: {
    list: async () => Object.entries(files).map(([path, data]) => ({ path, size: data.length })),
    read: async (path: string) => {
      if (path === 'code/index.js' && ++codeReads > 1) return toBytes('export function apply() { /* 替换字节 */ }')
      return files[path]!
    },
  } })
  expect(result).toEqual([{ status: 'rejected', id: manifest.id,
    code: signed ? 'GUARD_SIGNATURE_INVALID' : 'LOADER_MANIFEST_INVALID' }])
  expect(imports).toBe(0)
  expect(h.control.units()).toEqual([])
  expect(h.control.pending()).toEqual([])
})

it('核验后的读取返回独立字节，修改来源缓冲区不能改变已交付内容', async () => {
  const files = await makeUnit(manifest, { 'code/index.js': original })
  const result = await inspect(await builtinForm.open({ files }))
  expect(result.ok && result.kind === 'unit').toBe(true)
  if (!result.ok || result.kind !== 'unit') throw new Error('夹具未通过检视')
  const bytes = await result.unit.reader.read('code/index.js')
  files['code/index.js']!.fill(0)
  expect(new TextDecoder().decode(bytes)).toBe(original)
  await expect(result.unit.reader.read('code/index.js')).rejects.toThrow()
})

it('pack.json 的解析与归档 hash 使用同一次读取，不混用前后两份清单', async () => {
  const files = await makeUnit(manifest, { 'code/index.js': original })
  const first = files['pack.json']!.slice()
  let reads = 0
  const reader = await directoryForm.open({
    list: async () => Object.entries(files).map(([path, data]) => ({ path, size: data.length })),
    read: async (path: string) => path === 'pack.json' && ++reads > 1 ? toBytes('{}') : files[path]!,
  })
  const result = await inspect(reader)
  expect(result.ok && result.kind === 'unit').toBe(true)
  if (!result.ok || result.kind !== 'unit') throw new Error('夹具未通过检视')
  expect(result.unit.fileTable['pack.json']!.sha256).toBe(await sha256(first))
})

it('文件预算与完整文件表使用实际读取长度，不能信任过时的目录大小', async () => {
  const files = await makeUnit(manifest, { 'code/index.js': original })
  const result = await inspect(await directoryForm.open({
    list: async () => Object.keys(files).map(path => ({ path, size: 0 })),
    read: async (path: string) => files[path]!,
  }))
  expect(result.ok && result.kind === 'unit').toBe(true)
  if (!result.ok || result.kind !== 'unit') throw new Error('夹具未通过检视')
  expect(result.unit.content.totalBytes).toBe(Object.values(files).reduce((sum, bytes) => sum + bytes.length, 0))
  expect(result.unit.fileTable['code/index.js']!.size).toBe(toBytes(original).length)
})

it('签名文件损坏时不能靠第二次读取换成有效签名而通过', async () => {
  const files = await makeUnit(manifest, { 'code/index.js': original }, await newKeyPair())
  let reads = 0
  const result = await inspect(await directoryForm.open({
    list: async () => Object.entries(files).map(([path, data]) => ({ path, size: data.length })),
    read: async (path: string) => path === 'signature.json' && ++reads === 1 ? toBytes('{oops') : files[path]!,
  }))
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.code).toBe('GUARD_SIGNATURE_INVALID')
})

it('修改公开文件表不能覆盖读取器私有的核验期望值', async () => {
  const files = await makeUnit(manifest, { 'code/index.js': original })
  const result = await inspect(await builtinForm.open({ files }))
  if (!result.ok || result.kind !== 'unit') throw new Error('夹具未通过检视')
  const changed = toBytes('export function apply() { /* 变化 */ }')
  files['code/index.js'] = changed
  result.unit.fileTable['code/index.js']!.sha256 = await sha256(changed)
  result.unit.fileTable['code/index.js']!.size = changed.length
  await expect(result.unit.reader.read('code/index.js')).rejects.toThrow('核验后文件内容发生变化')
})

it('ZIP 包按单元声明的更小解压比复核：超出即 GUARD_BUDGET_EXCEEDED，不声明则按默认 100:1（复核审计报告 P2-05）', async () => {
    // 伪随机数字串：deflate 后约 2.3:1，在默认 100:1 之内、超出单元声明的 1.5:1
    let seed = 7
    const digits = Array.from({ length: 4096 }, () => String((seed = (seed * 1103515245 + 12345) % 2 ** 31) % 10)).join('')
    const load = async (budget: Record<string, number>) => {
      const files = await makeUnit({ ...baseManifest, kind: 'resourcepack', ir: '^1', budget }, { 'assets/demo/digits.txt': digits })
      return h!.control.load({ form: 'zip', source: bytesAccess(await buildZip(Object.entries(files).map(([path, data]) => ({ path, data })))) })
    }
    h = await startKernel()
    expect(await load({ ratio: 1.5 })).toEqual([{ status: 'rejected', id: manifest.id, code: 'GUARD_BUDGET_EXCEEDED' }])
    expect((await load({}))[0]).toMatchObject({ status: 'loaded' })
  })

it('读取器在打开阶段判定的超限经装载器照实报 GUARD_BUDGET_EXCEEDED：压缩炸弹、目录形态的文件数（TBD 15、Q77）', async () => {
    h = await startKernel()
    const bomb = await buildZip([{ path: 'pack.json', data: '{}' }, { path: 'assets/demo/zeros.bin', data: new Uint8Array(1 << 16) }])
    expect(await h.control.load({ form: 'zip', source: bytesAccess(bomb) })).toEqual([{ status: 'rejected', code: 'GUARD_BUDGET_EXCEEDED' }])
    const crowd = { list: async () => Array.from({ length: 100_001 }, (_, i) => ({ path: `assets/demo/${i}.bin`, size: 0 })), read: async () => new Uint8Array() }
    expect(await h.control.load({ form: 'directory', source: crowd })).toEqual([{ status: 'rejected', code: 'GUARD_BUDGET_EXCEEDED' }])
  })

it('归档来源查询异常产生拒绝报告并清理挂起状态，不让装载请求直接抛出', async () => {
  const files = await makeUnit({ ...baseManifest, kind: 'datapack', ir: '^1' })
  h = await startKernel()
  const result = await h.control.load({ form: 'zip', source: {
    ...bytesAccess(await buildZip(Object.entries(files).map(([path, data]) => ({ path, data })))),
    sourceInfo: async () => { throw new Error('夹具读取异常') },
  } })
  expect(result).toEqual([{ status: 'rejected', id: manifest.id, code: 'GUARD_INDETERMINATE' }])
  expect(h.control.pending()).toEqual([])
  expect(h.control.report().map(entry => entry.code)).toEqual(['GUARD_INDETERMINATE'])
})
