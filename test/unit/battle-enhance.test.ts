// 内置战斗包 S3（附录 D Q100）：强化状态与辅助效果。数据校验；伤害公式里的伤害上升与削减、暴击、无视防御、全属性有利、
// 无视伤害削减与反击系数；屏障、生存与忍耐、回避、挑衅、保护、反击、追击；攻击时附加异常与各种无效、减益无效与反射；
// 辅助效果、自动回复、MP 类强化、蓄势不消耗与三连加层；被控制时只认接力来源；推演里改变「打谁」的随机项分头合成。
// 数值用原创规则表（test/helpers/battle-pack.ts）。
import { describe, expect, it } from 'vitest'
import { RULESET, UNITS, ENCOUNTER, lookup } from '../helpers/battle-pack'
import { validateRuleset, validateUnit, type UnitData } from '../../src/core/battle/pack/data'
import type { Effect, Status } from '../../src/core/battle/pack/effects'
import { setupState, unitOf, type AttackRolls, type CurrentAttack, type PackState } from '../../src/core/battle/pack/state'
import { defaultFormula, frameOf, playTurn, previewMove, roundEnd, type Engine, type Pick as Choice, type Slots } from '../../src/core/battle/pack/engine'
import { searchAi } from '../../src/core/battle/pack/ai'

const slots: Slots = { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }
const fresh = (overrides: Partial<Record<string, UnitData>> = {}): PackState => {
  const s = setupState(ENCOUNTER, lookup(overrides))
  s.turn = 1
  s.enemyTurn = 1
  return s
}
const engine = (state: PackState, expected = false): Engine => ({ state, random: 7, expected, slots, ai: (i, impl) => impl(i), defaultAi: searchAi })
const hand = (state: PackState, cards: Array<[string, number]>) => { state.hand = cards.map(([owner, card]) => ({ owner, card })) }
const u = (s: PackState, id: string) => unitOf(s, id)!
const put = (s: PackState, id: string, status: Pick2) => { u(s, id).statuses.push({ value: 0, by: 'enemy', expires: 99, ...status }) }
type Pick2 = Pick<Status, 'effect' | 'key'> & Partial<Status>
const enh = (key: string, more: Partial<Status> = {}): Pick2 => ({ effect: 'enhance', key, ...more })
const near = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1)
const NO_ROLL = { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 }
function damage(s: PackState, actor: string, target: string, current: Partial<CurrentAttack> = {}, roll: Partial<AttackRolls['targets'][string]> = {}): number {
  s.current = { actor, kind: 'gather', target, position: 0, combo: 3, chain: -1, relayDamage: 0, expected: true, rolls: { targets: { [target]: { ...NO_ROLL, ...roll } }, linear: {} }, ...current }
  const out = defaultFormula({ frame: frameOf(s, 1), action: { kind: 'immediate', action: {} }, actor, targets: [target] })
  delete s.current
  return out.events[0]!.amount!
}
/** 溪（a1）连出三张聚能打 e0。 */
function trio(s: PackState, expected = false, target = 'e0') {
  hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a0', 0], ['a2', 0]])
  const e = engine(s, expected)
  playTurn(e, [{ hand: 0, target }, { hand: 1, target }, { hand: 2, target }])
  return e
}
const damageOn = (s: PackState, id: string) => s.log.filter((l) => l.t === 'damage' && l.target === id).map((l) => (l as { amount: number }).amount)
const withFinisher = (effects: Effect[]): Partial<Record<string, UnitData>> => ({ 'test:ember': { ...UNITS['test:ember']!, finisher: { ...UNITS['test:ember']!.finisher!, effects } } })
const sturdy = (s: PackState) => { for (const id of ['e0', 'e1', 'e2']) u(s, id).hp = 10_000_000 }
/** 焰（a0）放秘技打 e0（全体），另两张是溪的聚能。 */
function finisher(s: PackState, expected = true) {
  u(s, 'a0').mp10 = 1000
  hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a2', 0], ['a2', 1]])
  const e = engine(s, expected)
  const picks: Choice[] = [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }]
  playTurn(e, picks)
  return e
}

