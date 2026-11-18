// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// autoplay:policy@1 的内置条目 builtin（设计文稿附录 D Q56／Q58／Q65，doc-v1.55.0）。
// 状态为 { mode, delayMs, fastUnread }；缺省 off、1500 ms、不跳未读（Q58），delayMs 可调 500–5000 ms。
// set 的第二参数为改动原因：外壳调用时缺省 user；VM 在快进遇到未读台词或选项时以 unread／choice 切回 off（Q65）。

export type AutoplayMode = 'off' | 'auto' | 'fast'
export type AutoplayReason = 'user' | 'unread' | 'choice'

export interface AutoplayState {
  readonly mode: AutoplayMode
  readonly delayMs: number
  readonly fastUnread: boolean
}

/** autoplay:policy@1 条目（Q65）。 */
export interface AutoplayPolicy {
  get(): AutoplayState
  set(partial: Partial<AutoplayState>, reason?: AutoplayReason): void
  subscribe(listener: (state: AutoplayState, reason: AutoplayReason) => void): () => void
}

export const AUTOPLAY_DEFAULTS: AutoplayState = Object.freeze({ mode: 'off', delayMs: 1500, fastUnread: false })
export const DELAY_RANGE = Object.freeze({ min: 500, max: 5000 })

const MODES: readonly AutoplayMode[] = ['off', 'auto', 'fast']
const REASONS: readonly AutoplayReason[] = ['user', 'unread', 'choice']

export function builtinAutoplay(): AutoplayPolicy {
  let state: AutoplayState = AUTOPLAY_DEFAULTS
  const listeners = new Set<(state: AutoplayState, reason: AutoplayReason) => void>()
  return {
    get: () => state,
    set(partial, reason = 'user') {
      if (typeof partial !== 'object' || partial === null) throw new Error('自动／快进设定须为对象')
      if (!REASONS.includes(reason)) throw new Error(`未知的改动原因：${String(reason)}`)
      const next = { ...state, ...partial }
      if (!MODES.includes(next.mode)) throw new Error(`模式须为 off／auto／fast：${String(next.mode)}`)
      if (typeof next.delayMs !== 'number' || !Number.isFinite(next.delayMs) || next.delayMs < DELAY_RANGE.min || next.delayMs > DELAY_RANGE.max) {
        throw new Error(`自动等待须在 ${DELAY_RANGE.min}–${DELAY_RANGE.max} 毫秒之间`)
      }
      if (typeof next.fastUnread !== 'boolean') throw new Error('fastUnread 须为布尔')
      if (next.mode === state.mode && next.delayMs === state.delayMs && next.fastUnread === state.fastUnread) return
      state = Object.freeze({ mode: next.mode, delayMs: next.delayMs, fastUnread: next.fastUnread })
      for (const listener of [...listeners]) {
        try {
          listener(state, reason)
        } catch (error) {
          console.warn('[scriptplay] 自动／快进的订阅者出错', error)
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
