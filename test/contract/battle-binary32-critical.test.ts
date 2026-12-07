// 通过同一战斗的两击验证浮动、暴击、防守的条件取样与扣次；用常量字覆盖随机流端点。
import { describe, expect, it } from 'vitest'
import { binary32Basic, validateBinary32BeforeRolls } from '../../src/core/battle/pack/binary32-basic'
import { rollBinary32Critical } from '../../src/core/battle/pack/binary32-critical'
import type { PackState } from '../../src/core/battle/pack/state'
import type { DamageInput } from '../../src/core/battle/damage'
import { criticalSpec } from '../helpers/binary32-critical'

const midpoint = 2 ** 31
const highest = 2 ** 32 - 1
function pair(attack: number, defence: number, words: readonly number[], expected = false) {
  const spec = criticalSpec(attack, defence)
  const state = spec.data as unknown as PackState
  const [actor, target] = [state.units[0]!, state.units[1]!]
  const input: DamageInput = { frame: { data: spec.data, random: { algorithm: 'mulberry32', state: spec.seed } },
    actor: actor.id, targets: [target.id], action: { kind: 'immediate', action: {} }, expected }
  let cursor = 0
  const take = () => {
    if (cursor >= words.length) throw Error('本例的随机字已全部用完')
    return words[cursor++]!
  }
  const current = { actor: actor.id, target: target.id, kind: 'gather' as const, position: 0, combo: 0, chain: -1,
    relayDamage: 0, expected, hitCells: { [target.id]: [target.cell] } }
  state.current = { ...current }
  function hit() {
    state.current = { ...current }
    validateBinary32BeforeRolls(input)
    const rolls = rollBinary32Critical(state, actor, target, expected, take)
    state.current = { ...current, rolls }
    const result = binary32Basic.resolve(input)
    expect(result).not.toHaveProperty('random')
    const amount = result.events[0]!.amount!
    target.hp = Math.max(0, target.hp - Math.floor(amount))
    const guard = target.statuses.find(s => s.key === 'crit-guard')
    return { amount, cursor, times: guard?.times, weight: guard?.weight, hp: target.hp, crit: rolls.targets[target.id]!.crit }
  }
  return { hit, input, state, actor, target }
}

