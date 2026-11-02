// Translate（设计文稿 §10、§18 Translate，附录 D Q34／Q48／Q52，doc-v1.36.1）：两端各跑一遍；需要真实隔离环境的用例只在浏览器里跑。
// 夹具全部自造，不含任何游戏内容（Q33）。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { HostBackend } from '../../src/shared/host-types'
import type { CodecProxy } from '../../src/shared/codec-types'
import type { DirectorySource } from '../../src/shared/pack-source'
import type { ImplSlot } from '../../src/shared/slots'
import type { ArchiveSession, DetectResult, FailedPayload, JobResult, ProgressPayload, TranslateInput, TranslateJob } from '../../src/core/translate/index'
import { HOST_CAPABILITIES } from '../../src/host/shared/capabilities'
import { managedPackWriter } from '../../src/host/shared/pack-writer'
import { crc32 } from '../../src/shared/zip'
import { toBytes } from '../../src/shared/bytes'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const keys = newKeyPair()
const inBrowser = typeof document !== 'undefined'

/** 内存写出宿主：与正式宿主同一公共状态机，便于检查写出了什么。 */
function memoryHost(): HostBackend & { written: Map<string, Map<string, Uint8Array>> } {
  const written = new Map<string, Map<string, Uint8Array>>()
  return {
    ...testHost([...HOST_CAPABILITIES]),
    written,
    createPack: async () => {
      const files = new Map<string, Uint8Array>()
      return managedPackWriter({
        async put(path, bytes) {
          if (files.has(path)) throw new Error('产物文件已存在，拒绝覆盖')
          files.set(path, bytes.slice())
        },
        async commit() {
          written.set(`out-${written.size + 1}`, files)
          return memorySource(Object.fromEntries(files))
        },
        async abort() { files.clear() },
      })
    },
  }
}

function memorySource(files: Record<string, Uint8Array>): DirectorySource {
  return {
    list: async () => Object.entries(files).map(([path, b]) => ({ path, size: b.byteLength })),
    read: async (path) => {
      const b = files[path]
      if (!b) throw new Error(`没有文件：${path}`)
      return b.slice()
    },
  }
}

const story = toBytes(JSON.stringify({ line: '原创台词' }))
const media = new Uint8Array([9, 8, 7, 6])
const input = () => ({ source: memorySource({ 'story.json': story, 'media.bin': media }), label: '夹具输入' })

const outManifest = (id: string, kind: string) => ({ format: 1, id, version: '1.0.0', name: '原创产物', publisher: 'Tester', kind, ir: '^1' })
const codecSource = (body?: string) => `globalThis.__trExecuted = true
export const formats = ['demo-json']
export async function decode(bytes, options) {
  ${body ?? `const line = JSON.parse(new TextDecoder().decode(bytes)).line
  const graph = { ir: '1.0', id: 'demo:ch1', entry: 'start', nodes: { start: { body: [{ op: 'core:say', args: { text: line + options.rule.suffix } }] } }, edges: [] }
  return { packs: [
    { manifest: ${JSON.stringify(outManifest('demo.out.story', 'datapack'))}, files: [{ path: 'data/script/graphs/demo/ch1.json', bytes: new TextEncoder().encode(JSON.stringify({ value: graph })) }] },
    { manifest: ${JSON.stringify(outManifest('demo.out.media', 'resourcepack'))}, files: [{ path: 'assets/demo/image/bg.bin', copyFrom: 'media.bin' }] },
  ] }`}
}`

const codecUnit = async (opts: { id?: string; caps?: string[]; formats?: unknown; source?: string } = {}) => makeUnit({
  ...baseManifest, id: opts.id ?? 'demo.codec', kind: 'plugin', entry: 'code/index.js', budget: {},
  caps: (opts.caps ?? ['caps:raw-bytes', 'caps:fs-read']).map((name) => ({ name })),
  registers: [{ slot: 'translate:codec@1', name: opts.id ?? 'demo', ...(opts.formats === undefined ? { formats: ['demo-json'] } : opts.formats === null ? {} : { formats: opts.formats }) }],
}, { 'code/index.js': opts.source ?? codecSource() }, await keys)

