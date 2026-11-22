// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import type { FrameTier } from '../../shared/perf-tier'

// 只用首帧之后一批前台动画帧。中位数达到 40 毫秒（25 帧/秒）才简化镜头震动。
const INTERVAL_COUNT = 15
const LOW_INTERVAL_MS = 40

export function sampleFrameIntervals(doc: Document | undefined, publish: (tier: Exclude<FrameTier, 'unknown'>) => void): () => void {
  const view = doc?.defaultView
  if (!doc || typeof doc.visibilityState !== 'string' || !view?.requestAnimationFrame || !view.cancelAnimationFrame) return () => {}

  let pending: number | undefined
  let previous: number | undefined
  const intervals: number[] = []
  const reset = () => {
    if (pending !== undefined) view.cancelAnimationFrame(pending)
    pending = undefined
    previous = undefined
    intervals.length = 0
  }
  const stop = () => {
    reset()
    doc.removeEventListener('visibilitychange', onVisibility)
  }
  const tick = (time: number) => {
    pending = undefined
    if (doc.visibilityState !== 'visible') {
      reset()
      return
    }
    if (previous !== undefined && Number.isFinite(time) && time > previous) {
      intervals.push(time - previous)
      if (intervals.length === INTERVAL_COUNT) {
        const median = intervals.sort((a, b) => a - b)[Math.floor(INTERVAL_COUNT / 2)]!
        stop()
        publish(median >= LOW_INTERVAL_MS ? 'low' : 'standard')
        return
      }
    } else {
      intervals.length = 0
    }
    previous = Number.isFinite(time) ? time : undefined
    pending = view.requestAnimationFrame(tick)
  }
  const onVisibility = () => {
    reset()
    if (doc.visibilityState === 'visible') pending = view.requestAnimationFrame(tick)
  }
  doc.addEventListener('visibilitychange', onVisibility)
  onVisibility()
  return stop
}