describe('S3 的数据', () => {
  const fin = (effects: unknown[]) => validateUnit({ ...UNITS['test:ember'], finisher: { ...UNITS['test:ember']!.finisher!, effects } })
  it('强化状态与辅助效果的写法合格；单位的标签与等级合格', () => {
    expect(fin([
      { effect: 'enhance', kind: 'counter', chance: 0.3, value: 0.8, turns: 3, to: 'self' },
      { effect: 'enhance', kind: 'endure', times: 1, turns: 3, to: 'self' },
      { effect: 'enhance', kind: 'barrier', value: 5000, turns: 3, to: 'allies' },
      { effect: 'enhance', kind: 'inflict', ailment: 'poison', chance: 0.3, lasts: 2, turns: 3, to: 'self' },
      { effect: 'enhance', kind: 'immune', ailment: 'finisher-seal', turns: 2, to: 'allies' },
      { effect: 'enhance', kind: 'damage-up-tag', tag: 'beast', value: 0.2, turns: 2, to: 'self' },
      { effect: 'enhance', kind: 'protect-ward', ward: 'test:brook', turns: 2, to: 'self' },
      { effect: 'support', kind: 'heal', value: 0.3, to: 'allies' },
      { effect: 'support', kind: 'cleanse', what: 'debuff', to: 'allies' },
      { effect: 'support', kind: 'revive', value: 0.5, to: 'allies' },
      { effect: 'support', kind: 'extend', what: 'buff', value: 1, to: 'self' },
    ])).toBeUndefined()
    expect(validateUnit({ ...UNITS['test:slime'], tags: ['beast', 'construct'], level: 80 })).toBeUndefined()
  })
  it('不合格的逐项拒绝', () => {
    expect(fin([{ effect: 'enhance', kind: 'sleepy', turns: 1, to: 'self' }])).toContain('强化状态')
    expect(fin([{ effect: 'enhance', kind: 'counter', chance: 0.3, turns: 1, to: 'self' }])).toContain('value')
    expect(fin([{ effect: 'enhance', kind: 'endure', turns: 1, to: 'self' }])).toContain('times')
    expect(fin([{ effect: 'enhance', kind: 'crit', chance: 1.5, turns: 1, to: 'self' }])).toContain('chance')
    expect(fin([{ effect: 'enhance', kind: 'inflict', ailment: 'poison', turns: 1, to: 'self' }])).toContain('lasts')
    expect(fin([{ effect: 'enhance', kind: 'inflict', ailment: 'weak', lasts: 1, turns: 1, to: 'self' }])).toContain('ailment')
    expect(fin([{ effect: 'enhance', kind: 'immune', ailment: 'weak', turns: 1, to: 'self' }])).toContain('ailment')
    expect(fin([{ effect: 'enhance', kind: 'damage-up-tag', tag: 'Beast!', value: 0.2, turns: 1, to: 'self' }])).toContain('tag')
    expect(fin([{ effect: 'support', kind: 'revive', value: 0.5, to: 'targets' }])).toContain('复活')
    expect(fin([{ effect: 'support', kind: 'self-damage', value: 0.5, to: 'allies' }])).toContain('self')
    expect(fin([{ effect: 'support', kind: 'cleanse', what: 'all', to: 'allies' }])).toContain('what')
    expect(fin([{ effect: 'support', kind: 'heal', value: 0.3, turns: 2, to: 'allies' }])).toContain('turns')
    expect(fin([{ effect: 'support', kind: 'heal', value: 0.3, when: 'before', to: 'allies' }])).toContain('when')
    expect(validateUnit({ ...UNITS['test:slime'], tags: ['a', 'a'] })).toContain('重复')
    expect(validateUnit({ ...UNITS['test:slime'], level: 0 })).toContain('level')
    const { crit: _, ...status } = RULESET.status
    expect(validateRuleset({ ...RULESET, status })).toContain('crit')
  })
})