const rulePack = (rule: unknown = { format: 'demo-json', entry: 'story.json', detect: { paths: ['story.json', 'media.bin'] }, rule: { suffix: '！' } }) =>
  makeUnit({ ...baseManifest, id: 'demo.rules', kind: 'datapack', ir: '^1' }, { 'data/translate/rules/demo/basic.json': JSON.stringify({ value: rule }) })

async function setup(host: HostBackend = memoryHost()) {
  h = await startKernel({ translate: true, scriptplay: true, host })
  const events = { progress: [] as ProgressPayload[], failed: [] as FailedPayload[] }
  h.root.on('translate:on-progress', (p) => void events.progress.push(p))
  h.root.on('translate:on-failed', (p) => void events.failed.push(p))
  return {
    h, events, host,
    detect: h.root.get('translate:detect') as (i: TranslateInput) => Promise<DetectResult[]>,
    run: h.root.get('translate:run') as (job: TranslateJob) => Promise<JobResult>,
    codecs: h.root.get('translate:codec@1') as ImplSlot<CodecProxy>,
  }
}

describe('Translate：codec 单元的装载代理（Q48／Q52）', () => {
  it('codec 单元判为隔离运行：入口不在主 realm 执行，登记代理条目，T2 读取能力须经同意', async () => {
    const t = await setup()
    ;(globalThis as Record<string, unknown>).__trExecuted = undefined
    expect(status(await t.h.control.load(builtin(await codecUnit())))).toEqual(['loaded:plugin'])
    expect((globalThis as Record<string, unknown>).__trExecuted).toBeUndefined()
    const proxy = t.codecs.get('demo')!
    expect([proxy.unit.id, [...proxy.formats], [...proxy.caps].sort()]).toEqual(['demo.codec', ['demo-json'], ['caps:fs-read', 'caps:raw-bytes']])
    expect(t.h.decisions.at(-1)!.request.consent?.caps).toEqual(['caps:fs-read'])
    await t.h.control.unload('demo.codec')
    expect(t.codecs.has('demo')).toBe(false)
  })
  it('清单：codec 登记项缺 formats、formats 重复或用在别的实现位一律拒绝', async () => {
    const t = await setup()
    expect(status(await t.h.control.load(builtin(await codecUnit({ formats: null }))))).toEqual(['LOADER_MANIFEST_INVALID'])
    expect(status(await t.h.control.load(builtin(await codecUnit({ formats: ['a', 'a'] }))))).toEqual(['LOADER_MANIFEST_INVALID'])
    const other = await makeUnit({ ...baseManifest, id: 'demo.other', kind: 'plugin', entry: 'code/index.js', budget: {},
      registers: [{ slot: 'translate:emitter@1', name: 'x', formats: ['a'] }] }, { 'code/index.js': 'export function apply() {}' }, await keys)
    expect(status(await t.h.control.load(builtin(other)))).toEqual(['LOADER_MANIFEST_INVALID'])
  })
  it('普通插件申请只发隔离单元的 caps:fs-read：必需即拒绝，可选即降级', async () => {
    const t = await setup()
    const plugin = async (optional: boolean) => makeUnit({ ...baseManifest, id: `demo.reader${optional ? '2' : ''}`, kind: 'plugin', entry: 'code/index.js', budget: {},
      caps: [{ name: 'caps:fs-read', optional }] }, { 'code/index.js': 'export function apply() {}' }, await keys)
    expect(status(await t.h.control.load(builtin(await plugin(false))))).toEqual(['GUARD_CAP_UNAVAILABLE'])
    expect(status(await t.h.control.load(builtin(await plugin(true))))).toEqual(['loaded:plugin'])
  })
})

