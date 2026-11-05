// S5 首批（Q109）：多格占位、逐格伤害与 MP、单位级判定次数，以及两种结算场景的合成修正。
import { describe, expect, it } from 'vitest'
import { ENCOUNTER, RULESET, UNITS, lookup } from '../helpers/battle-pack'
import { validateEncounterData, validateRuleset, type Ruleset } from '../../src/core/battle/pack/data'
import { coveredCells, defaultFormula, defaultTargeting } from '../../src/core/battle/pack/defaults'
import { checkPicks, frameOf, type Engine, type Slots } from '../../src/core/battle/pack/engine'
import { setupState, unitOf, type PackState } from '../../src/core/battle/pack/state'
import { resolveAttack } from '../../src/core/battle/pack/strike'
import { searchAi } from '../../src/core/battle/pack/ai'
import type { Status } from '../../src/core/battle/pack/effects'

const slots: Slots = { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }
const engine = (state: PackState, expected = true): Engine => ({ state, random: 7, expected, slots, ai: (i, impl) => impl(i), defaultAi: searchAi })
const MULTI = {
  ...ENCOUNTER,
  enemies: [{ unit: 'test:slime', cell: 4, cells: [4, 1, 5], cellDef: { '1': 0, '4': 2000, '5': 4000 } }],
}
const enhance = (key: string, value: number): Status => ({ effect: 'enhance', key, value, by: 'ally', expires: 99 })

function attack(state: PackState) {
  const e = engine(state)
  resolveAttack(e, { actor: unitOf(state, 'a0')!, kind: 'pierce', direction: 'column', target: 'e0', targetCell: 4, position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false })
  return e
}

function formula(state: PackState) {
  state.current = { actor: 'a0', kind: 'pierce', direction: 'column', target: 'e0', targetCell: 4, hitCells: { e0: [1, 4] }, position: 0, combo: 0, chain: -1, relayDamage: 0, expected: true }
  return defaultFormula({ frame: frameOf(state, 1), action: { kind: 'immediate', action: {} }, actor: 'a0', targets: ['e0'] }).events
}

describe('S5 多格数据与目标', () => {
  it('核心格保留在 cell，占位升序入状态；双方镜像棋盘可用同格号', () => {
    expect(validateEncounterData(MULTI)).toBeUndefined()
    const state = setupState(MULTI, lookup())
    expect(unitOf(state, 'e0')!.cell).toBe(4)
    expect(unitOf(state, 'e0')!.cells).toEqual([1, 4, 5])
    expect(unitOf(state, 'e0')!.cellDef).toEqual({ '1': 0, '4': 2000, '5': 4000 })
    expect(unitOf(state, 'a0')!.cells).toEqual([4])
  })

  it('拒绝缺核心格、同侧重叠、我方多格与占位外防御', () => {
    expect(validateEncounterData({ ...MULTI, enemies: [{ ...MULTI.enemies[0]!, cells: [1, 5] }] })).toContain('核心格')
    expect(validateEncounterData({ ...MULTI, enemies: [...MULTI.enemies, { unit: 'test:shade', cell: 5 }] })).toContain('站位重复')
    expect(validateEncounterData({ ...MULTI, allies: [{ ...ENCOUNTER.allies[0]!, cells: [4, 5] }, ...ENCOUNTER.allies.slice(1)] })).toContain('我方')
    expect(validateEncounterData({ ...MULTI, enemies: [{ ...MULTI.enemies[0]!, cellDef: { '2': 100 } }] })).toContain('本次占位')
  })

  it('范围与占位求交；目标格必须属于目标单位', () => {
    const state = setupState(MULTI, lookup())
    state.current = { actor: 'a0', kind: 'pierce', direction: 'column', target: 'e0', targetCell: 4, position: 0, combo: 0, chain: -1, relayDamage: 0, expected: true }
    expect(defaultTargeting({ frame: frameOf(state, 1), action: { kind: 'immediate', action: {} }, actor: 'a0', candidates: ['e0'] }).targets).toEqual(['e0'])
    expect(coveredCells(state.current, unitOf(state, 'e0')!, 4)).toEqual([1, 4])
    state.hand = [{ owner: 'a0', card: 3 }, { owner: 'a1', card: 3 }, { owner: 'a2', card: 4 }]
    expect(() => checkPicks(state, [0, 1, 2].map((hand) => ({ hand, target: 'e0', targetCell: 2 })))).toThrow('目标格')
  })
})