describe('强化状态进伤害公式（「伤害公式」页）', () => {
  // 基准：溪（水）打黏团（木）被克 0.6，聚能独奏且三连：(5000 − 2000/2.5) × 1.25 × 0.6 = 3150
  it('伤害上升与削减线性相加；按卡型、按属性的削减只对相应的攻击；非必定的按概率折算', () => {
    const s = fresh()
    put(s, 'a1', enh('damage-up', { value: 0.5 }))
    expect(damage(s, 'a1', 'e0')).toBe(4725)
    const c = fresh()
    put(c, 'e0', enh('damage-cut', { value: 0.5 }))
    expect(damage(c, 'a1', 'e0')).toBe(1575)
    const k = fresh()
    put(k, 'e0', enh('cut-pierce', { value: 0.5 }))
    put(k, 'e0', enh('cut-fire', { value: 0.5 }))
    expect(damage(k, 'a1', 'e0')).toBe(3150)
    put(k, 'e0', enh('cut-water', { value: 0.5 }))
    expect(damage(k, 'a1', 'e0')).toBe(1575)
    const p = fresh()
    put(p, 'a1', enh('damage-up', { value: 0.5, chance: 0.5 }))
    near(damage(p, 'a1', 'e0'), 3150 * 1.25)
  })
  it('敌方异常时伤害上升只在目标带异常时；对带某标签的敌人伤害上升只对带该标签的', () => {
    const s = fresh()
    put(s, 'a1', enh('damage-up-ailing', { value: 0.5 }))
    expect(damage(s, 'a1', 'e0')).toBe(3150)
    put(s, 'e0', { effect: 'ailment', key: 'poison', value: 0.04 })
    expect(damage(s, 'a1', 'e0')).toBe(4725)
    const t = fresh({ 'test:slime': { ...UNITS['test:slime']!, tags: ['beast'] } })
    put(t, 'a1', enh('damage-up-tag', { value: 0.5, tag: 'beast' }))
    expect(damage(t, 'a1', 'e0')).toBe(4725)
    expect(damage(t, 'a1', 'e2')).toBe(damage(fresh(), 'a1', 'e2'))
  })
  it('暴击：通用加伤 ≤1 乘、>1 加；无视防御让有效 DEF 为 0；全属性有利按克制算；无视伤害削减让削减归零', () => {
    const s = fresh()
    near(damage(s, 'a1', 'e0', {}, { crit: 1 }), 3150 * 1.9)
    put(s, 'a1', enh('damage-up', { value: 0.5 }))
    near(damage(s, 'a1', 'e0', {}, { crit: 1 }), 3150 * 2.4)
    const d = fresh()
    near(damage(d, 'a1', 'e0', {}, { ignoreDef: 1 }), 5000 * 1.25 * 0.6)
    near(damage(d, 'a1', 'e0', {}, { variable: 1 }), 4200 * 1.25 * 1.4)
    near(damage(d, 'a1', 'e0', {}, { crit: 0.5 }), 3150 * 1.45)
    put(d, 'e0', enh('damage-cut', { value: 0.5 }))
    expect(damage(d, 'a1', 'e0', {}, { ignoreCut: 1 })).toBe(3150)
  })
  it('反击、追击按（基础伤害 × 系数）计，不乘卡型系数', () => {
    const s = fresh()
    // 黏团（木）反击溪（水）：(4000 − 3200/2.5) × 0.8 × 1.4
    near(damage(s, 'e0', 'a1', { kind: 'counter', coefficient: 0.8, combo: 0 }), (4000 - 1280) * 0.8 * 1.4)
  })
  it('被控制时只认接力与被动来源的削减', () => {
    const s = fresh()
    put(s, 'e0', enh('damage-cut', { value: 0.5 }))
    put(s, 'e0', { effect: 'ailment', key: 'stun', by: 'ally' })
    expect(damage(s, 'a1', 'e0')).toBe(3150)
    const r = fresh()
    put(r, 'e0', enh('damage-cut', { value: 0.5, origin: 'relay' }))
    put(r, 'e0', { effect: 'ailment', key: 'stun', by: 'ally' })
    expect(damage(r, 'a1', 'e0')).toBe(1575)
  })
})

