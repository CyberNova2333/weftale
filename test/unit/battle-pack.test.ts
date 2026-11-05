// 内置战斗包（附录 D Q96，S1 核心循环）：数据校验、开局与发卡、出卡结算（MP、三连与独奏、贯穿、蓄势、接力、必杀、属性）、
// 敌方搜索式 AI、回合结算与胜负、经框架整次提交与重放。数值用原创规则表（test/helpers/battle-pack.ts）。
import { describe, expect, it } from 'vitest'
import { RULESET, UNITS, ENCOUNTER, lookup } from '../helpers/battle-pack'
import { validateEncounterData, validateRuleset, validateUnit } from '../../src/core/battle/pack/data'
import { setupState, unitOf, type PackState } from '../../src/core/battle/pack/state'
import { checkPicks, deal, defaultFormula, defaultTargeting, frameOf, matchup, playTurn, previewMove, type Engine, type Slots } from '../../src/core/battle/pack/engine'
import { searchAi } from '../../src/core/battle/pack/ai'
import { createPipeline, setupBattle, type PackDeps } from '../../src/core/battle/pack/policy'
import { dispatch, readSpec, snapshot, statusOf, type BattleRuntime } from '../../src/core/battle/runtime'

const slots: Slots = { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }
const deps: PackDeps = { lookup: lookup(), slots, ai: (i, impl) => impl(i), defaultAi: searchAi }
const fresh = (): PackState => setupState(ENCOUNTER, lookup())
const engine = (state: PackState, expected = false): Engine => ({ state, random: 7, expected, slots, ai: (i, impl) => impl(i), defaultAi: searchAi })
/** 把手牌摆成指定的几张：[单位 id, 第几张卡]。 */
const hand = (state: PackState, cards: Array<[string, number]>) => { state.hand = cards.map(([owner, card]) => ({ owner, card })) }

describe('内置战斗包的数据', () => {
  it('原创规则表、合成单位与遭遇都合格', () => {
    expect(validateRuleset(RULESET)).toBeUndefined()
    for (const u of Object.values(UNITS)) expect(validateUnit(u)).toBeUndefined()
    expect(validateEncounterData(ENCOUNTER)).toBeUndefined()
  })
  it('不合格的逐项拒绝', () => {
    expect(validateUnit({ ...UNITS['test:brook'], avatar: { value: 3, range: 'all' } })).toContain('满级')
    expect(validateUnit({ ...UNITS['test:brook'], cards: [{ kind: 'gather', direction: 'row' }, ...UNITS['test:brook']!.cards.slice(1)] })).toContain('direction')
    expect(validateUnit({ ...UNITS['test:brook'], cards: UNITS['test:brook']!.cards.slice(0, 4) })).toContain('5 张')
    expect(validateEncounterData({ ...ENCOUNTER, allies: [{ unit: 'test:ember', cell: 1 }, { unit: 'test:brook', cell: 1 }] })).toContain('站位重复')
    expect(validateRuleset({ ...RULESET, build: { ...RULESET.build, gatherMp: [1] } })).toContain('gatherMp')
  })
})

describe('开局与发卡', () => {
  it('阵形加成是独立系数；秘技满级 MP 上限 150；状态里带规则表副本', () => {
    const s = fresh()
    const ember = unitOf(s, 'a0')!
    expect([ember.atk, ember.def, ember.mpCap10]).toEqual([6600, 3300, 1500])
    expect(unitOf(s, 'a1')!.mpCap10).toBe(1000)
    expect(s.leader).toBe('a0')
    expect(s.ruleset).toEqual(RULESET)
  })
  it('开局发 5 张，来自至多 3 名我方单位；同一种子结果相同', () => {
    const a = setupBattle(ENCOUNTER, 42, deps)
    const b = setupBattle(ENCOUNTER, 42, deps)
    expect(a).toEqual(b)
    const state = a.data as unknown as PackState
    expect(state.hand).toHaveLength(5)
    expect(new Set(state.hand.map((h) => h.owner)).size).toBeLessThanOrEqual(3)
    expect(state.turn).toBe(1)
  })
  it('上一回合出过卡的单位降为 0 级、独奏的降为 −1：4 名以上时下一手不发给她们', () => {
    const s = setupState({ ...ENCOUNTER, allies: [...ENCOUNTER.allies, { unit: 'test:slime', cell: 0 }] }, lookup())
    s.previous = { owners: ['a1'], solo: 'a0' }
    // 优先级：a2、a3 = 2，a1 = 0，a0 = −1（队长判定成功也只到 0）→ 选 a2、a3、a1
    for (let seed = 1; seed < 30; seed++) {
      const e = engine(structuredClone(s))
      e.random = seed
      deal(e)
      expect(new Set(e.state.hand.map((h) => h.owner))).not.toContain('a0')
    }
  })
})

