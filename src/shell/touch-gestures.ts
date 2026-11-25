// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

// 剧情多指手势识别器（设计文稿 §18 Platform、§28 Phase 4，doc-v1.128.0）：
// 以客户端 CSS 像素衡量移动，不受剧情舞台自身缩放影响；touchstart／touchmove／touchcancel 均保持 passive，
// 不拦截浏览器原生滚动与捏合缩放，仅在多指抬指时阻止兼容单击以免误推进或误选分支。
// 仅向外壳回调符号手势名，不向输入路由或第三方方案暴露触点坐标。
import type { MultiTouchGesture } from '../shared/input-route'

const TAP_SLOP = 8
const LONG_PRESS_MS = 400
const SWIPE_MIN_DISTANCE = 48
const SWIPE_MAX_MS = 800
const SWIPE_MAX_SPAN_DELTA = 24
const SWIPE_MAX_SPAN_RATIO = 0.35
const SWIPE_DIRECTION_RATIO = 0.55
const VIEWPORT_SCALE_EPSILON = 0.01

interface Contact {
  start: Touch
  last: Touch
}

interface ScrollSnapshot {
  readonly element: Element
  readonly top: number
  readonly left: number
}

const distance = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
const currentViewportScale = () => (typeof window !== 'undefined' ? window.visualViewport?.scale ?? 1 : 1)

function captureScrollSnapshots(target: EventTarget | null): ScrollSnapshot[] {
  const out: ScrollSnapshot[] = []
  let node: Node | null = target instanceof Node ? target : null
  while (node) {
    if (node instanceof Element) {
      out.push({ element: node, top: node.scrollTop, left: node.scrollLeft })
    }
    node = node.parentNode
  }
  return out
}

function classifyTwoFingerSwipe(
  a: Contact,
  b: Contact,
  maxSpanDelta: number,
  initialSpan: number,
): 'two-finger-swipe-up' | 'two-finger-swipe-down' | 'two-finger-swipe-right' | undefined {
  const dx1 = a.last.clientX - a.start.clientX
  const dy1 = a.last.clientY - a.start.clientY
  const dx2 = b.last.clientX - b.start.clientX
  const dy2 = b.last.clientY - b.start.clientY
  const finalSpanDelta = Math.abs(distance(a.last, b.last) - initialSpan)
  const peakSpanDelta = Math.max(maxSpanDelta, finalSpanDelta)
  if (peakSpanDelta > SWIPE_MAX_SPAN_DELTA) return undefined

  if (dy1 <= -SWIPE_MIN_DISTANCE && dy2 <= -SWIPE_MIN_DISTANCE) {
    const absY1 = -dy1
    const absY2 = -dy2
    const avgPrimary = (absY1 + absY2) / 2
    if (
      Math.abs(dx1) <= absY1 * SWIPE_DIRECTION_RATIO &&
      Math.abs(dx2) <= absY2 * SWIPE_DIRECTION_RATIO &&
      peakSpanDelta <= avgPrimary * SWIPE_MAX_SPAN_RATIO
    ) {
      return 'two-finger-swipe-up'
    }
  }

  if (dy1 >= SWIPE_MIN_DISTANCE && dy2 >= SWIPE_MIN_DISTANCE) {
    const avgPrimary = (dy1 + dy2) / 2
    if (
      Math.abs(dx1) <= dy1 * SWIPE_DIRECTION_RATIO &&
      Math.abs(dx2) <= dy2 * SWIPE_DIRECTION_RATIO &&
      peakSpanDelta <= avgPrimary * SWIPE_MAX_SPAN_RATIO
    ) {
      return 'two-finger-swipe-down'
    }
  }

  if (dx1 >= SWIPE_MIN_DISTANCE && dx2 >= SWIPE_MIN_DISTANCE) {
    const avgPrimary = (dx1 + dx2) / 2
    if (
      Math.abs(dy1) <= dx1 * SWIPE_DIRECTION_RATIO &&
      Math.abs(dy2) <= dx2 * SWIPE_DIRECTION_RATIO &&
      peakSpanDelta <= avgPrimary * SWIPE_MAX_SPAN_RATIO
    ) {
      return 'two-finger-swipe-right'
    }
  }

  return undefined
}

