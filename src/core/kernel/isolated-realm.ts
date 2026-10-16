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

export class IsolationError extends Error {
  constructor(readonly reason: 'budget' | 'unavailable' | 'worker', message: string) {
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
  const budget = { ...(options.budget ?? TRANSLATE_BUDGET) }
  for (const limit of [budget.milliseconds, budget.inputBytes, budget.outputBytes]) {
    if (!Number.isSafeInteger(limit) || limit <= 0) return Promise.reject(new IsolationError('budget', '翻译预算须为正安全整数'))
  }
  if (options.signal?.aborted) return Promise.reject(new DOMException('翻译已取消', 'AbortError'))
  if (options.bytes.byteLength > budget.inputBytes) return Promise.reject(new IsolationError('budget', '翻译输入超过预算'))
  if (typeof document === 'undefined' || !document.body || typeof MessageChannel === 'undefined') {
    return Promise.reject(new IsolationError('unavailable', '当前宿主不支持隔离翻译'))
  }
  const input = options.bytes.slice()
  const source = options.source
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.title = '隔离翻译运行器'
    frame.dataset.mrIsolation = ''
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.setAttribute('referrerpolicy', 'no-referrer')
    const channel = new MessageChannel()
    const deadline = performance.now() + budget.milliseconds
    let settled = false
    let started = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let complete: (() => void) | undefined

    const finish = (error?: unknown, result?: Uint8Array<ArrayBuffer>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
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
      if (remaining <= 0) finish(new IsolationError('budget', '翻译时间超过预算'))
      else timer = setTimeout(timeout, Math.min(remaining, 2_147_483_647))
    }
    const abort = () => finish(new DOMException('翻译已取消', 'AbortError'))
    const ready = (event: MessageEvent) => {
      if (settled || started || event.source !== frame.contentWindow || event.origin !== 'null'
        || event.data?.type !== 'mr-isolation-ready') return
      started = true
      try {
        frame.contentWindow!.postMessage({ type: 'mr-isolation-start', source, bytes: input }, '*', [channel.port2, input.buffer])
      } catch {
        finish(new IsolationError('unavailable', '无法启动隔离翻译'))
      }
    }
    channel.port1.onmessage = event => {
      if (settled) {
        if (event.data?.type === 'closed') complete?.()
        return
      }
      if (performance.now() >= deadline) return finish(new IsolationError('budget', '翻译时间超过预算'))
      const packet = event.data
      if (packet?.type === 'failed' && typeof packet.message === 'string') {
        return finish(new IsolationError('worker', `隔离翻译执行失败：${packet.message.slice(0, 256)}`))
      }
      if (packet?.type !== 'result' || !(packet.bytes instanceof Uint8Array) || !(packet.bytes.buffer instanceof ArrayBuffer)) {
        return finish(new IsolationError('worker', '隔离翻译执行失败或返回了非字节结果'))
      }
      if (packet.bytes.byteLength > budget.outputBytes) return finish(new IsolationError('budget', '翻译输出超过预算'))
      finish(undefined, packet.bytes)
    }
    channel.port1.onmessageerror = () => finish(new IsolationError('worker', '隔离翻译消息无法读取'))
    frame.onerror = () => finish(new IsolationError('unavailable', '隔离启动页无法加载'))
    window.addEventListener('message', ready)
    options.signal?.addEventListener('abort', abort, { once: true })
    frame.src = new URL('/codec-sandbox.html', document.baseURI).href
    document.body.append(frame)
    timeout()
  })
}
