// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import type { FlagValue } from './ir'

export interface CycleCount { kind: 'round' | 'inheritance'; count: number }

export function cycleLabel(cycle: CycleCount): string {
  if (cycle.kind === 'round') return `第 ${cycle.count} 周目`
  return cycle.count === 1 ? '首次继承' : `第 ${cycle.count} 次继承`
}

export interface SaveState {
  cycle?: CycleCount
  position: { graph: string; node: string; pc: number; chapter?: string }
  flags: Record<string, FlagValue>
  rng: number
  visited: string[]
}

const named = /^[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/

/** 存档里的 visited（走过的 once 边）至多 1,000,000 条、每条至多 1 KiB（设计文稿附录 D Q82）。 */
export const VISITED_LIMIT = 1_000_000
export const VISITED_ENTRY_BYTES = 1024

const encoder = new TextEncoder()

/** visited 须为不稀疏的字符串数组且在预算内；逐项按下标取，空位不会被 every 之类跳过。 */
function visitedOk(visited: unknown): visited is string[] {
  if (!Array.isArray(visited) || visited.length > VISITED_LIMIT) return false
  for (let i = 0; i < visited.length; i++) {
    if (!Object.hasOwn(visited, i)) return false
    const value: unknown = visited[i]
    if (typeof value !== 'string') return false
    // 341 个字符以内不可能超过 1 KiB，免得逐条编码
    if (value.length > VISITED_ENTRY_BYTES / 3 && encoder.encode(value).length > VISITED_ENTRY_BYTES) return false
  }
  return true
}

export function copySaveState(input: unknown): SaveState {
  if (!input || typeof input !== 'object') throw new Error('存档状态须为对象')
  const state = input as SaveState
  const position = state.position
  if (!position || typeof position.graph !== 'string' || !named.test(position.graph)
    || typeof position.node !== 'string' || !/^[^\s#]{1,128}$/.test(position.node)
    || !Number.isSafeInteger(position.pc) || position.pc < 0) throw new Error('存档播放位置不合法')
  if (position.chapter !== undefined && (typeof position.chapter !== 'string' || !named.test(position.chapter))) throw new Error('存档章节身份不合法')
  if (!Number.isInteger(state.rng) || state.rng < 0 || state.rng > 0xffffffff) throw new Error('存档随机数状态不合法')
  if (!visitedOk(state.visited)) throw new Error('存档分支记录不合法')
  if (!state.flags || typeof state.flags !== 'object' || Array.isArray(state.flags)) throw new Error('存档旗标须为对象')
  const flags = Object.entries(state.flags)
  for (const [name, value] of flags) {
    if (!named.test(name) || !(typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value))) {
      throw new Error(`存档旗标不合法：${name}`)
    }
  }
  const cycle = state.cycle
  if (cycle !== undefined && (!cycle || !['round', 'inheritance'].includes(cycle.kind)
    || !Number.isSafeInteger(cycle.count) || cycle.count < 1)) throw new Error('存档周目计数不合法')
  return { ...(cycle && { cycle: { kind: cycle.kind, count: cycle.count } }), position: { ...position }, flags: Object.fromEntries(flags), rng: state.rng, visited: [...state.visited] }
}
