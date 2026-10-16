export function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('剧本已停止', 'AbortError')
}

export function interruptible<Value>(signal: AbortSignal, operation: () => Value | Promise<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('剧本已停止', 'AbortError'))
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      Promise.resolve(operation()).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    } catch (error) {
      signal.removeEventListener('abort', abort)
      reject(error)
    }
  })
}

export function waitForDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('剧本已停止', 'AbortError'))
    const abort = () => {
      clearTimeout(timer)
      reject(new DOMException('剧本已停止', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, milliseconds)
    signal.addEventListener('abort', abort, { once: true })
  })
}
