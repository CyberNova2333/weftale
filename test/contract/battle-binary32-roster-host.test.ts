// 原创内存遭遇交给真实战斗宿主，验证多单位单目标计算与事务提交。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { BASIC_RULESET } from '../helpers/binary32-basic'
import { setupBattle } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import { AUTO } from '../../src/core/battle/pack/engine'
import type { PackState } from '../../src/core/battle/pack/state'
import type { EncounterData, Ruleset, UnitData } from '../../src/core/battle/pack/data'
import type { BattleHost, BattleState, DamagePipeline } from '../../src/core/battle/index'
import type { ImplSlot } from '../../src/shared/slots'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const afterSample = (before: number) => (before + 0x6d2b79f5) >>> 0

async function setup(allies: number, enemies: number, options: { automatic?: boolean; weakFirst?: boolean } = {}) {
  h = await startKernel({ battle: true })
  const rules: Ruleset = { ...structuredClone(BASIC_RULESET), deal: { ...BASIC_RULESET.deal, hand: 3 } }
  const definitions: Record<string, UnitData> = {}
  const make = (side: 'ally' | 'enemy', count: number) => Array.from({ length: count }, (_, index) => {
    const id = `test:roster-${side}-${index}`
    definitions[id] = {
      name: `测试${side === 'ally' ? '甲' : '乙'}${index}`, element: 'none', role: 'balanced',
      hp: side === 'enemy' && options.weakFirst ? (index === 0 ? 70 : index === 2 ? 1000 : 20000) : 20000,
      atk: side === 'ally' ? 201 + 100 * index : 81 + 20 * index,
      def: side === 'ally' ? 11 + 10 * index : 1 + 20 * index, initialMp: 90,
      cards: Array.from({ length: 5 }, () => ({ kind: 'gather' })),
    }
    return { unit: id, cell: (side === 'ally' ? [4, 1, 7, 0, 8] : [0, 7, 2, 1, 3, 4, 5, 6, 8])[index]! }
  })
  const encounter: EncounterData = {
    ruleset: 'test:roster-rules', allies: make('ally', allies), enemies: make('enemy', enemies),
    ...(options.automatic ? { allyControl: 'auto' } : {}),
  }
  const host = h.root.get('battle:host') as BattleHost
  const state = h.root.get('battle:state') as BattleState
  const slot = h.root.get('battle:damage-pipeline@1') as ImplSlot<DamagePipeline>
  const snapshot = () => {
    const value = state.snapshot()
    if (!('frame' in value)) throw new Error('测试预期已有战斗')
    return value
  }
  const read = () => snapshot().frame.data as unknown as PackState
  const start = (adjust?: (data: PackState) => void) => {
    const spec = setupBattle(encounter, 17, {
      lookup: { unit: id => definitions[id], ruleset: () => rules, formation: () => undefined },
      slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
      ai: (i, f) => f(i), defaultAi: searchAi,
    })
    adjust?.(spec.data as unknown as PackState)
    return host.start(spec)
  }
  return { host, state, slot, snapshot, read, start }
}
const forcedHand = (state: PackState, owner = 'a1') => {
  state.hand = [0, 1, 2].map(card => ({ owner, card }))
}
const turn = (target: string, targetCell?: number) => ({
  kind: 'turn' as const,
  actions: [0, 1, 2].map(hand => ({ hand, target, ...(targetCell === undefined ? {} : { targetCell }) })),
})

