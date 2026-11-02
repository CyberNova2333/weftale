import { describe, expect, it } from 'vitest'
import { FRAME_READY_MS, runIsolatedBytes, runIsolatedProtocol, TRANSLATE_BUDGET, WORKER_READY_MS } from '../../src/shared/isolated-realm'

const bytes = () => new Uint8Array([3, 5, 8])
const echo = 'self.onmessage = event => self.postMessage(event.data, [event.data.buffer])'
// 墙钟给足 10 秒：Node 与浏览器两个项目同时跑时隔离页冷启动会超过 3 秒，专测超时的用例另设自己的期限
const budget = { milliseconds: 10_000, inputBytes: 1024, outputBytes: 1024 }

describe('隔离预算', () => {
  it('默认三十分钟、输入输出各一 GiB，拒绝非法预算', async () => {
    expect(TRANSLATE_BUDGET).toEqual({ milliseconds: 1_800_000, inputBytes: 1_073_741_824, outputBytes: 1_073_741_824 })
    // 启动期限（2026-10-17 开发者裁定）：启动页 10 秒、常驻会话的 Worker 就绪 30 秒
    expect([FRAME_READY_MS, WORKER_READY_MS]).toEqual([10_000, 30_000])
    await expect(runIsolatedBytes({ source: echo, bytes: bytes(), budget: { ...budget, milliseconds: NaN } })).rejects.toMatchObject({ reason: 'budget' })
  })
  it('启动之前拒绝超量输入与已取消任务', async () => {
    await expect(runIsolatedBytes({ source: echo, bytes: bytes(), budget: { ...budget, inputBytes: 2 } })).rejects.toMatchObject({ reason: 'budget' })
    const abort = new AbortController()
    abort.abort()
    await expect(runIsolatedBytes({ source: echo, bytes: bytes(), signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe.skipIf(typeof document === 'undefined')('隔离 Worker 字节通道', () => {
  it('执行字节往返，输入在调用时复制，不转移调用方缓冲区', async () => {
    const input = bytes()
    const running = runIsolatedBytes({ source: echo, bytes: input, budget })
    input.fill(0)
    expect(await running).toEqual(bytes())
    expect(input.byteLength).toBe(3)
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('入口只有 Worker 全局，不能读取外壳存储或原生凭据', async () => {
    const result = await runIsolatedBytes({ bytes: bytes(), budget, source: `
      self.onmessage = () => {
        let storage
        try { indexedDB.open('isolation-probe'); storage = 'allowed' } catch (error) { storage = error.name }
        self.postMessage(new TextEncoder().encode(JSON.stringify({
          origin: self.origin, document: typeof document, window: typeof window,
          token: typeof self.__ADV_CALLER_TOKEN__, invoke: typeof self.__ADV_HOST_INVOKE__, storage
        })))
      }
    ` })
    expect(JSON.parse(new TextDecoder().decode(result))).toEqual({
      origin: 'null', document: 'undefined', window: 'undefined', token: 'undefined', invoke: 'undefined', storage: 'SecurityError',
    })
  })
  it('隔离 Worker 内可装载字节构造的 ESM，不在主页面求值', async () => {
    const entry = 'globalThis.__advCodecProbe = true; export const formats = ["json"]; export function decode(bytes) { return bytes }'
    const result = await runIsolatedBytes({ bytes: bytes(), budget, source: `
      self.onmessage = async event => {
        const url = URL.createObjectURL(new Blob([${JSON.stringify(entry)}], { type: 'text/javascript' }))
        try { const module = await import(url); self.postMessage(module.decode(event.data)) }
        finally { URL.revokeObjectURL(url) }
      }
    ` })
    expect(result).toEqual(bytes())
    expect('__advCodecProbe' in globalThis).toBe(false)
  })
  it('拒绝执行错误与伪造控制消息，且撤销 iframe', async () => {
    for (const source of ['throw new Error("夹具错误")', 'self.postMessage({ type: "result", bytes: new Uint8Array([1]) })']) {
      await expect(runIsolatedBytes({ source, bytes: bytes(), budget })).rejects.toMatchObject({ reason: 'worker' })
      expect(document.querySelector('[data-adv-isolation]')).toBeNull()
    }
  })
  it('按实际输出长度拒绝超预算结果', async () => {
    await expect(runIsolatedBytes({ bytes: bytes(), budget: { ...budget, outputBytes: 2 }, source: echo })).rejects.toMatchObject({ reason: 'budget' })
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('主线程超时可中止入口里的同步死循环', async () => {
    await expect(runIsolatedBytes({ source: 'while (true) {}', bytes: bytes(), budget: { ...budget, milliseconds: 400 } })).rejects.toMatchObject({ reason: 'budget' })
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
  })
  it('取消可中止等待中的任务，不影响下一次执行', async () => {
    const abort = new AbortController()
    const running = runIsolatedBytes({ source: 'self.onmessage = () => {}', bytes: bytes(), signal: abort.signal, budget })
    setTimeout(() => abort.abort(), 200)
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(await runIsolatedBytes({ source: echo, bytes: bytes(), budget })).toEqual(bytes())
  })
  it('启动页逾期不应答、或 Worker 逾期不发第一条消息：按不可用结束并撤掉 iframe（P1-09）', async () => {
    const idle = { source: 'self.onmessage = () => {}', payload: null, budget, receive() {} }
    await expect(runIsolatedProtocol({ ...idle, readyMs: 1 })).rejects.toMatchObject({ reason: 'unavailable', message: '隔离启动页没有应答' })
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
    await expect(runIsolatedProtocol({ ...idle, firstMessageMs: 200 })).rejects.toMatchObject({ reason: 'unavailable', message: '隔离环境内的模块启动超时' })
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
    // 收到第一条消息即解除该期限：期限 2 秒（全量并行时 Worker 启动也来得及），结束在首条消息之后 2.5 秒
    const late = await runIsolatedProtocol<number>({ ...idle, budget: { ...budget, milliseconds: 10_000 }, firstMessageMs: 2000, source: echo, payload: bytes(),
      receive: (value, channel) => void setTimeout(() => channel.finish((value as Uint8Array).length), 2500) })
    expect(late).toBe(3)
  })
  it('并行任务使用不同全局，不接收其他窗口伪造的握手', async () => {
    const source = 'self.counter = (self.counter ?? 0) + 1; self.onmessage = () => self.postMessage(new Uint8Array([self.counter]))'
    const running = Promise.all([1, 2].map(() => runIsolatedBytes({ source, bytes: bytes(), budget })))
    window.postMessage({ type: 'adv-isolation-ready' }, '*')
    expect(await running).toEqual([new Uint8Array([1]), new Uint8Array([1])])
  })
})
