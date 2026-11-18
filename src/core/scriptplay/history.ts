// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 历史记录（设计文稿附录 D Q56／Q58／Q65，doc-v1.55.0）：history:view@1 内置条目的数据部分。
// 监听 script:on-advance，内存中保留最近 500 条（说话人、台词、语音）；同一次游玩内跨章节累加，
// 新开一局（script:vm.start 带种子）与读档时清空。台词按 IR 原样保存，显示时再按当前语言取词（Q58）。
import type { IrText } from '../../shared/ir'
import type { Position } from './vm'
import { deepFreeze } from '../../shared/freeze'

export const HISTORY_LIMIT = 500

export interface HistoryEntry {
  readonly at: Readonly<Position>
  readonly speaker?: IrText | null
  readonly text: IrText
  readonly voice?: string
}

export class HistoryLog {
  #entries: HistoryEntry[] = []
  readonly #listeners = new Set<() => void>()

  push(payload: { at: Position; line: { speaker?: IrText | null; text: IrText; voice?: string } }): void {
    const { at, line } = payload
    const entry: HistoryEntry = deepFreeze({
      at: Object.freeze({ ...at }),
      ...(line.speaker !== undefined ? { speaker: deepFreeze(structuredClone(line.speaker)) } : {}),
      text: deepFreeze(structuredClone(line.text)),
      ...(line.voice !== undefined ? { voice: line.voice } : {}),
    }) as HistoryEntry
    this.#entries.push(entry)
    if (this.#entries.length > HISTORY_LIMIT) this.#entries.splice(0, this.#entries.length - HISTORY_LIMIT)
    this.#notify()
  }

  entries(): readonly HistoryEntry[] {
    return Object.freeze([...this.#entries])
  }

  clear(): void {
    if (this.#entries.length === 0) return
    this.#entries = []
    this.#notify()
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) {
      try { listener() } catch { /* 订阅者错误不得改变剧本推进结果 */ }
    }
  }
}
