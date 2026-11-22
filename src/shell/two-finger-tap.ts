// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

// 以客户端 CSS 像素衡量移动，不受剧情舞台自身缩放影响。
const TAP_SLOP = 8
const LONG_PRESS_MS = 400

export function bindTwoFingerTap(root: HTMLElement, layerAt: (target: Node) => Element | undefined, back: () => void) {
  const listeners = new AbortController()
  const contacts = new Map<number, { start: Touch; last: Touch }>()
  let layer: Element | undefined
  let started = 0
  let initialSpan: number | undefined
  let valid = false
  let multiple = false
  const distance = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
  const cancel = () => { valid = false }

  function handle(event: TouchEvent) {
    const down = event.type === 'touchstart'
    const up = event.type === 'touchend'
    // 所有触点都是本次新落下的。上一轮即使因失焦没有收到抬指，也不会串入这一轮。
    if (down && event.touches.length === event.changedTouches.length) {
      contacts.clear()
      multiple = false
      initialSpan = undefined
      layer = event.target instanceof Node && root.contains(event.target) ? layerAt(event.target) : undefined
      valid = !!layer && !document.hidden
      started = event.timeStamp
    }
    if (!layer) return
    if (down && multiple) cancel()
    if (event.touches.length >= 2) multiple = true
    if (event.type === 'touchcancel' || event.defaultPrevented || event.timeStamp < started || event.timeStamp - started >= LONG_PRESS_MS) cancel()
    for (const touch of Array.from(event.changedTouches)) {
      if (!(touch.target instanceof Node) || layerAt(touch.target) !== layer) cancel()
      if (down) contacts.set(touch.identifier, { start: touch, last: touch })
      const point = contacts.get(touch.identifier)
      if (!point) { cancel(); continue }
      point.last = touch
      if (distance(point.start, touch) > TAP_SLOP) cancel()
    }
    for (const touch of Array.from(event.touches)) {
      const point = contacts.get(touch.identifier)
      if (!point) continue
      point.last = touch
      if (distance(point.start, touch) > TAP_SLOP) cancel()
    }
    if (contacts.size > 2) cancel()
    if (contacts.size === 2) {
      const [a, b] = contacts.values()
      const span = distance(a!.last, b!.last)
      initialSpan ??= span
      if (Math.abs(span - initialSpan) > TAP_SLOP) cancel()
    }
    // 保留 touchstart/move 的浏览器默认行为，包括滚动与捏合。在抬指时阻止兼容 click。
    if (up && multiple && event.cancelable && event.target instanceof Node && root.contains(event.target)) event.preventDefault()
    if (event.touches.length) return
    const accepted = up && valid && multiple && contacts.size === 2 && event.cancelable
    layer = undefined
    contacts.clear()
    if (accepted) back()
  }

  const capture = { capture: true, signal: listeners.signal }
  const lifecycle = { signal: listeners.signal }
  for (const type of ['touchstart', 'touchmove', 'touchcancel'] as const) document.addEventListener(type, handle, { ...capture, passive: true })
  document.addEventListener('touchend', handle, { ...capture, passive: false })
  // window 的 blur 在捕获阶段会收到子元素失焦事件，这里只监听窗口自身失焦。
  window.addEventListener('blur', cancel, lifecycle)
  window.addEventListener('pagehide', cancel, lifecycle)
  document.addEventListener('visibilitychange', cancel, lifecycle)
  return { cancel, dispose: () => { listeners.abort(); contacts.clear(); layer = undefined } }
}
