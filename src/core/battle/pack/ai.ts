// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// battle:ai@1 的内置默认条目（Q96、Q99、Q111）：敌方单次搜索与我方 AUTO 整组搜索共用期望推演。
// 按行动方的对方阵营评估收益；同分取 options 里靠前的一个，不用随机数，同一状态必得同一行动。
import { aiGroup, type Status } from './effects'
import type { AiDecision, AiInput } from './engine'
import { alive, type PackState, type UnitState } from './state'
import { turnsLeft } from './status'

/** 我方单位的威胁度：越接近放必杀、攻击越高越危险（0–2 之间）。 */
function threat(u: UnitState): number {
  const ready = u.mpCap10 > 0 ? Math.min(1, u.mp10 / Math.min(u.mpCap10, 1000)) : 0
  return ready + Math.min(1, u.atk / 10000)
}

/**
 * 这一手新施加的状态的价值（Q99）：给我方的减益与异常、给敌方自己人的增益为正，反之为负；
 * 每条按「组权重 × 幅度 × 剩余回合 × 命中概率」计；受伤害上升与强化状态（单位各异）幅度按 1 计。
 */
function statusValue(before: PackState, after: PackState, side: 'ally' | 'enemy'): number {
  const w = before.ruleset.ai.status
  let value = 0
  for (const u of after.units) {
    if (!alive(u)) continue
    // 按身份（种类、施加方、到期、来源）比对出这一手新挂上的；数值变化（屏障被打薄、次数用掉）不算新挂上
    const id = (s: Status) => `${s.effect}|${s.key}|${s.by}|${s.expires}|${s.origin ?? ''}|${s.ailment ?? ''}`
    const old = new Map<string, number>()
    for (const s of before.units.find((x) => x.id === u.id)!.statuses) old.set(id(s), (old.get(id(s)) ?? 0) + 1)
    const fresh = u.statuses.filter((s) => {
      const n = old.get(id(s)) ?? 0
      if (n > 0 && s.weight === undefined) {
        old.set(id(s), n - 1)
        return false
      }
      return true
    })
    for (const s of fresh) {
      const good = (u.side !== side) === (s.effect === 'debuff' || s.effect === 'ailment')
      const magnitude = s.effect === 'ailment' ? (s.value > 0 ? s.value * 10 : 1) : s.effect === 'enhance' || s.key === 'damage-taken' ? 1 : s.value
      value += (good ? 1 : -1) * w[aiGroup(s)] * magnitude * Math.max(1, turnsLeft(after, s)) * (s.chance ?? 1) * (s.weight ?? 1)
    }
  }
  return value
}

/** 按行动方评价：对方倒地与受伤、目标威胁、状态价值和己方 MP（Q111）。 */
function scoreSide(before: PackState, after: PackState, side: 'ally' | 'enemy', actor?: string): number {
  const w = before.ruleset.ai
  const opponent = side === 'ally' ? 'enemy' : 'ally'
  let kills = 0
  let damage = 0
  let weighted = 0
  for (const u of before.units) {
    if (u.side !== opponent) continue
    const next = after.units.find((x) => x.id === u.id)!
    const lost = u.hp - next.hp
    if (alive(u) && !alive(next)) kills++
    damage += lost / Math.max(1, u.maxHp)
    weighted += (lost / Math.max(1, u.maxHp)) * threat(u)
  }
  const gained = actor === undefined
    ? before.units.filter((u) => u.side === side).reduce((sum, u) => sum + (after.units.find((x) => x.id === u.id)!.mp10 - u.mp10) / 10, 0)
    : (after.units.find((u) => u.id === actor)!.mp10 - before.units.find((u) => u.id === actor)!.mp10) / 10
  return w.kill * kills + w.damage * damage + w.threat * weighted + statusValue(before, after, side) + w.mp * gained
}

/** 保留敌方原评分入口与既有调用形状。 */
export function score(before: PackState, after: PackState, actor: string): number {
  return scoreSide(before, after, 'enemy', actor)
}

export function searchAi(input: AiInput): AiDecision {
  const before = input.frame.data as unknown as PackState
  let best: AiDecision['action'] | undefined
  let bestScore = -Infinity
  for (const option of input.options) {
    const preview = input.preview as (action: AiDecision['action']) => PackState
    const after = preview(option)
    const value = input.side === 'enemy' ? score(before, after, input.actor) : scoreSide(before, after, 'ally')
    if (value > bestScore) {
      best = option
      bestScore = value
    }
  }
  if (!best) throw new Error('没有可选的行动')
  return { action: best }
}
