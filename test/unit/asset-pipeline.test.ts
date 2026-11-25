// 资源管线（§18 Platform 包内地址重定向契约 ⑤⑥、附录 D Q56／Q57，doc-v1.45.0）：直接驱动管线，不起 Kernel。
import { describe, expect, it } from 'vitest'
import { AssetPipeline, type AssetSource, type CachePolicy, type PipelineDeps } from '../../src/core/asset/pipeline'
import { BUILTIN_DECODERS, builtinBudget, builtinCache, exactResolver } from '../../src/core/asset/builtins'

const TXT = 'assets/demo/text/hello.txt'
const passThrough = { run: <I, O>(input: I, impl: (i: I) => O) => impl(input) }

function pipeline() {
  const pending: Array<(bytes: Uint8Array) => void> = []
  const emitted: string[][] = []
  const deps: PipelineDeps = {
    resolver: () => exactResolver,
    fetcher: () => ({ fetch: () => new Promise<Uint8Array>((resolve) => pending.push(resolve)) }),
    decoder: (n) => BUILTIN_DECODERS[n as keyof typeof BUILTIN_DECODERS],
    producer: () => undefined,
    budget: () => undefined,
    cache: () => undefined,
    resolvePath: passThrough,
    resolveSourceOrder: passThrough,
    resolveDecoding: passThrough,
    redirect: (q): AssetSource => q.source,
    hash: async () => 'sha256:test',
    copyTexture: async (m) => m,
    emit: (p) => void emitted.push([...p.vpaths]),
  }
  const p = new AssetPipeline(deps)
  p.pushLayer('demo.base', '1.0.0', [TXT])
  return { p, pending, emitted }
}

/** 立即返回的获取器 + 计数；解码器与策略可替换。 */
function direct(files: Record<string, Uint8Array>, over: Partial<PipelineDeps> = {}) {
  const fetched: string[] = []
  const emitted: string[][] = []
  const deps: PipelineDeps = {
    resolver: () => exactResolver,
    fetcher: () => ({ fetch: async (s) => (fetched.push(s.path), files[s.path]!) }),
    decoder: (n) => BUILTIN_DECODERS[n as keyof typeof BUILTIN_DECODERS],
    producer: () => undefined,
    budget: () => undefined,
    cache: () => undefined,
    resolvePath: passThrough,
    resolveSourceOrder: passThrough,
    resolveDecoding: passThrough,
    redirect: (q): AssetSource => q.source,
    hash: async () => 'sha256:test',
    copyTexture: async (m) => ({ ...(m as object), closed: false, close() { (this as { closed: boolean }).closed = true } }),
    emit: (p) => void emitted.push([...p.vpaths]),
    ...over,
  }
  const p = new AssetPipeline(deps)
  p.pushLayer('demo.base', '1.0.0', Object.keys(files))
  return { p, fetched, emitted }
}

const bytes = (n: number) => new Uint8Array(n).fill(65)
const IMG = 'assets/demo/image/bg.png'

