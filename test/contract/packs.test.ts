// 包读取三形态与装载管线 ①–③：两端各跑一遍（PK1：三形态同一读取契约）。
import { describe, expect, it } from 'vitest'
import { bytesAccess, CD_ENTRY_MAX, readZipDirectory, readZipEntry, ZipError, type ZipLimits } from '../../src/shared/zip'
import { readRange } from '../../src/host/tauri/pack-source'
import { builtinForm, directoryForm, zipForm, type PackReader } from '../../src/core/kernel/packs/reader'
import { inspect } from '../../src/core/kernel/inspect'
import { DEFAULT_BUDGET, judge, type UnitInput } from '../../src/core/kernel/guard/judge'
import { computeManifestHash, createRpmBody } from '../../src/shared/rpm'
import { sha256 } from '../../src/shared/hash'
import { toBytes } from '../../src/shared/bytes'
import { buildZip } from '../helpers/zip-writer'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'

const limits: ZipLimits = { ...DEFAULT_BUDGET }

async function zipCode(entries: Parameters<typeof buildZip>[0], lim = limits): Promise<string> {
  try {
    const src = bytesAccess(await buildZip(entries))
    for (const e of await readZipDirectory(src, lim)) await readZipEntry(src, e)
    return 'ok'
  } catch (e) {
    return e instanceof ZipError ? e.code : 'other'
  }
}

const asZip = async (files: FileMap) => zipForm.open(bytesAccess(await buildZip(Object.entries(files).map(([path, data]) => ({ path, data })))))
const asDir = (files: FileMap) => directoryForm.open({ list: async () => Object.entries(files).map(([path, b]) => ({ path, size: b.length })), read: async (p: string) => files[p]! })
const asBuiltin = (files: FileMap) => builtinForm.open({ files })

describe('ZIP 读取', () => {
  it('目录项同样先过安全路径检查再跳过：../ 与绝对路径的目录项明确拒绝（TBD 7，复核审计报告 P3-01）', async () => {
    expect(await zipCode([{ path: 'dir/', data: '', method: 0 }, { path: 'a.txt', data: 'x', method: 0 }])).toBe('ok')
    expect(await zipCode([{ path: '../dir/', data: '', method: 0 }])).toBe('LOADER_MANIFEST_INVALID')
    expect(await zipCode([{ path: '/', data: '', method: 0 }])).toBe('LOADER_MANIFEST_INVALID')
  })
  it('store 与 deflate 往返', async () => {
    const src = bytesAccess(await buildZip([{ path: 'a.txt', data: 'hello', method: 0 }, { path: 'b/c.txt', data: 'x'.repeat(500) }]))
    const entries = await readZipDirectory(src, limits)
    expect(entries.map((e) => e.path)).toEqual(['a.txt', 'b/c.txt'])
    expect(new TextDecoder().decode(await readZipEntry(src, entries[1]!))).toBe('x'.repeat(500))
  })
  it('拒绝路径穿越、绝对路径、重名、加密、未知压缩方式', async () => {
    expect(await zipCode([{ path: '../evil', data: 'x' }])).toBe('LOADER_MANIFEST_INVALID')
    expect(await zipCode([{ path: '/abs', data: 'x' }])).toBe('LOADER_MANIFEST_INVALID')
    expect(await zipCode([{ path: 'a\\b', data: 'x' }])).toBe('LOADER_MANIFEST_INVALID')
    expect(await zipCode([{ path: 'a', data: 'x' }, { path: 'a', data: 'y' }])).toBe('LOADER_MANIFEST_INVALID')
    expect(await zipCode([{ path: 'a', data: 'x', flags: 0x801 }])).toBe('LOADER_MANIFEST_INVALID')
    expect(await zipCode([{ path: 'a', data: 'x', method: 0, rawMethod: 12 }])).toBe('LOADER_MANIFEST_INVALID')
  })
  it('CRC 与长度不符即拒绝', async () => {
    expect(await zipCode([{ path: 'a', data: 'hello', crc: 1 }])).toBe('LOADER_MANIFEST_INVALID')
    expect(await zipCode([{ path: 'a', data: 'hello', declaredSize: 3 }])).toBe('LOADER_MANIFEST_INVALID')
  })
  it('预算：压缩炸弹、文件数、单文件大小', async () => {
    expect(await zipCode([{ path: 'bomb', data: '\0'.repeat(200_000) }])).toBe('GUARD_BUDGET_EXCEEDED')
    expect(await zipCode([{ path: 'a', data: 'x' }, { path: 'b', data: 'y' }], { ...limits, fileCount: 1 })).toBe('GUARD_BUDGET_EXCEEDED')
    expect(await zipCode([{ path: 'a', data: 'xxxx', method: 0 }], { ...limits, fileBytes: 3 })).toBe('GUARD_BUDGET_EXCEEDED')
  })
  it('不是 ZIP', async () => {
    await expect(readZipDirectory(bytesAccess(toBytes('not a zip at all, sorry')), limits)).rejects.toBeInstanceOf(ZipError)
  })
  it('中央目录长度超出条目数所能容纳的上限：不先读进来即拒绝（漏洞审计报告 P2-19）', async () => {
    const cdSize = CD_ENTRY_MAX + 1
    const bytes = new Uint8Array(cdSize + 22)
    const v = new DataView(bytes.buffer)
    v.setUint32(cdSize, 0x06054b50, true)
    v.setUint16(cdSize + 8, 1, true)
    v.setUint16(cdSize + 10, 1, true)
    v.setUint32(cdSize + 12, cdSize, true)
    v.setUint32(cdSize + 16, 0, true)
    let reads = 0
    const src = bytesAccess(bytes)
    const counted = { size: src.size, read: (o: number, n: number) => { reads++; return src.read(o, n) } }
    await expect(readZipDirectory(counted, limits)).rejects.toMatchObject({ message: '中央目录长度与条目数不符' })
    expect(reads).toBe(1)
  })
  it('Tauri 端按宿主单次上限分段读取，拼回完整字节（P1-08）', async () => {
    const data = Uint8Array.from({ length: 10 }, (_, i) => i)
    const calls: Array<[number, number]> = []
    const range = async (o: number, n: number) => { calls.push([o, n]); return data.slice(o, o + n) }
    expect(await readRange(range, 1, 9, 4)).toEqual(data.slice(1))
    expect(calls).toEqual([[1, 4], [5, 4], [9, 1]])
    expect(await readRange(range, 0, 3, 4)).toEqual(data.slice(0, 3))
    await expect(readRange(async () => new Uint8Array(1), 0, 9, 4)).rejects.toThrow('长度')
  })
})