describe('单格暴击与一次性防守', () => {
  it('首击用掉防守后第二击止于第五字。首击未挡时第六字决定结果', () => {
    const play = (g: number, sixth: number) => {
      const t = pair(1, g, [midpoint, 0, midpoint, midpoint, 0, sixth])
      return [t.hit(), t.hit()]
    }
    const spent = play(0.501, 0)
    expect(play(0.501, highest)).toEqual(spent)
    expect(spent[0]).toMatchObject({ cursor: 3, times: 0, amount: 640 })
    expect(spent[1]).toMatchObject({ cursor: 5, times: 0, amount: 1280, hp: 10080 })
    const missed = play(0.5, highest)
    expect(missed[0]).toMatchObject({ cursor: 3, times: 1, amount: 1280 })
    expect(missed[1]).toMatchObject({ cursor: 6, times: 1, amount: 1280 })
    expect(play(0.5, 0)[1]).toMatchObject({ cursor: 6, times: 0, amount: 640 })
  })
  it('相等落空、满概率仍抽取、最高端可取千分样本一千', () => {
    expect(pair(0.5, 1, [0, midpoint]).hit()).toMatchObject({ cursor: 2, crit: 0, times: 1 })
    expect(pair(1, 1, [0, highest]).hit()).toMatchObject({ cursor: 2, crit: 0, times: 1 })
    expect(pair(1, 1, [0, 0, highest]).hit()).toMatchObject({ cursor: 3, crit: 1, times: 1 })
    expect(pair(1, 0, [0, 0]).hit()).toMatchObject({ cursor: 2, crit: 1 })
    expect(pair(0, 1, [0]).hit()).toMatchObject({ cursor: 1, crit: 0, times: 1 })
  })
  it('过期与耗尽的防守均跳过抽样，低 HP 保留请求伤害', () => {
    const t = pair(1, 1, [midpoint, 0])
    t.target.hp = 7
    t.state.enemyTurn = t.target.statuses.find(s => s.key === 'crit-guard')!.expires
    expect(t.hit()).toMatchObject({ hp: 0, cursor: 2, amount: 1280, times: 1 })
  })
  it('推演传递防守存续概率，第二击使用剩余权重，两击都不取真值', () => {
    const t = pair(0.75, 0.5, [], true)
    expect(t.hit()).toMatchObject({ cursor: 0, amount: 880, times: 1, weight: 0.625, hp: 11120 })
    expect(t.hit()).toMatchObject({ cursor: 0, amount: 970, times: 1, weight: 0.390625, hp: 10150 })
  })
  it('试算先分别结算两条伤害路径，再按未挡住的暴击概率加权', () => {
    const t = pair(1, 0.5, [], true)
    Object.assign(t.state.ruleset.damage, { baseMin: 128, theoreticalMin: 64, variance: [1, 1] })
    Object.assign(t.state.ruleset.cardBase, { gather: Array(4).fill(0.1875) })
    Object.assign(t.actor, { atk: 256 })
    expect(t.hit()).toMatchObject({ amount: 80, cursor: 0, weight: 0.5 })
    expect(t.hit()).toMatchObject({ amount: 88, cursor: 0, weight: 0.25 })
  })
  it('目标 HP 低于已封顶的请求伤害时，只扣到零并保留防守余量', () => {
    const t = pair(1, 0.5, [midpoint, 0, highest])
    Object.assign(t.state.ruleset.damage, { max: 800 })
    t.target.hp = 7
    expect(t.hit()).toMatchObject({ amount: 800, hp: 0, times: 1, crit: 1, cursor: 3 })
  })

  it('直接调用须带本击准备值，空目标只校验而不计算', () => {
    const t = pair(1, 1, [midpoint, 0, 0])
    const before = structuredClone(t.state)
    expect(binary32Basic.resolve({ ...t.input, targets: [] })).toEqual({ events: [] })
    expect(t.state).toEqual(before)
    t.hit()
    const rolls = t.state.current!.rolls!
    Reflect.deleteProperty(rolls, 'varianceWord')
    expect(() => binary32Basic.resolve(t.input)).toThrow('浮动字')
  })
  it.each([
    ['重复候选', (t: ReturnType<typeof pair>) => Object.assign(t.target, { passives: [...t.target.passives, { ...t.target.passives[0], id: 'another' }] }), '候选重复'],
    ['非千分位', (t: ReturnType<typeof pair>) => Object.assign(t.actor.passives[0]!.effects[0]!, { chance: 0.3333 }), 'chance'],
    ['额外被动', (t: ReturnType<typeof pair>) => Object.assign(t.actor.passives[0]!, { trigger: 'round-end' }), 'passives'],
    ['多格', (t: ReturnType<typeof pair>) => Object.assign(t.target, { cells: [0, 1] }), '核心格'],
    ['增强系数', (t: ReturnType<typeof pair>) => Object.assign(t.state.ruleset.cardBase, { gather: Array(4).fill(1.125) }), '系数'],
    ['上限低于基础下限', (t: ReturnType<typeof pair>) => Object.assign(t.state.ruleset.damage, { max: 63 }), '上限须'],
  ] as const)('%s 在抽数前拒绝', (_name, change, message) => {
    const t = pair(0.75, 0.5, [])
    change(t)
    expect(() => t.hit()).toThrow(message)
    expect(t.target.statuses.find(s => s.key === 'crit-guard')?.times).toBe(1)
  })
})