describe('屏障、生存与忍耐、暴击无效', () => {
  it('屏障先扣，打空后撤下；已有更高的屏障时新屏障不变', () => {
    const s = fresh()
    put(s, 'e0', enh('barrier', { value: 1000 }))
    const e = trio(s, true)
    expect(e.state.log.find((l) => l.t === 'damage')).toEqual({ t: 'damage', target: 'e0', amount: 2150, absorbed: 1000 })
    expect(u(e.state, 'e0').statuses).toEqual([])
    const b = fresh(withFinisher([{ effect: 'enhance', kind: 'barrier', value: 500, turns: 2, to: 'allies' }]))
    put(b, 'a1', enh('barrier', { value: 800 }))
    const f = finisher(b)
    expect(u(f.state, 'a1').statuses.find((x) => x.key === 'barrier')?.value).toBe(800)
    expect(u(f.state, 'a2').statuses.find((x) => x.key === 'barrier')?.value).toBe(500)
  })
  it('忍耐留 1 HP 并用掉；生存激活后锁 1 HP，回合结算按效果值回血后消失', () => {
    const s = fresh()
    u(s, 'e0').hp = 100
    put(s, 'e0', enh('endure', { times: 1 }))
    const e = trio(s)
    expect(e.state.log).toContainEqual({ t: 'endure', unit: 'e0' })
    expect(e.state.log.filter((l) => l.t === 'down' && l.unit === 'e0')).toHaveLength(1)
    const v = fresh()
    u(v, 'e0').hp = 100
    put(v, 'e0', enh('survive', { value: 0.3 }))
    const g = trio(v)
    expect(u(g.state, 'e0').hp).toBe(1)
    expect(g.state.log.filter((l) => l.t === 'survive')).toHaveLength(3)
    roundEnd(g)
    expect(u(g.state, 'e0').hp).toBe(1 + 9000)
    expect(u(g.state, 'e0').statuses.some((x) => x.key === 'survive')).toBe(false)
  })
  it('被控制时主动来源的生存不激活，接力来源的照常', () => {
    const run = (origin: 'active' | 'relay') => {
      const s = fresh()
      u(s, 'e0').hp = 100
      put(s, 'e0', enh('survive', { value: 0.3, origin }))
      put(s, 'e0', { effect: 'ailment', key: 'stun', by: 'ally' })
      return u(trio(s).state, 'e0').hp
    }
    expect(run('active')).toBe(0)
    expect(run('relay')).toBe(1)
  })
  it('暴击无效抵掉一次暴击并用掉', () => {
    const s = fresh()
    put(s, 'a1', enh('crit', { chance: 1 }))
    put(s, 'e0', enh('crit-guard', { times: 1 }))
    const e = trio(s, true)
    const hits = damageOn(e.state, 'e0')
    expect(hits[0]).toBe(3150)
    near(hits[1]!, 3150 * 1.9 * (1 + 0) / 1)
    expect(u(e.state, 'e0').statuses).toEqual([])
  })
})

