// 自动规则的选择、严格格式与异步生命周期：只使用原创最小文件。
import { describe, expect, it } from 'vitest'
import { AssetPipeline, variantPath, type AssetSource, type PipelineDeps } from '../../src/core/asset/pipeline'
import { BUILTIN_DECODERS, builtinCache, exactResolver } from '../../src/core/asset/builtins'
import { sha256 } from '../../src/shared/hash'
import type { VariantEnvironment } from '../../src/core/asset/variant-rules'

const PATH = 'assets/demo/text/message.txt'
const RULE = `${PATH}.variants.json`
const variant = (name: string) => variantPath(PATH, name)!
const encode = (value: string) => new TextEncoder().encode(value)
const rules = (items: unknown[]) => JSON.stringify({ format: 1, rules: items })
const rule = (variants: string[], when?: Record<string, string>) => ({ as: 'text', variants, ...(when ? { when } : {}) })
const pass = { run: <I, O>(input: I, impl: (value: I) => O) => impl(input) }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

function setup(overrides: Partial<PipelineDeps> = {}) {
  const packs = new Map<string, Record<string, Uint8Array>>()
  const reads: AssetSource[] = []
  const notices: string[][] = []
  let environment: VariantEnvironment = { language: 'zh-CN', tier: 'low' }
  const read = async (source: AssetSource) => {
    reads.push(source)
    const data = packs.get(source.unit)?.[source.path]
    if (!data) throw new Error('文件缺失')
    return data.slice()
  }
  const deps: PipelineDeps = {
    resolver: () => exactResolver,
    fetcher: () => ({ fetch: read }),
    decoder: name => BUILTIN_DECODERS[name as keyof typeof BUILTIN_DECODERS],
    producer: () => undefined,
    budget: () => undefined,
    cache: () => builtinCache,
    resolvePath: pass, resolveSourceOrder: pass, resolveDecoding: pass,
    redirect: ({ source }) => source,
    hash: sha256,
    copyTexture: async value => value,
    environment: () => environment,
    emit: ({ vpaths }) => notices.push([...vpaths]),
    ...overrides,
  }
  const pipeline = new AssetPipeline(deps)
  const add = (id: string, files: Record<string, string | Uint8Array>) => {
    packs.set(id, Object.fromEntries(Object.entries(files).map(([path, data]) => [path, typeof data === 'string' ? encode(data) : data])))
    pipeline.pushLayer(id, '1.0.0', Object.keys(files))
  }
  const remove = (id: string) => { pipeline.removeLayer(id); packs.delete(id) }
  const take = () => pipeline.acquire(undefined, PATH, { as: 'text' })
  return { pipeline, packs, reads, notices, add, remove, take, read, setEnvironment: (next: VariantEnvironment) => { environment = next } }
}

describe('自动变体的声明与选择', () => {
  it('按规则顺序、AND条件与ASCII大小写选择；所有变体来源优于后挂原文件', async () => {
    const s = setup()
    s.add('base', {
      [PATH]: '原文件', [variant('zh')]: '中文', [variant('low')]: '低档',
      [RULE]: rules([rule(['nope'], { language: 'ja' }), rule(['missing', 'zh'], { language: 'ZH-cn', tier: 'low' }), rule(['low'], { tier: 'low' })]),
    })
    s.add('skin', { [PATH]: '后挂原文件' })
    expect((await s.take()).value).toBe('中文')
    s.add('new-variant', { [variant('zh')]: '后挂中文' })
    expect((await s.take()).value).toBe('后挂中文')
    s.setEnvironment({ language: 'zh-CN', tier: 'standard' })
    expect((await s.take()).value).toBe('后挂原文件')
    s.setEnvironment({ language: 'zh', tier: 'low' })
    expect((await s.take()).value).toBe('低档')
    s.setEnvironment({ language: 'Ä', tier: 'low' })
    s.add('unicode-rules', { [RULE]: rules([rule(['zh'], { language: 'ä' })]) })
    expect((await s.take()).value).toBe('后挂原文件')
  })

  it('后挂规则整份覆盖，空rules恢复原文件；卸载规则恢复下层', async () => {
    const s = setup()
    s.add('base', { [PATH]: '原文件', [variant('a')]: 'A', [RULE]: rules([rule(['a'])]) })
    expect((await s.take()).value).toBe('A')
    s.add('empty-rules', { [RULE]: rules([]) })
    expect((await s.take()).value).toBe('原文件')
    s.remove('empty-rules')
    expect((await s.take()).value).toBe('A')
  })

  it('显式字符串与子集完全绕过坏规则；原始查询不应用自动选项', async () => {
    const s = setup({ resolveDecoding: { run: () => 'text' } })
    s.add('base', { [PATH]: '原文件', [variant('direct')]: '显式', [RULE]: '{invalid' })
    expect((await s.pipeline.acquire(undefined, PATH, { as: 'text', variant: 'direct' })).value).toBe('显式')
    expect((await s.pipeline.acquire(undefined, PATH, { as: 'text', variant: { subset: '乙甲甲' } })).value).toBe('原文件')
    expect(s.pipeline.exists(PATH)).toBe(true)
    expect(s.pipeline.list('assets/demo/')).toEqual([PATH, RULE, variant('direct')].sort())
    expect(await s.pipeline.fingerprint(PATH)).toBe(await sha256(encode('原文件')))
    expect(s.reads.some(source => source.path === RULE)).toBe(false)
  })

  it('实际选择的名称交解码机制；多个规则的重复候选只产生一次来源', async () => {
    const seen: unknown[] = []
    const sources: string[][] = []
    const s = setup({
      resolveDecoding: { run: (q, impl) => { seen.push(q.variant); return impl(q) } },
      resolveSourceOrder: { run: (input, impl) => { sources.push(input.map(x => x.path)); return impl(input) } },
    })
    s.add('base', { [PATH]: '原文件', [variant('a')]: 'A', [variant('b')]: 'B', [RULE]: rules([rule(['a', 'b']), rule(['a'])]) })
    expect((await s.take()).value).toBe('A')
    expect(seen).toEqual(['a'])
    expect(sources).toEqual([[variant('a'), variant('b'), PATH]])
  })
})

