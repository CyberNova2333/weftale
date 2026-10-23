// 重抽只接受已登记的三种筛选，不能借敌方 AI 或被动能力绕过使用范围。
import { describe, expect, it } from 'vitest'
import { ENCOUNTER, UNITS, lookup } from '../helpers/battle-pack'
import { validateEffects, type RedrawEffect } from '../../src/core/battle/pack/effects'
import { setupState } from '../../src/core/battle/pack/state'
import { enemyAct, enemyOptions, type Engine } from '../../src/core/battle/pack/engine'
import { searchAi } from '../../src/core/battle/pack/ai'

const draw: RedrawEffect = { effect: 'support', kind: 'redraw', to: 'self', mode: 'random' }
describe('重抽数据与敌方边界', () => {
  it('三种筛选通过，未知卡型、多余字段与其他效果来源拒绝', () => {
    for (const effect of [draw, { ...draw, mode: 'self' }, { ...draw, mode: 'kind', card: 'pierce' }]) {
      expect(validateEffects([effect], 'effects', 'skill')).toBeUndefined()
    }
    for (const effect of [{ ...draw, mode: 'other' }, { ...draw, mode: 'kind' }, { ...draw, mode: 'kind', card: 'other' }, { ...draw, card: 'gather' }, { ...draw, to: 'allies' }, { ...draw, value: 3 }]) {
      expect(validateEffects([effect], 'effects', 'skill')).toBeTypeOf('string')
    }
    for (const source of ['finisher', 'relay', 'passive'] as const) expect(validateEffects([draw], 'effects', source)).toContain('只用于主动技能')
  })
  it('敌方 AI 排除包含重抽的整项技能，直接调用也拒绝且不改变状态', () => {
    const state = setupState(ENCOUNTER, lookup({ 'test:slime': { ...UNITS['test:slime']!, skills: [
      { id: 'draw', cooldown: 2, target: 'self', effects: [{ effect: 'support', kind: 'heal', value: 0.5, to: 'self' }, draw] },
      { id: 'heal', cooldown: 2, target: 'self', effects: [{ effect: 'support', kind: 'heal', value: 0.5, to: 'self' }] },
    ] } }))
    const actor = state.units.find((u) => u.id === 'e0')!
    const options = enemyOptions(state, actor)
    expect(options).not.toContainEqual({ skill: 'draw' })
    expect(options).toContainEqual({ skill: 'heal' })
    const e: Engine = { state, random: 9, expected: false, slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) }, ai: (i, f) => f(i), defaultAi: searchAi }
    const before = structuredClone(state)
    expect(() => enemyAct(e, actor, { skill: 'draw' })).toThrow('只允许我方')
    expect(state).toEqual(before)
    expect(e.random).toBe(9)
  })
})
