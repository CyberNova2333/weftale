// 内置战斗包 S2（附录 D Q99）：增减益与异常状态。数据校验、各项进伤害与 MP 公式、附带效果的先后与接力、
// 异常判定与耐性、控制与封印、全员被控时空过、雾系 miss、按施加方计数到期、毒系结算、按双方分开结算、推演按期望折算。
// 数值用原创规则表（test/helpers/battle-pack.ts）。
import { describe, expect, it } from 'vitest'
import { RULESET, UNITS, ENCOUNTER, lookup } from '../helpers/battle-pack'
import { validateRuleset, validateUnit, type Ruleset, type UnitData } from '../../src/core/battle/pack/data'
import type { Effect, Status } from '../../src/core/battle/pack/effects'
import { setupState, unitOf, type CurrentAttack, type PackState } from '../../src/core/battle/pack/state'
import {
  PASS, checkPicks, deal, defaultFormula, enemyPhase, enemySettle, finisherKind, frameOf, mustPass, playTurn, previewMove, roundEnd, type Engine, type Slots,
} from '../../src/core/battle/pack/engine'
import { score, searchAi } from '../../src/core/battle/pack/ai'
import { turnsLeft } from '../../src/core/battle/pack/status'

const slots: Slots = { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }
const fresh = (overrides: Partial<Record<string, UnitData>> = {}): PackState => {
  const s = setupState(ENCOUNTER, lookup(overrides))
  s.turn = 1
  s.enemyTurn = 1
  return s
}
const engine = (state: PackState, expected = false): Engine => ({ state, random: 7, expected, slots, ai: (i, impl) => impl(i), defaultAi: searchAi })
const hand = (state: PackState, cards: Array<[string, number]>) => { state.hand = cards.map(([owner, card]) => ({ owner, card })) }
const put = (s: PackState, id: string, status: Pick<Status, 'effect' | 'key'> & Partial<Status>) => {
  unitOf(s, id)!.statuses.push({ value: 0, by: 'ally', expires: 99, ...status })
}
/** 改规则表副本里的某一项（状态自带规则表副本）。 */
const rules = (s: PackState) => s.ruleset as unknown as { status: Record<string, unknown> & { miss: Record<string, number> } }
/** 期望模式下的一击伤害（不掷骰）。 */
function damage(s: PackState, actor: string, target: string, current: Partial<CurrentAttack> = {}): number {
  s.current = { actor, kind: 'gather', target, position: 0, combo: 3, chain: -1, relayDamage: 0, expected: true, ...current }
  const out = defaultFormula({ frame: frameOf(s, 1), action: { kind: 'immediate', action: {} }, actor, targets: [target] })
  delete s.current
  return out.events[0]!.amount!
}
const near = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1)
const withFinisher = (id: 'test:ember' | 'test:shade', effects: Effect[]): Partial<Record<string, UnitData>> =>
  ({ [id]: { ...UNITS[id]!, finisher: { ...UNITS[id]!.finisher!, effects } } })
const firstDamage = (s: PackState, actor: string) => {
  const at = s.log.findIndex((l) => l.t === 'act' && l.actor === actor)
  const hit = s.log.slice(at).find((l) => l.t === 'damage')
  return hit && hit.t === 'damage' ? hit.amount : undefined
}

