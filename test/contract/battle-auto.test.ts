// 真实 Battle 根插件执行 AUTO，覆盖自动整组、既有回合上限和统计交接。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { ENCOUNTER, UNITS, lookup } from '../helpers/battle-pack'
import type { BattleHost, BattleState } from '../../src/core/battle/index'
import { setupBattle } from '../../src/core/battle/pack/policy'
import { AUTO } from '../../src/core/battle/pack/engine'
import { searchAi } from '../../src/core/battle/pack/ai'
import type { PackState } from '../../src/core/battle/pack/state'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

describe('C5 AUTO 契约', () => {
  it('真实管线自动选择整组并按既有上限结束；手工填入的出卡被拒绝', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    const view = h.root.get('battle:state') as BattleState
    const spec = setupBattle({
      ...ENCOUNTER,
      enemies: [{ unit: 'test:slime', cell: 4 }],
      allyControl: 'auto',
      turnLimit: 1,
    }, 47, {
      lookup: lookup({ 'test:slime': { ...UNITS['test:slime']!, hp: 300_000 } }),
      slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
      ai: (i, f) => f(i), defaultAi: searchAi,
    })
    const initial = spec.data as unknown as PackState
    initial.hand = [{ owner: 'a0', card: 0 }, { owner: 'a1', card: 0 }, { owner: 'a2', card: 0 }]
    await host.start(spec)
    await expect(host.dispatch({ kind: 'turn', actions: [{ hand: 0, target: 'e0' }] })).rejects.toThrow('AUTO')
    await host.dispatch({ kind: 'turn', actions: [AUTO] })
    const snapshot = view.snapshot()
    if (!('frame' in snapshot)) throw new Error('测试预期已有战斗')
    expect(snapshot.status).toBe('ended')
    const state = snapshot.frame.data as unknown as PackState
    expect(state.outcome).toBe('lose')
    expect(state.stats.damage).toBeGreaterThan(0)
    expect(state.log.some((entry) => entry.t === 'act' && entry.actor.startsWith('a'))).toBe(true)
    expect((await host.settle()).outcome).toBe('lose')
  })
})