describe('S5 逐格伤害与单位级判定', () => {
  it('逐格防御与事件顺序：只覆盖 1、4 格，伤害归同一单位', () => {
    const events = formula(setupState(MULTI, lookup()))
    expect(events).toEqual([
      { type: 'damage', target: 'e0', amount: 6006, tags: ['cell:1'] },
      { type: 'damage', target: 'e0', amount: 5278, tags: ['cell:4'] },
    ])
  })

  it('异常相关加伤只落核心格', () => {
    const state = setupState(MULTI, lookup())
    unitOf(state, 'a0')!.statuses.push(enhance('damage-up-ailing', 0.5))
    unitOf(state, 'e0')!.statuses.push({ effect: 'ailment', key: 'poison', value: 0.04, by: 'ally', expires: 99 })
    expect(formula(state).map((event) => event.amount)).toEqual([6006, 7917])
  })

  it('屏障按事件依次扣除；共享 HP 与 on-damaged 只按单位结算', () => {
    const state = setupState(MULTI, lookup({ 'test:slime': {
      ...UNITS['test:slime']!,
      passives: [{ id: 'hurt', trigger: 'on-damaged', effects: [{ effect: 'debuff', stat: 'atk', value: 0.2, turns: 1, to: 'target' }] }],
    } }))
    unitOf(state, 'e0')!.statuses.push(enhance('barrier', 3000))
    const e = attack(state)
    expect(unitOf(e.state, 'e0')!.hp).toBe(30000 - (6006 - 3000 + 5278))
    expect(e.state.log.filter((entry) => entry.t === 'passive' && entry.unit === 'e0')).toHaveLength(1)
    expect(unitOf(e.state, 'e0')!.statuses).toEqual([])
  })

  it('共享 HP 归零后余下格不再扣血；倒下通知只出现一次', () => {
    const state = setupState(MULTI, lookup())
    unitOf(state, 'e0')!.hp = 100
    const e = attack(state)
    expect(unitOf(e.state, 'e0')!.hp).toBe(0)
    expect(e.state.log.filter((entry) => entry.t === 'damage' && entry.target === 'e0')).toHaveLength(1)
    expect(e.state.log.filter((entry) => entry.t === 'down' && entry.unit === 'e0')).toHaveLength(1)
  })

  it('保护按整个单位替换，保护者只按核心格承受一次', () => {
    const state = setupState({ ...MULTI, enemies: [...MULTI.enemies, { unit: 'test:shade', cell: 2 }] }, lookup())
    unitOf(state, 'e0')!.hp = 100
    unitOf(state, 'e1')!.statuses.push(enhance('protect', 1))
    const e = attack(state)
    expect(unitOf(e.state, 'e0')!.hp).toBe(100)
    expect(unitOf(e.state, 'e1')!.hp).toBeLessThan(unitOf(e.state, 'e1')!.maxHp)
    expect(e.state.log.filter((entry) => entry.t === 'damage' && entry.target === 'e1')).toHaveLength(1)
    expect(e.state.log.filter((entry) => entry.t === 'protect')).toHaveLength(1)
  })
})

