// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 三个机制插槽的默认实现（附录 D Q94）：行动顺序、目标、伤害。
// 规则项把它们作为插槽的默认值交出去，Mod 可整体替换（Q96 验收）。伤害公式里要掷骰的几项（暴击、无视防御、全属性有利、
// 无视伤害削减、非必定的线性叠加强化状态）由引擎事先判定好放在 current.rolls 里（Q100），公式本身只做浮动一次掷骰。
import { nextRandom } from '../../../shared/random'
import type { BattleEvent, FormulaInput, TargetingInput, TurnOrderInput } from '../mechanisms'
import type { Element } from './data'
import { unitOf, type PackState, type UnitState } from './state'
import { anyAilment, atkRate, defRate, elementWeakness, exposedRate, linearSum, stat, weakBonus } from './status'

const BEATS: Readonly<Record<Element, readonly Element[]>> = {
  fire: ['wood'], wood: ['water'], water: ['fire'], light: ['dark'], dark: ['light'], none: [],
}

/** 克制 1、被克 −1、无关 0。 */
export const matchup = (attacker: Element, defender: Element) => (BEATS[attacker].includes(defender) ? 1 : BEATS[defender].includes(attacker) ? -1 : 0)

/** 敌方按站位从前到后（格号从小到大）行动。 */
export function defaultTurnOrder(input: TurnOrderInput): { order: string[] } {
  const state = input.frame.data as unknown as PackState
  return { order: [...input.units].sort((a, b) => unitOf(state, a)!.cell - unitOf(state, b)!.cell) }
}

const row = (cell: number) => Math.floor(cell / 3)
const col = (cell: number) => cell % 3

/** 范围与目标实际占位求交；返回的格号按升序排列（Q109）。 */
export function coveredCells(current: PackState['current'], target: UnitState, origin: number): number[] {
  const shape = current?.kind === 'pierce' ? current.direction : current?.range
  return target.cells.filter((cell) => {
    switch (shape) {
      case 'row': return row(cell) === row(origin)
      case 'column': return col(cell) === col(origin)
      case 'slash': return row(cell) + col(cell) === row(origin) + col(origin)
      case 'backslash': return row(cell) - col(cell) === row(origin) - col(origin)
      case 'all': return true
      default: return cell === origin
    }
  })
}

/** 目标：指定目标已倒下时取核心格号最小的存活单位；范围按选中格与实际占位展开。 */
export function defaultTargeting(input: TargetingInput): { targets: string[] } {
  const state = input.frame.data as unknown as PackState
  const current = state.current!
  const candidates = input.candidates.map((id) => unitOf(state, id)!).sort((a, b) => a.cell - b.cell)
  if (candidates.length === 0) return { targets: [] }
  const picked = candidates.find((u) => u.id === current.target) ?? candidates[0]!
  const origin = picked.id === current.target ? current.targetCell ?? picked.cell : picked.cell
  if (!picked.cells.includes(origin)) throw new Error('目标格不属于该单位的占位')
  return { targets: candidates.filter((u) => coveredCells(current, u, origin).length > 0).map((u) => u.id) }
}

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v))

/** 四个判定（无视防御、全属性有利、无视伤害削减、暴击）成立与否的各种组合及其概率；真实结算里只有一种组合。 */
function combos(flags: readonly [number, number, number, number]): Array<{ readonly p: number; readonly on: readonly boolean[] }> {
  const [f0, f1, f2, f3] = flags
  if ((f0 === 0 || f0 === 1) && (f1 === 0 || f1 === 1) && (f2 === 0 || f2 === 1) && (f3 === 0 || f3 === 1)) {
    return [{ p: 1, on: [f0 === 1, f1 === 1, f2 === 1, f3 === 1] }]
  }
  const out: Array<{ p: number; on: boolean[] }> = []
  for (let mask = 0; mask < 16; mask++) {
    let p = 1
    const on = flags.map((f, i) => {
      const bit = (mask >> i) & 1
      p *= bit ? f : 1 - f
      return bit === 1
    })
    if (p > 0) out.push({ p, on })
  }
  return out
}

/**
 * 伤害分级公式：
 * 基础伤害＝有效 ATK − 有效 DEF / defDivisor（无视防御时有效 DEF 为 0）；
 * 普通攻击＝基础伤害（下限）× 卡型系数 × 属性系数 × 通用加伤；秘技／化身技、反击／追击＝（基础伤害 × 各自系数）（下限）× 属性系数 × 通用加伤；
 * 通用加伤＝1 ＋ 各种伤害增益 ＋ 伤害上升类 − 伤害削减类（无视伤害削减时为 0）＋ 虚弱加伤（区间），暴击时 ≤1 乘、>1 加；
 * 最终伤害＝（理论伤害（下限）× 随机浮动）（上限）＋ 受伤害上升（上限），再限定在上限之内。屏障在引擎里扣。
 */