describe('S2 的数据', () => {
  it('秘技、化身技与接力的附带效果合格；规则表的 status 与 ai.status 合格', () => {
    expect(validateRuleset(RULESET)).toBeUndefined()
    expect(validateUnit({
      ...UNITS['test:ember'],
      finisher: { ...UNITS['test:ember']!.finisher!, effects: [{ effect: 'buff', stat: 'atk', value: 0.2, turns: 3, to: 'self', when: 'before' }, { effect: 'ailment', kind: 'poison', chance: 0.8, value: 0.3, turns: 2, to: 'targets' }] },
      avatar: { ...UNITS['test:ember']!.avatar!, effects: [{ effect: 'ailment', kind: 'weak', value: 0.1, turns: 2, to: 'target' }] },
      relay: { damage: 0.2, effects: [{ effect: 'buff', stat: 'damage', value: 0.1, turns: 1, to: 'receiver' }] },
    })).toBeUndefined()
  })
  it('不合格的效果逐项拒绝', () => {
    const fin = (effects: unknown[]) => validateUnit({ ...UNITS['test:brook'], finisher: { ...UNITS['test:brook']!.finisher!, effects } })
    const relay = (effects: unknown[]) => validateUnit({ ...UNITS['test:brook'], relay: { effects } })
    expect(fin([{ effect: 'buff', stat: 'atk', value: 0.2, turns: 1, to: 'receiver' }])).toContain('receiver')
    expect(relay([{ effect: 'buff', stat: 'atk', value: 0.2, turns: 1, to: 'target' }])).toContain('出卡之前')
    expect(relay([{ effect: 'buff', stat: 'atk', value: 0.2, turns: 1, to: 'receiver', when: 'before' }])).toContain('when')
    expect(fin([{ effect: 'buff', stat: 'pierce-taken', value: 0.2, turns: 1, to: 'self' }])).toContain('增益项')
    expect(fin([{ effect: 'debuff', stat: 'build-card-damage', value: 0.2, turns: 1, to: 'target' }])).toContain('减益项')
    expect(fin([{ effect: 'debuff', stat: 'resist-fire', value: 0.2, turns: 1, to: 'target' }])).toContain('减益项')
    expect(fin([{ effect: 'ailment', kind: 'weak', turns: 1, to: 'target' }])).toContain('虚弱')
    expect(fin([{ effect: 'ailment', kind: 'stun', value: 0.1, turns: 1, to: 'target' }])).toContain('只用于虚弱与毒系')
    expect(fin([{ effect: 'ailment', kind: 'stun', chance: 3, turns: 1, to: 'target' }])).toContain('chance')
    expect(fin([{ effect: 'ailment', kind: 'stun', turns: 0, to: 'target' }])).toContain('turns')
    expect(fin([{ effect: 'debuff', stat: 'damage-taken', value: 10.5, turns: 1, to: 'target' }])).toContain('整数')
    expect(fin([{ effect: 'ailment', kind: 'sleep', turns: 1, to: 'target' }])).toContain('kind')
  })
  it('规则表缺 status、结算时机不认识、AI 缺状态权重都拒绝', () => {
    const { status: _, ...rest } = RULESET
    expect(validateRuleset(rest)).toContain('status')
    expect(validateRuleset({ ...RULESET, status: { ...RULESET.status, settle: 'later' } })).toContain('settle')
    expect(validateRuleset({ ...RULESET, status: { ...RULESET.status, cap: [1, 0] } })).toContain('下界')
    const { weak: __, ...groups } = RULESET.ai.status
    expect(validateRuleset({ ...RULESET, ai: { ...RULESET.ai, status: groups } })).toContain('ai.status')
  })
})

