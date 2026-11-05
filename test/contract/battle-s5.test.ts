// 两端通过真实 Battle 根插件提交多格目标；核对一起／分开结算、重放及 Q111 的 C2 修正与冷却例外。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { ENCOUNTER, RULESET, UNITS, lookup } from '../helpers/battle-pack'
import type { BattleHost, BattleState } from '../../src/core/battle/index'
import { setupBattle } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import { unitOf, type PackState } from '../../src/core/battle/pack/state'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const encounter = {
  ...ENCOUNTER,
  enemies: [{ unit: 'test:slime', cell: 4, cells: [4, 1, 5], cellDef: { '1': 0, '4': 2000, '5': 4000 } }],
}

async function setup(mode: 'together' | 'split') {
  h = await startKernel({ battle: true })
  const host = h.root.get('battle:host') as BattleHost
  const view = h.root.get('battle:state') as BattleState
  const ruleset = { ...RULESET, status: { ...RULESET.status, settle: mode }, modifiers: { damage: { card: 0.5 }, mp: { hit: 0.5 } } }
  const spec = setupBattle(encounter, 29, {
    lookup: { ...lookup({ 'test:slime': { ...UNITS['test:slime']!, hp: 300000 } }), ruleset: () => ruleset },
    slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
    ai: (i, f) => f(i), defaultAi: searchAi,
  })
  // 固定三张纵向贯穿；首领在本次测试中被控制，敌方回合不会另得攻击 MP。
  const state = spec.data as unknown as PackState
  state.hand = [{ owner: 'a0', card: 3 }, { owner: 'a1', card: 3 }, { owner: 'a2', card: 4 }]
  unitOf(state, 'e0')!.statuses.push({ effect: 'ailment', key: 'stun', value: 0, by: 'ally', expires: 99 })
  await host.start(spec)
  const turn = () => host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0', targetCell: 4 })) })
  const read = () => {
    const snapshot = view.snapshot()
    if (!('frame' in snapshot)) throw new Error('测试预期已有战斗')
    return snapshot.frame.data as unknown as PackState
  }
  return { host, view, spec, turn, read }
}

describe('S5 多格与场景修正契约', () => {
  it.each(['together', 'split'] as const)('%s：三次行动各覆盖两格，受击 MP 逐格计入且可重放', async (mode) => {
    const t = await setup(mode)
    await t.turn()
    const state = t.read()
    expect(state.log.filter((entry) => entry.t === 'damage' && entry.target === 'e0')).toHaveLength(6)
    expect(unitOf(state, 'e0')!.mp10).toBe(102)
    const first = t.view.snapshot()
    await t.host.stop()
    await t.host.start(t.spec)
    await t.turn()
    expect(t.view.snapshot()).toEqual(first)
  })

  it('C2：真实根插件执行冷却例外、原子拒绝与追加攻击修正', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    const view = h.root.get('battle:state') as BattleState
    const skills = [
      { id: 'ready', cooldown: 4, target: 'self' as const, effects: [] },
      { id: 'timed', cooldown: 5, opening: 'ruleset' as const, target: 'self' as const, effects: [] },
    ]
    const ruleset: typeof RULESET = { ...RULESET, cooldown: { initial: 'half' }, status: { ...RULESET.status, settle: 'split' }, modifiers: { damage: { extra: 0 } } }
    const spec = setupBattle({ ...ENCOUNTER, enemies: [{ unit: 'test:slime', cell: 4 }] }, 31, {
      lookup: {
        ...lookup({ 'test:ember': { ...UNITS['test:ember']!, skills }, 'test:slime': { ...UNITS['test:slime']!, skills } }),
        ruleset: () => ruleset,
      },
      slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
      ai: (i, f) => f(i), defaultAi: searchAi,
    })
    const initial = spec.data as unknown as PackState
    initial.hand = [{ owner: 'a0', card: 0 }, { owner: 'a1', card: 0 }, { owner: 'a2', card: 0 }]
    unitOf(initial, 'e0')!.statuses.push({ effect: 'enhance', key: 'counter', value: 0.8, by: 'enemy', expires: 99, origin: 'passive' })
    await host.start(spec)
    const read = () => {
      const snapshot = view.snapshot()
      if (!('frame' in snapshot)) throw new Error('测试预期已有战斗')
      return snapshot.frame.data as unknown as PackState
    }
    expect(unitOf(read(), 'a0')!.skills.map((s) => s.remaining)).toEqual([0, 2])
    expect(unitOf(read(), 'e0')!.skills.map((s) => s.remaining)).toEqual([0, 'pending'])
    const before = view.snapshot()
    await expect(host.dispatch({ kind: 'immediate', action: { unit: 'a0', skill: 'timed' } })).rejects.toThrow('冷却')
    expect(view.snapshot()).toEqual(before)
    await host.dispatch({ kind: 'immediate', action: { unit: 'a0', skill: 'ready' } })
    await host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })
    const after = read()
    expect(unitOf(after, 'a0')!.skills.map((s) => s.remaining)).toEqual([3, 1])
    expect(unitOf(after, 'e0')!.skills.map((s) => s.remaining)).toEqual([0, 2])
    const counter = after.log.findIndex((entry) => entry.t === 'act' && entry.kind === 'counter')
    expect(counter).toBeGreaterThanOrEqual(0)
    const damage = after.log.slice(counter).find((entry) => entry.t === 'damage' && entry.target === 'a0')
    expect(damage).toBeDefined()
    if (damage?.t !== 'damage') throw new Error('反击后缺少伤害记录')
    const [low, high] = after.ruleset.damage.variance
    expect(damage.amount).toBeGreaterThanOrEqual(Math.floor(after.ruleset.damage.theoreticalMin * low))
    expect(damage.amount).toBeLessThanOrEqual(Math.floor(after.ruleset.damage.theoreticalMin * high))
  })
})