describe('装载管线 ①–③', () => {
  const plugin = { ...baseManifest, kind: 'plugin', entry: 'code/index.js', budget: {} }
  const content = { 'code/index.js': 'export function apply() {}' }

  it('三形态得到同一归档 hash（PK1、TBD 17）', async () => {
    const files = await makeUnit(plugin, content)
    const hashes = new Set<string>()
    for (const r of [await asZip(files), await asDir(files), await asBuiltin(files)]) {
      const res = await inspect(r)
      expect(res.ok && res.kind === 'unit').toBe(true)
      if (res.ok && res.kind === 'unit') hashes.add(res.unit.archiveHash)
    }
    expect(hashes.size).toBe(1)
  })
  it('未签名：状态与内容事实', async () => {
    const res = await inspect(await asBuiltin(await makeUnit(plugin, content)))
    expect(res.ok && res.kind === 'unit' && res.unit.signature.state).toBe('unsigned')
    expect(res.ok && res.kind === 'unit' && res.unit.content.hasCode).toBe(true)
  })
  it('签名有效 → 带指纹；签名后改动文件 → 核验失败', async () => {
    const keys = await newKeyPair()
    const files = await makeUnit(plugin, content, keys)
    const ok = await inspect(await asBuiltin(files))
    expect(ok.ok && ok.kind === 'unit' && ok.unit.signature.state).toBe('valid')
    expect(ok.ok && ok.kind === 'unit' && ok.unit.signature.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/)
    const tampered = { ...files, 'code/index.js': toBytes('export function apply() { /* 恶意 */ }') }
    const bad = await inspect(await asBuiltin(tampered))
    expect(!bad.ok && bad.code).toBe('GUARD_SIGNATURE_INVALID')
  })
  it('换了 pack.json 或签名文件损坏 → 核验失败（不能当成未签名）', async () => {
    const keys = await newKeyPair()
    const files = await makeUnit(plugin, content, keys)
    const swapped = { ...files, 'pack.json': toBytes(new TextDecoder().decode(files['pack.json']).replace('演示单元', '官方单元')) }
    expect(await inspect(await asBuiltin(swapped)).then((r) => !r.ok && r.code)).toBe('GUARD_SIGNATURE_INVALID')
    const broken = { ...files, 'signature.json': toBytes('{oops') }
    expect(await inspect(await asBuiltin(broken)).then((r) => !r.ok && r.code)).toBe('GUARD_SIGNATURE_INVALID')
  })
  it('未签名且文件与清单不符 → 清单无效', async () => {
    const files = await makeUnit(plugin, content)
    const extra = { ...files, 'code/extra.js': toBytes('x') }
    expect(await inspect(await asBuiltin(extra)).then((r) => !r.ok && r.code)).toBe('LOADER_MANIFEST_INVALID')
  })
  it('包内出现 data/assets/code 之外的文件 → 清单无效', async () => {
    const files = { ...(await makeUnit(plugin, content)), 'README.txt': toBytes('x') }
    expect(await inspect(await asBuiltin(files)).then((r) => !r.ok && r.code)).toBe('LOADER_MANIFEST_INVALID')
  })
  it('分发包：各子单元分别检视；不得嵌套', async () => {
    const a = await makeUnit({ ...baseManifest, id: 'demo.data', kind: 'datapack', ir: '^1' }, {})
    const b = await makeUnit({ ...baseManifest, id: 'demo.assets', kind: 'resourcepack', ir: '^1' }, { 'assets/demo/image/x.png': 'png' })
    const files: FileMap = { 'pack.json': toBytes(JSON.stringify({ ...baseManifest, id: 'demo.bundle', kind: 'bundle', units: ['units/a', 'units/b'] })) }
    for (const [p, d] of Object.entries(a)) files[`units/a/${p}`] = d
    for (const [p, d] of Object.entries(b)) files[`units/b/${p}`] = d
    const res = await inspect(await asBuiltin(files))
    expect(res.ok && res.kind).toBe('bundle')
    expect(res.ok && res.kind === 'bundle' && res.units.map((u) => u.ok && u.kind === 'unit' && u.unit.manifest.kind)).toEqual(['datapack', 'resourcepack'])
    const nested: FileMap = { 'pack.json': files['pack.json']!, 'units/a/pack.json': files['pack.json']!, 'units/b/pack.json': b['pack.json']!, 'units/b/assets/demo/image/x.png': b['assets/demo/image/x.png']! }
    const r2 = await inspect(await asBuiltin(nested))
    expect(r2.ok && r2.kind === 'bundle' && r2.units.map((u) => (u.ok ? 'ok' : u.code))).toEqual(['LOADER_MANIFEST_INVALID', 'ok'])
  })
  it('ZIP 分发包内的子单元保留 compressedSize，按单元收紧的 budget.ratio 拒绝超压缩比条目', async () => {
    const sub = await makeUnit(
      { ...baseManifest, id: 'demo.tight-zip', kind: 'resourcepack', ir: '^1', budget: { ratio: 2 } },
      { 'assets/demo/text/big.txt': 'a'.repeat(500) },
    )
    const bundleFiles: FileMap = {
      'pack.json': toBytes(JSON.stringify({ ...baseManifest, id: 'demo.tight-bundle', kind: 'bundle', units: ['u/a'] })),
    }
    for (const [p, d] of Object.entries(sub)) bundleFiles[`u/a/${p}`] = d
    const reader = await asZip(bundleFiles)
    const res = await inspect(reader)
    expect(res.ok && res.kind).toBe('bundle')
    if (!res.ok || res.kind !== 'bundle') return
    const first = res.units[0]!
    expect(first.ok && first.kind).toBe('unit')
    if (!first.ok || first.kind !== 'unit') return
    expect(first.unit.content.largestRatio).toBeGreaterThan(2)

    const body = createRpmBody([], 'release', '2026.11.25-test', {})
    const rpm = { ...body, manifestHash: await computeManifestHash(body) }
    const input: UnitInput = {
      target: 'unit',
      rpm,
      channel: 'release',
      manifest: first.unit.manifest,
      content: first.unit.content,
      signature: first.unit.signature,
      archiveHash: first.unit.archiveHash,
      isolated: false,
      runtime: { hostCaps: [], takenImplNames: new Map(), takenReplace: new Set() },
      signingList: { publishers: [], revoked: [], expired: false },
      trust: { publishers: [], approval: { archiveHash: await sha256(toBytes('ok')), approvedAt: 1 } },
    }
    expect(judge(input)).toEqual({ decision: 'reject', code: 'GUARD_BUDGET_EXCEEDED' })
  })
})

// PackReader 类型仅用于保持导入被引用
export type _R = PackReader
