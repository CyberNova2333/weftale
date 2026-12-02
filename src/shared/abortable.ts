// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 取消等待不改变底层操作的协议；迟到完成只被接收，不再交付给调用者。
export function abortable<T>(start: () => PromiseLike<T> | T, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(new DOMException('操作已取消', 'AbortError'))
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new DOMException('操作已取消', 'AbortError'))
    signal?.addEventListener('abort', abort, { once: true })
    let pending: PromiseLike<T> | T
    try { pending = start() } catch (error) {
      signal?.removeEventListener('abort', abort)
      reject(error)
      return
    }
    Promise.resolve(pending).then(
      value => { signal?.removeEventListener('abort', abort); resolve(value) },
      error => { signal?.removeEventListener('abort', abort); reject(error) },
    )
  })
}