describe('出卡结算', () => {
  it('聚能三连且独奏：全员加固定 MP，攻击 MP 按格位加成、先手聚能奖励与单位类型逐步取整', () => {
    const s = fresh()
    hand(s, [['a1', 0], ['a1', 1], ['a1', 2], ['a0', 0], ['a2', 0]])
    const e = engine(s, true)
    const picks = [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }]
    checkPicks(s, picks)
    playTurn(e, picks)
    // 溪（support，攻击 MP 率 1.15）：(6×1+2.5)→8.5→9.7；(6×1.5+2.5)→11.5→13.2；(6×2+2.5)→14.5→16.6；另加三连 15
    expect(unitOf(e.state, 'a1')!.mp10).toBe(150 + 97 + 132 + 166)
    expect(unitOf(e.state, 'a0')!.mp10).toBe(150)
    expect(e.state.log.find((l) => l.t === 'combo')).toEqual({ t: 'combo', solo: true, trio: 'gather' })
    expect(e.state.previous).toEqual({ owners: ['a1'], solo: 'a1' })
  })
  it('伤害按分级公式：基础伤害（下限）× 卡型系数 × 属性系数 × 通用加伤 × 浮动（期望 1.0）', () => {
    const s = fresh()
    s.current = { actor: 'a1', kind: 'gather', target: 'e0', position: 0, combo: 3, chain: -1, relayDamage: 0, expected: true }
    const out = defaultFormula({ frame: frameOf(s, 1), action: { kind: 'immediate', action: {} }, actor: 'a1', targets: ['e0'] })
    // 水打木被克 0.6：(5000 − 2000/2.5) × 1.25 × 0.6 = 3150
    expect(out.events).toEqual([{ type: 'damage', target: 'e0', amount: 3150 }])
    expect(out.random).toBeUndefined()
    expect([matchup('fire', 'wood'), matchup('wood', 'fire'), matchup('light', 'dark'), matchup('dark', 'light'), matchup('none', 'fire')]).toEqual([1, -1, 1, 1, 0])
  })
  it('真实结算消耗随机数并交回新状态；每个目标各自浮动', () => {
    const s = fresh()
    s.current = { actor: 'a0', kind: 'pierce', direction: 'row', target: 'e1', position: 2, combo: 0, chain: -1, relayDamage: 0, expected: false }
    const out = defaultFormula({ frame: frameOf(s, 99), action: { kind: 'immediate', action: {} }, actor: 'a0', targets: ['e0', 'e1', 'e2'] })
    expect(out.events).toHaveLength(3)
    expect(out.random?.state).not.toBe(99)
  })
  it('贯穿横向打目标所在行；指定目标倒下时取格号最小的存活单位', () => {
    const s = fresh()
    s.current = { actor: 'a0', kind: 'pierce', direction: 'row', target: 'e1', position: 0, combo: 0, chain: -1, relayDamage: 0, expected: true }
    expect(defaultTargeting({ frame: frameOf(s, 1), action: { kind: 'immediate', action: {} }, actor: 'a0', candidates: ['e0', 'e1', 'e2'] }).targets).toEqual(['e0', 'e1', 'e2'])
    s.current = { ...s.current, kind: 'gather', target: 'gone' }
    delete (s.current as { direction?: unknown }).direction
    expect(defaultTargeting({ frame: frameOf(s, 1), action: { kind: 'immediate', action: {} }, actor: 'a0', candidates: ['e1', 'e2'] }).targets).toEqual(['e1'])
  })
  it('蓄势：蓄势卡 +1 层，下一张贯穿吃层数加成后清零；蓄势三连额外加层', () => {
    const s = fresh()
    hand(s, [['a2', 1], ['a2', 2], ['a2', 0], ['a2', 3], ['a0', 0]])
    const e = engine(s, true)
    playTurn(e, [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 3, target: 'e0' }])
    expect(unitOf(e.state, 'a2')!.stacks).toBe(0)
    expect(e.state.log.filter((l) => l.t === 'stacks').map((l) => (l as { stacks: number }).stacks)).toEqual([1, 2, 0])
    const t = fresh()
    hand(t, [['a2', 1], ['a2', 2], ['a0', 4], ['a1', 4], ['a0', 0]])
    const f = engine(t, true)
    playTurn(f, [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])
    // 苔两张、余烬一张蓄势；三连后各再加 2 层
    expect([unitOf(f.state, 'a2')!.stacks, unitOf(f.state, 'a0')!.stacks]).toEqual([2 + 2 + 2, 1 + 2])
  })
  it('接力：原主接力槽满才可接力；接收方代打，发起方清零、接收方 +1；接力卡算两人共用的独奏', () => {
    const s = fresh()
    hand(s, [['a1', 0], ['a0', 0], ['a0', 1], ['a2', 0], ['a1', 1]])
    expect(() => checkPicks(s, [{ hand: 0, target: 'e0', relayTo: 'a0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])).toThrow('接力槽未满')
    unitOf(s, 'a1')!.gauge = 3
    const picks = [{ hand: 0, target: 'e0', relayTo: 'a0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e1' }]
    checkPicks(s, picks)
    const e = engine(s, true)
    playTurn(e, picks)
    expect(e.state.log.filter((l) => l.t === 'act').map((l) => (l as { actor: string }).actor)).toEqual(['a0', 'a0', 'a0'])
    expect([unitOf(e.state, 'a1')!.gauge, unitOf(e.state, 'a0')!.gauge]).toEqual([0, 3])
    expect(e.state.log.find((l) => l.t === 'combo')).toEqual({ t: 'combo', solo: true })
    expect(e.state.previous.owners).toEqual(['a1', 'a0'])
  })
  it('必杀：MP 够即可放；MP 够化身技且已解放时只能放化身技；同一单位一回合一次；连位加成', () => {
    const s = fresh()
    hand(s, [['a1', 0], ['a1', 1], ['a2', 0], ['a2', 1], ['a0', 0]])
    unitOf(s, 'a2')!.mp10 = 1000
    unitOf(s, 'a0')!.mp10 = 1500
    // 敌方血量加厚，免得第一下就全灭、后两张不结算
    for (const u of s.units) if (u.side === 'enemy') u.hp = 10_000_000
    expect(() => checkPicks(s, [{ finisher: 'a0', target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }])).toThrow('不能放这一必杀')
    expect(() => checkPicks(s, [{ finisher: 'a2', target: 'e0' }, { finisher: 'a2', target: 'e0' }, { hand: 1, target: 'e0' }])).toThrow('一回合只放一次')
    const picks = [{ avatar: 'a0', target: 'e0' }, { finisher: 'a2', target: 'e0' }, { hand: 0, target: 'e0' }]
    checkPicks(s, picks)
    const e = engine(s, true)
    playTurn(e, picks)
    expect([unitOf(e.state, 'a0')!.mp10, unitOf(e.state, 'a2')!.mp10]).toEqual([0, 0])
    const acts = e.state.log.filter((l) => l.t === 'act') as unknown as Array<{ kind: string; targets: string[] }>
    expect(acts.map((a) => a.kind)).toEqual(['avatar', 'finisher', 'gather'])
    // 化身技范围为全体；必杀不加攻击 MP、目标也不得受击 MP
    expect(acts[0]!.targets).toEqual(['e0', 'e1', 'e2'])
  })
  it('整组校验：张数、重复手牌、目标须为存活敌方', () => {
    const s = fresh()
    hand(s, [['a1', 0], ['a1', 1], ['a2', 0], ['a2', 1], ['a0', 0]])
    expect(() => checkPicks(s, [{ hand: 0, target: 'e0' }])).toThrow('恰好出 3 张')
    expect(() => checkPicks(s, [{ hand: 0, target: 'e0' }, { hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }])).toThrow('重复')
    expect(() => checkPicks(s, [{ hand: 0, target: 'a1' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }])).toThrow('存活的敌方')
  })
})

describe('敌方搜索式 AI', () => {
  it('能击杀时选击杀（击杀权重远大于伤害）；同样击杀时取伤害更大的那一手；同一状态必得同一行动', () => {
    const s = fresh()
    unitOf(s, 'a1')!.hp = 500
    const e = engine(s)
    const shade = unitOf(s, 'e2')!
    const options = shade.cards.flatMap((_, card) => ['a0', 'a1', 'a2'].map((target) => ({ card, target })))
    const decide = () => searchAi({ frame: frameOf(s, 1), side: 'enemy', actor: 'e2', options, preview: (m) => previewMove(e, 'e2', m) })
    const decision = decide()
    if (!('card' in decision.action)) throw new Error('敌方测试预期为单次行动')
    const after = previewMove(e, 'e2', decision.action)
    expect(unitOf(after, 'a1')!.hp).toBe(0)
    // 暗影的竖向贯穿打第 1 列（格 1、4、7），连带打到全队：比只打 a1 的单体卡分数更高
    expect(decision.action).toEqual({ card: 2, target: 'a0' })
    expect(decide()).toEqual(decision)
  })
})

describe('经框架整次提交', () => {
  const run = (seed: number, turns: number) => {
    const spec = setupBattle(ENCOUNTER, seed, deps)
    let rt: BattleRuntime = readSpec(spec)
    const p = createPipeline(deps)
    for (let i = 0; i < turns && statusOf(rt) === 'active'; i++) {
      const state = rt.frame.data as unknown as PackState
      const target = state.units.find((u) => u.side === 'enemy' && u.hp > 0)!.id
      rt = dispatch(rt, { kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target })) }, p).runtime
    }
    return rt
  }
  it('一回合：我方出卡 → 敌方出手 → 回合 +1、发下一手；同种子同行动序列可重放', () => {
    const a = run(5, 3)
    const b = run(5, 3)
    expect(snapshot(a)).toEqual(snapshot(b))
    const state = a.frame.data as unknown as PackState
    expect(state.turn).toBeGreaterThan(1)
    expect(state.log.some((l) => l.t === 'act' && l.actor.startsWith('e'))).toBe(true)
  })
  it('打到分出胜负：写出 result，之后拒绝新行动', () => {
    const rt = run(11, 60)
    expect(statusOf(rt)).toBe('ended')
    const result = rt.frame.result as { outcome: string; turns: number }
    expect(['win', 'lose']).toContain(result.outcome)
    expect(() => dispatch(rt, { kind: 'turn', actions: [] }, createPipeline(deps))).toThrow('终局')
  })
  it('非法整组不推进（原子回滚）；无效即时技能动作拒绝', () => {
    const rt = readSpec(setupBattle(ENCOUNTER, 3, deps))
    const p = createPipeline(deps)
    expect(() => dispatch(rt, { kind: 'turn', actions: [{ hand: 0, target: 'e0' }] }, p)).toThrow('恰好出 3 张')
    expect(() => dispatch(rt, { kind: 'immediate', action: {} }, p)).toThrow('unit 与 skill')
    expect(snapshot(rt)).toEqual(snapshot(readSpec(setupBattle(ENCOUNTER, 3, deps))))
  })
})

