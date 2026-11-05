// 冷却加速与 C2 开场例外：独立判定、pending 初始化、零下限、来源限制、到期与两种回合结算。
import { describe, expect, it } from 'vitest'
import { ENCOUNTER, RULESET, UNITS, lookup } from '../helpers/battle-pack'
import { validateEffects, type Origin, type Status } from '../../src/core/battle/pack/effects'
import { setupState, unitOf } from '../../src/core/battle/pack/state'
import { readSkillAction, settleSkills } from '../../src/core/battle/pack/skills'
import { validateRuleset, validateUnit } from '../../src/core/battle/pack/data'
import { enemySettle, roundEnd, type Engine } from '../../src/core/battle/pack/engine'
import { searchAi, score } from '../../src/core/battle/pack/ai'
import { nextRandom } from '../../src/shared/random'

const haste = (chance = 1, origin: Origin = 'active'): Status => ({ effect: 'enhance', key: 'cooldown-haste', chance, value: 0, by: 'ally', expires: 9, origin })
function engine(seed = 7, expected = false, mode: 'together' | 'split' = 'together'): Engine {
  const skills = [4, 2, 0].map((cooldown, i) => ({ id: `s${i}`, cooldown, target: 'self' as const, effects: [] }))
  const source = lookup({ 'test:ember': { ...UNITS['test:ember']!, skills }, 'test:slime': { ...UNITS['test:slime']!, skills } })
  const state = setupState(ENCOUNTER, { ...source, ruleset: () => ({ ...RULESET, status: { ...RULESET.status, settle: mode } }) })
  state.turn = state.enemyTurn = 1
  for (const u of state.units) for (const s of u.skills) s.remaining = s.cooldown
  return { state, random: seed, expected, slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) }, ai: (i, f) => f(i), defaultAi: searchAi }
}
const remaining = (e: Engine, id = 'a0') => unitOf(e.state, id)!.skills.map((s) => s.remaining)

describe('技能冷却加速', () => {
  it('各来源接受概率型强化状态，拒绝额外减量或无效概率', () => {
    const effect = { effect: 'enhance', kind: 'cooldown-haste', chance: 0.5, turns: 3, to: 'self' }
    for (const source of ['skill', 'finisher', 'relay', 'passive'] as const) expect(validateEffects([effect], 'effects', source)).toBeUndefined()
    for (const extra of [{ value: 2 }, { chance: 1.1 }, { chance: -1 }]) expect(validateEffects([{ ...effect, ...extra }], 'effects', 'skill')).toBeTypeOf('string')
  })

  it('两条成功各额外减一，全部技能共用判定且不低于零', () => {
    const e = engine()
    unitOf(e.state, 'a0')!.statuses.push(haste(), haste())
    settleSkills(e, ['ally'])
    expect(remaining(e)).toEqual([1, 0, 0])
    expect(remaining(e, 'e0')).toEqual([4, 2, 0])
    expect(e.state.log).toContainEqual({ t: 'haste', unit: 'a0', amount: 2 })
    expect(e.random).toBe(7) // 必定成功无需掷骰。
  })

  it('两条概率分别掷骰；可出现零次、一次、两次成功，同种子可重放', () => {
    const seen = new Set<number>()
    for (let seed = 1; seed <= 24; seed++) {
      const run = () => {
        const e = engine(seed)
        unitOf(e.state, 'a0')!.statuses.push(haste(0.5), haste(0.5))
        settleSkills(e, ['ally'])
        return e
      }
      const a = run()
      const b = run()
      expect(a.state).toEqual(b.state)
      expect(a.random).toBe(b.random)
      expect(a.random).toBe(nextRandom(nextRandom(seed).state).state)
      seen.add(3 - (remaining(a)[0] as number))
    }
    expect([...seen].sort()).toEqual([0, 1, 2])
  })

  it.each(['active', 'relay', 'passive'] as const)('受控时 %s 来源按规则生效；封印不停止冷却', (origin) => {
    const e = engine()
    const u = unitOf(e.state, 'a0')!
    u.statuses.push(haste(1, origin), { effect: 'ailment', key: 'stun', value: 0, by: 'enemy', expires: 9 }, { effect: 'ailment', key: 'skill-seal', value: 0, by: 'enemy', expires: 9 })
    settleSkills(e, ['ally'])
    expect(remaining(e)).toEqual(origin === 'active' ? [3, 1, 0] : [2, 0, 0])
  })

  it('期望模式保留零下限的概率分布，不消费随机数', () => {
    const e = engine(7, true)
    const u = unitOf(e.state, 'a0')!
    u.statuses.push(haste(0.5), haste(0.5))
    settleSkills(e, ['ally'])
    expect(remaining(e)).toEqual([2, 0.25, 0])
    expect(e.random).toBe(7)
  })

  it.each(['together', 'split'] as const)('%s 先清除到期加速，只处理本次结算方', (mode) => {
    const e = engine(7, false, mode)
    unitOf(e.state, 'a0')!.statuses.push({ ...haste(), expires: 2 })
    unitOf(e.state, 'e0')!.statuses.push({ ...haste(), by: 'enemy' })
    if (mode === 'split') {
      enemySettle(e)
      expect(remaining(e, 'e0')).toEqual([2, 0, 0])
      expect(remaining(e)).toEqual([4, 2, 0])
    }
    roundEnd(e)
    expect(remaining(e)).toEqual([3, 1, 0])
    expect(remaining(e, 'e0')).toEqual([2, 0, 0])
    expect(unitOf(e.state, 'a0')!.statuses.some((s) => s.key === 'cooldown-haste')).toBe(false)
  })

  it('回合被动施加加速不依赖单位排列的先后', () => {
    const e = engine()
    e.state.units = e.state.units.map((u) => u.id !== 'a2' ? u : { ...u, passives: [{ id: 'rally', trigger: 'round-end', effects: [{ effect: 'enhance', kind: 'cooldown-haste', turns: 2, to: 'allies' }] }] })
    settleSkills(e, ['ally'])
    expect(remaining(e)).toEqual([2, 0, 0])
  })

  it('AI 对新加速状态沿用概率期望估值', () => {
    const e = engine()
    const after = structuredClone(e.state)
    unitOf(after, 'e0')!.statuses.push({ ...haste(0.5), by: 'enemy' })
    expect(score(e.state, after, 'e0')).toBeCloseTo(RULESET.ai.status.enhance * 8 * 0.5)
    unitOf(after, 'e0')!.statuses[0] = { ...haste(), by: 'enemy' }
    expect(score(e.state, after, 'e0')).toBeCloseTo(RULESET.ai.status.enhance * 8)
  })
})

