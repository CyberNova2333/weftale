// 两端使用真实 Battle 根插件：重抽的候选、随机重放与失败原子回滚。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { ENCOUNTER, RULESET, UNITS, lookup } from '../helpers/battle-pack'
import type { BattleHost, BattleState } from '../../src/core/battle/index'
import type { BattleData } from '../../src/core/battle/runtime'
import { setupState, type PackState } from '../../src/core/battle/pack/state'
import type { Effect, RedrawEffect } from '../../src/core/battle/pack/effects'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

async function start(effects: readonly Effect[], prepare?: (s: PackState) => void, deal = RULESET.deal) {
  h = await startKernel({ battle: true })
  const host = h.root.get('battle:host') as BattleHost
  const view = h.root.get('battle:state') as BattleState
  const source = lookup({ 'test:ember': {
    ...UNITS['test:ember']!, skills: [{ id: 'draw', cooldown: 2, target: 'self', effects }],
  } })
  const state = setupState(ENCOUNTER, { ...source, ruleset: () => ({ ...RULESET, deal }) })
  state.turn = state.enemyTurn = 1
  state.previous = { owners: ['a0'], solo: 'a0' }
  state.hand = [{ owner: 'a0', card: 0 }]
  prepare?.(state)
  const spec = { data: state as unknown as BattleData, seed: 77 }
  await host.start(spec)
  const submit = () => host.dispatch({ kind: 'immediate', action: { unit: 'a0', skill: 'draw' } })
  const read = () => {
    const snap = view.snapshot()
    if (!('frame' in snap)) throw new Error('测试预期已有战斗')
    return snap.frame.data as unknown as PackState
  }
  return { host, view, submit, read, spec }
}

const redraw = (mode: 'random' | 'self'): RedrawEffect => ({ effect: 'support', kind: 'redraw', mode, to: 'self' })
const gather: RedrawEffect = { effect: 'support', kind: 'redraw', mode: 'kind', card: 'gather', to: 'self' }

describe('我方主动技能重抽', () => {
  it('施法者筛选忽略前回合优先级，填满一手且不推进回合或消耗行动组', async () => {
    const t = await start([redraw('self')])
    await t.submit()
    const s = t.read()
    expect(s.hand).toHaveLength(s.ruleset.deal.hand)
    expect(s.hand.every((c) => c.owner === 'a0')).toBe(true)
    expect(s.hand.map((c) => c.card).sort()).toEqual([0, 1, 2, 3, 4])
    expect(s.turn).toBe(1)
    expect(s.enemyTurn).toBe(1)
    expect(s.previous).toEqual({ owners: ['a0'], solo: 'a0' })
    expect(s.units[0]!.skills[0]!.remaining).toBe(2)
    expect(s.log).toContainEqual({ t: 'redraw', hand: s.hand })
    await expect(t.submit()).rejects.toThrow('冷却')
  })

  it('卡型筛选排除倒下与被控单位；单候选复制填满，重复卡可占不同手牌槽出击', async () => {
    const t = await start([gather], (s) => {
      s.units[1]!.hp = 0
      s.units[2]!.statuses.push({ effect: 'ailment', key: 'stun', value: 0, by: 'enemy', expires: 99 })
    })
    await t.submit()
    expect(t.read().hand).toEqual(Array.from({ length: 5 }, () => ({ owner: 'a0', card: 0 })))
    await t.host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })
    expect(t.read().log.filter((entry) => entry.t === 'act' && entry.actor === 'a0')).toHaveLength(3)
  })

  it('全部随机从所有可行动单位抽取；相同种子和状态可重放', async () => {
    const t = await start([redraw('random')], undefined, { ...RULESET.deal, owners: 1, hand: 15 })
    await t.submit()
    const first = t.view.snapshot()
    expect(t.read().hand).toHaveLength(15)
    expect(new Set(t.read().hand.map((c) => c.owner)).size).toBe(3)
    expect(t.read().hand.some((c) => c.owner === 'a0')).toBe(true)
    await t.host.stop()
    await t.host.start(t.spec)
    await t.submit()
    expect(t.view.snapshot()).toEqual(first)
  })

  it('后续重抽无候选时，连同先前的回复、重抽、随机推进及冷却一起回滚', async () => {
    const t = await start([
      { effect: 'support', kind: 'heal', value: 0.5, to: 'self' }, redraw('random'), gather,
    ], (s) => {
      s.units = s.units.map((u) => u.side === 'ally' ? { ...u, hp: 1000, cards: Array.from({ length: 5 }, () => ({ kind: 'build' as const })) } : u)
    })
    const before = t.view.snapshot()
    let notifications = 0
    h!.root.on('battle:on-turn', () => { notifications++ })
    await expect(t.submit()).rejects.toThrow('没有可用候选卡')
    expect(t.view.snapshot()).toEqual(before)
    expect(notifications).toBe(0)
  })
})
