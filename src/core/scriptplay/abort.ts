// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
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

/** 计时等待（附录 D Q78）：仅当 milliseconds > 0 的真实延时到点时触发 onRealWait 通知 VM 清零连续步数预算；ms === 0 作为标签锚点不调度 4ms 钳制定时器，由 VM_YIELD_INTERVAL 负责让出宏任务。 */
export function waitForDelay(milliseconds: number, signal: AbortSignal, onRealWait?: () => void): Promise<void> {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) {
    return Promise.reject(new Error('等待时长须为非负有限数'))
  }
  if (signal.aborted) return Promise.reject(new DOMException('剧本已停止', 'AbortError'))
  if (milliseconds === 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(new DOMException('剧本已停止', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      onRealWait?.()
      resolve()
    }, milliseconds)
    signal.addEventListener('abort', abort, { once: true })
  })
}