describe('Translate：规则与作业校验', () => {
  it('规则条目按 rule-1 校验；识别按 detect.paths 命中比例排序', async () => {
    const t = await setup()
    expect(status(await t.h.control.load(builtin(await rulePack({ format: 'x', entry: '../x', detect: { paths: ['a'] }, rule: {} }))))).toEqual(['LOADER_MANIFEST_INVALID'])
    expect(status(await t.h.control.load(builtin(await rulePack())))).toEqual(['loaded:datapack'])
    expect(await t.detect(input())).toEqual([{ rule: 'demo:basic', format: 'demo-json', confidence: 1 }])
    expect(await t.detect({ source: memorySource({ 'story.json': story }) })).toEqual([{ rule: 'demo:basic', format: 'demo-json', confidence: 0.5 }])
    expect(await t.detect({ source: memorySource({ 'other.txt': story }) })).toEqual([])
  })
  it('作业前置检查失败即发 on-failed：规则缺失、入口缺失、无翻译器、能力不足、预算越界', async () => {
    const t = await setup()
    await t.h.control.load(builtin(await rulePack()))
    await expect(t.run({ input: input(), rule: 'demo:none' })).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.run({ input: { source: memorySource({ 'media.bin': media }) }, rule: 'demo:basic' })).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.run({ input: input(), rule: 'demo:basic' })).rejects.toMatchObject({ reason: 'unavailable' })
    await t.h.control.load(builtin(await codecUnit({ caps: ['caps:raw-bytes'] })))
    await expect(t.run({ input: input(), rule: 'demo:basic' })).rejects.toMatchObject({ reason: 'unavailable', message: expect.stringContaining('caps:fs-read') })
    await expect(t.run({ input: input(), rule: 'demo:basic', budget: { milliseconds: 1000 } })).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.run({ input: input(), rule: 'demo:basic', budget: { inputBytes: 9 * 1024 ** 3 } })).rejects.toMatchObject({ reason: 'invalid' })
    expect(t.events.failed.map((f) => f.reason)).toEqual(['invalid', 'invalid', 'unavailable', 'unavailable', 'invalid', 'invalid'])
    expect(t.events.failed[0]!.budget).toEqual({ milliseconds: 30 * 60 * 1000, inputBytes: 1024 ** 3, outputBytes: 1024 ** 3 })
  })
})

