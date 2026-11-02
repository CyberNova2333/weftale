import { describe, expect, it, vi } from 'vitest'
import { MAX_OUTSTANDING_READS, MIN_READ_CHARGE, runIsolatedCodec } from '../../src/core/kernel/isolated-codec'
import { sha256 } from '../../src/shared/hash'

const entry = new TextEncoder().encode('{"line":"原创"}')
const media = new Uint8Array([2, 4, 6, 8])
const options = () => ({ path: 'story.json', format: 'json', rule: { language: 'zh-CN' }, files: [
  { path: 'story.json', size: entry.byteLength }, { path: 'media.bin', size: media.byteLength },
] })
// 每次读取至少按 MIN_READ_CHARGE 计入输入预算（漏洞审计报告 P2-20）；墙钟给足 10 秒：Node 与浏览器两个项目
// 同时跑时隔离页冷启动会超过 3 秒，专测超时的用例另设自己的期限
const budget = { milliseconds: 10_000, inputBytes: 16 * MIN_READ_CHARGE, outputBytes: 4096 }
const manifest = { format: 1, id: 'demo.output', version: '1.0.0', name: '原创夹具', publisher: 'Tester', kind: 'resourcepack', ir: '^1' }
const source = (body: string) => `export const formats = ['json']; export async function decode(bytes, options) { ${body} }`
const read = (path: string) => Promise.resolve(path === 'story.json' ? entry : media)
const run = (code: string, overrides: Partial<Parameters<typeof runIsolatedCodec>[0]> = {}) => runIsolatedCodec({
  source: source(code), options: options(), read, budget, ...overrides,
})

describe('隔离翻译输入登记', () => {
  it('目录拒绝重复、越界路径、URL、非法长度与不在目录内的入口', async () => {
    const adapter = vi.fn(read)
    const invalid = [
      { ...options(), files: [options().files[0]!, options().files[0]!] },
      { ...options(), files: [{ path: '../story.json', size: 1 }] },
      { ...options(), files: [{ path: 'https://example.invalid/input', size: 1 }] },
      { ...options(), files: [{ path: 'story.json', size: -1 }] },
      { ...options(), path: 'missing.json' },
    ]
    for (const input of invalid) await expect(run('', { options: input, read: adapter })).rejects.toMatchObject({ reason: 'worker' })
    expect(adapter).not.toHaveBeenCalled()
  })
  it('规则拒绝函数，不把闭包送入 Worker', async () => {
    const input = options()
    Object.assign(input.rule, { callback: () => {} })
    await expect(run('', { options: input })).rejects.toThrow('JCS')
  })
})

