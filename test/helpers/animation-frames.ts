import { vi } from 'vitest'

// 手动推进已排队的动画帧，保留回调的取消与下一帧登记语义。
export function frameSource() {
  let id = 0
  const callbacks = new Map<number, FrameRequestCallback>()
  const request = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { callbacks.set(++id, cb); return id })
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(key => { callbacks.delete(key) })
  return {
    callbacks,
    at(time: number) {
      for (const [key, cb] of [...callbacks]) {
        if (callbacks.delete(key)) cb(time)
      }
    },
    restore() { request.mockRestore(); cancel.mockRestore() },
  }
}