describe('严格格式与失败语义', () => {
  it('同步解析器的别名原文件也排在全部自动变体之后', async () => {
    const alias = 'assets/demo/text/alias.txt'
    const s = setup({ resolver: () => ({
      list: exactResolver.list,
      resolve: q => {
        const resolved = exactResolver.resolve(q)
        const original = q.layers.filter(layer => layer.has(alias)).map(layer => ({ scheme: 'pack', unit: layer.unit, version: layer.version, path: alias }))
        return [...resolved.filter(source => source.path !== q.vpath), ...original]
      },
    }) })
    s.add('base', { [alias]: '别名原文件', [variant('b')]: 'B', [RULE]: rules([rule(['missing', 'b'])]) })
    expect((await s.take()).value).toBe('B')
    s.add('no-matches', { [RULE]: rules([rule(['missing'])]) })
    expect((await s.take()).value).toBe('别名原文件')
  })

  const malformed: unknown[] = [
    { format: 2, rules: [] }, { format: 1, rules: [], extra: true }, { format: 1 },
    { format: 1, rules: [null] }, { format: 1, rules: [{ as: 'video', variants: ['a'] }] },
    { format: 1, rules: [{ ...rule(['a']), extra: true }] },
    { format: 1, rules: [{ ...rule(['a']), when: null }] },
    { format: 1, rules: [rule(['a'], { tier: 'high' })] },
    { format: 1, rules: [rule(['a'], { dpr: '2' })] },
    { format: 1, rules: [{ ...rule(['a']), when: { language: 42 } }] },
    { format: 1, rules: [rule([])] }, { format: 1, rules: [rule([''])] },
    { format: 1, rules: [rule(['../outside'])] }, { format: 1, rules: [rule(['https://example.invalid'])] },
    { format: 1, rules: [rule(Array.from({ length: 17 }, (_, i) => String(i)))] },
    { format: 1, rules: Array.from({ length: 65 }, () => rule(['a'])) },
  ]
  it.each(malformed.map((value, index) => ({ index, value })))('拒绝不合法结构 $index', async ({ value }) => {
    const s = setup()
    s.add('base', { [PATH]: '不能偷偷回落', [RULE]: JSON.stringify(value) })
    await expect(s.take()).rejects.toMatchObject({ reason: 'unsupported' })
    expect(s.reads.map(source => source.path)).toEqual([RULE])
  })

  it('以UTF-8字节计64KiB边界，64条规则与16个名称的边界合法', async () => {
    const s = setup()
    const valid = rules(Array.from({ length: 64 }, () => rule(Array.from({ length: 16 }, (_, i) => `v${i}`))))
    s.add('base', { [PATH]: '原文件', [RULE]: valid.padEnd(65536, ' ') })
    expect((await s.take()).value).toBe('原文件')
    s.remove('base')
    s.add('base', { [PATH]: '原文件', [RULE]: valid.padEnd(65537, ' ') })
    await expect(s.take()).rejects.toMatchObject({ reason: 'budget' })
    s.remove('base')
    const multibyte = rules([rule(['a'], { language: '字'.repeat(22000) })])
    expect(multibyte.length).toBeLessThan(65536)
    s.add('base', { [PATH]: '原文件', [RULE]: multibyte })
    await expect(s.take()).rejects.toMatchObject({ reason: 'budget' })
    s.remove('base')
    s.add('base', { [PATH]: '原文件', [RULE]: new Uint8Array([0xff]) })
    await expect(s.take()).rejects.toMatchObject({ reason: 'unsupported' })
  })

  it.each(['fetch', 'budget', 'decode'])('选中候选的%s错误不能回退原文件', async (stage) => {
    let s!: ReturnType<typeof setup>
    s = setup({
      fetcher: () => ({ fetch: source => source.path === variant('a') && stage === 'fetch' ? Promise.reject(new Error('完整性失败')) : s.read(source) }),
      budget: () => ({ check: ({ vpath }) => stage === 'budget' && vpath === PATH ? '超限' : undefined }),
      decoder: name => stage === 'decode' ? { version: '1', decode: () => { throw new Error('解码失败') } } : BUILTIN_DECODERS[name as keyof typeof BUILTIN_DECODERS],
    })
    s.add('base', { [PATH]: '不能偷偷回落', [variant('a')]: 'A', [RULE]: rules([rule(['a'])]) })
    await expect(s.take()).rejects.toThrow(stage === 'fetch' ? '完整性失败' : stage === 'budget' ? '超限' : '解码失败')
    expect(s.reads.some(source => source.path === PATH)).toBe(false)
  })
})