describe('增减益进伤害公式（「伤害公式」页）', () => {
  // 基准：溪（水）打黏团（木）被克 0.6，聚能独奏且三连：(5000 − 2000/2.5) × 1.25 × 0.6 = 3150
  it('造成伤害上升进通用加伤；同种叠加限定在上限之内；减益反向', () => {
    const s = fresh()
    expect(damage(s, 'a1', 'e0')).toBe(3150)
    put(s, 'a1', { effect: 'buff', key: 'damage', value: 0.5 })
    expect(damage(s, 'a1', 'e0')).toBe(4725)
    put(s, 'a1', { effect: 'buff', key: 'damage', value: 1 })
    near(damage(s, 'a1', 'e0'), 5250 * 0.6 * 2.1)
    const t = fresh()
    put(t, 'a1', { effect: 'debuff', key: 'damage', value: 0.3 })
    near(damage(t, 'a1', 'e0'), 3150 * 0.7)
  })
  it('攻击上升与本属性攻击加在有效 ATK 上；别的属性攻击不算；濒死时攻击只在濒死时加', () => {
    const s = fresh()
    put(s, 'a1', { effect: 'buff', key: 'atk', value: 0.2 })
    expect(damage(s, 'a1', 'e0')).toBe(3900)
    const t = fresh()
    put(t, 'a1', { effect: 'buff', key: 'atk-water', value: 0.2 })
    expect(damage(t, 'a1', 'e0')).toBe(3900)
    put(t, 'a1', { effect: 'buff', key: 'atk-fire', value: 5 })
    expect(damage(t, 'a1', 'e0')).toBe(3900)
    const d = fresh()
    put(d, 'a1', { effect: 'buff', key: 'dying-atk', value: 0.5 })
    expect(damage(d, 'a1', 'e0')).toBe(3150)
    unitOf(d, 'a1')!.hp = 3600
    near(damage(d, 'a1', 'e0'), (7500 - 800) * 1.25 * 0.6)
  })
  it('防御下降压低有效 DEF', () => {
    const s = fresh()
    put(s, 'e0', { effect: 'debuff', key: 'def', value: 0.5 })
    near(damage(s, 'a1', 'e0'), (5000 - 400) * 1.25 * 0.6)
  })
  it('属性耐性下降只对该属性的攻击生效；中高级异常只在克制时乘「不利属性伤害上升」', () => {
    const s = fresh()
    put(s, 'e0', { effect: 'debuff', key: 'resist-water', value: 0.5 })
    near(damage(s, 'a1', 'e0'), 4725)
    // 焰（火）打黏团（木）克制 1.4：(6600 − 800) × 1 × 1.4 = 8120
    near(damage(s, 'a0', 'e0', { combo: 0 }), 8120)
    put(s, 'e0', { effect: 'ailment', key: 'burn', value: 0.08 })
    near(damage(s, 'a0', 'e0', { combo: 0 }), 8120 * 1.15)
    near(damage(s, 'a1', 'e0'), 4725)
  })
  it('虚弱加伤＝效果值（取最大）× 异常种类数，进通用加伤', () => {
    const s = fresh()
    put(s, 'e0', { effect: 'ailment', key: 'weak', value: 0.1 })
    put(s, 'e0', { effect: 'ailment', key: 'weak', value: 0.05 })
    put(s, 'e0', { effect: 'ailment', key: 'poison', value: 0.04 })
    put(s, 'e0', { effect: 'ailment', key: 'poison', value: 0.04 })
    put(s, 'e0', { effect: 'ailment', key: 'stun' })
    near(damage(s, 'a1', 'e0'), 3150 * 1.3)
  })
  it('受伤害上升在最后加固定值，合计有上限', () => {
    const s = fresh()
    put(s, 'e0', { effect: 'debuff', key: 'damage-taken', value: 1000 })
    expect(damage(s, 'a1', 'e0')).toBe(4150)
    put(s, 'e0', { effect: 'debuff', key: 'damage-taken', value: 1_000_000 })
    expect(damage(s, 'a1', 'e0')).toBe(3150 + 400_000)
  })
  it('受贯穿伤害上升只对贯穿；蓄势后伤害乘在蓄势倍率上（不超过上限）', () => {
    const s = fresh()
    const pierce = { kind: 'pierce', direction: 'row', combo: 0 } as const
    // (6600 − 800) × 0.65 × 1 × 1.4 = 5278
    near(damage(s, 'a0', 'e0', pierce), 5278)
    put(s, 'e0', { effect: 'debuff', key: 'pierce-taken', value: 1 })
    near(damage(s, 'a0', 'e0', pierce), 5278 * 2)
    near(damage(s, 'a0', 'e0', { combo: 0 }), 8120)
    const b = fresh()
    unitOf(b, 'a0')!.stacks = 2
    const plain = damage(b, 'a0', 'e0', pierce)
    put(b, 'a0', { effect: 'buff', key: 'built-damage', value: 1 })
    near(damage(b, 'a0', 'e0', pierce), plain * 2)
  })
  it('秘技伤害乘在必杀系数上；化身技伤害只对化身技', () => {
    const s = fresh()
    // 焰的秘技系数 3 + 0.25 × 4 = 4：(5800 × 4) × 1.4 = 32480
    near(damage(s, 'a0', 'e0', { kind: 'finisher', combo: 0, chain: -1 }), 32480)
    put(s, 'a0', { effect: 'buff', key: 'finisher-damage', value: 0.5 })
    near(damage(s, 'a0', 'e0', { kind: 'finisher', combo: 0 }), 32480 * 1.5)
    put(s, 'a0', { effect: 'buff', key: 'avatar-damage', value: 0.5 })
    near(damage(s, 'a0', 'e0', { kind: 'finisher', combo: 0 }), 32480 * 1.5)
  })
})

