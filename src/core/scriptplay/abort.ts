// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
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

/** 计时等待到点的次数（附录 D Q78）：VM 据此判断两步之间是否有过真实等待，不新增对外接口。 */
let timedWaits = 0
export const timedWaitCount = (): number => timedWaits

export function waitForDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('剧本已停止', 'AbortError'))
    const abort = () => {
      clearTimeout(timer)
      reject(new DOMException('剧本已停止', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      timedWaits++
      resolve()
    }, milliseconds)
    signal.addEventListener('abort', abort, { once: true })
  })
}