describe('自动缓存身份与依赖失效', () => {
  it('不存在的旁文件与高优先候选后来出现时，原文件/较低候选缓存均失效', async () => {
    const s = setup()
    s.add('base', { [PATH]: '原文件' })
    const original = await s.take()
    s.pipeline.release(original)
    s.add('rules', { [RULE]: rules([rule(['first', 'second'])]) })
    expect(s.notices.at(-1)).toContain(PATH)
    expect((await s.take()).value).toBe('原文件')
    s.add('second', { [variant('second')]: '第二候选' })
    expect(s.notices.at(-1)).toContain(PATH)
    expect((await s.take()).value).toBe('第二候选')
    s.add('first', { [variant('first')]: '第一候选' })
    expect(s.notices.at(-1)).toContain(PATH)
    expect((await s.take()).value).toBe('第一候选')
    expect(original.value).toBe('原文件')
    s.remove('first')
    expect((await s.take()).value).toBe('第二候选')
  })

  it('显式失效规则路径和未选候选，均通知逻辑VPath；环境与规则变化生成不同缓存身份', async () => {
    const keys: string[] = []
    const s = setup({ cache: () => ({ retain: ({ key }) => (keys.push(key), true), evict: () => [] }) })
    s.add('base', { [PATH]: '原文件', [RULE]: rules([rule(['missing'])]) })
    s.pipeline.release(await s.take())
    s.setEnvironment({ language: 'en', tier: 'low' })
    s.pipeline.release(await s.take())
    expect(new Set(keys).size).toBe(2)
    s.pipeline.invalidate(variant('missing'))
    expect(s.notices.at(-1)).toEqual([PATH])
    s.pipeline.release(await s.take())
    s.packs.get('base')![RULE] = encode(rules([]))
    s.pipeline.invalidate(RULE)
    expect(s.notices.at(-1)).toEqual([PATH])
    s.pipeline.release(await s.take())
    expect(new Set(keys).size).toBe(3)
  })
})