describe('行动阶段：回避、挑衅、保护、反击、追击（「技能触发机制」页）', () => {
  it('回避：不掉血、照样拿受击 MP；回避无效让回避作罢；处于异常时不能回避', () => {
    const s = fresh()
    put(s, 'e0', enh('evade', { chance: 1 }))
    const e = trio(s)
    expect(e.state.log.filter((l) => l.t === 'evade')).toHaveLength(3)
    expect(damageOn(e.state, 'e0')).toEqual([])
    expect(u(e.state, 'e0').mp10).toBe(3 * 35)
    const h = fresh()
    put(h, 'e0', enh('evade', { chance: 1 }))
    put(h, 'a1', enh('sure-hit'))
    expect(damageOn(trio(h).state, 'e0')).toHaveLength(3)
    const a = fresh()
    put(a, 'e0', enh('evade', { chance: 1 }))
    put(a, 'e0', { effect: 'ailment', key: 'poison', value: 0.04, by: 'ally' })
    expect(damageOn(trio(a).state, 'e0')).toHaveLength(3)
  })
  it('挑衅把单体攻击引到自己身上；无视挑衅让它作罢', () => {
    const s = fresh()
    put(s, 'e2', enh('provoke'))
    const e = trio(s)
    expect(e.state.log.filter((l) => l.t === 'provoke')).toHaveLength(3)
    expect(damageOn(e.state, 'e2')).toHaveLength(3)
    expect(damageOn(e.state, 'e0')).toEqual([])
    const i = fresh()
    put(i, 'e2', enh('provoke'))
    put(i, 'a1', enh('provoke-ignore'))
    expect(damageOn(trio(i).state, 'e0')).toHaveLength(3)
  })
  it('保护：普通保护取 HP × 属性系数最高者替受伤，两人都拿受击 MP；濒死保护优先；指定保护不必判定', () => {
    const s = fresh()
    put(s, 'e1', enh('protect'))
    put(s, 'e2', enh('protect'))
    const e = trio(s)
    expect(e.state.log).toContainEqual({ t: 'protect', protector: 'e1', protected: 'e0' })
    expect(damageOn(e.state, 'e0')).toEqual([])
    expect(damageOn(e.state, 'e1')).toHaveLength(3)
    expect(u(e.state, 'e0').mp10).toBe(3 * 35)
    expect(u(e.state, 'e1').mp10).toBe(3 * 35)
    const d = fresh()
    u(d, 'e0').hp = 1000
    put(d, 'e1', enh('protect'))
    put(d, 'e2', enh('protect-dying'))
    expect(trio(d).state.log).toContainEqual({ t: 'protect', protector: 'e2', protected: 'e0' })
    const w = fresh()
    put(w, 'e2', enh('protect-ward', { ward: 'test:slime' }))
    expect(trio(w).state.log).toContainEqual({ t: 'protect', protector: 'e2', protected: 'e0' })
  })
  it('反击打回攻击方；反击无效让它作罢；被控制时不反击', () => {
    const s = fresh()
    put(s, 'e0', enh('counter', { value: 0.8 }))
    const e = trio(s)
    expect(e.state.log.filter((l) => l.t === 'act' && l.kind === 'counter')).toHaveLength(3)
    expect(damageOn(e.state, 'a1')).toHaveLength(3)
    const b = fresh()
    put(b, 'e0', enh('counter', { value: 0.8 }))
    put(b, 'a1', enh('counter-block'))
    expect(damageOn(trio(b).state, 'a1')).toEqual([])
    const c = fresh()
    put(c, 'e0', enh('counter', { value: 0.8, origin: 'relay' }))
    put(c, 'e0', { effect: 'ailment', key: 'charm', by: 'ally' })
    expect(damageOn(trio(c).state, 'a1')).toEqual([])
  })
  it('追击：攻击方的队友对没倒下的指定目标追击；攻击方本人不追击', () => {
    const s = fresh()
    put(s, 'a2', enh('chase', { value: 0.8, by: 'ally' }))
    put(s, 'a1', enh('chase', { value: 0.8, by: 'ally' }))
    const e = trio(s)
    const chases = e.state.log.filter((l) => l.t === 'act' && l.kind === 'chase')
    expect(chases).toHaveLength(3)
    expect(chases.every((l) => l.t === 'act' && l.actor === 'a2' && l.targets[0] === 'e0')).toBe(true)
  })
})

describe('附加异常、无效与减益反射', () => {
  it('攻击时附加异常按攻击方的计数持续；某异常无效挡下；状态异常无效挡一次后用掉', () => {
    const s = fresh()
    put(s, 'a1', enh('inflict', { ailment: 'poison', lasts: 2, by: 'ally' }))
    const e = trio(s)
    expect(u(e.state, 'e0').statuses.filter((x) => x.key === 'poison')).toHaveLength(3)
    expect(u(e.state, 'e0').statuses[0]).toEqual({ effect: 'ailment', key: 'poison', value: 0.04, by: 'ally', expires: 3 })
    const i = fresh()
    put(i, 'a1', enh('inflict', { ailment: 'poison', lasts: 2, by: 'ally' }))
    put(i, 'e0', enh('immune', { ailment: 'poison' }))
    const ei = trio(i)
    expect(ei.state.log.filter((l) => l.t === 'resist' && l.by === 'immune')).toHaveLength(3)
    const g = fresh()
    put(g, 'a1', enh('inflict', { ailment: 'stun', lasts: 1, by: 'ally' }))
    put(g, 'e0', enh('ailment-guard', { times: 1 }))
    const eg = trio(g)
    expect(eg.state.log.filter((l) => l.t === 'resist' && l.by === 'guard')).toHaveLength(1)
    expect(u(eg.state, 'e0').statuses.filter((x) => x.key === 'stun')).toHaveLength(2)
    expect(u(eg.state, 'e0').statuses.some((x) => x.key === 'ailment-guard')).toBe(false)
  })
  it('减益无效挡一次；减益反射让减益落到施加方身上', () => {
    const s = fresh(withFinisher([{ effect: 'debuff', stat: 'def', value: 0.1, turns: 2, to: 'targets' }]))
    sturdy(s)
    put(s, 'e0', enh('debuff-guard', { times: 1 }))
    put(s, 'e2', enh('debuff-reflect'))
    const e = finisher(s, false)
    expect(u(e.state, 'e0').statuses.some((x) => x.key === 'def' || x.key === 'debuff-guard')).toBe(false)
    expect(u(e.state, 'e1').statuses.filter((x) => x.key === 'def')).toHaveLength(1)
    expect(u(e.state, 'e2').statuses.some((x) => x.key === 'def')).toBe(false)
    expect(u(e.state, 'a0').statuses.filter((x) => x.key === 'def')).toHaveLength(1)
    expect(e.state.log).toContainEqual({ t: 'resist', unit: 'e2', kind: 'def', by: 'reflect' })
  })
})