describe.skipIf(!inBrowser)('Translate：隔离运行与产物', () => {
  it('离线翻译：隔离运行、逐包写出、不自动装载；产物经普通准入装载后可用', async () => {
    const host = memoryHost()
    const t = await setup(host)
    await t.h.control.load(builtin(await rulePack()))
    await t.h.control.load(builtin(await codecUnit()))
    const result = await t.run({ input: input(), rule: 'demo:basic' })
    expect(result.packs.map((p) => [p.id, p.kind])).toEqual([['demo.out.story', 'datapack'], ['demo.out.media', 'resourcepack']])
    expect(new Set(t.events.progress.map((p) => p.stage))).toEqual(new Set(['detect', 'decode', 'copy', 'emit']))
    expect(t.h.control.units().map((u) => u.id)).not.toContain('demo.out.story')
    for (const pack of result.packs) expect(status(await t.h.control.load({ form: 'directory', source: pack.source }))).toEqual([`loaded:${pack.kind}`])
    const graphs = t.h.root.get('script:graphs') as { get(id: string): { nodes: { start: { body: Array<{ args: { text: string } }> } } } | undefined }
    expect(graphs.get('demo:ch1')!.nodes.start.body[0]!.args.text).toBe('原创台词！')
    expect([...host.written.get('out-2')!.get('assets/demo/image/bg.bin')!]).toEqual([...media])
  })
  it('一次作业内各包写到作业开始时的后端：写出途中切换后端只影响之后的作业（复核审计报告 P2-03）', async () => {
    const host = memoryHost()
    const t = await setup(host)
    // 自造插件登记第二个后端，只记写出了几个包
    const other = await makeUnit({ ...baseManifest, id: 'demo.backend', kind: 'plugin', entry: 'code/index.js', budget: {},
      registers: [{ slot: 'host:backend@1', name: 'other' }] }, { 'code/index.js': `export const inject = ['host:backend@1']
export function apply(ctx) {
  const written = globalThis.__otherWritten = { count: 0 }
  const empty = { list: async () => [], read: async () => new Uint8Array() }
  ctx.get('host:backend@1').register('other', {
    name: 'other', tier: 'web', capabilities: () => [], createCap: () => ({}), importModule: () => Promise.reject(new Error('不支持')),
    createPack: async () => ({ put: async () => {}, commit: async () => { written.count++; return empty }, abort: async () => {} }),
  })
}` }, await keys)
    expect(status(await t.h.control.load(builtin(other)))).toEqual(['loaded:plugin'])
    const backends = t.h.root.get('host:backend@1') as ImplSlot<HostBackend>
    const create = host.createPack!
    // 写第一个包时用户切换了后端
    host.createPack = async () => { backends.select('other'); return create() }
    await t.h.control.load(builtin(await rulePack()))
    await t.h.control.load(builtin(await codecUnit()))
    const written = () => [host.written.size, (globalThis as { __otherWritten?: { count: number } }).__otherWritten!.count]
    expect((await t.run({ input: input(), rule: 'demo:basic' })).packs).toHaveLength(2)
    expect(written()).toEqual([2, 0])
    await t.run({ input: input(), rule: 'demo:basic' })
    expect(written()).toEqual([2, 2])
  })
  it('清单声明的 formats 与导出不一致 → invalid；翻译器自身失败 → worker', async () => {
    const t = await setup()
    await t.h.control.load(builtin(await rulePack()))
    await t.h.control.load(builtin(await codecUnit({ id: 'mismatch', formats: ['demo-json', 'other'] })))
    await expect(t.run({ input: input(), rule: 'demo:basic', codec: 'mismatch' })).rejects.toMatchObject({ reason: 'invalid' })
    await t.h.control.unload('mismatch')
    await t.h.control.load(builtin(await codecUnit({ id: 'broken', source: codecSource('throw new Error("故意失败")') })))
    await expect(t.run({ input: input(), rule: 'demo:basic' })).rejects.toMatchObject({ reason: 'worker' })
    expect(t.events.failed.map((f) => f.reason)).toEqual(['invalid', 'worker'])
  })
  it('取消作业 → cancelled，不写出任何产物', async () => {
    const host = memoryHost()
    const t = await setup(host)
    await t.h.control.load(builtin(await rulePack()))
    await t.h.control.load(builtin(await codecUnit({ source: codecSource('await new Promise(() => {})') })))
    const controller = new AbortController()
    const running = t.run({ input: input(), rule: 'demo:basic', signal: controller.signal })
    setTimeout(() => controller.abort(), 50)
    await expect(running).rejects.toMatchObject({ reason: 'cancelled' })
    expect(host.written.size).toBe(0)
  })
})

/** 拼一个最小 ZIP：存储与 deflate 两种条目（deflate 用浏览器自带的 CompressionStream 生成）。 */
async function makeZip(items: Array<{ path: string; data: Uint8Array; deflate?: boolean; badCrc?: boolean }>): Promise<Uint8Array> {
  const enc = new TextEncoder()
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const it of items) {
    const name = enc.encode(it.path)
    const body = it.deflate
      ? new Uint8Array(await new Response(new Blob([it.data.slice()]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
      : it.data
    const crc = it.badCrc ? 1 : crc32(it.data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x800, true); local.setUint16(8, it.deflate ? 8 : 0, true)
    local.setUint32(14, crc, true); local.setUint32(18, body.length, true); local.setUint32(22, it.data.length, true); local.setUint16(26, name.length, true)
    const cd = new DataView(new ArrayBuffer(46))
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x800, true); cd.setUint16(10, it.deflate ? 8 : 0, true)
    cd.setUint32(16, crc, true); cd.setUint32(20, body.length, true); cd.setUint32(24, it.data.length, true); cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true)
    chunks.push(new Uint8Array(local.buffer), name, body)
    central.push(new Uint8Array(cd.buffer), name)
    offset += 30 + name.length + body.length
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, items.length, true); end.setUint16(10, items.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true)
  const all = [...chunks, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0))
  let p = 0
  for (const c of all) { out.set(c, p); p += c.length }
  return out
}

