// 资源管线的进行中读取与失效（§18 Platform 包内地址重定向契约 ⑤⑥，doc-v1.41.0）：直接驱动管线，不起 Kernel。
import { describe, expect, it } from 'vitest'
import { AssetPipeline, type AssetSource, type PipelineDeps } from '../../src/core/asset/pipeline'
import { BUILTIN_DECODERS, exactResolver } from '../../src/core/asset/builtins'

const TXT = 'assets/demo/text/hello.txt'
const passThrough = { run: <I, O>(input: I, impl: (i: I) => O) => impl(input) }

function pipeline() {
  const pending: Array<(bytes: Uint8Array) => void> = []
  const emitted: string[][] = []
  const deps: PipelineDeps = {
    resolver: () => exactResolver,
    fetcher: () => ({ fetch: () => new Promise<Uint8Array>((resolve) => pending.push(resolve)) }),
    decoder: (n) => BUILTIN_DECODERS[n as keyof typeof BUILTIN_DECODERS],
    budget: () => undefined,
    cache: () => undefined,
    resolvePath: passThrough,
    resolveSourceOrder: passThrough,
    resolveDecoding: passThrough,
    redirect: (q): AssetSource => q.source,
    hash: async () => 'sha256:test',
    emit: (p) => void emitted.push([...p.vpaths]),
  }
  const p = new AssetPipeline(deps)
  p.pushLayer('demo.base', '1.0.0', [TXT])
  return { p, pending, emitted }
}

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