describe('S5 两种结算场景的修正', () => {
  it.each(['together', 'split'] as const)('%s：普通卡修正乘在属性与通用加伤之前', (mode) => {
    const ruleset: Ruleset = { ...RULESET, status: { ...RULESET.status, settle: mode }, modifiers: { damage: { card: 0.5 } } }
    expect(validateRuleset(ruleset)).toBeUndefined()
    const state = setupState(MULTI, { ...lookup(), ruleset: () => ruleset })
    expect(formula(state).map((event) => event.amount)).toEqual([3003, 2639])
  })

  it('秘技修正独立；蓄势修正乘在既有上限之后', () => {
    const specialRules: Ruleset = { ...RULESET, modifiers: { damage: { finisher: 0.8 } } }
    const special = setupState(MULTI, { ...lookup(), ruleset: () => specialRules })
    special.current = { actor: 'a0', kind: 'finisher', target: 'e0', targetCell: 4, hitCells: { e0: [4] }, position: 0, combo: 0, chain: -1, relayDamage: 0, expected: true }
    expect(defaultFormula({ frame: frameOf(special, 1), action: { kind: 'immediate', action: {} }, actor: 'a0', targets: ['e0'] }).events[0]!.amount).toBe(25984)

    const builtRules: Ruleset = { ...RULESET, modifiers: { damage: { built: 2 } } }
    const built = setupState(MULTI, { ...lookup(), ruleset: () => builtRules })
    unitOf(built, 'a0')!.stacks = 15
    built.current = { actor: 'a0', kind: 'pierce', direction: 'column', target: 'e0', targetCell: 4, hitCells: { e0: [4] }, position: 0, combo: 0, chain: -1, relayDamage: 0, expected: true }
    expect(defaultFormula({ frame: frameOf(built, 1), action: { kind: 'immediate', action: {} }, actor: 'a0', targets: ['e0'] }).events[0]!.amount).toBe(47502)
  })

  it('攻击与受击 MP 在既有步骤乘入；普通、弱点与另得受击 MP 都逐格计入', () => {
    const ruleset: Ruleset = { ...RULESET, modifiers: { mp: { attack: 1.2, hit: 0.5 } } }
    const gather = setupState(MULTI, { ...lookup(), ruleset: () => ruleset })
    const ge = engine(gather)
    resolveAttack(ge, { actor: unitOf(gather, 'a0')!, kind: 'gather', target: 'e0', targetCell: 4, position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false })
    expect(unitOf(ge.state, 'a0')!.mp10).toBe(64)
    expect(unitOf(ge.state, 'e0')!.mp10).toBe(17)

    const pierce = setupState(MULTI, { ...lookup(), ruleset: () => ruleset })
    unitOf(pierce, 'a0')!.statuses.push(enhance('pierce-mp', 2))
    unitOf(pierce, 'e0')!.statuses.push(enhance('hit-mp', 5), enhance('weak-hit-mp', 5))
    const pe = attack(pierce)
    expect(unitOf(pe.state, 'e0')!.mp10).toBe(34 + 50 + 50)
    expect(unitOf(pe.state, 'a0')!.mp10).toBe(40)
  })

  it('修正项拒绝未知字段与负数', () => {
    expect(validateRuleset({ ...RULESET, modifiers: { damage: { card: -1 } } })).toContain('0–1000')
    expect(validateRuleset({ ...RULESET, modifiers: { mp: { other: 1 } } })).toContain('不认识的字段')
  })
})

describe('C2 追加攻击修正（Q111）', () => {
  it.each(['counter', 'chase'] as const)('%s 只乘 extra，不影响其他修正项', (kind) => {
    const amount = (ruleset: Ruleset) => {
      const state = setupState(MULTI, { ...lookup(), ruleset: () => ruleset })
      state.current = { actor: 'a0', kind, target: 'e0', hitCells: { e0: [4] }, coefficient: 0.8, position: 0, combo: 0, chain: -1, relayDamage: 0, expected: true }
      return defaultFormula({ frame: frameOf(state, 1), action: { kind: 'immediate', action: {} }, actor: 'a0', targets: ['e0'] }).events[0]!.amount!
    }
    const base = amount(RULESET)
    const modified: Ruleset = { ...RULESET, modifiers: { damage: { extra: 0.5 } } }
    expect(validateRuleset(modified)).toBeUndefined()
    expect(amount(modified)).toBe(Math.floor(base / 2))
    expect(amount({ ...RULESET, modifiers: { damage: { card: 0.5, finisher: 0.5, built: 0.5 } } })).toBe(base)
    expect(validateRuleset({ ...RULESET, modifiers: { damage: { extra: -1 } } })).toContain('0–1000')
  })
})
