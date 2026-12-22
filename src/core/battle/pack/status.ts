// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置战斗包的状态读数（设计文稿附录 D Q99）。
// 纯函数：只读单位身上的状态，按规则表算出伤害公式与 MP 公式要用的各项。推演里的状态带 weight（命中概率），
// 数值项按 weight 折算、「是否带有某异常」按至少一条生效的概率折算；真实结算里没有 weight，读数即确定值。
import { AILMENTS, CAPPED, CONTROL, EXPOSING, FOGS, POISONS, WEAKNESSES, type Ailment, type Stat, type Status } from './effects'
import type { Ruleset } from './data'
import type { PackState, Side, UnitState } from './state'

const weightOf = (s: Status) => s.weight ?? 1
const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v))

const EMPTY_ENHANCES: readonly { readonly s: Status; readonly i: number }[] = Object.freeze([])
const EMPTY_NUMBERS: number[] = []

/**
 * 某一项的叠加值：增益为正、减益为负、代数相加；受击方弱体（WEAKNESSES）取减益值之和（正数＝更容易受伤）。
 * 12 类再限定在 status.cap 之内；其余不设限（Q99）。
 */
export function stat(u: UnitState, key: Stat, rules: Ruleset): number {
  if (u.statuses.length === 0) return CAPPED.includes(key) ? clamp(0, rules.status.cap) : 0
  const weakness = WEAKNESSES.includes(key)
  let sum = 0
  for (const s of u.statuses) {
    if (s.key !== key || s.effect === 'ailment') continue
    sum += (weakness || s.effect === 'buff' ? s.value : -s.value) * weightOf(s)
  }
  return CAPPED.includes(key) ? clamp(sum, rules.status.cap) : sum
}

/** 至少带有其中一种异常的概率（真实结算里只有 0 或 1）。 */
export function presence(u: UnitState, kinds: readonly Ailment[]): number {
  if (u.statuses.length === 0) return 0
  let none = 1
  for (const s of u.statuses) if (s.effect === 'ailment' && kinds.includes(s.key as Ailment)) none *= 1 - Math.min(1, weightOf(s))
  return 1 - none
}

/** 确定带有（不看推演里折算的状态）：用于能否行动、能否放必杀等真实判定。 */
export const has = (u: UnitState, kinds: readonly Ailment[]) =>
  u.statuses.length > 0 && u.statuses.some((s) => s.effect === 'ailment' && s.weight === undefined && kinds.includes(s.key as Ailment))
export const controlled = (u: UnitState) => has(u, CONTROL)
export const finisherSealed = (u: UnitState) => has(u, ['finisher-seal'])

/** 濒死：HP 低于最大 HP 的 status.dying。 */
export const dying = (u: UnitState, rules: Ruleset) => u.hp < u.maxHp * rules.status.dying

/** 有效 ATK 的倍率＝1 ＋ 攻击（限定）＋ 本属性攻击 ＋ 濒死时攻击（濒死时）。 */
export function atkRate(u: UnitState, rules: Ruleset): number {
  if (u.statuses.length === 0) return 1 + clamp(0, rules.status.cap)
  const element = u.element === 'none' ? 0 : stat(u, `atk-${u.element}` as Stat, rules)
  return 1 + stat(u, 'atk', rules) + element + (dying(u, rules) ? stat(u, 'dying-atk', rules) : 0)
}

/** 有效 DEF 的倍率＝1 ＋ 防御（限定）＋ 濒死时防御（濒死时）。 */
export const defRate = (u: UnitState, rules: Ruleset) =>
  u.statuses.length === 0 ? 1 + clamp(0, rules.status.cap) : 1 + stat(u, 'def', rules) + (dying(u, rules) ? stat(u, 'dying-def', rules) : 0)

/** 受击方对攻击方属性的属性弱体（只有水、光、暗、木四种），限定在 status.elementWeak 之内。 */
export function elementWeakness(target: UnitState, attacker: UnitState, rules: Ruleset): number {
  if (target.statuses.length === 0) return clamp(1, rules.status.elementWeak)
  const key = `resist-${attacker.element}` as Stat
  const weak = WEAKNESSES.includes(key) ? stat(target, key, rules) : 0
  return clamp(1 + weak, rules.status.elementWeak)
}

/** 来自不利属性的伤害上升（受击方带中高级异常、攻击方克制受击方时才乘）。 */
export const exposedRate = (target: UnitState, rules: Ruleset) =>
  target.statuses.length === 0 ? 1 : 1 + (rules.status.exposed - 1) * presence(target, EXPOSING)

/** 虚弱加伤＝虚弱效果值（多个取最大）× 异常种类数（同种只算 1，虚弱本身也算）。 */
export function weakBonus(target: UnitState): number {
  if (target.statuses.length === 0) return 0
  let value = 0
  for (const s of target.statuses) if (s.effect === 'ailment' && s.key === 'weak') value = Math.max(value, s.value)
  if (value === 0) return 0
  let kinds = 0
  for (const kind of AILMENTS) kinds += presence(target, [kind])
  return presence(target, ['weak']) * value * kinds
}