export function bindStoryTouchGestures(
  root: HTMLElement,
  layerAt: (target: Node) => Element | undefined,
  onGesture: (gesture: MultiTouchGesture) => void,
) {
  const listeners = new AbortController()
  const contacts = new Map<number, Contact>()
  let layer: Element | undefined
  let started = 0
  let startScale = 1
  let scrollSnapshots: ScrollSnapshot[] = []
  let initialSpan: number | undefined
  let maxSpanDelta = 0
  let initialTripleSpans: [number, number, number] | undefined
  let maxConcurrent = 0
  let liftedAny = false
  let multiple = false
  let tapValid = false
  let swipeValid = false
  let longPressFired = false
  let longPressTimer: ReturnType<typeof setTimeout> | undefined

  const viewportUnchanged = () => Math.abs(currentViewportScale() - startScale) < VIEWPORT_SCALE_EPSILON
  const scrollUnchanged = () => scrollSnapshots.every(
    ({ element, top, left }) => Math.abs(element.scrollTop - top) <= 1 && Math.abs(element.scrollLeft - left) <= 1,
  )

  const clearTimer = () => {
    if (longPressTimer !== undefined) {
      clearTimeout(longPressTimer)
      longPressTimer = undefined
    }
  }

  const cancel = () => {
    tapValid = false
    swipeValid = false
    clearTimer()
  }

  function armLongPress(nowStamp: number) {
    // 真实 Chromium／Android WebView 在仅有 passive touchstart 监听时会把 touchstart.cancelable 置为 false，
    // 因此长按定时器不以 touchstart.cancelable 为前提，而是由位移、间距、视口缩放、touchcancel 与抬指事件严格护栏。
    if (
      longPressTimer !== undefined ||
      longPressFired ||
      !tapValid ||
      liftedAny ||
      contacts.size !== 2 ||
      maxConcurrent !== 2
    ) {
      return
    }
    const elapsed = Math.max(0, nowStamp - started)
    const remaining = Math.max(0, LONG_PRESS_MS - elapsed)
    longPressTimer = setTimeout(() => {
      longPressTimer = undefined
      if (
        !layer ||
        !tapValid ||
        liftedAny ||
        longPressFired ||
        contacts.size !== 2 ||
        maxConcurrent !== 2 ||
        document.hidden ||
        !viewportUnchanged()
      ) {
        return
      }
      longPressFired = true
      onGesture('two-finger-long-press')
    }, remaining)
  }

  function handle(event: TouchEvent) {
    const down = event.type === 'touchstart'
    const up = event.type === 'touchend'

    // 所有触点都是本次新落下的。上一轮即使因失焦没有收到抬指，也不会串入这一轮。
    if (down && event.touches.length === event.changedTouches.length) {
      clearTimer()
      contacts.clear()
      multiple = false
      liftedAny = false
      maxConcurrent = 0
      initialSpan = undefined
      maxSpanDelta = 0
      initialTripleSpans = undefined
      longPressFired = false
      startScale = currentViewportScale()
      scrollSnapshots = captureScrollSnapshots(event.target)
      layer = event.target instanceof Node && root.contains(event.target) ? layerAt(event.target) : undefined
      const ok = !!layer && !document.hidden
      tapValid = ok
      swipeValid = ok
      started = event.timeStamp
    }
    if (!layer) return

    // 已有手指抬起后再落指，整轮手势作废（避免交替单点或多段拼凑误触发）
    if (down && liftedAny) cancel()
    if (up) {
      liftedAny = true
      clearTimer()
    }
    if (event.touches.length >= 2) multiple = true
    if (event.touches.length > maxConcurrent) maxConcurrent = event.touches.length

    if (event.type === 'touchcancel' || event.defaultPrevented || event.timeStamp < started) cancel()

    for (const touch of Array.from(event.changedTouches)) {
      if (!(touch.target instanceof Node) || layerAt(touch.target) !== layer) cancel()
      if (down) {
        if (contacts.has(touch.identifier)) cancel()
        contacts.set(touch.identifier, { start: touch, last: touch })
      }
      const point = contacts.get(touch.identifier)
      if (!point) { cancel(); continue }
      point.last = touch
      if (distance(point.start, touch) > TAP_SLOP) {
        tapValid = false
        clearTimer()
      }
    }
    for (const touch of Array.from(event.touches)) {
      const point = contacts.get(touch.identifier)
      if (!point) continue
      point.last = touch
      if (distance(point.start, touch) > TAP_SLOP) {
        tapValid = false
        clearTimer()
      }
    }

    if (contacts.size > 3 || maxConcurrent > 3) {
      cancel()
    } else if (contacts.size === 3) {
      swipeValid = false
      clearTimer()
      const [a, b, c] = [...contacts.values()]
      const spans: [number, number, number] = [
        distance(a!.last, b!.last),
        distance(a!.last, c!.last),
        distance(b!.last, c!.last),
      ]
      initialTripleSpans ??= spans
      for (let i = 0; i < 3; i++) {
        if (Math.abs(spans[i]! - initialTripleSpans[i]!) > TAP_SLOP) {
          tapValid = false
          break
        }
      }
    } else if (contacts.size === 2) {
      const [a, b] = [...contacts.values()]
      const span = distance(a!.last, b!.last)
      initialSpan ??= span
      const delta = Math.abs(span - initialSpan)
      if (delta > maxSpanDelta) maxSpanDelta = delta
      if (delta > TAP_SLOP) {
        tapValid = false
        clearTimer()
      }
      if (delta > SWIPE_MAX_SPAN_DELTA) {
        swipeValid = false
      }
      if (down && event.touches.length === 2) {
        armLongPress(event.timeStamp)
      }
    }

    // 保留 touchstart/move 的浏览器默认行为，包括滚动与捏合。在多指抬指时阻止兼容 click。
    if (up && multiple && event.cancelable && event.target instanceof Node && root.contains(event.target)) {
      event.preventDefault()
    }
    if (event.touches.length) return

    clearTimer()
    const duration = event.timeStamp - started
    let gesture: MultiTouchGesture | undefined

    if (up && multiple && !longPressFired && duration >= 0 && viewportUnchanged()) {
      if (event.cancelable && tapValid && contacts.size === 2 && maxConcurrent === 2) {
        gesture = duration < LONG_PRESS_MS ? 'two-finger-tap' : 'two-finger-long-press'
      } else if (event.cancelable && tapValid && contacts.size === 3 && maxConcurrent === 3 && duration < LONG_PRESS_MS) {
        gesture = 'three-finger-tap'
      } else if (
        swipeValid &&
        contacts.size === 2 &&
        maxConcurrent === 2 &&
        duration <= SWIPE_MAX_MS &&
        initialSpan !== undefined &&
        scrollUnchanged()
      ) {
        // 真实 Chromium／Android WebView 在被动 touchmove 位移超滚动容差后会把 touchend.cancelable 置为 false，
        // 故双指滑动改为以「无视口缩放变化＋无祖先容器滚动＋两指平行位移与间距容差」作为浏览器接管护栏。
        const [a, b] = [...contacts.values()]
        gesture = classifyTwoFingerSwipe(a!, b!, maxSpanDelta, initialSpan)
      }
    }

    layer = undefined
    contacts.clear()
    scrollSnapshots = []
    if (gesture) onGesture(gesture)
  }

  const capture = { capture: true, signal: listeners.signal }
  const lifecycle = { signal: listeners.signal }
  for (const type of ['touchstart', 'touchmove', 'touchcancel'] as const) {
    document.addEventListener(type, handle, { ...capture, passive: true })
  }
  document.addEventListener('touchend', handle, { ...capture, passive: false })
  // window 的 blur 在捕获阶段会收到子元素失焦事件，这里只监听窗口自身失焦。
  window.addEventListener('blur', cancel, lifecycle)
  window.addEventListener('pagehide', cancel, lifecycle)
  document.addEventListener('visibilitychange', cancel, lifecycle)
  return {
    cancel,
    dispose: () => {
      clearTimer()
      listeners.abort()
      contacts.clear()
      scrollSnapshots = []
      layer = undefined
    },
  }
}