describe('C2 开场冷却例外（Q111）', () => {
  function c2Engine(mode: 'together' | 'split' = 'split') {
    const skills = [
      { id: 'ready', cooldown: 5, target: 'self' as const, effects: [] },
      { id: 'timed', cooldown: 5, opening: 'ruleset' as const, target: 'self' as const, effects: [] },
    ]
    const source = lookup({ 'test:ember': { ...UNITS['test:ember']!, skills }, 'test:slime': { ...UNITS['test:slime']!, skills } })
    const state = setupState(ENCOUNTER, { ...source, ruleset: () => ({ ...RULESET, cooldown: { initial: 'half' }, status: { ...RULESET.status, settle: mode } }) })
    state.turn = 1
    state.enemyTurn = mode === 'split' ? 0 : 1
    return { state, random: 7, expected: false, slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) }, ai: (i, f) => f(i), defaultAi: searchAi } satisfies Engine
  }

  it('只让显式 ruleset 技能服从 half；split 敌方等待首次结算', () => {
    const e = c2Engine()
    expect(remaining(e)).toEqual([0, 2])
    expect(remaining(e, 'e0')).toEqual([0, 'pending'])
    expect(() => readSkillAction(e.state, { unit: 'a0', skill: 'timed' }, 'ally')).toThrow('冷却')
    expect(() => readSkillAction(e.state, { unit: 'e0', skill: 'timed' }, 'enemy')).toThrow('初始化')
    unitOf(e.state, 'e0')!.statuses.push({ ...haste(), by: 'enemy', origin: 'passive' })
    enemySettle(e)
    expect(remaining(e)).toEqual([0, 2])
    expect(remaining(e, 'e0')).toEqual([0, 2])
    enemySettle(e)
    expect(remaining(e, 'e0')).toEqual([0, 0])
    roundEnd(e)
    expect(remaining(e)).toEqual([0, 1])
  })

  it('奇偶与零冷却均向下取整；together 不产生 pending', () => {
    const e = c2Engine('together')
    expect(remaining(e)).toEqual([0, 2])
    expect(remaining(e, 'e0')).toEqual([0, 2])
    const source = lookup({
      'test:ember': { ...UNITS['test:ember']!, skills: [0, 1, 2, 3].map((cooldown) => ({ id: `s${cooldown}`, cooldown, opening: 'ruleset' as const, target: 'self' as const, effects: [] })) },
    })
    const state = setupState(ENCOUNTER, { ...source, ruleset: () => ({ ...RULESET, cooldown: { initial: 'half' } }) })
    expect(unitOf(state, 'a0')!.skills.map((s) => s.remaining)).toEqual([0, 0, 1, 1])
  })

  it('校验新增字段，缺省仍首回合可用', () => {
    expect(validateRuleset({ ...RULESET, cooldown: { initial: 'half' } })).toBeUndefined()
    expect(validateRuleset({ ...RULESET, cooldown: { initial: 'other' } })).toContain('ready')
    expect(validateRuleset({ ...RULESET, cooldown: {} })).toContain('ready')
    const skill = { id: 'timed', cooldown: 5, opening: 'ruleset' as const, target: 'self' as const, effects: [] }
    expect(validateUnit({ ...UNITS['test:ember']!, skills: [skill] })).toBeUndefined()
    expect(validateUnit({ ...UNITS['test:ember']!, skills: [{ ...skill, opening: 'other' }] })).toContain('opening')
    const initial = setupState(ENCOUNTER, lookup({ 'test:ember': { ...UNITS['test:ember']!, skills: [skill] } }))
    expect(unitOf(initial, 'a0')!.skills.map((s) => s.remaining)).toEqual([0])
  })
})
