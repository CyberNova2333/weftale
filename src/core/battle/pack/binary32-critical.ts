// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 单格普通攻击的暴击与一次性防守。校验开战定义和实际条目，区分真实取样与推演权重。
import { validatePassive, type PassiveAbility } from './data'
import type { FormulaInput } from '../mechanisms'
import { consume } from './kit'
import { enhances, turnsLeft } from './status'
import type { AttackRolls, PackState, Side, UnitState } from './state'

type CriticalKind = 'crit' | 'crit-guard'
const statusFields = new Set(['effect', 'key', 'value', 'by', 'expires', 'origin', 'chance', 'times', 'weight'])

export function requireDomain(ok: boolean, message: string): asserts ok {
  if (!ok) throw new Error('binary32-basic：' + message)
}

/** before 可以改变待计算的数值；已经消费的抽样与本击身份由调用方保留。 */
export function checkBinary32Preparation(original: FormulaInput, adjusted: FormulaInput, hasPassives: boolean): void {
  const state = adjusted?.frame?.data as unknown as PackState | undefined
  requireDomain((state?.units?.some(u => u.passives?.length > 0) ?? false) === hasPassives, 'before 不得改变本击的暴击取样路径')
  if (!hasPassives) return
  requireDomain(adjusted.frame?.random?.algorithm === original.frame.random.algorithm &&
    adjusted.frame.random.state === original.frame.random.state, 'before 改写了本击的随机游标')
  const prior = (original.frame.data as unknown as PackState).current!
  const next = state?.current
  requireDomain(next != null && adjusted.actor === original.actor && next.actor === prior.actor &&
    next.target === prior.target && next.targetCell === prior.targetCell && next.expected === prior.expected &&
    next.rolls?.varianceWord === prior.rolls!.varianceWord && adjusted.targets?.length === original.targets.length &&
    original.targets.every((id, i) => adjusted.targets[i] === id &&
      next.rolls?.targets?.[id]?.crit === prior.rolls!.targets[id]?.crit &&
      next.hitCells?.[id]?.length === prior.hitCells?.[id]?.length &&
      (prior.hitCells?.[id] ?? []).every((cell, j) => next.hitCells?.[id]?.[j] === cell)),
    'before 改写了本击已确定的目标、模式、浮动字或暴击判定')
}

export function validateCriticalEffects(id: string, side: Side, passives: unknown[], statuses: unknown[], expected: boolean, split: boolean): void {
  const definitions = new Map<CriticalKind, { chance: number; expires: number }>()
  const ids = new Set<string>()
  for (const [i, value] of passives.entries()) {
    const label = `${id}.passives[${i}]`
    const problem = validatePassive(value, label)
    requireDomain(problem === undefined, problem ?? label)
    const passive = value as PassiveAbility
    requireDomain(passive.trigger === 'battle-start' && !ids.has(passive.id), label + ' 须为标识唯一的开战被动')
    ids.add(passive.id)
    for (const [j, effect] of passive.effects.entries()) {
      const at = `${label}.effects[${j}]`
      requireDomain(effect.effect === 'enhance' && (effect.kind === 'crit' || effect.kind === 'crit-guard') &&
        effect.to === 'self' && effect.when === undefined && effect.parameter === undefined, at + ' 只接受自身暴击或暴击防守')
      requireDomain(effect.kind === 'crit' || effect.times === 1, at + '.times 须为一次')
      const chance = effect.chance ?? 1
      requireDomain(Math.round(chance * 1000) / 1000 === chance, at + '.chance 须为整数千分位')
      requireDomain(!definitions.has(effect.kind), at + ' 的 ' + effect.kind + ' 候选重复')
      definitions.set(effect.kind, { chance, expires: (split && side === 'enemy' ? 0 : 1) + effect.turns })
    }
  }
  const seen = new Set<CriticalKind>()
  for (const [i, value] of statuses.entries()) {
    const at = `${id}.statuses[${i}]`
    requireDomain(value !== null && typeof value === 'object' && !Array.isArray(value), at + ' 须为状态对象')
    const s = value as Record<string, unknown>
    requireDomain(Object.keys(s).every(k => statusFields.has(k)) && s.effect === 'enhance' &&
      (s.key === 'crit' || s.key === 'crit-guard') && s.origin === 'passive' && s.by === side && s.value === 0, at + ' 只接受本方开战被动产生的暴击或防守状态')
    const def = definitions.get(s.key)
    requireDomain(def !== undefined && !seen.has(s.key) && def.chance === (s.chance === undefined ? 1 : s.chance) && def.expires === s.expires, at + ' 与开战定义不符或候选重复')
    seen.add(s.key)
    requireDomain(s.key === 'crit' ? s.times === undefined : s.times === 0 || s.times === 1, at + '.times 不合格')
    requireDomain(s.weight === undefined || (expected && s.key === 'crit-guard' && typeof s.weight === 'number' &&
      s.weight >= 0 && s.weight <= 1), at + '.weight 仅用于推演中的防守存续概率')
  }
}

function passes(word: number, chance: number): boolean {
  const fraction = Math.fround(Math.fround(word) * 2 ** -32)
  return Math.trunc(Math.fround(fraction * 1000)) < Math.round(chance * 1000)
}

/** 调用者已校验这两个单位的支持域。概率失败保留次数，推演只改候选副本。 */
export function rollBinary32Critical(state: PackState, actor: UnitState, target: UnitState, expected: boolean, takeWord: () => number): AttackRolls {
  const active = (u: UnitState, kind: CriticalKind) => enhances(u, kind).find(({ s }) => turnsLeft(state, s) > 0)
  const varianceWord = expected ? undefined : takeWord()
  const attack = active(actor, 'crit')
  let crit = 0
  if (attack) {
    const chance = attack.s.chance ?? 1
    crit = expected ? chance : Number(passes(takeWord(), chance))
    const guard = crit > 0 ? active(target, 'crit-guard') : undefined
    if (guard) {
      const chance = guard.s.chance ?? 1
      if (expected) {
        const available = guard.s.weight ?? 1
        const blocked = available * crit * chance
        crit -= blocked
        const left = available - blocked
        if (left > 0) target.statuses[guard.i] = { ...guard.s, weight: left }
        else consume(target, guard.i)
      } else if (passes(takeWord(), chance)) {
        consume(target, guard.i)
        crit = 0
      }
    }
  }
  return {
    ...(varianceWord === undefined ? {} : { varianceWord }),
    targets: { [target.id]: { crit, ignoreDef: 0, variable: 0, ignoreCut: 0 } }, linear: {},
  }
}