describe.skipIf(typeof document === 'undefined')('隔离翻译读取桥', () => {
  it('真实调用 decode；逐文件读取与原样复制分离，目录与规则取调用时快照', async () => {
    const input = options()
    const adapter = vi.fn(read)
    const running = run(`
      if (typeof document !== 'undefined' || self.origin !== 'null') throw new Error('没有隔离')
      if (options.rule.language !== 'zh-CN' || options.files[1].path !== 'media.bin') throw new Error('输入被外部修改')
      const image = await options.read('media.bin')
      return { packs: [{ manifest: ${JSON.stringify(manifest)}, files: [
        { path: 'assets/demo/inline.bin', bytes: image },
        { path: 'assets/demo/copy.bin', copyFrom: 'media.bin' }
      ] }] }
    `, { options: input, read: adapter })
    input.files[1]!.path = 'changed.bin'
    input.rule.language = 'changed'
    const result = await running
    expect(adapter.mock.calls.map(([path]) => path)).toEqual(['story.json', 'media.bin', 'media.bin'])
    expect(result.packs[0]!.files.slice(0, 2)).toEqual([
      { path: 'assets/demo/inline.bin', bytes: media }, { path: 'assets/demo/copy.bin', bytes: media },
    ])
    expect(result.packs[0]!.manifest.files).toEqual({ 'assets/demo/inline.bin': await sha256(media), 'assets/demo/copy.bin': await sha256(media) })
    expect(result.packs[0]!.files.at(-1)!.path).toBe('pack.json')
    expect(media.byteLength).toBe(4)
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('拒绝缺失或非法 formats 及不支持的格式，不读取输入内容', async () => {
    const adapter = vi.fn(read)
    for (const formats of ['[]', '["json", "json"]', '[""]', '["other"]']) {
      await expect(run('', { source: `export const formats = ${formats}; export function decode() { return { packs: [] } }`, read: adapter })).rejects.toMatchObject({ reason: 'worker' })
    }
    expect(adapter).not.toHaveBeenCalled()
  })
  it('读取越权路径与伪造消息被主线程拒绝，不交给来源适配器', async () => {
    for (const code of [
      'await options.read("../outside")',
      'await options.read("https://example.invalid/input")',
      'self.postMessage({kind:"read",id:1,path:"media.bin"}); await new Promise(() => {})',
      'self.postMessage({type:"closed"}); await new Promise(() => {})',
    ]) {
      const adapter = vi.fn(read)
      await expect(run(code, { read: adapter })).rejects.toMatchObject({ reason: 'worker' })
      expect(adapter.mock.calls.map(([path]) => path)).toEqual(['story.json'])
      expect(document.querySelector('[data-adv-isolation]')).toBeNull()
    }
  })
  it('并发与重复读取累计计量，超限读取不调用适配器；读取长度必须与目录一致', async () => {
    const adapter = vi.fn(read)
    await expect(run('await Promise.all([options.read("media.bin"), options.read("media.bin")]); return {packs:[]}', {
      read: adapter, budget: { ...budget, inputBytes: 2 * MIN_READ_CHARGE },
    })).rejects.toMatchObject({ reason: 'budget' })
    expect(adapter.mock.calls.map(([path]) => path)).toEqual(['story.json', 'media.bin'])
    await expect(run('return {packs:[]}', { read: async () => new Uint8Array(0) })).rejects.toMatchObject({ reason: 'worker' })
  })
  it.each([
    '{manifest:{kind:"plugin"},files:[]}',
    '{manifest:{kind:"resourcepack"},files:[{path:"assets/demo/x",copyFrom:"missing"}]}',
    '{manifest:{kind:"resourcepack"},files:[{path:"../outside",bytes:new Uint8Array(0)}]}',
    '{manifest:{kind:"resourcepack"},files:[{path:"assets/sui/x",bytes:new Uint8Array(0)}]}',
    '{manifest:{kind:"datapack"},files:[{path:"assets/demo/x",bytes:new Uint8Array(0)}]}',
    '{manifest:{kind:"resourcepack"},files:[{path:"assets/demo/x",bytes:new Uint8Array(0),copyFrom:"media.bin"}]}',
    '{manifest:{kind:"resourcepack"},files:[{path:"assets/demo/x",bytes:new Uint8Array(0)},{path:"assets/demo/x",copyFrom:"media.bin"}]}',
  ])('主线程拒绝非法产物：%s', async (output) => {
    await expect(run(`return {packs:[${output}]}`)).rejects.toMatchObject({ reason: 'worker' })
  })
  it('零字节文件也按最低计费计入输入预算，不能无限次读取；同时发出的读请求至多 64 个（P2-20）', async () => {
    expect([MAX_OUTSTANDING_READS, MIN_READ_CHARGE]).toEqual([64, 4096])
    const withEmpty = () => ({ ...options(), files: [...options().files, { path: 'empty.bin', size: 0 }] })
    const reads = vi.fn(async (path: string) => (path === 'empty.bin' ? new Uint8Array(0) : read(path)))
    await expect(run('for (;;) await options.read("empty.bin")', { options: withEmpty(), read: reads })).rejects.toMatchObject({ reason: 'budget' })
    expect(reads.mock.calls.length).toBe(16)
    const slow = async (path: string) => { await new Promise((r) => setTimeout(r, 200)); return read(path) }
    await expect(run('await Promise.all(Array.from({ length: 65 }, () => options.read("media.bin"))); return {packs:[]}', {
      read: slow, budget: { ...budget, inputBytes: 128 * MIN_READ_CHARGE },
    })).rejects.toMatchObject({ reason: 'worker', message: '翻译器同时发出的读请求过多' })
  })
  it('字节与复制引用都计入累计输出预算', async () => {
    await expect(run('return {packs:[{manifest:{kind:"resourcepack"},files:[{path:"assets/demo/x",bytes:new Uint8Array(1024)}]}]}', {
      budget: { ...budget, outputBytes: 500 },
    })).rejects.toMatchObject({ reason: 'budget' })
    const input = options()
    input.files[1]!.size = 1024
    await expect(run('return {packs:[{manifest:{kind:"resourcepack"},files:[{path:"assets/demo/x",copyFrom:"media.bin"}]}]}', {
      options: input, budget: { ...budget, outputBytes: 500 },
    })).rejects.toMatchObject({ reason: 'budget' })
  })
  it('超限的结果在 Worker 内就被拦下、不转交主页面：报错与主页面复核相同（附录 D Q79）', async () => {
    // 路径不合法会先被主页面复核拒绝；这里报的是超限，说明结果在 Worker 内就被拦下了
    await expect(run('return {packs:[{manifest:{kind:"resourcepack"},files:[{path:"../x",bytes:new Uint8Array(1024)}]}]}', {
      budget: { ...budget, outputBytes: 500 },
    })).rejects.toMatchObject({ reason: 'budget', message: '翻译累计输出超过预算', exceeded: { metric: 'outputBytes', used: 1024 } })
    const input = options()
    input.files[1]!.size = 256 * 1024 * 1024 + 1
    await expect(run('return {packs:[{manifest:{kind:"resourcepack"},files:[{path:"../x",copyFrom:"media.bin"}]}]}', {
      options: input,
    })).rejects.toMatchObject({ reason: 'worker', message: '翻译产物的单个文件超出单元包上限' })
    await expect(run('return {packs:[{manifest:{kind:"resourcepack"},files:Array.from({length:100000},(_, i)=>({path:"../"+i,copyFrom:"story.json"}))}]}'))
      .rejects.toMatchObject({ reason: 'worker', message: '翻译产物的文件数超出单元包上限' })
    // 翻译器自己伪造的拦截消息只认固定原因，不显示它给的说明
    await expect(run('self.postMessage({kind:"refused",code:"自定义说明"}); return new Promise(() => {})'))
      .rejects.toMatchObject({ reason: 'worker', message: '翻译产物超出单元包上限' })
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('取消尚未完成的来源读取后不回传迟到结果，下一次任务仍能执行', async () => {
    let deliver!: (bytes: Uint8Array) => void
    let notify!: () => void
    const pending = new Promise<Uint8Array>(resolve => { deliver = resolve })
    const requested = new Promise<void>(resolve => { notify = resolve })
    const controller = new AbortController()
    const running = run('return {packs:[]}', { signal: controller.signal, read: () => { notify(); return pending } })
    await requested
    controller.abort()
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    deliver(entry)
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
    expect(await run('return {packs:[]}')).toEqual({ packs: [] })
  })
  it('复制产物仍计入输入预算，不把 copyFrom 当成不计量旁路', async () => {
    const adapter = vi.fn(read)
    await expect(run(`return {packs:[{manifest:${JSON.stringify(manifest)},files:[{path:'assets/demo/copy.bin',copyFrom:'media.bin'}]}]}`, {
      read: adapter, budget: { ...budget, inputBytes: MIN_READ_CHARGE },
    })).rejects.toMatchObject({ reason: 'budget' })
    expect(adapter.mock.calls.map(([path]) => path)).toEqual(['story.json'])
  })
  it('复制阶段取消后不读取后续文件，不返回半成品', async () => {
    let deliver!: (bytes: Uint8Array) => void
    let notify!: () => void
    const pending = new Promise<Uint8Array>(resolve => { deliver = resolve })
    const requested = new Promise<void>(resolve => { notify = resolve })
    const controller = new AbortController()
    const adapter = vi.fn(async (path: string) => {
      if (path === 'story.json') return entry
      notify()
      return pending
    })
    const running = run(`return {packs:[{manifest:${JSON.stringify(manifest)},files:[
      {path:'assets/demo/first.bin',copyFrom:'media.bin'},{path:'assets/demo/second.bin',copyFrom:'media.bin'}
    ]}]}`, { signal: controller.signal, read: adapter })
    await requested
    controller.abort()
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    deliver(media)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(adapter.mock.calls.map(([path]) => path)).toEqual(['story.json', 'media.bin'])
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('异步生成产物期间拒绝第二份结果，不能用空结果抢先结束', async () => {
    let deliver!: (bytes: Uint8Array) => void
    const pending = new Promise<Uint8Array>(resolve => { deliver = resolve })
    await expect(run(`
      self.postMessage({kind:'result',value:{packs:[{manifest:${JSON.stringify(manifest)},files:[
        {path:'assets/demo/copy.bin',copyFrom:'media.bin'}
      ]}]}})
      self.postMessage({kind:'result',value:{packs:[]}})
      return new Promise(() => {})
    `, { read: path => path === 'story.json' ? Promise.resolve(entry) : pending })).rejects.toMatchObject({ reason: 'worker' })
    deliver(media)
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
})
