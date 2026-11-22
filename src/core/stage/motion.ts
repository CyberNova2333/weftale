// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 逐帧补间：有 requestAnimationFrame 用它，否则按约 60 帧/秒的定时器（单元测试与后台页）。
// 被中止时直接跳到终值并兑现——后来的指令取代正在进行的过渡，画面停在该过渡的终态（Q61 E2）。

import type { ReducedMotion } from '../../shared/reduced-motion'
import type { CameraState } from './types'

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

/**
 * 在 ms 内把进度从 0 推到 1，每帧调用 step(进度)；ms 为 0 或已中止即直接 step(1)。
 * step 抛错（渲染器的 update 可来自插件）即停帧并拒绝，等待方按执行者报错处理，不会永远挂着。
 */
export function animate(ms: number, signal: AbortSignal | undefined, step: (progress: number) => void): Promise<void> {
  if (!(ms > 0) || signal?.aborted) {
    try {
      step(1)
    } catch (error) {
      return Promise.reject(error)
    }
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const start = now()
    let cancel = () => {}
    let settled = false
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      cancel()
      signal?.removeEventListener('abort', finish)
      fn()
    }
    const run = (p: number): boolean => {
      try {
        step(p)
        return true
      } catch (error) {
        settle(() => reject(error))
        return false
      }
    }
    const finish = () => {
      if (settled) return
      cancel()
      if (run(1)) settle(resolve)
    }
    const tick = () => {
      if (settled) return
      const p = Math.min(1, (now() - start) / ms)
      if (p >= 1) return finish()
      if (run(p)) cancel = frame(tick)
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

/** 两种内置合成器使用相同的镜头轨迹，抖动偏移与基础镜头的位置分别计算。 */
export async function animateCamera(
  from: CameraState, to: CameraState, ms: number, signal: AbortSignal, motion: ReducedMotion,
  draw: (camera: CameraState, offset: { x: number; y: number }) => void,
): Promise<void> {
  const center = { x: 0, y: 0 }
  if (to.shake === 0 && from.zoom === to.zoom && from.x === to.x && from.y === to.y) {
    draw(from, center)
    await hold(ms, signal)
    return
  }
  // 效果插件可能移动过画面；即使抖幅降至零，返回基础镜头的平移与缩放仍照常补间。
  await animate(ms, signal, p => {
    const camera = {
      zoom: from.zoom + (to.zoom - from.zoom) * p,
      x: from.x + (to.x - from.x) * p,
      y: from.y + (to.y - from.y) * p,
    }
    const amplitude = (to.shake ?? 0) * (1 - p)
    const shake = p < 1 && amplitude !== 0 && !motion.current()
    const offset = shake
      ? { x: (Math.random() * 2 - 1) * amplitude, y: (Math.random() * 2 - 1) * amplitude }
      : center
    draw(camera, offset)
  })
}
