// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

// 剧情键位只描述按键与动作的对应关系。空字符串表示该动作沿用默认键。
export const STORY_ACTIONS = ['advance', 'back', 'previous', 'next'] as const
export type StoryAction = typeof STORY_ACTIONS[number]
export type StoryKeys = Readonly<Record<StoryAction, string>>
export const DEFAULT_STORY_KEYS: StoryKeys = Object.freeze({ advance: '', back: '', previous: '', next: '' })
export const DEFAULT_ACTION_KEYS: Record<StoryAction, readonly string[]> = {
  advance: ['Enter', ' '], back: ['Escape'], previous: ['ArrowUp'], next: ['ArrowDown'],
}
export const STORY_ACTION_LABELS: Record<StoryAction, string> = {
  advance: '推进／确认', back: '返回', previous: '上一选项', next: '下一选项',
}
// 数字直达选项、A/S/L 播放快捷键和 Tab 焦点移动继续由各自的控件处理。
export const ASSIGNABLE_KEYS = ['Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ...Array.from('abcdefghijklmnopqrstuvwxyz').filter(key => !['a', 's', 'l'].includes(key))]

export function storyKeyLabel(key: string): string {
  const labels: Record<string, string> = { Enter: '回车', ' ': '空格', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }
  return labels[key] ?? key.toUpperCase()
}

export function storyKeyAction(keys: StoryKeys, key: string): StoryAction | undefined {
  if (key === 'Escape') return 'back'
  const normalized = /^[A-Z]$/.test(key) ? key.toLowerCase() : key
  return STORY_ACTIONS.find(action => keys[action] ? keys[action] === normalized : DEFAULT_ACTION_KEYS[action].includes(normalized))
}

export function storyKeysError(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '无法识别这组剧情按键。'
  const keys = value as Record<string, unknown>
  const owners = new Map<string, StoryAction>()
  for (const action of STORY_ACTIONS) {
    const key = keys[action]
    if (typeof key !== 'string' || (key !== '' && !ASSIGNABLE_KEYS.includes(key))) return '这组剧情按键包含不支持的键。'
    for (const bound of key ? [key] : DEFAULT_ACTION_KEYS[action]) {
      const other = owners.get(bound)
      if (other) return `${storyKeyLabel(bound)} 同时分配给「${STORY_ACTION_LABELS[other]}」和「${STORY_ACTION_LABELS[action]}」，请改用不同按键。`
      owners.set(bound, action)
    }
  }
}
