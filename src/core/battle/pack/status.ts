// 内置战斗包的状态读数（设计文稿附录 D Q99；「伤害公式」页「Buff 和 Debuff 的叠加规则」、「状态异常」页）。
// 纯函数：只读单位身上的状态，按规则表算出伤害公式与 MP 公式要用的各项。推演里的状态带 weight（命中概率），
// 数值项按 weight 折算、「是否带有某异常」按至少一条生效的概率折算；真实结算里没有 weight，读数即确定值。
import { AILMENTS, CAPPED, CONTROL, EXPOSING, FOGS, POISONS, WEAKNESSES, type Ailment, type Stat, type Status } from './effects'
import type { Ruleset } from './data'
import type { PackState, Side, UnitState } from './state'

const weightOf = (s: Status) => s.weight ?? 1
const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v))

/**
 * 某一项的叠加值：增益为正、减益为负、代数相加；受击方弱体（WEAKNESSES）取减益值之和（正数＝更容易受伤）。
 * 12 类再限定在 status.cap 之内；其余不设限（Q99）。
 */
export function stat(u: UnitState, key: Stat, rules: Ruleset): number {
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
  let none = 1
  for (const s of u.statuses) if (s.effect === 'ailment' && kinds.includes(s.key as Ailment)) none *= 1 - Math.min(1, weightOf(s))
  return 1 - none
}

/** 确定带有（不看推演里折算的状态）：用于能否行动、能否放必杀等真实判定。 */
export const has = (u: UnitState, kinds: readonly Ailment[]) =>
  u.statuses.some((s) => s.effect === 'ailment' && s.weight === undefined && kinds.includes(s.key as Ailment))
export const controlled = (u: UnitState) => has(u, CONTROL)
export const finisherSealed = (u: UnitState) => has(u, ['finisher-seal'])

/** 濒死：HP 低于最大 HP 的 status.dying。 */
export const dying = (u: UnitState, rules: Ruleset) => u.hp < u.maxHp * rules.status.dying

/** 有效 ATK 的倍率＝1 ＋ 攻击（限定）＋ 本属性攻击 ＋ 濒死时攻击（濒死时）。 */
export function atkRate(u: UnitState, rules: Ruleset): number {
  const element = u.element === 'none' ? 0 : stat(u, `atk-${u.element}` as Stat, rules)
  return 1 + stat(u, 'atk', rules) + element + (dying(u, rules) ? stat(u, 'dying-atk', rules) : 0)
}

/** 有效 DEF 的倍率＝1 ＋ 防御（限定）＋ 濒死时防御（濒死时）。 */
export const defRate = (u: UnitState, rules: Ruleset) => 1 + stat(u, 'def', rules) + (dying(u, rules) ? stat(u, 'dying-def', rules) : 0)

/** 受击方对攻击方属性的属性弱体（只有水、光、暗、木四种），限定在 status.elementWeak 之内。 */
export function elementWeakness(target: UnitState, attacker: UnitState, rules: Ruleset): number {
  const key = `resist-${attacker.element}` as Stat
  const weak = WEAKNESSES.includes(key) ? stat(target, key, rules) : 0
  return clamp(1 + weak, rules.status.elementWeak)
}

/** 来自不利属性的伤害上升（受击方带中高级异常、攻击方克制受击方时才乘）。 */
export const exposedRate = (target: UnitState, rules: Ruleset) => 1 + (rules.status.exposed - 1) * presence(target, EXPOSING)

/** 虚弱加伤＝虚弱效果值（多个取最大）× 异常种类数（同种只算 1，虚弱本身也算）。 */
export function weakBonus(target: UnitState): number {
  let value = 0
  for (const s of target.statuses) if (s.effect === 'ailment' && s.key === 'weak') value = Math.max(value, s.value)
  if (value === 0) return 0
  let kinds = 0
  for (const kind of AILMENTS) kinds += presence(target, [kind])
  return presence(target, ['weak']) * value * kinds
}

/** 攻击方带的雾系异常各自独立判定，任一判定通过即 miss：miss 的概率。 */
export function missChance(attacker: UnitState, rules: Ruleset): number {
  let hit = 1
  for (const s of attacker.statuses) {
    if (s.effect !== 'ailment' || !FOGS.includes(s.key as Ailment)) continue
    hit *= 1 - rules.status.miss[s.key as 'fog' | 'darkness' | 'illusion'] * Math.min(1, weightOf(s))
  }
  return 1 - hit
}

/** 雾系的各条 miss 概率（真实结算按顺序逐条掷骰）。 */
export const missRolls = (attacker: UnitState, rules: Ruleset): number[] =>
  attacker.statuses.filter((s) => s.effect === 'ailment' && FOGS.includes(s.key as Ailment)).map((s) => rules.status.miss[s.key as 'fog' | 'darkness' | 'illusion'])

/** 回合结算时的毒系掉血量＝round（各条比例之和［合计上限］× 最大 HP）［单次上限］。 */
export function poisonDamage(u: UnitState, rules: Ruleset): number {
  let rate = 0
  for (const s of u.statuses) {
    if (s.effect !== 'ailment' || !POISONS.includes(s.key as Ailment)) continue
    rate += s.value > 0 ? s.value : rules.status.poison[s.key as 'poison' | 'burn' | 'curse']
  }
  if (rate === 0) return 0
  return Math.min(rules.status.poisonMax, Math.round(Math.min(rules.status.poisonCap, rate) * u.maxHp))
}

/** 某一方此刻的回合计数（施加物按它到期）。 */
export const counterOf = (state: PackState, side: Side) => (side === 'ally' ? state.turn : state.enemyTurn)

/** 剩余回合（界面角标）：施加方的计数还差几次到期。 */
export const turnsLeft = (state: PackState, s: Status) => Math.max(0, s.expires - counterOf(state, s.by))
