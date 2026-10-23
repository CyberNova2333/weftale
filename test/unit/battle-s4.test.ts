// S4 数据边界：主动／被动能力、开场 MP 与规则表内联数据。
import { describe, expect, it } from 'vitest'
import { ENCOUNTER, RULESET, UNITS, lookup } from '../helpers/battle-pack'
import { validateUnit } from '../../src/core/battle/pack/data'
import { setupState, unitOf } from '../../src/core/battle/pack/state'
import { createPipeline, setupBattle, type PackDeps } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import { dispatch, readSpec } from '../../src/core/battle/runtime'
import { enemyAct, enemyOptions, enemySettle, roundEnd, type Engine, type Slots } from '../../src/core/battle/pack/engine'
import { resolveAttack } from '../../src/core/battle/pack/strike'

const skill = {
  id: 'ward',
  cooldown: 2,
  target: 'self',
  effects: [{ effect: 'enhance', kind: 'barrier', value: 1200, turns: 2, to: 'self' }],
} as const

const passive = {
  id: 'opening-guard',
  trigger: 'battle-start',
  effects: [{ effect: 'enhance', kind: 'barrier', value: 800, turns: 2, to: 'self' }],
} as const

const s4Unit = {
  ...UNITS['test:ember']!,
  skills: [{
    id: 'weaken',
    cooldown: 2,
    target: 'targets',
    effects: [{ effect: 'debuff', stat: 'atk', value: 0.1, turns: 2, to: 'targets' }],
  }],
  passives: [passive],
} as const

const slots: Slots = { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }
const deps: PackDeps = { lookup: lookup({ 'test:ember': s4Unit }), slots, ai: (i, impl) => impl(i), defaultAi: searchAi }

