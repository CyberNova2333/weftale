// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 隔离运行环境（设计文稿 §10.4 ①、附录 D Q48）：不允许同源访问的沙箱 iframe 启动专用 Worker，主页面只经消息通道收发数据，
// 按墙钟、输入、输出三项预算强制中止并销毁隔离环境。翻译器（Kernel 代理条目）与归档解压（Translate，Q52）共用。
export interface IsolationBudget {
  milliseconds: number
  inputBytes: number
  outputBytes: number
}

export const TRANSLATE_BUDGET: Readonly<IsolationBudget> = Object.freeze({
  milliseconds: 30 * 60 * 1000,
  inputBytes: 1024 * 1024 * 1024,
  outputBytes: 1024 * 1024 * 1024,
})

export type BudgetMetric = keyof IsolationBudget

/** 隔离启动页应答的期限（漏洞审计报告 P1-09，2026-10-17 开发者裁定）：与信任页的应答期限相同。 */
export const FRAME_READY_MS = 10_000
/** 常驻会话里 Worker 装好 acgcore WASM 后报就绪的期限（同上裁定）：给慢设备的 WASM 编译留余量。 */
export const WORKER_READY_MS = 30_000

/**
 * reason：budget 超预算（exceeded 给出超限的一项与实际／将达到的用量）；unavailable 宿主不支持；
 * worker 翻译器执行失败或违反协议；invalid 翻译器导出的 formats 与清单声明不一致（附录 D Q52）。
 */
export class IsolationError extends Error {
  constructor(
    readonly reason: 'budget' | 'unavailable' | 'worker' | 'invalid',
    message: string,
    readonly exceeded?: { metric: BudgetMetric; used: number },
  ) {
    super(message)
    this.name = 'IsolationError'
  }
}

export function runIsolatedBytes(options: {
  source: string
  bytes: Uint8Array
  budget?: IsolationBudget
  signal?: AbortSignal
}): Promise<Uint8Array<ArrayBuffer>> {
  if (options.signal?.aborted) return Promise.reject(new DOMException('翻译已取消', 'AbortError'))
  if (options.bytes.byteLength > (options.budget ?? TRANSLATE_BUDGET).inputBytes) return Promise.reject(new IsolationError('budget', '翻译输入超过预算', { metric: 'inputBytes', used: options.bytes.byteLength }))
  const input = options.bytes.slice()
  return runIsolatedProtocol({
    ...options, payload: input, transfer: [input.buffer],
    receive(value, channel) {
      if (!(value instanceof Uint8Array) || !(value.buffer instanceof ArrayBuffer)) {
        throw new IsolationError('worker', '隔离翻译执行失败或返回了非字节结果')
      }
      if (value.byteLength > channel.budget.outputBytes) throw new IsolationError('budget', '翻译输出超过预算', { metric: 'outputBytes', used: value.byteLength })
      channel.finish(value.slice())
    },
    check(budget) {
      if (input.byteLength > budget.inputBytes) throw new IsolationError('budget', '翻译输入超过预算', { metric: 'inputBytes', used: input.byteLength })
    },
  })
}