describe('辅助效果与回合结算', () => {
  it('回复 HP（高级异常期间不回）、回复 MP、解除减益、延长增益、对自己伤害（不会因此倒下）', () => {
    const s = fresh(withFinisher([
      { effect: 'support', kind: 'heal', value: 0.2, to: 'allies' },
      { effect: 'support', kind: 'restore-mp', value: 10, to: 'allies' },
      { effect: 'support', kind: 'cleanse', what: 'debuff', to: 'allies' },
      { effect: 'support', kind: 'extend', what: 'buff', value: 2, to: 'self' },
      { effect: 'support', kind: 'self-damage', value: 0.5, to: 'self' },
    ]))
    sturdy(s)
    u(s, 'a1').hp = 10000
    u(s, 'a2').hp = 10000
    put(s, 'a2', { effect: 'ailment', key: 'curse', value: 0.12 })
    put(s, 'a1', { effect: 'debuff', key: 'atk', value: 0.2 })
    put(s, 'a0', { effect: 'buff', key: 'atk', value: 0.2, by: 'ally', expires: 3 })
    u(s, 'a0').hp = 1
    const e = finisher(s)
    expect(e.state.log).toContainEqual({ t: 'heal', unit: 'a1', amount: 3600 })
    expect(e.state.log.some((l) => l.t === 'heal' && l.unit === 'a2')).toBe(false)
    expect(u(e.state, 'a1').statuses.some((x) => x.effect === 'debuff')).toBe(false)
    expect(u(e.state, 'a0').statuses.find((x) => x.key === 'atk')?.expires).toBe(5)
    // 晨先被全体回复（1 → 4001），再按当前 HP 的一半扣血
    expect(u(e.state, 'a0').hp).toBe(4001 - 2001)
    const only = fresh(withFinisher([{ effect: 'support', kind: 'self-damage', value: 0.9, to: 'self' }]))
    sturdy(only)
    u(only, 'a0').hp = 1
    expect(u(finisher(only).state, 'a0').hp).toBe(1)
  })
  it('解除强化状态按附加参数：屏障缺省解不掉，其余解掉；被动来源不解', () => {
    const s = fresh(withFinisher([{ effect: 'support', kind: 'cleanse', what: 'enhance', to: 'targets' }]))
    sturdy(s)
    put(s, 'e0', enh('barrier', { value: 99999999 }))
    put(s, 'e0', enh('counter', { value: 0.8 }))
    put(s, 'e0', enh('evade', { origin: 'passive', chance: 1 }))
    const e = finisher(s)
    expect(u(e.state, 'e0').statuses.map((x) => x.key).sort()).toEqual(['barrier', 'evade'])
  })
  it('复活：倒下的己方里先比等级，HP 为最大 HP 的比例', () => {
    const s = fresh({ ...withFinisher([{ effect: 'support', kind: 'revive', value: 0.5, to: 'allies' }]), 'test:moss': { ...UNITS['test:moss']!, level: 50 } })
    sturdy(s)
    u(s, 'a1').hp = 0
    u(s, 'a2').hp = 0
    hand(s, [['a0', 0], ['a0', 1], ['a0', 2], ['a0', 3], ['a0', 4]])
    u(s, 'a0').mp10 = 1000
    const e = engine(s, true)
    playTurn(e, [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }])
    expect(e.state.log).toContainEqual({ t: 'revive', unit: 'a2', hp: 11000 })
    expect(u(e.state, 'a1').hp).toBe(0)
  })
  it('回合结算：自动回复 HP（拘束期间不回）与 MP，在毒系之前', () => {
    const s = fresh()
    u(s, 'a1').hp = 10000
    put(s, 'a1', enh('regen-hp', { value: 0.1 }))
    put(s, 'a1', enh('regen-mp', { value: 5 }))
    u(s, 'a2').hp = 10000
    put(s, 'a2', enh('regen-hp', { value: 0.1 }))
    put(s, 'a2', { effect: 'ailment', key: 'bind' })
    const e = engine(s, true)
    roundEnd(e)
    expect(u(e.state, 'a1').hp).toBe(11800)
    expect(u(e.state, 'a1').mp10).toBe(50)
    expect(u(e.state, 'a2').hp).toBe(10000)
  })

  it('期望模式按回复禁止的存在概率折算自动回复', () => {
    const s = fresh()
    u(s, 'a1').hp = 10000
    put(s, 'a1', enh('regen-hp', { value: 0.1 }))
    put(s, 'a1', { effect: 'ailment', key: 'no-hp-recovery', weight: 0.5 })
    put(s, 'a1', enh('regen-mp', { value: 5 }))
    put(s, 'a1', { effect: 'ailment', key: 'no-mp-recovery', weight: 0.5 })
    const e = engine(s, true)
    roundEnd(e)
    expect(u(e.state, 'a1').hp).toBe(10000 + Math.round(0.1 * u(s, 'a1').maxHp) * 0.5)
    expect(u(e.state, 'a1').mp10).toBe(25)
  })

  it('推演里的毒伤害按异常命中概率折算', () => {
    const s = fresh()
    u(s, 'e0').hp = 20000
    put(s, 'e0', { effect: 'ailment', key: 'poison', value: 0.04, weight: 0.5 })
    const e = engine(s, true)
    roundEnd(e)
    expect(u(e.state, 'e0').hp).toBe(20000 - Math.round(0.04 * 0.5 * u(s, 'e0').maxHp))
  })

  it('期望模式按命中概率折算屏障的吸收与剩余量', () => {
    const s = fresh()
    put(s, 'e0', enh('barrier', { value: 1000 }))
    put(s, 'e0', enh('evade', { chance: 0.5 }))
    const e = trio(s, true)
    const barrier = u(e.state, 'e0').statuses.find((x) => x.key === 'barrier')
    expect(barrier?.value).toBeGreaterThan(0)
    expect(u(e.state, 'e0').hp).toBeLessThan(30000)
  })

  it('受控时不触发主动自动回复，接力来源仍会触发；自动回复按 chance 独立判定', () => {
    const s = fresh()
    u(s, 'a1').hp = 10000
    put(s, 'a1', enh('regen-hp', { value: 0.1, chance: 0.5, origin: 'active' }))
    put(s, 'a1', { effect: 'ailment', key: 'stun' })
    const e = engine(s, true)
    roundEnd(e)
    expect(u(e.state, 'a1').hp).toBe(10000)

    const r = fresh()
    u(r, 'a1').hp = 10000
    put(r, 'a1', enh('regen-hp', { value: 0.1, chance: 0.5, origin: 'relay' }))
    const er = engine(r, true)
    roundEnd(er)
    expect(u(er.state, 'a1').hp).toBe(10000 + Math.round(0.05 * u(er.state, 'a1').maxHp))
  })
})

