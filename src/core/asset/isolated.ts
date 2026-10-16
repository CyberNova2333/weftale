// 隔离环境里的常驻媒体处理会话（设计文稿附录 D Q56／Q57：HCA 解码、字体子集化）：沙箱 iframe + Worker 运行 acgcore WASM，
// 与 Translate 的解压同一机制（src/shared/isolated-realm.ts）。按需启动，空闲 60 秒即销毁，下次取用再起。
import workerSource from './media-worker.js?raw'
import wasmBase64 from 'virtual:acgcore-wasm'
import { runIsolatedProtocol, type IsolationBudget } from '../../shared/isolated-realm'
import { fromBase64 } from '../../shared/bytes'
import type { Pcm } from './pipeline'

export const MEDIA_IDLE_MS = 60_000

/** 常驻会话不按单次作业计时：墙钟上限取一天，输入输出上限由 Asset 的预算（Q56）把关。 */
const SESSION_BUDGET: Readonly<IsolationBudget> = Object.freeze({
  milliseconds: 24 * 60 * 60 * 1000,
  inputBytes: Number.MAX_SAFE_INTEGER,
  outputBytes: Number.MAX_SAFE_INTEGER,
})

type Channel = { send(value: unknown, transfer?: Transferable[]): void; finish(value: undefined): void }

interface Session {
  request<T>(message: Record<string, unknown>, transfer: Transferable[]): Promise<T>
  close(): void
}

export class IsolatedMedia {
  #session: Promise<Session> | undefined
  #pending = 0
  #idle: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly idleMs = MEDIA_IDLE_MS) {}

  /** HCA 整段解码；key 为 64 位密钥（类型 56 需要）。 */
  async hca(bytes: Uint8Array, key: bigint | undefined, signal?: AbortSignal): Promise<Pcm> {
    const input = bytes.slice()
    const message: Record<string, unknown> = { kind: 'hca', bytes: input }
    if (key !== undefined) {
      message.keyHi = Number(key >> 32n)
      message.keyLo = Number(key & 0xffffffffn)
    }
    return this.#run<Pcm>(message, [input.buffer], signal)
  }

  /** 字体子集化；chars 为要保留的码位。 */
  async fontSubset(bytes: Uint8Array, chars: readonly number[], signal?: AbortSignal): Promise<Uint8Array> {
    const input = bytes.slice()
    return this.#run<Uint8Array>({ kind: 'font-subset', bytes: input, chars: [...chars] }, [input.buffer], signal)
  }

  /** 立即结束会话（Asset 卸载时）。 */
  dispose(): void {
    clearTimeout(this.#idle)
    this.#idle = undefined
    const session = this.#session
    this.#session = undefined
    void session?.then((s) => s.close(), () => undefined)
  }

  async #run<T>(message: Record<string, unknown>, transfer: Transferable[], signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new DOMException('解码已取消', 'AbortError')
    clearTimeout(this.#idle)
    this.#idle = undefined
    this.#pending++
    try {
      const session = await (this.#session ??= this.#start())
      const work = session.request<T>(message, transfer)
      if (!signal) return await work
      return await new Promise<T>((resolve, reject) => {
        const abort = () => reject(new DOMException('解码已取消', 'AbortError'))
        signal.addEventListener('abort', abort, { once: true })
        work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
      })
    } finally {
      if (--this.#pending === 0) this.#idle = setTimeout(() => this.dispose(), this.idleMs)
    }
  }

  #start(): Promise<Session> {
    const wasm = fromBase64(wasmBase64)
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>()
    let sequence = 0
    let channel: Channel | undefined
    let failure: unknown
    let markReady!: () => void
    let markBroken!: (error: unknown) => void
    const ready = new Promise<void>((resolve, reject) => { markReady = resolve; markBroken = reject })
    const ended = runIsolatedProtocol<undefined>({
      source: workerSource, payload: { bytes: wasm }, transfer: [wasm.buffer as ArrayBuffer], budget: SESSION_BUDGET,
      receive(value, ch) {
        const packet = value as { kind?: string; id?: number; pcm?: unknown; message?: unknown }
        if (packet?.kind === 'ready') {
          channel = ch
          markReady()
          return
        }
        if (packet?.kind === 'broken') throw new Error(`解码模块无法启动：${String(packet.message).slice(0, 256)}`)
        const waiter = typeof packet?.id === 'number' ? pending.get(packet.id) : undefined
        if (!waiter) throw new Error('解码会话收到无法对应的回复')
        pending.delete(packet.id!)
        if (packet.kind === 'pcm') waiter.resolve(packet.pcm)
        else if (packet.kind === 'bytes' && (packet as { bytes?: unknown }).bytes instanceof Uint8Array) waiter.resolve((packet as { bytes: Uint8Array }).bytes)
        else waiter.reject(new Error(typeof packet.message === 'string' ? packet.message.slice(0, 256) : '解码失败'))
      },
    })
    ended.then(undefined, (error) => {
      failure = error
      markBroken(error)
    }).finally(() => {
      for (const waiter of pending.values()) waiter.reject(failure ?? new Error('解码会话已结束'))
      pending.clear()
      channel = undefined
      // 会话异常结束：下次取用重新启动
      if (this.#session === started) this.#session = undefined
    })
    const started = ready.then((): Session => ({
      request<T>(message: Record<string, unknown>, transfer: Transferable[]): Promise<T> {
        if (!channel) return Promise.reject(failure ?? new Error('解码会话已结束'))
        const id = ++sequence
        return new Promise<T>((resolve, reject) => {
          pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
          channel!.send({ ...message, id }, transfer)
        })
      },
      close: () => channel?.finish(undefined),
    }))
    return started
  }
}