describe('S4 数据', () => {
  it('敌方单体技能可选其他存活队友，倒下的单位不是候选', () => {
    const state = setupState(ENCOUNTER, lookup({ 'test:slime': { ...UNITS['test:slime']!, skills: [{ ...skill, target: 'target' }] } }))
    unitOf(state, 'e2')!.hp = 0
    const options = enemyOptions(state, unitOf(state, 'e0')!).filter((m) => 'skill' in m)
    expect(options).toContainEqual({ skill: 'ward', target: 'e1' })
    expect(options).not.toContainEqual({ skill: 'ward', target: 'e2' })
  })

  it.each(['pierce', 'finisher'] as const)('%s 的行动前被动包含全部目标，且在伤害前生效', (kind) => {
    const state = setupState(ENCOUNTER, lookup({ 'test:ember': {
      ...UNITS['test:ember']!,
      passives: [{ id: 'opening', trigger: 'before-action', effects: [{ effect: 'buff', stat: 'def', value: 0.1, turns: 2, to: 'targets' }] }],
    }, 'test:slime': { ...UNITS['test:slime']!, hp: 100000 }, 'test:shade': { ...UNITS['test:shade']!, hp: 100000 } }))
    const e: Engine = { state, random: 7, expected: false, slots, ai: (i, impl) => impl(i), defaultAi: searchAi }
    resolveAttack(e, { actor: unitOf(state, 'a0')!, kind, direction: 'row', target: 'e0', position: 0, combo: 0, chain: 0, relayDamage: 0, leadGather: false })
    for (const id of ['a0', 'e0', 'e1', 'e2']) expect(unitOf(state, id)!.statuses).toContainEqual(expect.objectContaining({ effect: 'buff', key: 'def' }))
    expect(state.log.findIndex((l) => l.t === 'passive')).toBeLessThan(state.log.findIndex((l) => l.t === 'damage'))
  })

  it.each(['together', 'split'] as const)('%s 结算先清除到期异常，再触发回合被动与递减冷却', (mode) => {
    const source = lookup({ 'test:slime': {
      ...UNITS['test:slime']!, skills: [skill],
      passives: [{ id: 'mend', trigger: 'round-end', effects: [{ effect: 'support', kind: 'heal', value: 0.1, to: 'self' }] }],
    } })
    const state = setupState(ENCOUNTER, { ...source, ruleset: () => ({ ...RULESET, status: { ...RULESET.status, settle: mode } }) })
    state.turn = state.enemyTurn = 1
    const owner = unitOf(state, 'e0')!
    owner.hp = 1000
    owner.skills[0]!.remaining = 2
    owner.statuses.push({ effect: 'ailment', key: 'curse', value: 0.1, by: 'enemy', expires: 2 })
    const e: Engine = { state, random: 7, expected: false, slots, ai: (i, impl) => impl(i), defaultAi: searchAi }
    if (mode === 'split') enemySettle(e)
    else roundEnd(e)
    expect(owner.hp).toBe(1000 + owner.maxHp * 0.1)
    expect(owner.skills[0]!.remaining).toBe(1)
  })

  it('接受单位内联技能、被动能力与开场 MP', () => {
    const unit = { ...UNITS['test:ember']!, initialMp: 12.5, skills: [skill], passives: [passive] }
    expect(validateUnit(unit)).toBeUndefined()
    const state = setupState({
      ...ENCOUNTER,
      allies: [{ ...ENCOUNTER.allies[0]!, initialMp: 20 }, ...ENCOUNTER.allies.slice(1)],
    }, lookup({ 'test:ember': unit }))
    const ember = unitOf(state, 'a0')!
    expect(ember.mp10).toBe(200)
    expect(ember.skills).toEqual([{ ...skill, remaining: 0 }])
    expect(ember.passives).toEqual([passive])
  })

  it('拒绝重复能力名、非法目标与不适用的 when／receiver', () => {
    expect(validateUnit({ ...UNITS['test:ember']!, skills: [skill, skill] })).toContain('不能重复')
    expect(validateUnit({ ...UNITS['test:ember']!, skills: [{ ...skill, target: 'bad' }] })).toContain('target')
    expect(validateUnit({
      ...UNITS['test:ember']!,
      skills: [{ ...skill, effects: [{ ...skill.effects[0], when: 'before' }] }],
    })).toContain('when')
    expect(validateUnit({
      ...UNITS['test:ember']!,
      passives: [{ ...passive, effects: [{ ...passive.effects[0], to: 'receiver' }] }],
    })).toContain('receiver')
  })

  it('遭遇侧的开场 MP 覆盖单位默认值并受 MP 上限约束', () => {
    const unit = { ...UNITS['test:ember']!, initialMp: 12.5 }
    const state = setupState({
      ...ENCOUNTER,
      allies: [{ ...ENCOUNTER.allies[0]!, initialMp: 999 }, ...ENCOUNTER.allies.slice(1)],
    }, lookup({ 'test:ember': unit }))
    expect(unitOf(state, 'a0')!.mp10).toBe(unitOf(state, 'a0')!.mpCap10)
  })

  it('规则表保留 S4 的技能状态权重入口', () => {
    expect(RULESET.ai.status.control).toBeGreaterThan(0)
  })

  it('主动技能首回合可用，范围按声明展开，使用后冷却且不推进整回合', () => {
    const start = readSpec(setupBattle(ENCOUNTER, 7, deps))
    const before = start.frame.data as any
    expect((before.units.find((u: any) => u.id === 'a0')!.statuses)).toContainEqual(expect.objectContaining({ key: 'barrier' }))
    const next = dispatch(start, { kind: 'immediate', action: { unit: 'a0', skill: 'weaken' } }, createPipeline(deps)).runtime
    const state = next.frame.data as any
    expect(state.turn).toBe(1)
    expect(state.log).toContainEqual(expect.objectContaining({ t: 'skill', unit: 'a0', skill: 'weaken', targets: ['e0', 'e1', 'e2'] }))
    expect(state.units.find((u: any) => u.id === 'a0')!.skills[0].remaining).toBe(2)
    expect(state.units.filter((u: any) => u.side === 'enemy').every((u: any) => u.statuses.some((s: any) => s.key === 'atk' && s.effect === 'debuff'))).toBe(true)
  })

  it('整回合结算只递减冷却，冷却未归零时拒绝再次使用', () => {
    const start = readSpec(setupBattle(ENCOUNTER, 8, deps))
    const pipeline = createPipeline(deps)
    const used = dispatch(start, { kind: 'immediate', action: { unit: 'a0', skill: 'weaken' } }, pipeline).runtime
    const state = used.frame.data as any
    const target = state.units.find((u: any) => u.side === 'enemy' && u.hp > 0).id
    const afterTurn = dispatch(used, { kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target })) }, pipeline).runtime
    expect((afterTurn.frame.data as any).units.find((u: any) => u.id === 'a0')!.skills[0].remaining).toBe(1)
    expect(() => dispatch(afterTurn, { kind: 'immediate', action: { unit: 'a0', skill: 'weaken' } }, pipeline)).toThrow('冷却')
  })

  it('被动按事件对端提供 target：受伤与倒下时都能把效果落到攻击者', () => {
    const hurt = {
      ...UNITS['test:ember']!,
      passives: [{ id: 'hurt', trigger: 'on-damaged', effects: [{ effect: 'debuff', stat: 'atk', value: 0.2, turns: 1, to: 'target' }] }],
    } as const
    const down = {
      ...UNITS['test:slime']!,
      passives: [{ id: 'down', trigger: 'on-down', effects: [{ effect: 'debuff', stat: 'atk', value: 0.3, turns: 1, to: 'target' }] }],
    } as const
    const state = setupState(ENCOUNTER, lookup({ 'test:ember': hurt, 'test:slime': down }))
    const e: Engine = { state, random: 7, expected: true, slots, ai: (i, impl) => impl(i), defaultAi: searchAi }
    const attacker = unitOf(state, 'e0')!
    enemyAct(e, attacker, { card: 0, target: 'a0' })
    expect(attacker.statuses.some((s) => s.effect === 'debuff' && s.key === 'atk')).toBe(true)

    const victim = unitOf(state, 'e0')!
    victim.hp = 1
    resolveAttack(e, { actor: unitOf(state, 'a0')!, kind: 'gather', target: victim.id, position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false })
    expect(unitOf(state, 'a0')!.statuses.some((s) => s.effect === 'debuff' && s.key === 'atk')).toBe(true)
  })

  it('被控制或技能封印时不能用主动技能：玩家提交被拒，敌方的合法行动里也没有（Q105）', () => {
    const start = readSpec(setupBattle(ENCOUNTER, 7, deps))
    const pipeline = createPipeline(deps)
    const stunned = structuredClone(start)
    ;(stunned.frame.data as any).units.find((u: any) => u.id === 'a0').statuses.push({ effect: 'ailment', key: 'stun', value: 0, by: 'enemy', expires: 99 })
    expect(() => dispatch(stunned, { kind: 'immediate', action: { unit: 'a0', skill: 'weaken' } }, pipeline)).toThrow('被控制')
    const sealed = structuredClone(start)
    ;(sealed.frame.data as any).units.find((u: any) => u.id === 'a0').statuses.push({ effect: 'ailment', key: 'skill-seal', value: 0, by: 'enemy', expires: 99 })
    expect(() => dispatch(sealed, { kind: 'immediate', action: { unit: 'a0', skill: 'weaken' } }, pipeline)).toThrow('封印')
    const foe = { ...UNITS['test:slime']!, skills: [{ ...skill, target: 'self' }] } as const
    const state = setupState(ENCOUNTER, lookup({ 'test:slime': foe }))
    const e0 = unitOf(state, 'e0')!
    expect(enemyOptions(state, e0).some((m) => 'skill' in m)).toBe(true)
    e0.statuses.push({ effect: 'ailment', key: 'charm', value: 0, by: 'ally', expires: 99 })
    expect(enemyOptions(state, e0).some((m) => 'skill' in m)).toBe(false)
  })

  it('技能与被动能力的显示名可选（1–32 字）；被动触发时记一条 passive（Q105）', () => {
    expect(validateUnit({ ...UNITS['test:ember']!, skills: [{ ...skill, name: '守护' }], passives: [{ ...passive, name: '开场护盾' }] })).toBeUndefined()
    expect(validateUnit({ ...UNITS['test:ember']!, skills: [{ ...skill, name: ' ' }] })).toContain('name')
    expect(validateUnit({ ...UNITS['test:ember']!, passives: [{ ...passive, name: 'x'.repeat(33) }] })).toContain('name')
    const start = setupBattle(ENCOUNTER, 7, deps)
    expect((start.data as any).log).toContainEqual({ t: 'passive', unit: 'a0', passive: 'opening-guard' })
  })
})