describe('MP 类强化状态与蓄势', () => {
  it('贯穿攻击时 MP 获得按打出伤害的格子数，不吃 MP 倍率；被攻击时 MP 上升与被弱点攻击时 MP 上升另加', () => {
    const s = fresh()
    put(s, 'a0', enh('pierce-mp', { value: 2, by: 'ally' }))
    hand(s, [['a0', 1], ['a1', 0], ['a1', 1], ['a2', 0], ['a2', 1]])
    const e = engine(s, true)
    playTurn(e, [{ hand: 0, target: 'e1' }, { hand: 1, target: 'e1' }, { hand: 2, target: 'e1' }])
    expect(u(e.state, 'a0').mp10).toBe(60)
    const h = fresh()
    put(h, 'e0', enh('hit-mp', { value: 5 }))
    put(h, 'e0', enh('weak-hit-mp', { value: 5 }))
    expect(u(trio(h).state, 'e0').mp10).toBe(3 * (35 + 50))
  })
  it('秘技只结算被弱点攻击时 MP 上升，不结算受击 MP 与被攻击时 MP 上升', () => {
    const s = fresh()
    sturdy(s)
    put(s, 'e0', enh('hit-mp', { value: 5 }))
    put(s, 'e0', enh('weak-hit-mp', { value: 5 }))
    const e = engine(s, true)
    u(s, 'a0').mp10 = 1000
    hand(s, [['a2', 0], ['a2', 1], ['a2', 2], ['a1', 0], ['a1', 1]])
    playTurn(e, [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e1' }, { hand: 1, target: 'e1' }])
    expect(u(e.state, 'e0').mp10).toBe(50)
  })
  it('蓄势不消耗让聚能后层数保留；蓄势三连加层按原主各自判定后相加', () => {
    const s = fresh()
    u(s, 'a1').stacks = 2
    put(s, 'a1', enh('build-keep', { chance: 1, by: 'ally' }))
    expect(u(trio(s, true).state, 'a1').stacks).toBe(2)
    const t = fresh()
    put(t, 'a2', enh('trio-build-plus', { value: 1, by: 'ally' }))
    hand(t, [['a2', 1], ['a2', 2], ['a0', 4], ['a1', 0], ['a1', 1]])
    const e = engine(t, true)
    playTurn(e, [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])
    expect([u(e.state, 'a2').stacks, u(e.state, 'a0').stacks]).toEqual([2 + 2 * 3, 1 + 3])
  })
})

describe('推演：改变「打谁」的随机项分头合成（Q100 沿用 Q99）', () => {
  it('挑衅五成：两人都按概率掉血；必定挑衅只打挑衅者；不动真实状态与随机状态', () => {
    const run = (chance: number) => {
      const s = fresh()
      put(s, 'a0', enh('provoke', { chance, by: 'ally' }))
      const e = engine(s)
      const after = previewMove(e, 'e2', { card: 0, target: 'a1' })
      expect(e.random).toBe(7)
      expect(u(s, 'a1').hp).toBe(18000)
      return [20000 - u(after, 'a0').hp, 18000 - u(after, 'a1').hp]
    }
    const [full0, full1] = run(1)
    expect(full1).toBe(0)
    const [half0, half1] = run(0.5)
    near(half0!, full0! / 2)
    expect(half1).toBeGreaterThan(0)
  })
  it('保护五成：被保护者与保护者都按概率掉血；反击按概率扣攻击方的血', () => {
    const s = fresh()
    put(s, 'a2', enh('protect', { chance: 0.5, by: 'ally' }))
    put(s, 'a1', enh('counter', { chance: 0.5, value: 0.8, by: 'ally' }))
    const after = previewMove(engine(s), 'e2', { card: 0, target: 'a1' })
    expect(u(after, 'a1').hp).toBeLessThan(18000)
    expect(u(after, 'a2').hp).toBeLessThan(22000)
    expect(u(after, 'e2').hp).toBeLessThan(26000)
  })

  it('分支中一条击倒目标时仍能合成状态', () => {
    const s = fresh()
    u(s, 'e0').hp = 1
    put(s, 'e0', enh('damage-cut', { value: 0.1 }))
    put(s, 'e1', enh('protect', { chance: 0.5 }))
    const e = trio(s, true)
    const cut = u(e.state, 'e0').statuses.find((x) => x.key === 'damage-cut')
    // 三张卡各自都可能被保护，目标保留该状态的概率为 0.5³。
    expect(cut?.weight).toBeCloseTo(0.125)
  })
})