describe('多名单位各自的防守输入', () => {
  function lineup(sides: readonly ('ally' | 'enemy')[]) {
    const t = pair(1, 1, [midpoint, 0, 0])
    const next = { ally: 0, enemy: 0 }
    for (const [i, side] of sides.entries()) {
      const base = side === 'ally' ? t.actor : t.target
      const n = next[side]++
      const cell = n < 4 ? n : n + 1
      t.state.units.push({ ...structuredClone(base), id: base.id + '-' + i, cell, cells: [cell] })
    }
    return t
  }

  it.each([['enemy', 'enemy'], ['ally', 'enemy'], ['ally', 'ally']] as const)(
    '已有双方各一名时再增加 %s 与 %s，只有本击目标消耗防守', (a, b) => {
      const t = lineup([a, b])
      const observers = t.state.units.slice(2)
      const before = structuredClone(observers)
      expect(t.hit()).toMatchObject({ amount: 640, cursor: 3, times: 0 })
      expect(observers).toEqual(before)
    })

  it.each([['ally', 'ally', 'ally'], ['ally', 'ally', 'enemy'], ['ally', 'enemy', 'enemy'], ['enemy', 'enemy', 'enemy']] as const)(
    '三名旁观者属于 %s、%s、%s 时只消耗目标的防守', (a, b, c) => {
      const t = lineup([a, b, c])
      const others = t.state.units.slice(2)
      const before = structuredClone(others)
      expect(t.hit()).toMatchObject({ amount: 640, cursor: 3, times: 0 })
      expect(others).toEqual(before)
    })

  it.each([0, 1, 2, 3, 4])('六人编成中四名旁观者有 %i 名敌人时只消耗命中者的防守', enemies => {
    const t = lineup(Array.from({ length: 4 }, (_, i) => i < enemies ? 'enemy' : 'ally'))
    const others = t.state.units.slice(2)
    const before = structuredClone(others)
    expect(t.hit()).toMatchObject({ amount: 640, cursor: 3, times: 0 })
    expect(others).toEqual(before)
  })

  it.each([1, 2, 3, 4, 5])('七人编成中五名旁观者有 %i 名敌人时只消耗目标的防守', enemies => {
    const t = lineup(Array.from({ length: 5 }, (_, i) => i < enemies ? 'enemy' : 'ally'))
    const observers = t.state.units.slice(2)
    const before = structuredClone(observers)
    expect(t.hit()).toMatchObject({ amount: 640, cursor: 3, times: 0 })
    expect(observers).toEqual(before)
  })

  it.each([2, 3, 4, 5])('八人中我方有 %i 人时，双方轮流换目标并分别消耗防守', allies => {
    const enemies = 8 - allies
    const members = (['ally', 'enemy'] as const).flatMap(side =>
      [0, 8, 5, 6, 2].slice(0, (side === 'ally' ? allies : enemies) - 1).map(cell => ({ side, cell, guard: 0.5 })))
    const spec = criticalSpec(1, 0.5, { members, guardBothSides: true })
    const state = spec.data as unknown as PackState
    Object.assign(state.ruleset.damage, { variance: [1, 1] })
    const words = [midpoint, 0, 0, midpoint, 0, midpoint, midpoint, 0, 0, midpoint, 0, 0, midpoint, 0, midpoint, 0, 0]
    const targets = ['e0', 'a0', 'e' + (enemies - 1), 'a' + (allies - 1), 'e0', 'a0']
    const damage = [640, 1280, 640, 640, 1280, 640]
    const ends = [3, 6, 9, 12, 14, 17]
    const remaining = [0, 1, 0, 0, 0, 0]
    const expected = new Map(state.units.map(u => [u.id, { hp: u.hp, times: 1 }]))
    let cursor = 0
    for (const [hit, id] of targets.entries()) {
      const target = state.units.find(u => u.id === id)!
      const actor = state.units.find(u => u.id === (target.side === 'enemy' ? 'a1' : 'e1'))!
      state.current = { actor: actor.id, target: id, kind: 'gather', position: Math.floor(hit / 2), combo: 0,
        chain: -1, relayDamage: 0, expected: false, hitCells: { [id]: [target.cell] } }
      const input: DamageInput = { actor: actor.id, targets: [id], expected: false, action: { kind: 'immediate', action: {} },
        frame: { data: spec.data, random: { algorithm: 'mulberry32', state: spec.seed } } }
      validateBinary32BeforeRolls(input)
      const rolls = rollBinary32Critical(state, actor, target, false, () => words[cursor++]!)
      state.current = { ...state.current, rolls }
      const event = binary32Basic.resolve(input).events[0]!
      expect([event.target, event.amount, cursor]).toEqual([id, damage[hit], ends[hit]])
      target.hp -= event.amount!
      const prior = expected.get(id)!
      expected.set(id, { hp: prior.hp - damage[hit]!, times: remaining[hit]! })
      for (const unit of state.units) {
        expect({ hp: unit.hp, times: unit.statuses.find(s => s.key === 'crit-guard')?.times }).toEqual(expected.get(unit.id))
      }
    }
  })

  it('八人一对七时，我方唯一成员与七名敌方交替换目标并分别消耗防守', () => {
    const members = [0, 8, 5, 6, 2, 1].map(cell => ({ side: 'enemy' as const, cell, guard: 0.5 }))
    const spec = criticalSpec(1, 0.5, { members, guardBothSides: true })
    const state = spec.data as unknown as PackState
    Object.assign(state.ruleset.damage, { variance: [1, 1] })
    const words = [midpoint, 0, 0, midpoint, 0, midpoint, midpoint, 0, 0, midpoint, 0, 0, midpoint, 0, midpoint, 0]
    const turns = [
      { actor: 'a0', target: 'e0' },
      { actor: 'e1', target: 'a0' },
      { actor: 'a0', target: 'e6' },
      { actor: 'e2', target: 'a0' },
      { actor: 'a0', target: 'e0' },
      { actor: 'e3', target: 'a0' },
    ]
    const damage = [640, 1280, 640, 640, 1280, 1280]
    const ends = [3, 6, 9, 12, 14, 16]
    const remaining = [0, 1, 0, 0, 0, 0]
    const expected = new Map(state.units.map(u => [u.id, { hp: u.hp, times: 1 }]))
    let cursor = 0
    for (const [hit, turn] of turns.entries()) {
      const target = state.units.find(u => u.id === turn.target)!
      const actor = state.units.find(u => u.id === turn.actor)!
      state.current = { actor: actor.id, target: target.id, kind: 'gather', position: Math.floor(hit / 2), combo: 0,
        chain: -1, relayDamage: 0, expected: false, hitCells: { [target.id]: [target.cell] } }
      const input: DamageInput = { actor: actor.id, targets: [target.id], expected: false, action: { kind: 'immediate', action: {} },
        frame: { data: spec.data, random: { algorithm: 'mulberry32', state: spec.seed } } }
      validateBinary32BeforeRolls(input)
      const rolls = rollBinary32Critical(state, actor, target, false, () => words[cursor++]!)
      state.current = { ...state.current, rolls }
      const event = binary32Basic.resolve(input).events[0]!
      expect([event.target, event.amount, cursor]).toEqual([target.id, damage[hit], ends[hit]])
      target.hp -= event.amount!
      const prior = expected.get(target.id)!
      expected.set(target.id, { hp: prior.hp - damage[hit]!, times: remaining[hit]! })
      for (const unit of state.units) {
        expect({ hp: unit.hp, times: unit.statuses.find(s => s.key === 'crit-guard')?.times }).toEqual(expected.get(unit.id))
      }
    }
  })

  it.each([1, 2, 3, 4, 5])('八人中我方有 %i 人时，空目标也校验第八名倒下成员', allies => {
    const t = lineup(Array.from({ length: 6 }, (_, i) => i < allies - 1 ? 'ally' : 'enemy'))
    const observer = t.state.units[7]!
    observer.hp = 0
    const before = structuredClone(t.state)
    const input = { ...t.input, targets: [] }
    expect(binary32Basic.resolve(input)).toEqual({ events: [] })
    expect(t.state).toEqual(before)
    Object.assign(observer.passives[0]!, { trigger: 'round-end' })
    const invalid = structuredClone(t.state)
    expect(() => validateBinary32BeforeRolls(input)).toThrow(observer.id + '.passives')
    expect(t.state).toEqual(invalid)
  })

  it.each([2, 3, 4, 5])('九人中我方有 %i 人时，双方轮流换目标并分别消耗防守', allies => {
    const enemies = 9 - allies
    const members = (['ally', 'enemy'] as const).flatMap(side =>
      [0, 8, 5, 6, 2, 1].slice(0, (side === 'ally' ? allies : enemies) - 1).map(cell => ({ side, cell, guard: 0.5 })))
    const spec = criticalSpec(1, 0.5, { members, guardBothSides: true })
    const state = spec.data as unknown as PackState
    Object.assign(state.ruleset.damage, { variance: [1, 1] })
    const words = [midpoint, 0, 0, midpoint, 0, midpoint, midpoint, 0, 0, midpoint, 0, 0, midpoint, 0, midpoint, 0, 0]
    const targets = ['e0', 'a0', 'e' + (enemies - 1), 'a' + (allies - 1), 'e0', 'a0']
    const damage = [640, 1280, 640, 640, 1280, 640]
    const ends = [3, 6, 9, 12, 14, 17]
    const remaining = [0, 1, 0, 0, 0, 0]
    const expected = new Map(state.units.map(u => [u.id, { hp: u.hp, times: 1 }]))
    let cursor = 0
    for (const [hit, id] of targets.entries()) {
      const target = state.units.find(u => u.id === id)!
      const actor = state.units.find(u => u.id === (target.side === 'enemy' ? 'a1' : 'e1'))!
      state.current = { actor: actor.id, target: id, kind: 'gather', position: Math.floor(hit / 2), combo: 0,
        chain: -1, relayDamage: 0, expected: false, hitCells: { [id]: [target.cell] } }
      const input: DamageInput = { actor: actor.id, targets: [id], expected: false, action: { kind: 'immediate', action: {} },
        frame: { data: spec.data, random: { algorithm: 'mulberry32', state: spec.seed } } }
      validateBinary32BeforeRolls(input)
      const rolls = rollBinary32Critical(state, actor, target, false, () => words[cursor++]!)
      state.current = { ...state.current, rolls }
      const event = binary32Basic.resolve(input).events[0]!
      expect([event.target, event.amount, cursor]).toEqual([id, damage[hit], ends[hit]])
      target.hp -= event.amount!
      const prior = expected.get(id)!
      expected.set(id, { hp: prior.hp - damage[hit]!, times: remaining[hit]! })
      for (const unit of state.units) {
        expect({ hp: unit.hp, times: unit.statuses.find(s => s.key === 'crit-guard')?.times }).toEqual(expected.get(unit.id))
      }
    }
  })

  it('九人一对八时，我方唯一成员与八名敌方交替换目标并分别消耗防守', () => {
    const members = [0, 8, 5, 6, 2, 1, 7].map(cell => ({ side: 'enemy' as const, cell, guard: 0.5 }))
    const spec = criticalSpec(1, 0.5, { members, guardBothSides: true })
    const state = spec.data as unknown as PackState
    Object.assign(state.ruleset.damage, { variance: [1, 1] })
    const words = [midpoint, 0, 0, midpoint, 0, midpoint, midpoint, 0, 0, midpoint, 0, 0, midpoint, 0, midpoint, 0]
    const turns = [
      { actor: 'a0', target: 'e0' },
      { actor: 'e1', target: 'a0' },
      { actor: 'a0', target: 'e7' },
      { actor: 'e2', target: 'a0' },
      { actor: 'a0', target: 'e0' },
      { actor: 'e3', target: 'a0' },
    ]
    const damage = [640, 1280, 640, 640, 1280, 1280]
    const ends = [3, 6, 9, 12, 14, 16]
    const remaining = [0, 1, 0, 0, 0, 0]
    const expected = new Map(state.units.map(u => [u.id, { hp: u.hp, times: 1 }]))
    let cursor = 0
    for (const [hit, turn] of turns.entries()) {
      const target = state.units.find(u => u.id === turn.target)!
      const actor = state.units.find(u => u.id === turn.actor)!
      state.current = { actor: actor.id, target: target.id, kind: 'gather', position: Math.floor(hit / 2), combo: 0,
        chain: -1, relayDamage: 0, expected: false, hitCells: { [target.id]: [target.cell] } }
      const input: DamageInput = { actor: actor.id, targets: [target.id], expected: false, action: { kind: 'immediate', action: {} },
        frame: { data: spec.data, random: { algorithm: 'mulberry32', state: spec.seed } } }
      validateBinary32BeforeRolls(input)
      const rolls = rollBinary32Critical(state, actor, target, false, () => words[cursor++]!)
      state.current = { ...state.current, rolls }
      const event = binary32Basic.resolve(input).events[0]!
      expect([event.target, event.amount, cursor]).toEqual([target.id, damage[hit], ends[hit]])
      target.hp -= event.amount!
      const prior = expected.get(target.id)!
      expected.set(target.id, { hp: prior.hp - damage[hit]!, times: remaining[hit]! })
      for (const unit of state.units) {
        expect({ hp: unit.hp, times: unit.statuses.find(s => s.key === 'crit-guard')?.times }).toEqual(expected.get(unit.id))
      }
    }
  })

  it.each([1, 2, 3, 4, 5])('九人中我方有 %i 人时，空目标也校验第九名倒下成员', allies => {
    const t = lineup(Array.from({ length: 7 }, (_, i) => i < allies - 1 ? 'ally' : 'enemy'))
    const observer = t.state.units[8]!
    observer.hp = 0
    const before = structuredClone(t.state)
    const input = { ...t.input, targets: [] }
    expect(binary32Basic.resolve(input)).toEqual({ events: [] })
    expect(t.state).toEqual(before)
    Object.assign(observer.passives[0]!, { trigger: 'round-end' })
    const invalid = structuredClone(t.state)
    expect(() => validateBinary32BeforeRolls(input)).toThrow(observer.id + '.passives')
    expect(t.state).toEqual(invalid)
  })

  it('八人中我方超过五人时在取样前拒绝', () => {
    const t = lineup(['ally', 'ally', 'ally', 'ally', 'ally', 'enemy'])
    const before = structuredClone(t.state)
    expect(() => t.hit()).toThrow('我方须为 1–5 人')
    expect(t.state).toEqual(before)
  })

  it('九人中我方超过五人时在取样前拒绝', () => {
    const t = lineup(['ally', 'ally', 'ally', 'ally', 'ally', 'enemy', 'enemy'])
    const before = structuredClone(t.state)
    expect(() => t.hit()).toThrow('我方须为 1–5 人')
    expect(t.state).toEqual(before)
  })

  it.each([2, 3, 4, 5])('十人中我方有 %i 人时，双方轮流换目标并分别消耗防守', allies => {
    const enemies = 10 - allies
    const members = (['ally', 'enemy'] as const).flatMap(side =>
      [0, 8, 5, 6, 2, 1, 7].slice(0, (side === 'ally' ? allies : enemies) - 1).map(cell => ({ side, cell, guard: 0.5 })))
    const spec = criticalSpec(1, 0.5, { members, guardBothSides: true })
    const state = spec.data as unknown as PackState
    Object.assign(state.ruleset.damage, { variance: [1, 1] })
    const words = [midpoint, 0, 0, midpoint, 0, midpoint, midpoint, 0, 0, midpoint, 0, 0, midpoint, 0, midpoint, 0, 0]
    const targets = ['e0', 'a0', 'e' + (enemies - 1), 'a' + (allies - 1), 'e0', 'a0']
    const damage = [640, 1280, 640, 640, 1280, 640]
    const ends = [3, 6, 9, 12, 14, 17]
    const remaining = [0, 1, 0, 0, 0, 0]
    const expected = new Map(state.units.map(u => [u.id, { hp: u.hp, times: 1 }]))
    let cursor = 0
    for (const [hit, id] of targets.entries()) {
      const target = state.units.find(u => u.id === id)!
      const actor = state.units.find(u => u.id === (target.side === 'enemy' ? 'a1' : 'e1'))!
      state.current = { actor: actor.id, target: id, kind: 'gather', position: Math.floor(hit / 2), combo: 0,
        chain: -1, relayDamage: 0, expected: false, hitCells: { [id]: [target.cell] } }
      const input: DamageInput = { actor: actor.id, targets: [id], expected: false, action: { kind: 'immediate', action: {} },
        frame: { data: spec.data, random: { algorithm: 'mulberry32', state: spec.seed } } }
      validateBinary32BeforeRolls(input)
      const rolls = rollBinary32Critical(state, actor, target, false, () => words[cursor++]!)
      state.current = { ...state.current, rolls }
      const event = binary32Basic.resolve(input).events[0]!
      expect([event.target, event.amount, cursor]).toEqual([id, damage[hit], ends[hit]])
      target.hp -= event.amount!
      const prior = expected.get(id)!
      expected.set(id, { hp: prior.hp - damage[hit]!, times: remaining[hit]! })
      for (const unit of state.units) {
        expect({ hp: unit.hp, times: unit.statuses.find(s => s.key === 'crit-guard')?.times }).toEqual(expected.get(unit.id))
      }
    }
  })

  it('十人一对九时，我方唯一成员与九名敌方交替换目标并分别消耗防守', () => {
    const members = [0, 8, 5, 6, 2, 1, 7, 3].map(cell => ({ side: 'enemy' as const, cell, guard: 0.5 }))
    const spec = criticalSpec(1, 0.5, { members, guardBothSides: true })
    const state = spec.data as unknown as PackState
    Object.assign(state.ruleset.damage, { variance: [1, 1] })
    const words = [midpoint, 0, 0, midpoint, 0, midpoint, midpoint, 0, 0, midpoint, 0, 0, midpoint, 0, midpoint, 0]
    const turns = [
      { actor: 'a0', target: 'e0' },
      { actor: 'e1', target: 'a0' },
      { actor: 'a0', target: 'e8' },
      { actor: 'e2', target: 'a0' },
      { actor: 'a0', target: 'e0' },
      { actor: 'e3', target: 'a0' },
    ]
    const damage = [640, 1280, 640, 640, 1280, 1280]
    const ends = [3, 6, 9, 12, 14, 16]
    const remaining = [0, 1, 0, 0, 0, 0]
    const expected = new Map(state.units.map(u => [u.id, { hp: u.hp, times: 1 }]))
    let cursor = 0
    for (const [hit, turn] of turns.entries()) {
      const target = state.units.find(u => u.id === turn.target)!
      const actor = state.units.find(u => u.id === turn.actor)!
      state.current = { actor: actor.id, target: target.id, kind: 'gather', position: Math.floor(hit / 2), combo: 0,
        chain: -1, relayDamage: 0, expected: false, hitCells: { [target.id]: [target.cell] } }
      const input: DamageInput = { actor: actor.id, targets: [target.id], expected: false, action: { kind: 'immediate', action: {} },
        frame: { data: spec.data, random: { algorithm: 'mulberry32', state: spec.seed } } }
      validateBinary32BeforeRolls(input)
      const rolls = rollBinary32Critical(state, actor, target, false, () => words[cursor++]!)
      state.current = { ...state.current, rolls }
      const event = binary32Basic.resolve(input).events[0]!
      expect([event.target, event.amount, cursor]).toEqual([target.id, damage[hit], ends[hit]])
      target.hp -= event.amount!
      const prior = expected.get(target.id)!
      expected.set(target.id, { hp: prior.hp - damage[hit]!, times: remaining[hit]! })
      for (const unit of state.units) {
        expect({ hp: unit.hp, times: unit.statuses.find(s => s.key === 'crit-guard')?.times }).toEqual(expected.get(unit.id))
      }
    }
  })

  it.each([1, 2, 3, 4, 5])('十人中我方有 %i 人时，空目标也校验第十名倒下成员', allies => {
    const t = lineup(Array.from({ length: 8 }, (_, i) => i < allies - 1 ? 'ally' : 'enemy'))
    const observer = t.state.units[9]!
    observer.hp = 0
    const before = structuredClone(t.state)
    const input = { ...t.input, targets: [] }
    expect(binary32Basic.resolve(input)).toEqual({ events: [] })
    expect(t.state).toEqual(before)
    Object.assign(observer.passives[0]!, { trigger: 'round-end' })
    const invalid = structuredClone(t.state)
    expect(() => validateBinary32BeforeRolls(input)).toThrow(observer.id + '.passives')
    expect(t.state).toEqual(invalid)
  })

  it('十人中我方超过五人时在取样前拒绝', () => {
    const t = lineup(['ally', 'ally', 'ally', 'ally', 'ally', 'enemy', 'enemy', 'enemy'])
    const before = structuredClone(t.state)
    expect(() => t.hit()).toThrow('我方须为 1–5 人')
    expect(t.state).toEqual(before)
  })

  const elevenToFourteen = [
    { allies: 5, enemies: 6 }, { allies: 4, enemies: 7 }, { allies: 3, enemies: 8 }, { allies: 2, enemies: 9 },
    { allies: 5, enemies: 7 }, { allies: 4, enemies: 8 }, { allies: 3, enemies: 9 },
    { allies: 5, enemies: 8 }, { allies: 4, enemies: 9 },
    { allies: 5, enemies: 9 },
  ] as const

  it.each(elevenToFourteen)('$allies 对 $enemies（共十一至十四人）时，双方轮流换目标并分别消耗防守', ({ allies, enemies }) => {
    const pool = [0, 8, 5, 6, 2, 1, 7, 3]
    const members = (['ally', 'enemy'] as const).flatMap(side =>
      pool.slice(0, (side === 'ally' ? allies : enemies) - 1).map(cell => ({ side, cell, guard: 0.5 })))
    const spec = criticalSpec(1, 0.5, { members, guardBothSides: true })
    const state = spec.data as unknown as PackState
    Object.assign(state.ruleset.damage, { variance: [1, 1] })
    const words = [midpoint, 0, 0, midpoint, 0, midpoint, midpoint, 0, 0, midpoint, 0, 0, midpoint, 0, midpoint, 0, 0]
    const targets = ['e0', 'a0', 'e' + (enemies - 1), 'a' + (allies - 1), 'e0', 'a0']
    const damage = [640, 1280, 640, 640, 1280, 640]
    const ends = [3, 6, 9, 12, 14, 17]
    const remaining = [0, 1, 0, 0, 0, 0]
    const expected = new Map(state.units.map(u => [u.id, { hp: u.hp, times: 1 }]))
    let cursor = 0
    for (const [hit, id] of targets.entries()) {
      const target = state.units.find(u => u.id === id)!
      const actor = state.units.find(u => u.id === (target.side === 'enemy' ? 'a1' : 'e1'))!
      state.current = { actor: actor.id, target: id, kind: 'gather', position: Math.floor(hit / 2), combo: 0,
        chain: -1, relayDamage: 0, expected: false, hitCells: { [id]: [target.cell] } }
      const input: DamageInput = { actor: actor.id, targets: [id], expected: false, action: { kind: 'immediate', action: {} },
        frame: { data: spec.data, random: { algorithm: 'mulberry32', state: spec.seed } } }
      validateBinary32BeforeRolls(input)
      const rolls = rollBinary32Critical(state, actor, target, false, () => words[cursor++]!)
      state.current = { ...state.current, rolls }
      const event = binary32Basic.resolve(input).events[0]!
      expect([event.target, event.amount, cursor]).toEqual([id, damage[hit], ends[hit]])
      target.hp -= event.amount!
      const prior = expected.get(id)!
      expected.set(id, { hp: prior.hp - damage[hit]!, times: remaining[hit]! })
      for (const unit of state.units) {
        expect({ hp: unit.hp, times: unit.statuses.find(s => s.key === 'crit-guard')?.times }).toEqual(expected.get(unit.id))
      }
    }
  })

  it.each(elevenToFourteen)('$allies 对 $enemies 时，空目标也校验末位倒下成员', ({ allies, enemies }) => {
    const t = lineup(Array.from({ length: allies + enemies - 2 }, (_, i) => i < allies - 1 ? 'ally' : 'enemy'))
    const observer = t.state.units[allies + enemies - 1]!
    observer.hp = 0
    const before = structuredClone(t.state)
    const input = { ...t.input, targets: [] }
    expect(binary32Basic.resolve(input)).toEqual({ events: [] })
    expect(t.state).toEqual(before)
    Object.assign(observer.passives[0]!, { trigger: 'round-end' })
    const invalid = structuredClone(t.state)
    expect(() => validateBinary32BeforeRolls(input)).toThrow(observer.id + '.passives')
    expect(t.state).toEqual(invalid)
  })

  it.each([5, 6, 7, 8])('十一至十四人中我方六人对敌方 %i 人时在取样前拒绝', enemies => {
    const t = lineup(Array.from({ length: 5 + enemies - 1 }, (_, i) => i < 5 ? 'ally' : 'enemy'))
    const before = structuredClone(t.state)
    expect(() => t.hit()).toThrow('我方须为 1–5 人')
    expect(t.state).toEqual(before)
  })

  it('十五人编成（我方六人对敌方九人）在取样前拒绝', () => {
    const t = lineup(Array.from({ length: 13 }, (_, i) => i < 5 ? 'ally' : 'enemy'))
    const before = structuredClone(t.state)
    expect(() => t.hit()).toThrow('完整编成须有 2–14 个单位')
    expect(t.state).toEqual(before)
  })

  it('七人编成仍要求我方至多五人', () => {
    const t = lineup(['ally', 'ally', 'ally', 'ally', 'ally'])
    const before = structuredClone(t.state)
    expect(() => t.hit()).toThrow('我方须为 1–5 人')
    expect(t.state).toEqual(before)
  })

  it.each([1, 3, 4, 5])('五名旁观者中有 %i 名敌人时，空目标不扣次数也不取样，仍校验旁观者', enemies => {
    const t = lineup(Array.from({ length: 5 }, (_, i) => i < enemies ? 'enemy' : 'ally'))
    const before = structuredClone(t.state)
    const empty = { ...t.input, targets: [] }
    expect(binary32Basic.resolve(empty)).toEqual({ events: [] })
    expect(t.state).toEqual(before)
    const bystander = t.state.units[6]!
    bystander.hp = 0
    Object.assign(bystander.passives[0]!, { trigger: 'round-end' })
    const invalid = structuredClone(t.state)
    expect(() => validateBinary32BeforeRolls(empty)).toThrow(bystander.id + '.passives')
    expect(t.state).toEqual(invalid)
  })

  it('同一击声明两名守方会拒绝，各人的 HP 和防守次数保持原值', () => {
    const t = lineup(['ally', 'enemy', 'ally', 'enemy'])
    const before = structuredClone(t.state)
    expect(() => validateBinary32BeforeRolls({ ...t.input, targets: [t.target.id, t.state.units[5]!.id] })).toThrow('目标')
    expect(t.state).toEqual(before)
  })
})
