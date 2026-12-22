// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置战斗包结算用的小工具（附录 D Q93、Q96、Q99、Q100）：随机数与判定、记录、交给插槽的快照、MP 的加法与倍率、掉血与次数消耗。
// 真实结算从 frame.random.state 这一条 mulberry32 取随机数；推演（expected）不掷骰，判定直接返回概率。
import { nextRandom } from '../../../shared/random'
import type { BattleData, BattleFrame } from '../runtime'
import type { Ruleset } from './data'
import type { Origin, Status } from './effects'
import type { Engine } from './engine'
import { alive, type LogEntry, type PackState, type Side, type UnitState } from './state'
import { stat } from './status'

export const opposite = (side: Side): Side => (side === 'ally' ? 'enemy' : 'ally')
export const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v))

export function roll(e: Engine): number {
  const r = nextRandom(e.random)
  e.random = r.state
  return r.value
}

/** 从池中无放回抽取；重复候选由调用方显式加入，始终使用战斗的可重放随机状态。 */
export function shuffleTake<T>(e: Engine, items: readonly T[], count: number): T[] {
  const pool = [...items]
  const out: T[] = []
  while (out.length < count && pool.length) out.push(pool.splice(Math.floor(roll(e) * pool.length), 1)[0]!)
  return out
}

/** 判定一次：真实结算掷骰得 0 或 1（必定与不可能不掷骰），推演返回概率。 */
export function judge(e: Engine, p: number): number {
  const q = Math.min(1, Math.max(0, p))
  if (e.expected) return q
  if (q >= 1) return 1
  if (q <= 0) return 0
  return roll(e) < q ? 1 : 0
}

/** 一条强化状态的触发概率（推演里乘上它自己的折算权重）。 */
export const chanceOf = (s: Status) => Math.min(1, (s.chance ?? 1) * (s.weight ?? 1))

/**
 * 独立判定的几条里有没有一条成立：真实结算依次掷骰，在第一条成立处停下并返回它；
 * 推演返回至少一条成立的概率，并以第一条作为要消耗的那条。
 */
export function anyPass<T extends { readonly s: Status }>(e: Engine, entries: readonly T[]): { readonly p: number; readonly hit?: T } {
  if (entries.length === 0) return { p: 0 }
  if (e.expected) return { p: 1 - entries.reduce((none, x) => none * (1 - chanceOf(x.s)), 1), hit: entries[0] }
  for (const x of entries) if (judge(e, chanceOf(x.s)) === 1) return { p: 1, hit: x }
  return { p: 0 }
}

const RANK: Readonly<Record<Origin, number>> = { active: 0, relay: 1, passive: 2 }
/** 一次性状态的消耗次序：主动 → 接力 → 被动。 */
export const byOrigin = (a: { readonly s: Status }, b: { readonly s: Status }) => RANK[a.s.origin ?? 'active'] - RANK[b.s.origin ?? 'active']

/** 用掉一次性状态的次数（推演里可以是小数；用完的在一击结束后撤下）。 */
export function consume(u: UnitState, index: number, amount = 1): void {
  const s = u.statuses[index]!
  u.statuses[index] = { ...s, times: (s.times ?? 1) - amount }
}

/** 交给机制插槽与 AI 的只读快照：带上当前这一击（Q94 的 frame）。 */
export const frameOf = (state: PackState, random: number): BattleFrame => ({
  data: state as unknown as BattleData,
  random: { algorithm: 'mulberry32', state: random },
})
export const snapshot = (e: Engine): BattleFrame => structuredClone(frameOf(e.state, e.random))
export const log = (e: Engine, entry: LogEntry) => { if (!e.quiet) e.state.log.push(entry) }
export const adopt = (e: Engine, random: { state: number } | undefined) => { if (random) e.random = random.state }

/** MP 获得量的倍率＝1 ＋ MP 获得量 ＋ MP 达到秘技消耗以上时的 MP 获得量（聚能三连的固定 MP 不受影响）。 */
export function mpRate(rules: Ruleset, u: UnitState): number {
  const high = u.mp10 >= Math.round(rules.mp.finisherCost * 10) ? stat(u, 'mp-gain-high', rules) : 0
  return Math.max(0, 1 + stat(u, 'mp-gain', rules) + high)
}

export function addMp(e: Engine, unit: UnitState, mp10: number): void {
  if (mp10 <= 0 || !alive(unit)) return
  const before = unit.mp10
  unit.mp10 = Math.min(unit.mpCap10, unit.mp10 + mp10)
  if (unit.mp10 !== before) log(e, { t: 'mp', unit: unit.id, mp10: unit.mp10 })
}

/** 掉血（不判定倒下：攻击里的致命伤先挂起，经生存与忍耐之后才定，对应行动阶段第 9 步）。 */
export function wound(e: Engine, target: UnitState, amount: number, extra: { source?: 'poison' | 'self'; crit?: boolean; absorbed?: number } = {}): void {
  target.hp = Math.max(0, target.hp - amount)
  log(e, { t: 'damage', target: target.id, amount, ...extra })
}

/** 回合结算里的掉血：倒下即清空身上的状态（毒系致死不触发生存与忍耐）。 */
export function hurt(e: Engine, target: UnitState, amount: number, source: 'poison'): void {
  wound(e, target, amount, { source })
  if (!alive(target)) {
    target.statuses = []
    log(e, { t: 'down', unit: target.id })
  }
}

/** 各单位状态的指纹：前后比对，有变化的记一条 status（静默推演模式跳过日志记录，免去热路径序列化）。 */
export const statusMarks = (state: PackState) => state.units.map((u) => JSON.stringify(u.statuses))
export function logStatusChanges(e: Engine, marks: readonly string[]): void {
  if (e.quiet) return
  e.state.units.forEach((u, i) => {
    if (JSON.stringify(u.statuses) !== marks[i]) log(e, { t: 'status', unit: u.id, statuses: structuredClone(u.statuses) })
  })
}