export function runIsolatedProtocol<Result>(options: {
  source: string
  payload: unknown
  transfer?: Transferable[]
  budget?: IsolationBudget
  signal?: AbortSignal
  /** 启动页应答的期限，缺省 FRAME_READY_MS；超时即撤掉隔离环境，按 unavailable 拒绝。 */
  readyMs?: number
  /** 启动后收到第一条数据消息的期限；缺省不设（翻译器只受作业墙钟约束），常驻会话以此限定 Worker 就绪。 */
  firstMessageMs?: number
  check?(budget: Readonly<IsolationBudget>): void
  receive(value: unknown, channel: {
    budget: Readonly<IsolationBudget>
    ensureActive(): void
    send(value: unknown, transfer?: Transferable[]): void
    finish(value: Result): void
    /** 以错误结束并销毁隔离环境（例如会话外侧的读取超出预算）。 */
    fail(error: unknown): void
  }): void | Promise<void>
}): Promise<Result> {
  const budget = { ...(options.budget ?? TRANSLATE_BUDGET) }
  for (const limit of [budget.milliseconds, budget.inputBytes, budget.outputBytes]) {
    if (!Number.isSafeInteger(limit) || limit <= 0) return Promise.reject(new IsolationError('budget', '翻译预算须为正安全整数'))
  }
  if (options.signal?.aborted) return Promise.reject(new DOMException('翻译已取消', 'AbortError'))
  try { options.check?.(budget) } catch (error) { return Promise.reject(error) }
  if (typeof document === 'undefined' || !document.body || typeof MessageChannel === 'undefined') {
    return Promise.reject(new IsolationError('unavailable', '当前宿主不支持隔离翻译'))
  }
  const source = options.source
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.title = '隔离翻译运行器'
    frame.dataset.advIsolation = ''
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.setAttribute('referrerpolicy', 'no-referrer')
    const channel = new MessageChannel()
    const startedAt = performance.now()
    const deadline = startedAt + budget.milliseconds
    const overTime = () => new IsolationError('budget', '翻译时间超过预算', { metric: 'milliseconds', used: Math.round(performance.now() - startedAt) })
    let settled = false
    let started = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // 启动期限（P1-09）：启动页应答、以及可选的第一条数据消息；到期仍未就绪即撤掉隔离环境
    let startup: ReturnType<typeof setTimeout> | undefined
    let complete: (() => void) | undefined

    const finish = (error?: unknown, result?: Result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(startup)
      window.removeEventListener('message', ready)
      options.signal?.removeEventListener('abort', abort)
      let disposed = false
      complete = () => {
        if (disposed) return
        disposed = true
        clearTimeout(timer)
        channel.port1.close()
        channel.port2.close()
        frame.remove()
        if (error) reject(error)
        else resolve(result!)
      }
      if (!started) return complete()
      channel.port1.postMessage({ type: 'close' })
      timer = setTimeout(complete, 1000)
    }
    const timeout = () => {
      const remaining = deadline - performance.now()
      if (remaining <= 0) finish(overTime())
      else timer = setTimeout(timeout, Math.min(remaining, 2_147_483_647))
    }
    const abort = () => finish(new DOMException('翻译已取消', 'AbortError'))
    const ready = (event: MessageEvent) => {
      if (settled || started || event.source !== frame.contentWindow || event.origin !== 'null'
        || event.data?.type !== 'adv-isolation-ready') return
      started = true
      clearTimeout(startup)
      if (options.firstMessageMs !== undefined) {
        startup = setTimeout(() => finish(new IsolationError('unavailable', '隔离环境内的模块启动超时')), options.firstMessageMs)
      }
      try {
        frame.contentWindow!.postMessage({ type: 'adv-isolation-start', source, payload: options.payload }, '*', [channel.port2, ...options.transfer ?? []])
      } catch {
        finish(new IsolationError('unavailable', '无法启动隔离翻译'))
      }
    }
    channel.port1.onmessage = event => {
      if (settled) {
        if (event.data?.type === 'closed') complete?.()
        return
      }
      if (performance.now() >= deadline) return finish(overTime())
      clearTimeout(startup)
      const packet = event.data
      if (packet?.type === 'failed' && typeof packet.message === 'string') {
        return finish(new IsolationError('worker', `隔离翻译执行失败：${packet.message.slice(0, 256)}`))
      }
      if (packet?.type !== 'data') return finish(new IsolationError('worker', '隔离翻译消息无法识别'))
      try {
        const handling = options.receive(packet.value, {
          budget,
          ensureActive() {
            if (settled) throw new DOMException('隔离翻译已结束', 'AbortError')
            if (performance.now() >= deadline) throw overTime()
          },
          send(value, transfer = []) {
            if (!settled) channel.port1.postMessage({ type: 'data', value }, transfer)
          },
          finish: value => performance.now() >= deadline
            ? finish(overTime()) : finish(undefined, value),
          fail: error => finish(error),
        })
        if (handling) void handling.catch(error => finish(error))
      } catch (error) {
        finish(error)
      }
    }
    channel.port1.onmessageerror = () => finish(new IsolationError('worker', '隔离翻译消息无法读取'))
    frame.onerror = () => finish(new IsolationError('unavailable', '隔离启动页无法加载'))
    window.addEventListener('message', ready)
    options.signal?.addEventListener('abort', abort, { once: true })
    // 相对部署基址定位（附录 D Q83）：网页发布可部署到子路径；开发、测试与 Tauri 的基址是根路径
    frame.src = new URL('codec-sandbox.html', new URL(import.meta.env.BASE_URL, document.baseURI)).href
    document.body.append(frame)
    startup = setTimeout(() => finish(new IsolationError('unavailable', '隔离启动页没有应答')), options.readyMs ?? FRAME_READY_MS)
    timeout()
  })
}