describe('增减益进 MP 公式（「MP计算公式」页）', () => {
  const trio = (s: PackState, expected = true) => {
    hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a0', 0], ['a2', 0]])
    const e = engine(s, expected)
    playTurn(e, [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])
    return e.state
  }
  it('聚能 MP 只乘聚能的单卡原始 MP（先取整）；MP 获得量乘最后一步；聚能三连的固定 MP 不吃', () => {
    const g = fresh()
    put(g, 'a1', { effect: 'buff', key: 'gather-mp', value: 0.5 })
    // round(85×1.5)=128→147；round(115×1.5)=173→198；round(145×1.5)=218→250；另加三连 150
    expect(unitOf(trio(g), 'a1')!.mp10).toBe(150 + 147 + 198 + 250)
    const m = fresh()
    put(m, 'a1', { effect: 'buff', key: 'mp-gain', value: 0.5 })
    expect(unitOf(trio(m), 'a1')!.mp10).toBe(150 + 146 + 198 + 250)
  })
})

describe('附带效果', () => {
  it('秘技的效果按 when 在伤害之前或之后生效；持续回合按施加方的计数记下到期', () => {
    const run = (when?: 'before') => {
      const s = fresh(withFinisher('test:ember', [{ effect: 'buff', stat: 'atk', value: 0.5, turns: 2, to: 'self', ...(when ? { when } : {}) }]))
      unitOf(s, 'a0')!.mp10 = 1000
      hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a2', 0], ['a2', 1]])
      const e = engine(s, true)
      playTurn(e, [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }])
      return e.state
    }
    const before = run('before')
    const after = run()
    near(firstDamage(before, 'a0')!, (9900 - 800) * 4 * 1.4)
    near(firstDamage(after, 'a0')!, 32480)
    for (const s of [before, after]) expect(unitOf(s, 'a0')!.statuses).toEqual([{ effect: 'buff', key: 'atk', value: 0.5, by: 'ally', expires: 3 }])
  })
  it('接力效果在接力成立时、出卡之前给接收方', () => {
    const s = fresh({ 'test:brook': { ...UNITS['test:brook']!, relay: { damage: 0.1, effects: [{ effect: 'buff', stat: 'damage', value: 0.5, turns: 1, to: 'receiver' }] } } })
    unitOf(s, 'a1')!.gauge = 3
    hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a2', 0], ['a2', 1]])
    const e = engine(s, true)
    playTurn(e, [{ hand: 0, target: 'e0', relayTo: 'a0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])
    const log = e.state.log
    const status = log.findIndex((l) => l.t === 'status' && l.unit === 'a0')
    const act = log.findIndex((l) => l.t === 'act' && l.actor === 'a0')
    expect(status).toBeGreaterThan(-1)
    expect(status).toBeLessThan(act)
    expect(unitOf(e.state, 'a0')!.statuses).toEqual([{ effect: 'buff', key: 'damage', value: 0.5, by: 'ally', expires: 2 }])
  })
  it('异常的成功率＝chance − 目标的异常耐性：降到 0 即抵抗（不掷骰）；超过 1 即必定；推演里按成功率折算', () => {
    const stun = (chance: number) => withFinisher('test:ember', [{ effect: 'ailment', kind: 'stun', chance, turns: 1, to: 'targets' }])
    const sturdy = (st: PackState) => { for (const id of ['e0', 'e1', 'e2']) unitOf(st, id)!.hp = 10_000_000 }
    const s = fresh(stun(0.5))
    sturdy(s)
    put(s, 'e0', { effect: 'buff', key: 'resist', value: 0.5, by: 'enemy' })
    unitOf(s, 'a0')!.mp10 = 1000
    hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a2', 0], ['a2', 1]])
    const real = engine(structuredClone(s))
    playTurn(real, [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }])
    expect(real.state.log).toContainEqual({ t: 'resist', unit: 'e0', kind: 'stun' })
    expect(unitOf(real.state, 'e0')!.statuses.some((x) => x.key === 'stun')).toBe(false)
    const guess = engine(structuredClone(s), true)
    playTurn(guess, [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }])
    expect(unitOf(guess.state, 'e1')!.statuses).toEqual([{ effect: 'ailment', key: 'stun', value: 0, by: 'ally', expires: 2, weight: 0.5 }])
    const sure = fresh(stun(1.3))
    sturdy(sure)
    put(sure, 'e0', { effect: 'buff', key: 'resist', value: 0.2, by: 'enemy' })
    unitOf(sure, 'a0')!.mp10 = 1000
    hand(sure, [['a1', 0], ['a1', 1], ['a1', 2], ['a2', 0], ['a2', 1]])
    const g2 = engine(sure, true)
    playTurn(g2, [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }])
    expect(unitOf(g2.state, 'e0')!.statuses.find((x) => x.key === 'stun')).toEqual({ effect: 'ailment', key: 'stun', value: 0, by: 'ally', expires: 2 })
  })
  it('倒下时身上的状态清空', () => {
    const s = fresh()
    put(s, 'e0', { effect: 'debuff', key: 'def', value: 0.1 })
    unitOf(s, 'e0')!.hp = 1
    hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a2', 0], ['a2', 1]])
    const e = engine(s)
    playTurn(e, [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e1' }, { hand: 2, target: 'e1' }])
    expect(unitOf(e.state, 'e0')!.hp).toBe(0)
    expect(unitOf(e.state, 'e0')!.statuses).toEqual([])
  })
})

describe('控制、封印与空过', () => {
  it('被控制的我方单位不发卡、不能当接力对象、不能放必杀；秘技封印也不能放必杀', () => {
    const s = fresh()
    put(s, 'a1', { effect: 'ailment', key: 'stun', by: 'enemy' })
    for (let seed = 1; seed < 20; seed++) {
      const e = engine(structuredClone(s))
      e.random = seed
      deal(e)
      expect(e.state.hand.every((h) => h.owner !== 'a1')).toBe(true)
    }
    unitOf(s, 'a2')!.gauge = 3
    hand(s, [['a2', 0], ['a2', 1], ['a2', 2], ['a0', 0], ['a0', 1]])
    expect(() => checkPicks(s, [{ hand: 0, target: 'e0', relayTo: 'a1' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])).toThrow('被控制')
    unitOf(s, 'a1')!.mp10 = 1000
    expect(finisherKind({ state: s }, unitOf(s, 'a1')!)).toBeUndefined()
    unitOf(s, 'a0')!.mp10 = 1000
    expect(finisherKind({ state: s }, unitOf(s, 'a0')!)).toBe('finisher')
    put(s, 'a0', { effect: 'ailment', key: 'finisher-seal', by: 'enemy' })
    expect(finisherKind({ state: s }, unitOf(s, 'a0')!)).toBeUndefined()
  })
  it('本组前面的必杀让自己人被控制时，后面轮到她的卡落空', () => {
    const s = fresh(withFinisher('test:ember', [{ effect: 'ailment', kind: 'stun', turns: 1, to: 'allies' }]))
    unitOf(s, 'a0')!.mp10 = 1000
    hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a2', 0], ['a2', 1]])
    const e = engine(s, true)
    playTurn(e, [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }])
    expect(e.state.log.filter((l) => l.t === 'skip')).toEqual([{ t: 'skip', unit: 'a1' }, { t: 'skip', unit: 'a1' }])
    expect(e.state.log.some((l) => l.t === 'act' && l.actor === 'a1')).toBe(false)
  })
  it('我方全员被控制：手里没有卡，只能交 { pass: true } 空过；敌方照常出手', () => {
    const s = fresh()
    for (const id of ['a0', 'a1', 'a2']) put(s, id, { effect: 'ailment', key: 'bind', by: 'enemy' })
    const e = engine(s)
    deal(e)
    expect(e.state.hand).toEqual([])
    expect(mustPass(e.state)).toBe(true)
    expect(() => checkPicks(e.state, [])).toThrow('空过')
    expect(() => checkPicks(e.state, [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])).toThrow('空过')
    checkPicks(e.state, [PASS])
    playTurn(e, [PASS] as never)
    expect(e.state.log.filter((l) => l.t === 'skip').map((l) => (l as { unit: string }).unit)).toEqual(['a0', 'a1', 'a2'])
    enemyPhase(e)
    expect(e.state.log.some((l) => l.t === 'act' && l.actor.startsWith('e'))).toBe(true)
  })
  it('被控制的敌方单位这一回合不出手', () => {
    const s = fresh()
    put(s, 'e0', { effect: 'ailment', key: 'charm' })
    const e = engine(s)
    enemyPhase(e)
    expect(e.state.log).toContainEqual({ t: 'skip', unit: 'e0' })
    expect(e.state.log.some((l) => l.t === 'act' && l.actor === 'e0')).toBe(false)
  })
})

describe('雾系 miss', () => {
  it('miss 的目标不掉血，但照样结算受击 MP；攻击方照拿攻击 MP（Q99）', () => {
    const s = fresh()
    rules(s).status.miss.darkness = 1
    put(s, 'a1', { effect: 'ailment', key: 'darkness', by: 'enemy' })
    hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a0', 0], ['a2', 0]])
    const e = engine(s)
    playTurn(e, [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])
    expect(e.state.log.filter((l) => l.t === 'miss')).toHaveLength(3)
    expect(e.state.log.some((l) => l.t === 'damage')).toBe(false)
    expect(unitOf(e.state, 'e0')!.hp).toBe(30000)
    expect(unitOf(e.state, 'e0')!.mp10).toBe(3 * 35)
    expect(unitOf(e.state, 'a1')!.mp10).toBe(150 + 97 + 132 + 166)
  })
  it('推演按 miss 概率折算伤害；秘技不受雾系影响', () => {
    const s = fresh()
    put(s, 'a1', { effect: 'ailment', key: 'darkness', by: 'enemy' })
    hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a0', 0], ['a2', 0]])
    const e = engine(structuredClone(s), true)
    playTurn(e, [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])
    near(firstDamage(e.state, 'a1')!, 3150 * 0.7)
    const f = fresh()
    rules(f).status.miss.darkness = 1
    put(f, 'a0', { effect: 'ailment', key: 'darkness', by: 'enemy' })
    unitOf(f, 'a0')!.mp10 = 1000
    hand(f, [['a1', 0], ['a1', 1], ['a1', 2], ['a2', 0], ['a2', 1]])
    const g = engine(f, true)
    playTurn(g, [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }])
    near(firstDamage(g.state, 'a0')!, 32480)
  })
})

