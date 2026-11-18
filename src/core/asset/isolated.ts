// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 隔离环境里的常驻媒体处理会话（设计文稿附录 D Q56／Q57：HCA 解码、字体子集化）：沙箱 iframe + Worker 运行 acgcore WASM，
// 与 Translate 的解压同一机制（src/shared/isolated-realm.ts）。按需启动，空闲 60 秒即销毁，下次取用再起。
import workerSource from './media-worker.js?raw'
import wasmBase64 from 'virtual:acgcore-wasm'
import { runIsolatedProtocol, WORKER_READY_MS, type IsolationBudget } from '../../shared/isolated-realm'
import { fromBase64 } from '../../shared/bytes'
import type { Pcm } from './pipeline'

export const MEDIA_IDLE_MS = 60_000
/** 一个会话同时在 Worker 里的请求至多 16 个、在主页面排队的至多 64 个，超出即拒绝（设计文稿附录 D Q82）。 */
export const MEDIA_CONCURRENT = 16
export const MEDIA_QUEUE = 64
/** HCA 文件头至多 65535 字节（数据偏移是 16 位）：读头部只交这么多。 */
const HCA_HEAD_MAX = 0xffff

/** HCA 文件头里的基本信息；frames 为去掉前后静音后的每声道样本数。 */
export interface HcaInfo {
  channels: number
  sampleRate: number
  frames: number
  encrypted: boolean
}

/** 常驻会话不按单次作业计时：墙钟上限取一天，输入输出上限由 Asset 的预算（Q56）把关。 */
const SESSION_BUDGET: Readonly<IsolationBudget> = Object.freeze({
  milliseconds: 24 * 60 * 60 * 1000,
  inputBytes: Number.MAX_SAFE_INTEGER,
  outputBytes: Number.MAX_SAFE_INTEGER,
})

type Channel = { send(value: unknown, transfer?: Transferable[]): void; finish(value: undefined): void }

interface Session {
  /** 取消时通知 Worker 丢弃这条请求：未开始的不再做、已完成的不再回传（Q82）。 */
  request<T>(message: Record<string, unknown>, transfer: Transferable[], signal?: AbortSignal): Promise<T>
  close(): void
}

const aborted = () => new DOMException('解码已取消', 'AbortError')

