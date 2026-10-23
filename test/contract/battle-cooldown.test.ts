// 两端通过真实 Battle 服务施加加速、使用技能并完成回合，核对冷却与可重放边界。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { ENCOUNTER, UNITS, lookup } from '../helpers/battle-pack'
import type { BattleHost, BattleState } from '../../src/core/battle/index'
import { setupBattle } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import type { PackState } from '../../src/core/battle/pack/state'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

async function setup(chance = 1) {
  h = await startKernel({ battle: true })
  const host = h.root.get('battle:host') as BattleHost
  const view = h.root.get('battle:state') as BattleState
  const spec = setupBattle(ENCOUNTER, 17, {
    lookup: lookup({ 'test:ember': { ...UNITS['test:ember']!, skills: [
      { id: 'focus', cooldown: 4, target: 'self', effects: [{ effect: 'enhance', kind: 'cooldown-haste', chance, turns: 3, to: 'self' }] },
      { id: 'ward', cooldown: 2, target: 'self', effects: [{ effect: 'enhance', kind: 'barrier', value: 1000, turns: 3, to: 'self' }] },
    ] } }),
    slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
    ai: (i, f) => f(i), defaultAi: searchAi,
  })
  const read = () => {
    const snapshot = view.snapshot()
    if (!('frame' in snapshot)) throw new Error('测试预期已有战斗')
    return snapshot.frame.data as unknown as PackState
  }
  const skill = (id: string) => host.dispatch({ kind: 'immediate', action: { unit: 'a0', skill: id } })
  const turn = () => host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })
  await host.start(spec)
  return { host, view, spec, read, skill, turn }
}

describe('冷却加速契约', () => {
  it('开战仍可用；施加后不立即加速，回合结算加速所有技能，归零者可再次使用', async () => {
    const t = await setup()
    expect(t.read().units[0]!.skills.map((s) => s.remaining)).toEqual([0, 0])
    await t.skill('ward')
    await t.skill('focus')
    expect(t.read().units[0]!.skills.map((s) => s.remaining)).toEqual([4, 2])
    expect(t.read().turn).toBe(1)
    await t.turn()
    expect(t.read().units[0]!.skills.map((s) => s.remaining)).toEqual([2, 0])
    expect(t.read().log).toContainEqual({ t: 'haste', unit: 'a0', amount: 1 })
    await t.skill('ward')
    await expect(t.skill('focus')).rejects.toThrow('冷却')
  })

  it('相同种子与行动序列重放概率加速，拒绝的即时行动保持状态和随机数', async () => {
    const t = await setup(0.5)
    const run = async () => { await t.skill('focus'); await t.skill('ward'); await t.turn() }
    await run()
    const first = t.view.snapshot()
    await expect(t.skill('focus')).rejects.toThrow('冷却')
    expect(t.view.snapshot()).toEqual(first)
    await t.host.stop()
    await t.host.start(t.spec)
    await run()
    expect(t.view.snapshot()).toEqual(first)
  })
})