describe('回合结算：到期与毒系（「技能触发机制」页）', () => {
  it('一起结算：计数 +1 后到期的消失，剩余回合按施加方的计数', () => {
    const s = fresh()
    put(s, 'a0', { effect: 'buff', key: 'atk', value: 0.2, expires: 2 })
    put(s, 'a0', { effect: 'buff', key: 'def', value: 0.2, expires: 3 })
    const e = engine(s)
    roundEnd(e)
    expect([e.state.turn, e.state.enemyTurn]).toEqual([2, 2])
    expect(unitOf(e.state, 'a0')!.statuses.map((x) => x.key)).toEqual(['def'])
    expect(turnsLeft(e.state, unitOf(e.state, 'a0')!.statuses[0]!)).toBe(1)
    roundEnd(e)
    expect(unitOf(e.state, 'a0')!.statuses).toEqual([])
  })
  it('毒系在到期之后结算：1 回合的毒不掉血；比例合计封顶、单次掉血封顶；不吃受伤害上升', () => {
    const one = fresh()
    put(one, 'e0', { effect: 'ailment', key: 'poison', value: 0.04, expires: 2 })
    const e1 = engine(one)
    roundEnd(e1)
    expect(unitOf(e1.state, 'e0')!.hp).toBe(30000)
    const two = fresh()
    put(two, 'e0', { effect: 'ailment', key: 'poison', value: 0.04, expires: 3 })
    put(two, 'e0', { effect: 'debuff', key: 'damage-taken', value: 5000, expires: 3 })
    const e2 = engine(two)
    roundEnd(e2)
    expect(unitOf(e2.state, 'e0')!.hp).toBe(30000 - 1200)
    expect(e2.state.log).toContainEqual({ t: 'damage', target: 'e0', amount: 1200, source: 'poison' })
    const capped = fresh()
    put(capped, 'e0', { effect: 'ailment', key: 'poison', value: 0.3 })
    put(capped, 'e0', { effect: 'ailment', key: 'curse', value: 0.12 })
    const e3 = engine(capped)
    roundEnd(e3)
    expect(unitOf(e3.state, 'e0')!.hp).toBe(30000 - 8400)
    const big = fresh({ 'test:slime': { ...UNITS['test:slime']!, hp: 40000 } })
    put(big, 'e0', { effect: 'ailment', key: 'curse', value: 0.12 })
    put(big, 'e0', { effect: 'ailment', key: 'burn', value: 0.2 })
    const e4 = engine(big)
    roundEnd(e4)
    expect(unitOf(e4.state, 'e0')!.hp).toBe(40000 - 9000)
  })
  it('按双方分开结算：我方出手后敌方先结算（敌方计数 +1、敌方单位掉毒）；我方施加的按我方计数到期', () => {
    const s = fresh()
    rules(s).status.settle = 'split'
    s.enemyTurn = 0
    put(s, 'e0', { effect: 'ailment', key: 'poison', value: 0.04, by: 'ally', expires: 2 })
    put(s, 'a1', { effect: 'debuff', key: 'atk', value: 0.2, by: 'enemy', expires: 2 })
    const e = engine(s)
    enemySettle(e)
    expect(e.state.enemyTurn).toBe(1)
    expect(unitOf(e.state, 'e0')!.hp).toBe(30000 - 1200)
    roundEnd(e)
    expect([e.state.turn, e.state.enemyTurn]).toEqual([2, 1])
    expect(unitOf(e.state, 'e0')!.statuses).toEqual([])
    expect(unitOf(e.state, 'a1')!.statuses.map((x) => x.key)).toEqual(['atk'])
    enemySettle(e)
    expect(unitOf(e.state, 'a1')!.statuses).toEqual([])
  })
  it('一起结算时敌方结算是空操作', () => {
    const s = fresh()
    put(s, 'e0', { effect: 'ailment', key: 'poison', value: 0.04, expires: 3 })
    const e = engine(s)
    enemySettle(e)
    expect([e.state.enemyTurn, unitOf(e.state, 'e0')!.hp]).toEqual([1, 30000])
  })
})

describe('搜索式 AI 按期望值折算状态（Q99）', () => {
  it('推演里带概率的异常记成 weight，不动真实状态与随机状态；打分计入施加的状态', () => {
    const s = fresh(withFinisher('test:shade', [{ effect: 'ailment', kind: 'stun', chance: 0.5, turns: 1, to: 'targets' }]))
    unitOf(s, 'e2')!.mp10 = 1000
    const e = engine(s)
    const after = previewMove(e, 'e2', { finisher: true, target: 'a0' })
    expect(unitOf(after, 'a0')!.statuses).toEqual([{ effect: 'ailment', key: 'stun', value: 0, by: 'enemy', expires: 2, weight: 0.5 }])
    expect(unitOf(s, 'a0')!.statuses).toEqual([])
    expect(e.random).toBe(7)
    const plain = structuredClone(s)
    ;(plain.ruleset.ai as { status: Record<string, number> }).status = Object.fromEntries(Object.keys(RULESET.ai.status).map((k) => [k, 0]))
    expect(score(s, after, 'e2')).toBeGreaterThan(score(plain, after, 'e2'))
  })
})

// 规则表的类型须与夹具同形（编译期核对）
const _shape: Ruleset = RULESET
void _shape