describe('失效期间的异步结果（复核审计报告 P2-39、P2-44）', () => {
  it('fingerprint 算摘要期间显式失效：旧摘要不交付，按当前字节重算', async () => {
    const files: Record<string, Uint8Array> = { [TXT]: new Uint8Array([1]) }
    let open!: () => void
    const gate = new Promise<void>((resolve) => { open = resolve })
    let calls = 0
    const { p } = direct(files, { hash: async (b) => { if (calls++ === 0) await gate; return `h:${b[0]}` } })
    const pending = p.fingerprint(TXT)
    await new Promise((resolve) => setTimeout(resolve, 0))
    files[TXT] = new Uint8Array([2])
    p.invalidate(TXT)
    open()
    expect(await pending).toBe('h:2')
    expect(calls).toBe(2)
  })
  it('显式失效让还在等摘要的字体子集取用重新取计划', async () => {
    const files: Record<string, Uint8Array> = { [TXT]: new Uint8Array([65]) }
    let open!: () => void
    const gate = new Promise<void>((resolve) => { open = resolve })
    let first = true
    let plans = 0
    const { p } = direct(files, {
      hash: async () => { if (first) { first = false; await gate } return 'sha256:test' },
      resolvePath: { run: (input, impl) => { plans++; return impl(input) } },
      resolveDecoding: { run: () => 'text' },
    })
    const pending = p.acquire(undefined, TXT, { as: 'text', variant: { subset: 'A' } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    p.invalidate(TXT)
    open()
    expect((await pending).value).toBe('A')
    expect(plans).toBe(2)
  })
})

describe('预算（Q57：获取后按文件字节、解码后按解码体积各判一次）', () => {
  it('解码后超限即中止并报 budget，已解码的纹理随即 close', async () => {
    const calls: string[] = []
    let closed = 0
    const { p } = direct({ [IMG]: bytes(10) }, {
      decoder: (n) => (n === 'image' ? { version: '1', decode: () => ({ width: 100, height: 100, close: () => void closed++ }) } : undefined),
      budget: () => ({ check: ({ stage, size }) => (calls.push(`${stage}:${size}`), stage === 'decoded' && size > 10_000 ? '太大' : undefined) }),
    })
    await expect(p.acquire(undefined, IMG, { as: 'texture' })).rejects.toMatchObject({ reason: 'budget' })
    expect(calls).toEqual(['file:10', 'decoded:40000'])
    expect(closed).toBe(1)
  })
  it('内置条目：单文件 256 MiB、解码后 512 MiB', () => {
    const MiB = 1024 * 1024
    expect(builtinBudget.check({ vpath: TXT, stage: 'file', size: 256 * MiB })).toBeUndefined()
    expect(builtinBudget.check({ vpath: TXT, stage: 'file', size: 256 * MiB + 1 })).toMatch(/256 MiB/)
    expect(builtinBudget.check({ vpath: TXT, stage: 'decoded', size: 512 * MiB })).toBeUndefined()
    expect(builtinBudget.check({ vpath: TXT, stage: 'decoded', size: 512 * MiB + 1 })).toMatch(/512 MiB/)
  })
  it('解码实现变更会使进行中的旧结果失效并释放缓存引用', async () => {
    let release!: () => void
    const decoder = { version: '1', decode: () => new Promise<string>((resolve) => { release = () => resolve('旧实现结果') }) }
    const { p } = direct({ [TXT]: bytes(1) }, { decoder: () => decoder })
    const pending = p.acquire(undefined, TXT, { as: 'text' })
    await Promise.resolve()
    p.invalidateImplementations()
    release()
    await expect(pending).rejects.toMatchObject({ reason: 'invalidated' })
  })
})

describe('缓存（Q57：引用归零后 retain，再交空闲表给 evict）', () => {
  it('保留的条目再取不重读；空闲总量超限从最久未用的丢起', async () => {
    const B = 'assets/demo/text/b.txt'
    const policy: CachePolicy = {
      retain: () => true,
      evict: (idle) => {
        let total = idle.reduce((n, e) => n + e.size, 0)
        return idle.filter((e) => total > 5 && (total -= e.size, true)).map((e) => e.key)
      },
    }
    const { p, fetched } = direct({ [TXT]: bytes(3), [B]: bytes(3) }, { cache: () => policy })
    p.release(await p.acquire(undefined, TXT, { as: 'text' }))
    p.release(await p.acquire(undefined, TXT, { as: 'text' }))
    expect(fetched).toEqual([TXT])
    p.release(await p.acquire(undefined, B, { as: 'text' }))
    p.release(await p.acquire(undefined, TXT, { as: 'text' }))
    expect(fetched).toEqual([TXT, B, TXT])
  })
  it('内置条目：单条超过 512 MiB 不保留，空闲总量超过 512 MiB 从最旧的丢起', () => {
    const MiB = 1024 * 1024
    expect(builtinCache.retain({ key: 'a', vpath: TXT, size: 512 * MiB })).toBe(true)
    expect(builtinCache.retain({ key: 'a', vpath: TXT, size: 512 * MiB + 1 })).toBe(false)
    expect(builtinCache.evict([{ key: 'a', vpath: TXT, size: 300 * MiB }, { key: 'b', vpath: TXT, size: 300 * MiB }])).toEqual(['a'])
    expect(builtinCache.evict([{ key: 'a', vpath: TXT, size: 300 * MiB }])).toEqual([])
  })
})

describe('句柄副本（Q56、Q57）', () => {
  it('texture 每个句柄一份副本，释放即 close；主份随条目回收 close', async () => {
    const masters: Array<{ closed: boolean }> = []
    // 条目对象须稳定：管线按身份判断解码器是否被替换（被替换即视为过期）
    const image = { version: '1', decode: () => { const m = { width: 1, height: 1, closed: false, close() { m.closed = true } }; masters.push(m); return m } }
    const { p } = direct({ [IMG]: bytes(4) }, { decoder: (n) => (n === 'image' ? image : undefined) })
    const t1 = await p.acquire(undefined, IMG, { as: 'texture' })
    const t2 = await p.acquire(undefined, IMG, { as: 'texture' })
    expect(t1.value).not.toBe(t2.value)
    p.release(t1)
    expect((t1.value as { closed: boolean }).closed).toBe(true)
    expect((t2.value as { closed: boolean }).closed).toBe(false)
    expect(masters.map((m) => m.closed)).toEqual([false])
    p.release(t2)
    await Promise.resolve()
    expect(masters.map((m) => m.closed)).toEqual([true])
  })
  it('font 每个句柄重新解码一份；字体生成器不经 decode 交付即报错', async () => {
    const FONT = 'assets/demo/font/a.otf'
    let decoded = 0
    const font = { version: '1', decode: () => ({ family: `f${++decoded}` }) }
    const { p } = direct({ [FONT]: bytes(4) }, {
      decoder: (n) => (n === 'font' ? font : undefined),
      producer: (n) => (n === 'font-subset' ? { version: '1', produce: async () => ({ family: 'bypass' }) } : undefined),
    })
    const f1 = await p.acquire(undefined, FONT, { as: 'font' })
    const f2 = await p.acquire(undefined, FONT, { as: 'font' })
    expect([(f1.value as { family: string }).family, (f2.value as { family: string }).family]).toEqual(['f1', 'f2'])
    await expect(p.acquire(undefined, FONT, { as: 'font', variant: { subset: 'ba' } })).rejects.toThrow(/经 decode/)
  })
})

describe('进行中的读取', () => {
  it('读取期间重定向规则变化：本次结果不交付，重新取用即读到新内容', async () => {
    const { p, pending, emitted } = pipeline()
    const first = p.acquire(undefined, TXT, { as: 'text' })
    p.resetRedirects()
    expect(emitted).toEqual([[TXT]])
    pending.shift()!(new TextEncoder().encode('旧'))
    await expect(first).rejects.toMatchObject({ reason: 'invalidated' })
    const again = p.acquire(undefined, TXT, { as: 'text' })
    pending.shift()!(new TextEncoder().encode('新'))
    expect((await again).value).toBe('新')
  })
  it('已交付的句柄不受影响，只收到失效通知', async () => {
    const { p, pending, emitted } = pipeline()
    const got = p.acquire(undefined, TXT, { as: 'text' })
    pending.shift()!(new TextEncoder().encode('内容'))
    const handle = await got
    p.resetRedirects()
    expect(handle.value).toBe('内容')
    expect(emitted).toEqual([[TXT]])
  })
})

describe('变体摘要期间的来源代次', () => {
  it('字体子集摘要等待期间换包时重新解析来源，不交付旧快照', async () => {
    const path = 'assets/demo/font/test.otf'
    const files = new Map<string, Uint8Array>([
      ['old', new TextEncoder().encode('old')],
      ['new', new TextEncoder().encode('new')],
    ])
    let releaseHash!: () => void
    const hashReady = new Promise<void>((resolve) => { releaseHash = resolve })
    let firstHash = true
    const decoder = { version: '1', decode: (input: Uint8Array) => new TextDecoder().decode(input) }
    const deps: PipelineDeps = {
      resolver: () => exactResolver,
      fetcher: (scheme) => scheme === 'pack' ? { fetch: async (source) => files.get(source.unit)!.slice() } : undefined,
      decoder: (name) => name === 'text' ? decoder : undefined,
      producer: () => undefined,
      budget: () => undefined,
      cache: () => undefined,
      resolvePath: { run: (input, impl) => impl(input) },
      resolveSourceOrder: { run: (input, impl) => impl(input) },
      resolveDecoding: { run: () => 'text' },
      redirect: ({ source }) => source,
      hash: async () => {
        if (firstHash) {
          firstHash = false
          await hashReady
        }
        return 'sha256:test'
      },
      copyTexture: async (value) => value,
      emit: () => {},
    }
    const p = new AssetPipeline(deps)
    p.pushLayer('old', '1', [path])
    const pending = p.acquire(undefined, path, { as: 'text', variant: { subset: 'x' } })
    await Promise.resolve()
    p.removeLayer('old')
    p.pushLayer('new', '1', [path])
    releaseHash()
    expect((await pending).value).toBe('new')
  })

  it('fetch 期间条目被置失效：立即中止且不再调用解码器或生成器', async () => {
    let releaseFetch!: () => void
    const fetchGate = new Promise<void>((r) => { releaseFetch = r })
    let decoded = 0
    const decoder = { version: '1', decode: () => { decoded++; return 'ok' } }
    const p = new AssetPipeline({
      resolver: () => exactResolver,
      fetcher: () => ({ fetch: async () => { await fetchGate; return bytes(4) } }),
      decoder: (n) => (n === 'text' ? decoder : undefined),
      producer: () => undefined,
      budget: () => undefined,
      cache: () => undefined,
      resolvePath: { run: (input, impl) => impl(input) },
      resolveSourceOrder: { run: (input, impl) => impl(input) },
      resolveDecoding: { run: () => 'text' },
      redirect: ({ source }) => source,
      hash: async () => 'sha256:test',
      copyTexture: async (v) => v,
      emit: () => {},
    })
    p.pushLayer('demo.pack', '1', [TXT])
    const pending = p.acquire(undefined, TXT, { as: 'text' })
    await Promise.resolve()
    p.resetRedirects()
    releaseFetch()
    await expect(pending).rejects.toMatchObject({ reason: 'invalidated' })
    expect(decoded).toBe(0)
  })
})
