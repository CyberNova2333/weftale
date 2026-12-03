// 原创数值夹具经真实公式解析、攻击步骤和原子提交核对；这是子链验收，不注册产品实现。
import { describe, expect, it } from 'vitest'
import { RulePipeline } from '../../src/shared/rule-pipeline'
import { ImplSlot } from '../../src/shared/slots'
import { createDamageResolver, type DamagePipeline } from '../../src/core/battle/damage'
import { roundAndApplyDamage } from '../../src/core/battle/pack/damage-stages'
import { defaultFormula } from '../../src/core/battle/pack/defaults'
import { setupState, unitOf, type PackState } from '../../src/core/battle/pack/state'
import { resolveAttack } from '../../src/core/battle/pack/strike'
import { searchAi } from '../../src/core/battle/pack/ai'
import type { Engine, Slots } from '../../src/core/battle/pack/engine'
import { dispatch, readSpec, snapshot, type BattleAction, type BattleData, type BattleFrame } from '../../src/core/battle/runtime'
import { lookup } from '../helpers/battle-pack'

const ACTION = { kind: 'immediate' as const, action: {} }
const slots: Slots = { turnOrder: (i, next) => next(i), targeting: (i, next) => next(i), formula: (i, next) => next(i) }

function setup(options: { hp?: number; values?: readonly number[]; expected?: boolean; selected?: boolean; register?: boolean; rejectAfter?: boolean } = {}) {
  const hp = options.hp ?? 273
  const data = setupState({
    ruleset: 'test:rules', allies: [{ unit: 'test:ember', cell: 4 }], enemies: [{ unit: 'test:slime', cell: 4 }],
  }, lookup({
    'test:ember': { name: '测试甲', element: 'none', role: 'balanced', hp: 10000, atk: 1000, def: 200, cards: [{ kind: 'gather' }] },
    'test:slime': { name: '测试乙', element: 'none', role: 'balanced', hp, atk: 100, def: 100, cards: [{ kind: 'gather' }] },
  }))
  let resolver: ReturnType<typeof createDamageResolver> | undefined
  const slot = new ImplSlot<DamagePipeline>(
    { name: 'battle:damage-pipeline@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    () => undefined, () => resolver?.changed(),
  )
  resolver = createDamageResolver(() => slot.current(), (input, next) => next(input))
  slot.registerBuiltin('builtin', { resolve: (input) => defaultFormula(input, input.expected) })
  if (options.register !== false) slot.registerBuiltin('numeric-probe', { resolve(input) {
    const state = input.frame.data as unknown as PackState
    return { events: input.targets.flatMap(target => (options.values ?? [272.5]).map(value => ({
      type: 'damage', target, amount: roundAndApplyDamage(value, unitOf(state, target)!.hp).requested,
    }))) }
  } })
  if (options.selected !== false) slot.select('numeric-probe')
  const pipeline = new RulePipeline<BattleFrame, BattleAction, BattleData>(['resolve', 'check'])
  pipeline.register({ id: 'single-attack', phase: 'resolve', run: ({ state }) => {
    const engine: Engine = {
      state: structuredClone(state.data) as unknown as PackState,
      random: state.random.state, expected: options.expected ?? false,
      slots: { ...slots, damage: resolver!.resolve }, ai: (i, next) => next(i), defaultAi: searchAi,
    }
    resolver!.dispatch(() => resolveAttack(engine, {
      actor: unitOf(engine.state, 'a0')!, kind: 'gather', target: 'e0',
      position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false,
    }))
    return { state: { data: engine.state as unknown as BattleData, random: { algorithm: 'mulberry32' as const, state: engine.random } } }
  } })
  pipeline.register({ id: 'final-check', phase: 'check', run: () => {
    if (options.rejectAfter) throw new Error('夹具最终检查拒绝')
  } })
  const before = readSpec({ seed: 17, data })
  return {
    before, slot,
    run: () => dispatch(before, ACTION, pipeline).runtime,
    read: (frame: BattleFrame) => frame.data as unknown as PackState,
  }
}

describe('伤害数值子链与实际事件应用', () => {
  it('半整数的最近取整进入实际 HP 和统计，公式记录保留请求值', () => {
    const t = setup()
    const after = t.run(), state = t.read(after.frame)
    expect(unitOf(state, 'e0')!.hp).toBe(0)
    expect(state.stats.damage).toBe(273)
    expect(state.log.filter(e => e.t === 'damage')).toEqual([{ t: 'damage', target: 'e0', amount: 273 }])
    const trace = state.log.find(e => e.t === 'formula')
    expect(trace).toMatchObject({
      source: { kind: 'implementation', name: 'numeric-probe' },
      events: [{ type: 'damage', target: 'e0', amount: 273 }],
      random: { before: 17, after: 17 },
    })
    expect(after.frame.random).toEqual(t.before.frame.random)
    expect(unitOf(t.read(t.before.frame), 'e0')!.hp).toBe(273)
  })

  it('半值前一单精度数保留 1 HP', () => {
    const data = new DataView(new ArrayBuffer(4))
    data.setUint32(0, 0x43883fff, true)
    const t = setup({ values: [data.getFloat32(0, true)] })
    const state = t.read(t.run().frame)
    expect(unitOf(state, 'e0')!.hp).toBe(1)
    expect(state.stats.damage).toBe(272)
  })

  it('过量伤害保留请求事件，统计只计算实际扣血', () => {
    const t = setup({ hp: 107 })
    const state = t.read(t.run().frame)
    expect(state.log.filter(e => e.t === 'damage')).toEqual([{ t: 'damage', target: 'e0', amount: 273 }])
    expect(unitOf(state, 'e0')!.hp).toBe(0)
    expect(state.stats.damage).toBe(107)
  })

  it('同一目标多条整数事件按原顺序应用', () => {
    const t = setup({ hp: 9, values: [3.5, 2.5] })
    const state = t.read(t.run().frame)
    expect(state.log.filter(e => e.t === 'damage').map(e => e.amount)).toEqual([4, 3])
    expect(unitOf(state, 'e0')!.hp).toBe(2)
    expect(state.stats.damage).toBe(7)
  })

  it('推演只改变工作副本，不写真实统计和公式记录或推进随机状态', () => {
    const t = setup({ hp: 1000, expected: true })
    const original = snapshot(t.before)
    const after = t.run(), state = t.read(after.frame)
    expect(unitOf(state, 'e0')!.hp).toBe(727)
    expect(state.stats.damage).toBe(0)
    expect(state.log.some(e => e.t === 'formula')).toBe(false)
    expect(after.frame.random).toEqual(t.before.frame.random)
    expect(snapshot(t.before)).toEqual(original)
  })

  it('域外数值与结算后检查失败均不提交 HP、随机状态和事实', () => {
    for (const options of [{ values: [0.1] }, { rejectAfter: true }]) {
      const t = setup(options)
      const original = snapshot(t.before)
      expect(() => t.run()).toThrow()
      expect(snapshot(t.before)).toEqual(original)
    }
  })

  it('仅登记验证条目保持 builtin 的事件、状态和随机结果', () => {
    const baseline = setup({ selected: false, register: false, hp: 10000 })
    const registered = setup({ selected: false, hp: 10000 })
    expect(registered.slot.current()?.name).toBe('builtin')
    expect(registered.run()).toEqual(baseline.run())
  })
})
