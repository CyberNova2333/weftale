import { describe, expect, it, vi } from 'vitest'
import { prepareCodecOutput, type CodecOutput } from '../../src/core/kernel/codec-output'
import { builtinForm } from '../../src/core/kernel/packs/reader'
import { inspect } from '../../src/core/kernel/inspect'
import type { VmService } from '../../src/core/scriptplay/index'
import { sha256 } from '../../src/shared/hash'
import { canonicalize } from '../../src/shared/jcs'
import { baseManifest } from '../helpers/packs'
import { startKernel } from '../helpers/kernel-harness'

const manifest = { ...baseManifest, id: 'demo.resource', kind: 'resourcepack', ir: '^1' }
const data = new Uint8Array([3, 5, 8])
const directory = new Map([['input.bin', data.byteLength]])
const read = async () => data.slice()
const active = () => {}
const resource = (over: Record<string, unknown> = {}) => ({ manifest: { ...manifest, ...over }, files: [{ path: 'assets/demo/item.bin', bytes: data }] })
const prepare = (packs: unknown[], limit = 4096) => prepareCodecOutput({ packs }, directory, read, limit, active)
const filesOf = (pack: CodecOutput['packs'][number]) => Object.fromEntries(pack.files.map(file => [file.path, file.bytes]))

describe('翻译产物清单与摘要', () => {
  it('以实际字节重建 files，不信任翻译器提供的摘要，生成可复核的标准包', async () => {
    const result = await prepare([resource({ files: { 'assets/demo/phantom.bin': 'sha256:伪造' } })])
    const pack = result.packs[0]!
    const files = filesOf(pack)
    expect(pack.manifest.files).toEqual({ 'assets/demo/item.bin': await sha256(data) })
    expect(new TextDecoder().decode(files['pack.json'])).toBe(canonicalize(pack.manifest))
    expect(await inspect(await builtinForm.open({ files }))).toMatchObject({ ok: true, kind: 'unit', unit: { signature: { state: 'unsigned' } } })
    expect(files).not.toHaveProperty('signature.json')
    files['assets/demo/item.bin']![0] = 99
    expect(await inspect(await builtinForm.open({ files }))).toMatchObject({ ok: false, code: 'LOADER_MANIFEST_INVALID' })
    expect(data[0]).toBe(3)
  })
  it('复制引用按原字节生成摘要，不经解码；跨包累计计入最终 pack.json 大小', async () => {
    const draft = { manifest, files: [{ path: 'assets/demo/copy.bin', copyFrom: 'input.bin' }] }
    const adapter = vi.fn(read)
    const prepared = await prepareCodecOutput({ packs: [draft] }, directory, adapter, 4096, active)
    const pack = prepared.packs[0]!
    expect(adapter).toHaveBeenCalledWith('input.bin')
    expect(pack.files[0]!.bytes).toEqual(data)
    expect(pack.manifest.files).toEqual({ 'assets/demo/copy.bin': await sha256(data) })
    const exact = pack.files.reduce((sum, file) => sum + file.bytes.byteLength, 0)
    expect((await prepare([draft], exact)).packs).toHaveLength(1)
    await expect(prepare([draft], exact - 1)).rejects.toMatchObject({ reason: 'budget' })
    await expect(prepare([draft, { ...draft, manifest: { ...manifest, id: 'demo.other' } }], exact)).rejects.toMatchObject({ reason: 'budget' })
  })
  it.each([
    { format: 2 }, { id: '' }, { version: 'invalid' }, { name: '' }, { publisher: '' }, { ir: null },
    { entry: 'code/entry.js' }, { caps: [{ name: 'caps:fs-read' }] },
    { registers: [{ slot: 'translate:codec@1', name: 'hidden' }] },
    { writes: { hooks: [{ slot: 'sample:resolve-value', phase: 'before' }] } },
    { writes: { intercepts: ['sample:engine'] } }, { writes: { isolateProvides: ['sample:engine'] } },
  ])('拒绝不合法清单或伪装成数据的代码声明：%j', async (over) => {
    await expect(prepare([resource(over)])).rejects.toMatchObject({ reason: 'worker' })
  })
  it.each([
    { path: 'data/item.json', text: '{"value":1}' },
    { path: 'data/sample/entries/demo/item.json', text: '{' },
    { path: 'data/sample/entries/demo/item.json', text: '{}' },
    { path: 'data/sample/entries/demo/item.json', text: '{"value":1,"strategy":{"":"erase"}}' },
  ])('数据条目复用装载器的布局与结构校验：%j', async (file) => {
    await expect(prepare([{ manifest: { ...manifest, kind: 'datapack' }, files: [
      { path: file.path, bytes: new TextEncoder().encode(file.text) },
    ] }])).rejects.toMatchObject({ reason: 'worker' })
  })
  it('生成的剧本与资源能经普通装载入口使用，仍须未签名批准', async () => {
    const graph = { ir: '1.0', id: 'demo:translated', entry: 'start', nodes: { start: { body: [] } }, edges: [] }
    const prepared = await prepare([
      { manifest: { ...manifest, id: 'demo.translated', kind: 'datapack' }, files: [
        { path: 'data/script/graphs/demo/translated.json', bytes: new TextEncoder().encode(JSON.stringify({ value: graph })) },
      ] },
      resource(),
    ])
    const harness = await startKernel({ scriptplay: true })
    try {
      for (const pack of prepared.packs) expect(await harness.control.load({ form: 'builtin', source: { files: filesOf(pack) } })).toMatchObject([{ status: 'loaded' }])
      expect(harness.decisions.map(decision => decision.codes)).toEqual([['GUARD_UNSIGNED_UNAPPROVED'], ['GUARD_UNSIGNED_UNAPPROVED']])
      const vm = harness.root.get('script:vm') as VmService
      vm.start('demo:translated')
      expect((await vm.play()).status).toBe('ended')
      const reader = harness.root.get('kernel:unit-files') as { read(unit: string, path: string): Promise<Uint8Array> }
      expect(await reader.read('demo.resource', 'assets/demo/item.bin')).toEqual(data)
    } finally {
      await harness.dispose()
    }
  })
})

describe('翻译产物的单元包上限（漏洞审计报告 P2-05）', () => {
  it('单个文件、文件数、单包总量超出 TBD 15 的单元包预算即拒绝', async () => {
    const MiB = 1024 * 1024
    const big = new Map([['huge.bin', 300 * MiB], ['part.bin', 200 * MiB]])
    const prepareBig = (files: unknown[]) => prepareCodecOutput({ packs: [{ manifest, files }] }, big, read, 8 * 1024 * MiB, active)
    await expect(prepareBig([{ path: 'assets/demo/huge.bin', copyFrom: 'huge.bin' }])).rejects.toThrow('单个文件超出单元包上限')
    const many = Array.from({ length: 6 }, (_, i) => ({ path: `assets/demo/p${i}.bin`, copyFrom: 'part.bin' }))
    await expect(prepareBig(many)).rejects.toThrow('总量超出单元包上限')
    const crowd = Array.from({ length: 100_000 }, (_, i) => ({ path: `assets/demo/f${i}.bin`, bytes: new Uint8Array(0) }))
    await expect(prepare([{ manifest, files: crowd }], 4096)).rejects.toThrow('文件数超出单元包上限')
  })
})