export function defaultFormula(input: FormulaInput, expected?: boolean): { events: BattleEvent[]; random?: { algorithm: 'mulberry32'; state: number } } {
  const state = input.frame.data as unknown as PackState
  const r = state.ruleset
  const current = state.current!
  const preview = expected ?? current.expected
  const actor = unitOf(state, input.actor)!
  const linear = current.rolls?.linear
  let random = input.frame.random.state
  let used = false
  const events: BattleEvent[] = []
  for (const id of input.targets) {
    const target = unitOf(state, id)!
    const special = current.kind === 'finisher' || current.kind === 'avatar'
    const extra = current.kind === 'counter' || current.kind === 'chase'
    const effAtk = actor.atk * atkRate(actor, r)
    const cells = current.hitCells?.[id] ?? [target.cell]
    for (const cell of cells) {
      const roll = current.rolls?.cells?.[`${id}:${cell}`] ?? current.rolls?.targets[id] ?? { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 }
      const effDef = (target.cellDef[String(cell)] ?? target.def) * defRate(target, r)
      const amountWith = (ignoreDef: boolean) => {
        const raw = effAtk - (ignoreDef ? 0 : effDef) / r.damage.defDivisor
        if (special) {
          const own = current.kind === 'avatar' ? actor.avatar!.coefficient : actor.finisher!.coefficient
          const chain = current.chain >= 0 ? r.finisherChain[Math.min(current.chain, 2)]! : 1
          return Math.max(r.damage.baseMin, raw * own * Math.max(0, 1 + stat(actor, 'finisher-damage', r)) * chain) * (r.modifiers?.damage?.finisher ?? 1)
        }
        if (extra) return Math.max(r.damage.baseMin, raw * (current.coefficient ?? 1)) * (r.modifiers?.damage?.extra ?? 1)
        const kind = current.kind as 'gather' | 'pierce' | 'build'
        let coefficient = r.cardBase[kind][current.combo]! * (1 + (actor.cardBonus[kind] ?? 0))
        if (kind === 'pierce') coefficient *= r.piercePosition[current.position]!
        const built = actor.stacks > 0 && kind !== 'build'
        if (built) {
          const table = kind === 'gather' ? r.build.gatherDamage : r.build.pierceDamage
          coefficient *= Math.min(r.build.damageCap, table[actor.stacks - 1]! * Math.max(0, 1 + stat(actor, 'built-damage', r))) * (r.modifiers?.damage?.built ?? 1)
        }
        const cardWeak = 1 + (kind === 'pierce' ? stat(target, 'pierce-taken', r) : 0) + (built ? stat(target, 'built-taken', r) : 0)
        coefficient *= clamp(cardWeak, r.status.cardWeak)
        return Math.max(r.damage.baseMin, raw) * coefficient * (r.modifiers?.damage?.card ?? 1)
      }
      const m = matchup(actor.element, target.element)
      // 全属性有利按克制计；属性强化完整系数、非克制与无属性分别由规则表表达（Q111）。
      const elementWith = (variable: boolean) => {
        const mm = variable ? 1 : m
        const base = mm > 0
          ? (actor.elementalBoost && r.element.boostedAdvantage !== undefined ? r.element.boostedAdvantage : r.element.advantage) * exposedRate(target, r)
          : mm < 0 ? r.element.disadvantage : actor.element === 'none' ? r.element.none ?? 1 : r.element.neutral ?? 1
        return base * elementWeakness(target, actor, r)
      }
      const kindDamage = current.kind === 'pierce' ? stat(actor, 'pierce-damage', r)
        : current.kind === 'build' ? stat(actor, 'build-card-damage', r)
          : current.kind === 'avatar' ? stat(actor, 'avatar-damage', r) : 0
      const ups = linearSum(actor, 'damage-up', linear)
        + linearSum(actor, 'damage-up-ailing', linear) * anyAilment(target) * (cell === target.cell ? 1 : 0)
        + linearSum(actor, 'damage-up-tag', linear, (s) => s.tag !== undefined && target.tags.includes(s.tag))
      const kindCut = current.kind === 'gather' ? 'cut-gather' : current.kind === 'pierce' ? 'cut-pierce' : special ? 'cut-finisher' : undefined
      const cuts = linearSum(target, 'damage-cut', linear)
        + (kindCut ? linearSum(target, kindCut, linear) : 0)
        + (actor.element === 'none' ? 0 : linearSum(target, `cut-${actor.element}`, linear))
      const generalWith = (ignoreCut: boolean, crit: boolean) => {
        const g = clamp(1 + stat(actor, 'damage', r) + kindDamage + current.relayDamage + ups - (ignoreCut ? 0 : cuts) + weakBonus(target), r.status.general)
        if (!crit) return g
        return g <= 1 ? g * r.status.crit.multiply : g + r.status.crit.add
      }
      let theoretical = 0
      for (const { p, on } of combos([roll.ignoreDef, roll.variable, roll.ignoreCut, roll.crit])) {
        theoretical += p * Math.max(r.damage.theoreticalMin, amountWith(on[0]!) * elementWith(on[1]!) * generalWith(on[2]!, on[3]!))
      }
      const [lo, hi] = r.damage.variance
      let variance: number
      if (preview) {
        variance = (lo + hi) / 2
      } else {
        const next = nextRandom(random)
        random = next.state
        used = true
        variance = lo + (hi - lo) * next.value
      }
      const dealt = Math.min(r.damage.max, Math.floor(theoretical * variance))
      const taken = Math.floor(Math.min(r.status.damageTakenMax, stat(target, 'damage-taken', r)))
      const tags = [
        ...(roll.crit === 1 && !preview ? ['crit'] : []),
        ...(target.cells.length > 1 ? [`cell:${cell}`] : []),
      ]
      events.push({ type: 'damage', target: id, amount: Math.min(r.damage.max, dealt + taken), ...(tags.length > 0 ? { tags } : {}) })
    }
  }
  return used ? { events, random: { algorithm: 'mulberry32', state: random } } : { events }
}