describe('异步选择快照', () => {
  it('同代次并发合并在途规则读取与资源解码；完成后不长期保留规则缓存', async () => {
    const gate = deferred<Uint8Array>()
    let metadataReads = 0
    let s!: ReturnType<typeof setup>
    s = setup({ fetcher: () => ({ fetch: source => {
      if (source.path === RULE && ++metadataReads === 1) return gate.promise
      return s.read(source)
    } }) })
    s.add('base', { [PATH]: '原文件', [RULE]: rules([]) })
    const first = s.take()
    const second = s.take()
    expect(metadataReads).toBe(1)
    gate.resolve(encode(rules([])))
    const handles = await Promise.all([first, second])
    expect(handles.map(handle => handle.value)).toEqual(['原文件', '原文件'])
    expect(s.reads.filter(source => source.path === PATH)).toHaveLength(1)
    handles.forEach(handle => s.pipeline.release(handle))
    expect((await s.take()).value).toBe('原文件')
    expect(metadataReads).toBe(2)
    expect(s.reads.filter(source => source.path === PATH)).toHaveLength(1)
  })

  it('规则准备期间调用方退出，不再发起资源读取', async () => {
    const gate = deferred<Uint8Array>()
    let dispose!: () => void
    let s!: ReturnType<typeof setup>
    s = setup({ fetcher: () => ({ fetch: source => source.path === RULE ? gate.promise : s.read(source) }) })
    s.add('base', { [PATH]: '原文件', [RULE]: rules([]) })
    const pending = s.pipeline.acquire({ effect: execute => { dispose = execute(); return dispose } }, PATH, { as: 'text' })
    dispose()
    gate.resolve(encode(rules([])))
    await expect(pending).rejects.toMatchObject({ reason: 'caller-gone' })
    expect(s.reads).toEqual([])
  })

  it('规则读取失败时如果来源已变化，重新计划而不交付旧错误', async () => {
    const gate = deferred<Uint8Array>()
    let s!: ReturnType<typeof setup>
    s = setup({ fetcher: () => ({ fetch: source => source.unit === 'old' && source.path === RULE ? gate.promise : s.read(source) }) })
    s.add('old', { [PATH]: '旧', [RULE]: rules([]) })
    const pending = s.take()
    s.remove('old')
    s.add('new', { [PATH]: '新', [RULE]: rules([]) })
    gate.reject(new Error('旧规则已卸载'))
    expect((await pending).value).toBe('新')
  })

  it('规则摘要期间切换语言，重新计划；原始读取开始后切换则拒绝旧结果', async () => {
    const gate = deferred<string>()
    let first = true
    const s = setup({ hash: bytes => { if (first) { first = false; return gate.promise } return sha256(bytes) } })
    s.add('base', { [PATH]: '原文件', [variant('zh')]: '中文', [variant('en')]: '英文', [RULE]: rules([rule(['zh'], { language: 'zh-CN' }), rule(['en'], { language: 'en' })]) })
    const pending = s.take()
    await Promise.resolve()
    s.setEnvironment({ language: 'en', tier: 'low' })
    gate.resolve('sha256:old')
    expect((await pending).value).toBe('英文')

    const readGate = deferred<Uint8Array>()
    const started = deferred<void>()
    let r!: ReturnType<typeof setup>
    r = setup({ fetcher: () => ({ fetch: source => { if (source.path === variant('a')) { started.resolve(); return readGate.promise } return r.read(source) } }) })
    r.add('base', { [PATH]: '原文件', [variant('a')]: 'A', [RULE]: rules([rule(['a'])]) })
    const obsolete = r.take()
    await started.promise
    r.setEnvironment({ language: 'zh-CN', tier: 'standard' })
    readGate.resolve(encode('A'))
    await expect(obsolete).rejects.toMatchObject({ reason: 'invalidated' })
    expect(r.notices.at(-1)).toContain(PATH)
  })

  it('自动选择摘要期间新增更优候选，重计划；纹理副本期间变档则回收副本', async () => {
    const gate = deferred<string>()
    const hashing = deferred<void>()
    let hashes = 0
    const s = setup({ hash: bytes => { if (++hashes === 2) { hashing.resolve(); return gate.promise } return sha256(bytes) } })
    s.add('base', { [PATH]: '原文件', [RULE]: rules([rule(['a'])]) })
    const pending = s.take()
    await hashing.promise
    s.add('variant', { [variant('a')]: 'A' })
    gate.resolve('sha256:obsolete')
    expect((await pending).value).toBe('A')

    const copyGate = deferred<unknown>()
    const copying = deferred<void>()
    let closed = 0
    const image = { version: '1', decode: () => ({ width: 1, height: 1, close: () => { closed++ } }) }
    const t = setup({ decoder: () => image, copyTexture: () => { copying.resolve(); return copyGate.promise } })
    t.add('base', { [PATH]: '图像字节', [RULE]: rules([{ as: 'texture', variants: ['absent'] }]) })
    const texture = t.pipeline.acquire(undefined, PATH, { as: 'texture' })
    await copying.promise
    t.setEnvironment({ language: 'zh-CN', tier: 'standard' })
    copyGate.resolve({ close: () => { closed++ } })
    await expect(texture).rejects.toMatchObject({ reason: 'invalidated' })
    await Promise.resolve()
    expect(closed).toBe(2)
  })
})
