// 逐帧补间：有 requestAnimationFrame 用它，否则按约 60 帧/秒的定时器（单元测试与后台页）。
// 被中止时直接跳到终值并兑现——后来的指令取代正在进行的过渡，画面停在该过渡的终态（Q61 E2）。

type Frame = (callback: (now: number) => void) => () => void

// 单元测试的 tsconfig 不含 DOM 类型，按需声明这两个全局
const g = globalThis as { requestAnimationFrame?: (cb: (now: number) => void) => number; cancelAnimationFrame?: (id: number) => void }

const frame: Frame = (callback) => {
  if (typeof g.requestAnimationFrame === 'function') {
    const id = g.requestAnimationFrame(callback)
    return () => g.cancelAnimationFrame?.(id)
  }
  const id = setTimeout(() => callback(Date.now()), 16)
  return () => clearTimeout(id)
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/** 在 ms 内把进度从 0 推到 1，每帧调用 step(进度)；ms 为 0 或已中止即直接 step(1)。 */
export function animate(ms: number, signal: AbortSignal | undefined, step: (progress: number) => void): Promise<void> {
  if (!(ms > 0) || signal?.aborted) {
    step(1)
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const start = now()
    let cancel = () => {}
    const finish = () => {
      cancel()
      signal?.removeEventListener('abort', finish)
      step(1)
      resolve()
    }
    const tick = () => {
      const p = Math.min(1, (now() - start) / ms)
      if (p >= 1) return finish()
      step(p)
      cancel = frame(tick)
    }
    signal?.addEventListener('abort', finish, { once: true })
    cancel = frame(tick)
  })
}

/** 数值补间：from → to。 */
export function tween(set: (value: number) => void, from: number, to: number, ms: number, signal?: AbortSignal): Promise<void> {
  return animate(ms, signal, (p) => set(from + (to - from) * p))
}

/** 只等待一段时间（中止即兑现）。 */
export function hold(ms: number, signal?: AbortSignal): Promise<void> {
  return animate(ms, signal, () => {})
}
