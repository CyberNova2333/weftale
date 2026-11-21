// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

export type InputTarget = 'story' | 'choice' | 'option' | 'back' | 'control'
type InputSignal = { type: 'click' } | { type: 'key'; key: string }
type InputAction = { type: 'advance' | 'back' } | { type: 'confirm'; index?: number }
export interface InputRoute {
  resolve(target: InputTarget, signal: InputSignal): InputAction | undefined
}

/** Platform 的默认输入规则。只解释一个信号，不持有界面、焦点或事件监听器。 */
export const standardInputRoute: InputRoute = {
  resolve(target, signal) {
    if (!['story', 'choice', 'option', 'back', 'control'].includes(target)) return
    if (signal?.type === 'key') {
      if (typeof signal.key !== 'string') return
      if (signal.key === 'Escape') return { type: 'back' }
      if ((target === 'choice' || target === 'option') && /^[1-9]$/.test(signal.key)) {
        return { type: 'confirm', index: Number(signal.key) - 1 }
      }
      if (signal.key !== 'Enter' && signal.key !== ' ') return
    } else if (signal?.type !== 'click') return

    if (target === 'back') return { type: 'back' }
    if (target === 'story') return { type: 'advance' }
    if (target === 'option') return { type: 'confirm' }
  },
}

// 按住回车时浏览器会给当前按钮反复合成点击，焦点移到新界面后尤其要取消默认操作。
export const repeatedActivation = (key: KeyboardEvent) => key.repeat && (key.key === 'Enter' || key.key === ' ')

/** 键盘、指针与辅助设备在浏览器交付后进入同一个只读服务。单指点按只消费 click。 */
export function readInput(route: InputRoute, target: InputTarget, event: Event): InputAction | undefined {
  if (event.defaultPrevented) return
  if (event.type === 'click') {
    if ('button' in event && event.button !== 0) return
    return route.resolve(target, { type: 'click' })
  }
  if (event.type !== 'keydown') return
  const key = event as KeyboardEvent
  if (key.repeat || key.isComposing || key.ctrlKey || key.metaKey || key.altKey) return
  return route.resolve(target, { type: 'key', key: key.key })
}
