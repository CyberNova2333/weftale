// Q111 场景化属性、限回合结果与真实统计；全部使用原创合成数值。
import { describe, expect, it } from 'vitest'
import { ENCOUNTER, RULESET, UNITS, lookup } from '../helpers/battle-pack'
import { validateEncounterData, validateRuleset, validateUnit, type Ruleset, type UnitData } from '../../src/core/battle/pack/data'
import { defaultFormula } from '../../src/core/battle/pack/defaults'
import { frameOf, roundEnd, type Engine, type Slots } from '../../src/core/battle/pack/engine'
import { hurt } from '../../src/core/battle/pack/kit'
import { setupState, unitOf, type PackState } from '../../src/core/battle/pack/state'
import { resolveAttack } from '../../src/core/battle/pack/strike'
import { searchAi } from '../../src/core/battle/pack/ai'

const slots: Slots = { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }
const engine = (state: PackState, expected = false): Engine => ({ state, random: 7, expected, slots, ai: (i, impl) => impl(i), defaultAi: searchAi })

function damage(ruleset: Ruleset, actor: Partial<UnitData> = {}, defender: Partial<UnitData> = {}, variable = false) {
  const state = setupState(ENCOUNTER, {
    ...lookup({ 'test:ember': { ...UNITS['test:ember']!, ...actor }, 'test:slime': { ...UNITS['test:slime']!, ...defender } }),
    ruleset: () => ruleset,
  })
  if (variable) unitOf(state, 'a0')!.statuses.push({ effect: 'enhance', key: 'variable', value: 0, by: 'ally', expires: 99 })
  state.current = { actor: 'a0', kind: 'gather', target: 'e0', hitCells: { e0: [4] }, position: 0, combo: 0, chain: -1, relayDamage: 0, expected: true, ...(variable ? { rolls: { targets: { e0: { crit: 0, ignoreDef: 0, variable: 1, ignoreCut: 0 } }, linear: {} } } : {}) }
  return defaultFormula({ frame: frameOf(state, 1), action: { kind: 'immediate', action: {} }, actor: 'a0', targets: ['e0'] }).events[0]!.amount
}

describe('场景化属性关系', () => {
  const ruleset: Ruleset = { ...RULESET, element: { advantage: 2, disadvantage: 0.5, neutral: 0.75, none: 1.1, boostedAdvantage: 3.2 } }

  it('分别计算克制、属性强化、非克制与无属性', () => {
    expect(damage(ruleset)).toBe(11600)
    expect(damage(ruleset, { elementalBoost: true })).toBe(18560)
    expect(damage(ruleset, {}, { element: 'dark' })).toBe(4350)
    expect(damage(ruleset, { element: 'none' }, { element: 'dark' })).toBe(6380)
    expect(damage(RULESET)).toBe(8119)
  })

  it('全属性有利走克制与属性强化；非克制不套用强化系数', () => {
    expect(damage(ruleset, { elementalBoost: true }, { element: 'dark' }, true)).toBe(18560)
    expect(damage(ruleset, { elementalBoost: true }, { element: 'dark' })).toBe(4350)
  })

  it('校验新字段并拒绝未知项', () => {
    expect(validateRuleset(ruleset)).toBeUndefined()
    expect(validateRuleset({ ...RULESET, element: { ...RULESET.element, neutral: -1 } })).toContain('0–100')
    expect(validateRuleset({ ...RULESET, element: { ...RULESET.element, other: 1 } })).toContain('不认识的字段')
    expect(validateUnit({ ...UNITS['test:ember']!, elementalBoost: true })).toBeUndefined()
    expect(validateUnit({ ...UNITS['test:ember']!, elementalBoost: 1 })).toContain('布尔值')
  })
})

describe('统计与限回合结果', () => {
  function strike(expected: boolean, barrier = true) {
    const state = setupState(ENCOUNTER, lookup())
    if (barrier) unitOf(state, 'e0')!.statuses.push({ effect: 'enhance', key: 'barrier', value: 3000, by: 'enemy', expires: 99 })
    const e = engine(state, expected)
    resolveAttack(e, { actor: unitOf(state, 'a0')!, kind: 'gather', target: 'e0', position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false })
    return e
  }

  it('伤害统计扣除屏障且不超过剩余 HP；毒与推演不计入', () => {
    const e = strike(false)
    expect(e.state.stats.damage).toBe(strike(false, false).state.stats.damage - 3000)
    const before = e.state.stats.damage
    hurt(e, unitOf(e.state, 'e0')!, 10, 'poison')
    expect(e.state.stats.damage).toBe(before)
    unitOf(e.state, 'e0')!.hp = 100
    resolveAttack(e, { actor: unitOf(e.state, 'a0')!, kind: 'gather', target: 'e0', position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false })
    expect(e.state.stats.damage).toBe(before + 100)
    expect(strike(true).state.stats.damage).toBe(0)
  })

  it('onTurnLimit 选择 complete 或保留 lose，缺省不限', () => {
    for (const mode of ['complete', 'lose'] as const) {
      const encounter = { ...ENCOUNTER, turnLimit: 1, onTurnLimit: mode }
      expect(validateEncounterData(encounter)).toBeUndefined()
      const state = setupState(encounter, lookup())
      state.turn = 1
      const e = engine(state)
      roundEnd(e)
      expect(state.outcome).toBe(mode)
      expect(state.log).toContainEqual({ t: 'outcome', outcome: mode })
    }
    expect(validateEncounterData({ ...ENCOUNTER, onTurnLimit: 'other' })).toContain('onTurnLimit')
  })
})
