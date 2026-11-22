// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

import { DEFAULT_STORY_KEYS, storyKeyAction, type StoryKeys } from './story-keys'

export type InputTarget = 'story' | 'choice' | 'option' | 'back' | 'control'
export type GamepadButtonSlot = 0 | 1 | 12 | 13
export type InputSignal =
  | { type: 'click' }
  | { type: 'key'; key: string }
  | { type: 'gamepad'; button: number }
  | { type: 'two-finger-tap' }
export type InputAction =
  | { type: 'advance' | 'back' }
  | { type: 'confirm'; index?: number }
  | { type: 'focus'; direction: -1 | 1 }
export interface InputRoute {
  resolve(target: InputTarget, signal: InputSignal): InputAction | undefined
}

/** 外壳向播放区投递手柄按下沿或已识别手势的内部事件名（不伪造键盘或点击事件）。 */
export const STORY_INPUT_EVENT = 'adv-story-input'

const VALID_TARGETS: ReadonlySet<string> = new Set(['story', 'choice', 'option', 'back', 'control'])

/** Platform 的默认输入规则。只解释一个信号，不持有界面、焦点或事件监听器。 */
function resolveInput(keys: StoryKeys, target: InputTarget, signal: InputSignal): InputAction | undefined {
  if (!VALID_TARGETS.has(target)) return
  if (signal?.type === 'two-finger-tap') return { type: 'back' }
  if (signal?.type === 'gamepad') {
    if (typeof signal.button !== 'number' || !Number.isInteger(signal.button)) return
    if (signal.button === 1) return { type: 'back' }
    if (signal.button === 12) return target === 'choice' || target === 'option' ? { type: 'focus', direction: -1 } : undefined
    if (signal.button === 13) return target === 'choice' || target === 'option' ? { type: 'focus', direction: 1 } : undefined
    if (signal.button !== 0) return
    if (target === 'story') return { type: 'advance' }
    if (target === 'option') return { type: 'confirm' }
    return
  }
  if (signal?.type === 'key') {
    if (typeof signal.key !== 'string') return
    const action = storyKeyAction(keys, signal.key)
    if (action === 'back') return { type: 'back' }
    if (action === 'previous' || action === 'next') {
      return target === 'choice' || target === 'option' ? { type: 'focus', direction: action === 'previous' ? -1 : 1 } : undefined
    }
    if ((target === 'choice' || target === 'option') && /^[1-9]$/.test(signal.key)) {
      return { type: 'confirm', index: Number(signal.key) - 1 }
    }
    if (action !== 'advance') return
  } else if (signal?.type !== 'click') return

  if (target === 'back') return { type: 'back' }
  if (target === 'story') return { type: 'advance' }
  if (target === 'option') return { type: 'confirm' }
}

export function createInputRoute(current: () => StoryKeys): InputRoute {
  return { resolve: (target, signal) => resolveInput(current(), target, signal) }
}

export const standardInputRoute = createInputRoute(() => DEFAULT_STORY_KEYS)

// 按住回车时浏览器会给当前按钮反复合成点击，焦点移到新界面后尤其要取消默认操作。
export const repeatedActivation = (key: KeyboardEvent) => key.repeat && (key.key === 'Enter' || key.key === ' ')

/** 可编辑控件和原生选择框使用宿主自身的键盘语义。 */
export function isEditing(target: EventTarget | null): boolean {
  const node = target as (Node & { closest?: Element['closest'] }) | null
  const element = node && typeof node.closest === 'function' ? node : node?.parentElement
  return Boolean(element?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
}

/** 键盘、指针、标准手柄与辅助设备在浏览器交付后进入同一个只读服务。单指点按只消费 click。 */
export function readInput(route: InputRoute, target: InputTarget, event: Event): InputAction | undefined {
  if (event.defaultPrevented) return
  if (event.type === 'click') {
    if ('button' in event && event.button !== 0) return
    return route.resolve(target, { type: 'click' })
  }
  if (event.type === STORY_INPUT_EVENT) {
    const signal = (event as CustomEvent<InputSignal>).detail
    if (signal?.type === 'two-finger-tap') return route.resolve(target, { type: 'two-finger-tap' })
    if (signal?.type === 'gamepad') return route.resolve(target, { type: 'gamepad', button: signal.button })
    return
  }
  if (event.type !== 'keydown') return
  const key = event as KeyboardEvent
  if (key.repeat || key.isComposing || key.ctrlKey || key.metaKey || key.altKey || key.shiftKey) return
  return route.resolve(target, { type: 'key', key: key.key })
}

/** 选项列表焦点移动：无焦点或焦点不在可选项上时，下取首项、上取末项；已有焦点时首尾循环；安全跳过禁用项。 */
export function stepChoiceFocus<T extends { disabled?: boolean }>(
  options: readonly T[],
  active: unknown,
  direction: -1 | 1,
): T | undefined {
  const enabled = options.filter((item) => !item.disabled)
  if (!enabled.length) return undefined
  const current = enabled.indexOf(active as T)
  if (current < 0) return direction > 0 ? enabled[0] : enabled[enabled.length - 1]
  return enabled[(current + direction + enabled.length) % enabled.length]
}