describe('多单位单精度伤害的真实宿主契约', () => {
  it.each([
    { allies: 2, enemies: 3, automatic: false }, { allies: 2, enemies: 3, automatic: true },
    { allies: 3, enemies: 2, automatic: false }, { allies: 3, enemies: 2, automatic: true },
  ])('$allies 对 $enemies，AUTO=$automatic，多回合、多个敌方候选及同种子重播', async row => {
    const t = await setup(row.allies, row.enemies, row)
    t.slot.select('binary32-basic')
    const run = async () => {
      const frames = []
      await t.start()
      for (let round = 0; round < 4; round++) {
        const before = t.read()
        expect(before.units.filter(u => u.side === 'ally' && u.hp > 0)).toHaveLength(row.allies)
        await t.host.dispatch(row.automatic ? { kind: 'turn', actions: [AUTO] } : turn(`e${row.enemies - 1}`))
        const state = t.read()
        const traces = state.log.filter(e => e.t === 'formula')
        expect(traces).toHaveLength(3 + row.enemies)
        const hp = new Map(before.units.map(u => [u.id, u.hp]))
        let dealt = 0
        for (const trace of traces) {
          const actor = before.units.find(u => u.id === trace.input.actor)!
          const target = before.units.find(u => u.id === trace.input.targets[0])!
          // 本夹具攻防为小整数、除数为二、浮动和卡型系数为一，半整数直接取最近整数。
          const amount = Math.floor(Math.max(64, actor.atk - target.def / 2) + 0.5)
          expect(actor.side).not.toBe(target.side)
          expect(trace.source).toEqual({ kind: 'implementation', name: 'binary32-basic' })
          expect(trace.input.targets).toEqual([target.id])
          expect(trace.events).toEqual([{ type: 'damage', target: target.id, amount }])
          expect(trace.random.after).toBe(afterSample(trace.random.before))
          hp.set(target.id, Math.max(0, hp.get(target.id)! - amount))
          if (actor.side === 'ally') dealt += amount
        }
        expect(traces.filter(e => e.input.actor.startsWith('e')).map(e => e.input.actor).sort()).toEqual(
          Array.from({ length: row.enemies }, (_, index) => `e${index}`),
        )
        expect(state.units.map(u => [u.id, u.hp])).toEqual(state.units.map(u => [u.id, hp.get(u.id)]))
        expect(state.stats.damage - before.stats.damage).toBe(dealt)
        expect(state.units.every(u => u.hp > 0 && u.mp10 >= 900 && u.gauge >= 0 && u.gauge <= state.ruleset.relayGauge)).toBe(true)
        frames.push({ state, random: t.snapshot().frame.random })
      }
      await t.host.stop()
      return frames
    }
    const first = await run()
    expect(first.at(-1)!.state.units.some(u => u.mp10 === u.mpCap10)).toBe(true)
    expect(await run()).toEqual(first)
  })

  it.each([
    { name: 'builtin', cell: undefined, amount: 280 },
    { name: 'builtin', cell: 0, amount: 280 },
    { name: 'binary32-basic', cell: undefined, amount: 281 },
    { name: 'binary32-basic', cell: 0, amount: 281 },
  ])('$name 的非首出手者在旧格 $cell 下击倒并改打实际最小格目标', async row => {
    const t = await setup(2, 3, { weakFirst: true })
    t.slot.select(row.name)
    await t.start(state => forcedHand(state))
    await t.host.dispatch(turn('e0', row.cell))
    const state = t.read()
    const traces = state.log.filter(e => e.t === 'formula').filter(e => e.input.actor === 'a1')
    expect(traces.map(e => e.input.targets)).toEqual([['e0'], ['e2'], ['e2']])
    expect(state.units.find(u => u.id === 'e0')!.hp).toBe(0)
    expect(state.units.find(u => u.id === 'e1')!.hp).toBe(20000)
    expect(state.units.find(u => u.id === 'e2')!.hp).toBe(1000 - 2 * row.amount)
    expect(state.stats.damage).toBe(70 + 2 * row.amount)
    expect(traces.slice(1).map(e => e.events)).toEqual([
      [{ type: 'damage', target: 'e2', amount: row.amount }], [{ type: 'damage', target: 'e2', amount: row.amount }],
    ])
    for (const trace of traces) expect(trace.random.after).toBe(afterSample(trace.random.before))
  })

  it('空效果且零加伤的角色转交使用实际出手者，不被编成校验误拒', async () => {
    const t = await setup(2, 3)
    t.slot.select('binary32-basic')
    await t.start(state => { forcedHand(state, 'a0'); state.units[0]!.gauge = state.ruleset.relayGauge })
    await t.host.dispatch({ kind: 'turn', actions: [
      { hand: 0, relayTo: 'a1', target: 'e1' }, { hand: 1, target: 'e1' }, { hand: 2, target: 'e1' },
    ] })
    const traces = t.read().log.filter(e => e.t === 'formula').filter(e => e.input.actor.startsWith('a'))
    expect(traces.map(e => [e.input.actor, e.events])).toEqual([
      ['a1', [{ type: 'damage', target: 'e1', amount: 291 }]],
      ['a0', [{ type: 'damage', target: 'e1', amount: 191 }]],
      ['a0', [{ type: 'damage', target: 'e1', amount: 191 }]],
    ])
    expect(t.read().stats.relays).toBe(1)
  })

  it('有效目标坏格与域外倒下旁观成员均拒绝，HP、随机、统计和通知保持', async () => {
    const t = await setup(2, 3)
    t.slot.select('binary32-basic')
    let notices = 0
    h!.root.on('battle:on-action', () => { notices++ })
    h!.root.on('battle:on-turn', () => { notices++ })
    await t.start(state => forcedHand(state))
    const good = t.state.snapshot()
    await expect(t.host.dispatch(turn('e0', 1))).rejects.toThrow('目标格')
    expect(t.state.snapshot()).toEqual(good)
    await t.host.stop()
    await t.start(state => {
      forcedHand(state)
      Object.assign(state.units.find(u => u.id === 'e1')!, { hp: 0, atk: 1.5 })
    })
    const before = t.state.snapshot()
    await expect(t.host.dispatch(turn('e0'))).rejects.toThrow('binary32-basic')
    expect(t.state.snapshot()).toEqual(before)
    expect(notices).toBe(0)
  })
})