const access = (bytes: Uint8Array) => ({ size: bytes.length, read: async (o: number, l: number) => bytes.slice(o, o + l) })

describe.skipIf(!inBrowser)('Translate：translate:archive（acgcore WASM，隔离环境）', () => {
  it('ZIP 展开为目录来源：存储与 deflate 条目逐个解出，可直接作为翻译输入', async () => {
    const t = await setup()
    const archive = t.h.root.get('translate:archive') as (i: { source: ReturnType<typeof access> }) => Promise<ArchiveSession>
    const zip = await makeZip([{ path: 'story.json', data: story, deflate: true }, { path: 'media.bin', data: media }])
    const session = await archive({ source: access(zip) })
    try {
      expect(await session.source.list()).toEqual([{ path: 'story.json', size: story.length }, { path: 'media.bin', size: media.length }])
      expect(await session.source.read('story.json')).toEqual(story)
      await t.h.control.load(builtin(await rulePack()))
      await t.h.control.load(builtin(await codecUnit()))
      const result = await t.run({ input: { source: session.source }, rule: 'demo:basic' })
      expect(result.packs).toHaveLength(2)
    } finally {
      session.close()
    }
    await session.ended
    await expect(session.source.read('media.bin')).rejects.toThrow()
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('CRC32 不符、路径越界与不是 ZIP 的输入由 WASM 拒绝', async () => {
    const t = await setup()
    const archive = t.h.root.get('translate:archive') as (i: { source: ReturnType<typeof access> }) => Promise<ArchiveSession>
    const session = await archive({ source: access(await makeZip([{ path: 'a.bin', data: media, badCrc: true }])) })
    await expect(session.source.read('a.bin')).rejects.toThrow('CRC32')
    session.close()
    await expect(archive({ source: access(await makeZip([{ path: '../a.bin', data: media }])) })).rejects.toThrow('路径')
    await expect(archive({ source: access(new Uint8Array(40)) })).rejects.toThrow('中央目录结尾')
  })

  // 上限（附录 D Q79）：用稀疏的随机读取来源构造超大声明，不真的分配那么多字节；记下每次读取，确认超限部分没有读进来
  type Archive = (i: { source: RandomAccessLike }, o?: { budget?: { milliseconds: number; inputBytes: number; outputBytes: number } }) => Promise<ArchiveSession>
  interface RandomAccessLike { size: number; read(o: number, l: number): Promise<Uint8Array> }
  function sparse(size: number, parts: Array<[number, Uint8Array]>): RandomAccessLike & { reads: Array<[number, number]> } {
    const reads: Array<[number, number]> = []
    return {
      size, reads,
      async read(offset, length) {
        reads.push([offset, length])
        const out = new Uint8Array(length)
        for (const [at, bytes] of parts) {
          const from = Math.max(at, offset), to = Math.min(at + bytes.length, offset + length)
          if (from < to) out.set(bytes.subarray(from - at, to - at), from - offset)
        }
        return out
      },
    }
  }
  function eocd(total: number, cdSize: number, cdOffset: number): Uint8Array {
    const end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, total, true); end.setUint16(10, total, true); end.setUint32(12, cdSize, true); end.setUint32(16, cdOffset, true)
    return new Uint8Array(end.buffer)
  }
  it('中央目录超过 64 MiB 即拒绝，不先读入', async () => {
    const t = await setup()
    const archive = t.h.root.get('translate:archive') as Archive
    const cdSize = 64 * 1024 * 1024 + 1
    const source = sparse(cdSize + 22, [[cdSize, eocd(400, cdSize, 0)]])
    await expect(archive({ source })).rejects.toThrow('中央目录超出上限')
    expect(source.reads.every(([, length]) => length < 1024 * 1024)).toBe(true)
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('单个条目解压后超过 256 MiB：照常列出，读到时拒绝并结束会话，压缩数据不读入', async () => {
    const t = await setup()
    const archive = t.h.root.get('translate:archive') as Archive
    const name = new TextEncoder().encode('big.bin')
    const size = 256 * 1024 * 1024 + 1
    const compressed = Math.ceil(size / 100)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true); local.setUint16(6, 0x800, true); local.setUint16(8, 8, true)
    local.setUint32(18, compressed, true); local.setUint32(22, size, true); local.setUint16(26, name.length, true)
    const cd = new DataView(new ArrayBuffer(46))
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(8, 0x800, true); cd.setUint16(10, 8, true)
    cd.setUint32(20, compressed, true); cd.setUint32(24, size, true); cd.setUint16(28, name.length, true); cd.setUint32(42, 0, true)
    const cdOffset = 30 + name.length + compressed
    const central = new Uint8Array(46 + name.length)
    central.set(new Uint8Array(cd.buffer)); central.set(name, 46)
    const source = sparse(cdOffset + central.length + 22, [
      [0, new Uint8Array(local.buffer)], [30, name], [cdOffset, central], [cdOffset + central.length, eocd(1, central.length, cdOffset)],
    ])
    const session = await archive({ source })
    expect(await session.source.list()).toEqual([{ path: 'big.bin', size }])
    await expect(session.source.read('big.bin')).rejects.toThrow('256 MiB')
    await expect(session.ended).rejects.toThrow('256 MiB')
    await expect(session.source.read('big.bin')).rejects.toThrow()
    expect(source.reads.every(([, length]) => length < compressed)).toBe(true)
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('读入与解出取大者先扣作业输入预算再读：超出即按预算结束会话（Q79、Q81）', async () => {
    const t = await setup()
    const archive = t.h.root.get('translate:archive') as Archive
    // 存储条目：读入 = 30 字节本地文件头 + 条目字节，大于解出量
    const zip = await makeZip([{ path: 'story.json', data: story }, { path: 'media.bin', data: media }])
    const charges = (30 + story.length) + (30 + media.length)
    const session = await archive({ source: access(zip) }, { budget: { milliseconds: 60_000, inputBytes: charges - 1, outputBytes: 1 } })
    expect(await session.source.read('story.json')).toEqual(story)
    const over = session.source.read('media.bin')
    await expect(over).rejects.toThrow('作业输入预算')
    await expect(over).rejects.toMatchObject({ reason: 'budget', exceeded: { metric: 'inputBytes', used: charges } })
    await expect(session.ended).rejects.toThrow('作业输入预算')
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('排队等待的读取至多 64 个，超出即拒绝该次读取，会话照常（Q81）', async () => {
    const t = await setup()
    const archive = t.h.root.get('translate:archive') as Archive
    const zip = await makeZip([{ path: 'media.bin', data: media }])
    const session = await archive({ source: access(zip) })
    try {
      const reads = Array.from({ length: 65 }, () => session.source.read('media.bin').then(() => 'ok', (e: Error) => e.message))
      const results = await Promise.all(reads)
      expect(results.filter((r) => r === 'ok')).toHaveLength(64)
      expect(results.filter((r) => r.includes('排队'))).toHaveLength(1)
      expect(await session.source.read('media.bin')).toEqual(media)
    } finally {
      session.close()
    }
    await session.ended
  })
  it('同时发出的读取逐个进行，结果各自对应', async () => {
    const t = await setup()
    const archive = t.h.root.get('translate:archive') as Archive
    const zip = await makeZip([{ path: 'story.json', data: story, deflate: true }, { path: 'media.bin', data: media }])
    const session = await archive({ source: access(zip) })
    try {
      const [a, b, c] = await Promise.all([session.source.read('media.bin'), session.source.read('story.json'), session.source.read('missing').catch((e: Error) => e)])
      expect(a).toEqual(media)
      expect(b).toEqual(story)
      expect(c).toBeInstanceOf(Error)
      expect(await session.source.read('media.bin')).toEqual(media)
    } finally {
      session.close()
    }
    await session.ended
  })
})