/** 攻击方带的雾系异常各自独立判定，任一判定通过即 miss：miss 的概率。 */
export function missChance(attacker: UnitState, rules: Ruleset): number {
  if (attacker.statuses.length === 0) return 0
  let hit = 1
  for (const s of attacker.statuses) {
    if (s.effect !== 'ailment' || !FOGS.includes(s.key as Ailment)) continue
    hit *= 1 - rules.status.miss[s.key as 'fog' | 'darkness' | 'illusion'] * Math.min(1, weightOf(s))
  }
  return 1 - hit
}

/** 雾系的各条 miss 概率（真实结算按顺序逐条掷骰）。 */
export const missRolls = (attacker: UnitState, rules: Ruleset): number[] =>
  attacker.statuses.length === 0
    ? EMPTY_NUMBERS
    : attacker.statuses.filter((s) => s.effect === 'ailment' && FOGS.includes(s.key as Ailment)).map((s) => rules.status.miss[s.key as 'fog' | 'darkness' | 'illusion'])

/** 回合结算时的毒系掉血量＝round（各条比例之和［合计上限］× 最大 HP）［单次上限］。 */
export function poisonDamage(u: UnitState, rules: Ruleset): number {
  if (u.statuses.length === 0) return 0
  let rate = 0
  for (const s of u.statuses) {
    if (s.effect !== 'ailment' || !POISONS.includes(s.key as Ailment)) continue
    rate += (s.value > 0 ? s.value : rules.status.poison[s.key as 'poison' | 'burn' | 'curse']) * weightOf(s)
  }
  if (rate === 0) return 0
  return Math.min(rules.status.poisonMax, Math.round(Math.min(rules.status.poisonCap, rate) * u.maxHp))
}

/** 某一方此刻的回合计数（施加物按它到期）。 */
export const counterOf = (state: PackState, side: Side) => (side === 'ally' ? state.turn : state.enemyTurn)

/** 剩余回合（界面角标）：施加方的计数还差几次到期。 */
export const turnsLeft = (state: PackState, s: Status) => Math.max(0, s.expires - counterOf(state, s.by))

/** 状态图标的 VPath；保持在无 DOM 依赖的状态模块里，供界面和资源契约测试共同使用。 */
export const statusIcon = (s: Pick<Status, 'effect' | 'key'> & { readonly ailment?: string }) =>
  `assets/framework/image/battle/status/${s.effect}-${s.key}${(s.key === 'inflict' || s.key === 'immune') && s.ailment ? `-${s.ailment}` : ''}.png`

// —— 强化状态（Q100） ——

/** 此刻能触发的强化状态：次数没用完；被控制时只认接力与被动来源的。 */
export const usable = (u: UnitState, s: Status) =>
  s.effect === 'enhance' && (s.times === undefined || s.times > 1e-9) && !(controlled(u) && (s.origin ?? 'active') === 'active')

/** 某种强化状态里此刻能触发的各条（带下标，按获得先后）。 */
export function enhances(u: UnitState, kind: string): readonly { readonly s: Status; readonly i: number }[] {
  if (u.statuses.length === 0) return EMPTY_ENHANCES
  let out: Array<{ s: Status; i: number }> | undefined
  for (let i = 0; i < u.statuses.length; i++) {
    const s = u.statuses[i]!
    if (s.key === kind && usable(u, s)) (out ??= []).push({ s, i })
  }
  return out ?? EMPTY_ENHANCES
}

/** 带有任何一种异常的概率（处于异常时不能回避；敌方异常时伤害上升）。 */
export const anyAilment = (u: UnitState) => (u.statuses.length === 0 ? 0 : presence(u, AILMENTS))

/**
 * 线性叠加类强化状态的合计：效果值相加；非必定的逐一判定（判定结果由引擎事先写在 linear 里，键为「单位标识#下标」，
 * 没写的按概率折算）。match 可再筛选（如对带某标签的敌人）。
 */
export function linearSum(u: UnitState, kind: string, linear: Readonly<Record<string, number>> | undefined, match?: (s: Status) => boolean): number {
  if (u.statuses.length === 0) return 0
  const list = enhances(u, kind)
  if (list.length === 0) return 0
  let sum = 0
  for (const { s, i } of list) {
    if (match && !match(s)) continue
    const factor = linear?.[`${u.id}#${i}`] ?? (s.chance ?? 1)
    sum += s.value * factor * weightOf(s)
  }
  return sum
}

/** 独立判定类至少一条成立的概率；最大概率类取最大的一条；概率求和类相加（上限 1）。 */
export const independentChance = (u: UnitState, kind: string) =>
  u.statuses.length === 0 ? 0 : 1 - enhances(u, kind).reduce((none, { s }) => none * (1 - Math.min(1, (s.chance ?? 1) * weightOf(s))), 1)
export const maxChance = (u: UnitState, kind: string) =>
  u.statuses.length === 0 ? 0 : enhances(u, kind).reduce((best, { s }) => Math.max(best, (s.chance ?? 1) * weightOf(s)), 0)
export const sumChance = (u: UnitState, kind: string) =>
  u.statuses.length === 0 ? 0 : Math.min(1, enhances(u, kind).reduce((sum, { s }) => sum + (s.chance ?? 1) * weightOf(s), 0))
