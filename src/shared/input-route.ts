// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

import { DEFAULT_STORY_KEYS, storyKeyAction, type StoryKeys } from './story-keys'

export type InputTarget = 'story' | 'choice' | 'option' | 'back' | 'control'
export type GamepadButtonSlot = 0 | 1 | 12 | 13
export type MultiTouchGesture =
  | 'two-finger-tap'
  | 'three-finger-tap'
  | 'two-finger-long-press'
  | 'two-finger-swipe-up'
  | 'two-finger-swipe-down'
  | 'two-finger-swipe-right'
export type InputSignal =
  | { type: 'click' }
  | { type: 'key'; key: string }
  | { type: 'gamepad'; button: number }
  | { type: MultiTouchGesture }
export type InputAction =
  | { type: 'advance' | 'back' | 'history' | 'toggle-hide' | 'toggle-auto' | 'toggle-fast' }
  | { type: 'confirm'; index?: number }
  | { type: 'focus'; direction: -1 | 1 }

export const MULTI_TOUCH_GESTURES: ReadonlySet<MultiTouchGesture> = new Set([
  'two-finger-tap',
  'three-finger-tap',
  'two-finger-long-press',
  'two-finger-swipe-up',
  'two-finger-swipe-down',
  'two-finger-swipe-right',
])

export const isMultiTouchGesture = (value: unknown): value is MultiTouchGesture =>
  typeof value === 'string' && MULTI_TOUCH_GESTURES.has(value as MultiTouchGesture)
export interface InputRoute {
  resolve(target: InputTarget, signal: InputSignal): InputAction | undefined
}

/** 第三方输入方案（input:scheme@1）条目形状：只做只读动作判定，不持有界面、焦点或输入注入能力。 */
export interface InputScheme {
  readonly label?: string
  resolve(target: InputTarget, signal: InputSignal): InputAction | undefined
}

/** 输入方案实现名格式（与清单 registers 的 IMPL_NAME 规则保持一致）。 */
const INPUT_SCHEME_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const isInputSchemeName = (value: unknown): value is string => typeof value === 'string' && INPUT_SCHEME_NAME.test(value)

/** 外壳向播放区投递手柄按下沿或已识别手势的内部事件名（不伪造键盘或点击事件）。 */
export const STORY_INPUT_EVENT = 'adv-story-input'

const VALID_TARGETS: ReadonlySet<string> = new Set(['story', 'choice', 'option', 'back', 'control'])

function freezeSignal(signal: InputSignal): InputSignal | undefined {
  if (!signal || typeof signal !== 'object') return undefined
  if (signal.type === 'click') return Object.freeze({ type: 'click' as const })
  if (isMultiTouchGesture(signal.type)) return Object.freeze({ type: signal.type })
  if (signal.type === 'key') return typeof signal.key === 'string' ? Object.freeze({ type: 'key' as const, key: signal.key }) : undefined
  if (signal.type === 'gamepad') {
    return typeof signal.button === 'number' && Number.isInteger(signal.button)
      ? Object.freeze({ type: 'gamepad' as const, button: signal.button })
      : undefined
  }
  return undefined
}

const STORY_ONLY_ACTIONS: ReadonlySet<string> = new Set(['advance', 'history', 'toggle-hide', 'toggle-auto', 'toggle-fast'])

/** 校验并清洗第三方输入方案返回的动作：按目标限定合法动作与字段，非法形状一律安全退化为 undefined。 */
export function sanitizeInputAction(target: InputTarget, raw: unknown): InputAction | undefined {
  if (!VALID_TARGETS.has(target) || typeof raw !== 'object' || raw === null) return undefined
  const value = raw as Record<string, unknown>
  if (value.type === 'back') return { type: 'back' }
  if (typeof value.type === 'string' && STORY_ONLY_ACTIONS.has(value.type)) {
    return target === 'story' ? { type: value.type as 'advance' | 'history' | 'toggle-hide' | 'toggle-auto' | 'toggle-fast' } : undefined
  }
  if (value.type === 'focus') {
    if (target !== 'choice' && target !== 'option') return undefined
    if (value.direction !== -1 && value.direction !== 1) return undefined
    return { type: 'focus', direction: value.direction }
  }
  if (value.type === 'confirm') {
    if (target !== 'choice' && target !== 'option') return undefined
    if (value.index === undefined) return target === 'option' ? { type: 'confirm' } : undefined
    if (typeof value.index === 'number' && Number.isSafeInteger(value.index) && value.index >= 0) {
      return { type: 'confirm', index: value.index }
    }
    return undefined
  }
  return undefined
}

/** Platform 的默认输入规则。只解释一个信号，不持有界面、焦点或事件监听器。 */
function resolveInput(keys: StoryKeys, target: InputTarget, signal: InputSignal): InputAction | undefined {
  if (!VALID_TARGETS.has(target)) return
  if (signal?.type === 'two-finger-tap') return { type: 'back' }
  if (signal?.type === 'two-finger-swipe-up') return target === 'story' ? { type: 'history' } : undefined
  if (signal?.type === 'two-finger-swipe-down') return target === 'story' ? { type: 'toggle-hide' } : undefined
  if (signal?.type === 'two-finger-swipe-right') return target === 'story' ? { type: 'toggle-auto' } : undefined
  if (signal?.type === 'two-finger-long-press') return target === 'story' ? { type: 'toggle-fast' } : undefined
  if (signal?.type === 'three-finger-tap') return target === 'story' ? { type: 'toggle-hide' } : undefined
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
  const resolve: InputRoute['resolve'] = (target, signal) => resolveInput(current(), target, signal)
  return Object.freeze<InputRoute>({ get resolve() { return resolve } })
}

/**
 * 按当前生效的 input:scheme@1 方案分派输入判定：
 * - 系统 Escape 与显式返回按钮点击始终保留为返回，防止玩家被残缺或异常方案锁死；
 * - 当前为 builtin 时使用内置规则与玩家剧情键盘；
 * - 当前为第三方方案时仅递交冻结只读信号快照（剥离多余字段），并对返回值做目标合法性校验，抛错一律退化为 undefined。
 */
export function createSchemeInputRoute(
  current: () => { name: string; impl: InputScheme } | undefined,
  builtin: InputRoute,
): InputRoute {
  const resolve: InputRoute['resolve'] = (target, signal) => {
    if (!VALID_TARGETS.has(target)) return undefined
    const clean = freezeSignal(signal)
    if (!clean) return undefined
    if (clean.type === 'key' && clean.key === 'Escape') return { type: 'back' }
    if (target === 'back' && clean.type === 'click') return { type: 'back' }
    const active = current()
    if (!active || active.name === 'builtin') return builtin.resolve(target, clean)
    try {
      return sanitizeInputAction(target, active.impl.resolve(target, clean))
    } catch {
      return undefined
    }
  }
  return Object.freeze<InputRoute>({ get resolve() { return resolve } })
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
    if (isMultiTouchGesture(signal?.type)) return route.resolve(target, { type: signal.type })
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
