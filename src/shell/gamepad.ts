// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

import type { GamepadButtonSlot } from '../shared/input-route'

const buttons: readonly GamepadButtonSlot[] = [0, 1, 12, 13]

function pressed(pad: Gamepad): number {
  let mask = 0
  for (const button of buttons) {
    if (pad.buttons[button]?.pressed) mask |= 1 << button
  }
  return mask
}

/** 同一帧只交付一个动作，避免返回或移动焦点后，同帧的确认又落到新目标。 */
function actionFor(edges: number): GamepadButtonSlot | undefined {
  const down = (button: GamepadButtonSlot) => Boolean(edges & (1 << button))
  if (down(1)) return 1
  if (down(12) !== down(13)) return down(12) ? 12 : 13
  if (down(0)) return 0
}

export function bindStandardGamepad(options: {
  isBlocked(): boolean
  onButton(button: GamepadButtonSlot): void
}) {
  const previous = new Map<number, { id: string; mask: number }>()
  const listeners = new AbortController()
  let frame: number | undefined
  let blurred = !document.hasFocus()

  function stop() {
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    frame = undefined
    previous.clear()
  }

  function sample(deliver: boolean) {
    if (listeners.signal.aborted || blurred || document.hidden || options.isBlocked()) {
      stop()
      return
    }
    let pads: (Gamepad | null)[]
    try {
      pads = navigator.getGamepads?.() ?? []
    } catch {
      // 宿主可禁止 Gamepad API。停止逐帧读取，连接或回到前台时再探测。
      stop()
      return
    }
    let edges = 0
    for (const pad of pads) {
      if (!pad?.connected || pad.mapping !== 'standard') continue
      const mask = pressed(pad)
      const last = previous.get(pad.index)
      if (last && last.id === pad.id) {
        edges |= mask & ~last.mask
        last.mask = mask
      } else {
        previous.set(pad.index, { id: pad.id, mask })
      }
    }
    // Gamepad.index 对应 getGamepads() 中的位置。断开后同一位置可分给另一只手柄。
    for (const index of previous.keys()) {
      if (!pads[index]?.connected || pads[index]?.mapping !== 'standard') previous.delete(index)
    }
    if (!previous.size) {
      stop()
      return
    }
    if (frame === undefined) frame = window.requestAnimationFrame(tick)
    const button = deliver ? actionFor(edges) : undefined
    if (button !== undefined) options.onButton(button)
  }

  function tick() {
    frame = undefined
    sample(true)
  }

  /** 进入新层级时只记下现状，必须松开再按才能产生新动作。 */
  function sync() {
    sample(false)
  }

  const lifecycle = { signal: listeners.signal }
  window.addEventListener('gamepadconnected', sync, lifecycle)
  window.addEventListener('gamepaddisconnected', (event) => {
    previous.delete(event.gamepad.index)
    sync()
  }, lifecycle)
  window.addEventListener('blur', () => { blurred = true; stop() }, lifecycle)
  window.addEventListener('focus', () => { blurred = false; sync() }, lifecycle)
  window.addEventListener('pagehide', stop, lifecycle)
  window.addEventListener('pageshow', () => { blurred = !document.hasFocus(); sync() }, lifecycle)
  document.addEventListener('visibilitychange', sync, lifecycle)
  sync()

  return { sync, dispose() { listeners.abort(); stop() } }
}