/** 等 work 兑现；signal 中止即拒绝（中止前、等待中都算），不再等底层结果（P2-25）。 */
function whileActive<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  if (signal.aborted) {
    work.catch(() => undefined)
    return Promise.reject(aborted())
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(aborted())
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export class IsolatedMedia {
  #session: Promise<Session> | undefined
  /** 当前会话的启动控制：就绪之前 dispose 也能撤掉隔离环境（P1-09）。 */
  #stop: AbortController | undefined
  #pending = 0
  #idle: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly idleMs = MEDIA_IDLE_MS) {}

  /**
   * HCA 整段解码；key 为 64 位密钥（类型 56 需要）。先只交文件头读出声道数与样本数，
   * approve 据此判定解码后大小（抛错即不解码）；解码时把这个大小交给 WASM，在分配之前再核对一次（复核审计报告 P1-03）。
   */
  async hca(bytes: Uint8Array, key: bigint | undefined, signal?: AbortSignal, approve?: (info: HcaInfo) => void): Promise<Pcm> {
    const head = bytes.slice(0, HCA_HEAD_MAX)
    const info = await this.#run<HcaInfo>({ kind: 'hca-probe', head, total: bytes.byteLength }, [head.buffer], signal)
    const limit = info.channels * info.frames * 4
    approve?.(info)
    const input = bytes.slice()
    const message: Record<string, unknown> = { kind: 'hca', bytes: input, limit }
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
    this.#stop?.abort()
    this.#stop = undefined
    void session?.then((s) => s.close(), () => undefined)
  }

  async #run<T>(message: Record<string, unknown>, transfer: Transferable[], signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw aborted()
    clearTimeout(this.#idle)
    this.#idle = undefined
    this.#pending++
    let slot = false
    try {
      // 等会话就绪期间中止也立即拒绝，且不再交出这次请求
      const session = await whileActive(this.#session ??= this.#start(), signal)
      await this.#acquire(signal)
      slot = true
      return await whileActive(session.request<T>(message, transfer, signal), signal)
    } finally {
      if (slot) this.#release()
      if (--this.#pending === 0) this.#idle = setTimeout(() => this.dispose(), this.idleMs)
    }
  }

  /** 在 Worker 里的请求至多 MEDIA_CONCURRENT 个，其余在主页面排队，排队至多 MEDIA_QUEUE 个（Q82）。 */
  #inflight = 0
  readonly #waiting: Array<() => void> = []

  #acquire(signal?: AbortSignal): Promise<void> {
    if (this.#inflight < MEDIA_CONCURRENT) {
      this.#inflight++
      return Promise.resolve()
    }
    if (this.#waiting.length >= MEDIA_QUEUE) return Promise.reject(new Error(`媒体解码请求过多（同时 ${MEDIA_CONCURRENT} 个、排队 ${MEDIA_QUEUE} 个），请稍后再试`))
    return new Promise<void>((resolve, reject) => {
      const turn = () => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      const abort = () => {
        const i = this.#waiting.indexOf(turn)
        if (i >= 0) this.#waiting.splice(i, 1)
        reject(aborted())
      }
      if (signal?.aborted) return reject(aborted())
      signal?.addEventListener('abort', abort, { once: true })
      this.#waiting.push(turn)
    })
  }

  /** 交还名额：有排队的就直接转给下一个，名额数不变。 */
  #release(): void {
    const next = this.#waiting.shift()
    if (next) next()
    else this.#inflight--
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
    const stop = new AbortController()
    this.#stop = stop
    const ended = runIsolatedProtocol<undefined>({
      source: workerSource, payload: { bytes: wasm }, transfer: [wasm.buffer as ArrayBuffer], budget: SESSION_BUDGET,
      // Worker 装好 WASM 即发 ready；到期未就绪按不可用结束，下次取用重新启动（P1-09）
      firstMessageMs: WORKER_READY_MS, signal: stop.signal,
      receive(value, ch) {
        const packet = value as { kind?: string; id?: number; pcm?: unknown; message?: unknown }
        if (packet?.kind === 'ready') {
          channel = ch
          markReady()
          return
        }
        if (packet?.kind === 'broken') throw new Error(`解码模块无法启动：${String(packet.message).slice(0, 256)}`)
        const waiter = typeof packet?.id === 'number' ? pending.get(packet.id) : undefined
        if (!waiter) {
          // 已取消的请求：Worker 处理完才看到取消消息时仍会回传，丢弃即可（Q82）
          if (typeof packet?.id === 'number' && packet.id > 0 && packet.id <= sequence) return
          throw new Error('解码会话收到无法对应的回复')
        }
        pending.delete(packet.id!)
        if (packet.kind === 'pcm') waiter.resolve(packet.pcm)
        else if (packet.kind === 'reply') waiter.resolve((packet as { value?: unknown }).value)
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
      if (this.#stop === stop) this.#stop = undefined
    })
    const started = ready.then((): Session => ({
      request<T>(message: Record<string, unknown>, transfer: Transferable[], signal?: AbortSignal): Promise<T> {
        if (!channel) return Promise.reject(failure ?? new Error('解码会话已结束'))
        const id = ++sequence
        return new Promise<T>((resolve, reject) => {
          const cancel = () => {
            if (!pending.delete(id)) return
            channel?.send({ kind: 'cancel', id })
            reject(aborted())
          }
          pending.set(id, {
            resolve: (value) => { signal?.removeEventListener('abort', cancel); resolve(value as T) },
            reject: (error) => { signal?.removeEventListener('abort', cancel); reject(error) },
          })
          signal?.addEventListener('abort', cancel, { once: true })
          channel!.send({ ...message, id }, transfer)
        })
      },
      close: () => channel?.finish(undefined),
    }))
    return started
  }
}
