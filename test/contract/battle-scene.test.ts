// 经真实 Battle 根插件核验 Q111 的 complete 结果与统计副本。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { ENCOUNTER, RULESET, UNITS, lookup } from '../helpers/battle-pack'
import type { BattleHost, BattleState } from '../../src/core/battle/index'
import { setupBattle } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import { unitOf, type PackState } from '../../src/core/battle/pack/state'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

describe('场景统计与 complete 契约', () => {
  it('实际技能、接力、秘技／化身技和 HP 损失进入结果；重复结算返回独立副本', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    const spec = setupBattle({
      ...ENCOUNTER,
      allies: [
        { ...ENCOUNTER.allies[0]!, initialMp: 150 },
        { ...ENCOUNTER.allies[1]!, initialMp: 150 },
        ENCOUNTER.allies[2]!,
      ],
      enemies: [{ unit: 'test:slime', cell: 4 }],
      turnLimit: 1,
      onTurnLimit: 'complete',
    }, 37, {
      lookup: lookup({
        'test:ember': { ...UNITS['test:ember']!, skills: [{ id: 'ping', cooldown: 2, target: 'self', effects: [] }] },
        'test:slime': { ...UNITS['test:slime']!, hp: 300_000 },
      }),
      slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
      ai: (i, f) => f(i), defaultAi: searchAi,
    })
    const initial = spec.data as unknown as PackState
    initial.hand = [{ owner: 'a2', card: 0 }]
    unitOf(initial, 'a2')!.gauge = 3
    unitOf(initial, 'e0')!.statuses.push({ effect: 'ailment', key: 'stun', value: 0, by: 'ally', expires: 99 })
    await host.start(spec)
    const view = h.root.get('battle:state') as BattleState
    await host.dispatch({ kind: 'immediate', action: { unit: 'a0', skill: 'ping' } })
    await host.dispatch({ kind: 'turn', actions: [
      { avatar: 'a0', target: 'e0' },
      { finisher: 'a1', target: 'e0' },
      { hand: 0, target: 'e0', relayTo: 'a0' },
    ] })
    const snapshot = view.snapshot()
    if (!('frame' in snapshot)) throw new Error('测试预期已有战斗')
    const state = snapshot.frame.data as unknown as PackState
    const result = await host.settle()
    expect(result.outcome).toBe('complete')
    expect(result.stats).toMatchObject({ relays: 1, skills: 1, finishers: 1, avatars: 1, teamSize: 3 })
    const stats = result.stats as PackState['stats']
    expect(stats.damage).toBe(unitOf(state, 'e0')!.maxHp - unitOf(state, 'e0')!.hp)
    expect(stats.damage).toBeGreaterThan(0)
    const again = await host.settle()
    expect(again).toEqual(result)
    expect(again.stats).not.toBe(result.stats)
  })
})
