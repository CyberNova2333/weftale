import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import type { BattleHost, BattleState, DiscPolicy } from '../../src/core/battle/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

describe('Battle 最小生命周期外壳', () => {
  it('提供不透明状态、分步生命周期与默认盘策略的通用阶段', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    const state = h.root.get('battle:state') as BattleState
    const policy = h.root.get('battle:disc-policy@1') as { current(): { name: string; impl: DiscPolicy } | undefined }
    const formula = h.root.get('battle:resolve-formula')
    const turnOrder = h.root.get('battle:resolve-turn-order')
    const targeting = h.root.get('battle:resolve-targeting')
    const ai = h.root.get('battle:ai@1') as { current(): unknown }
    const damage = h.root.get('battle:damage-pipeline@1') as { current(): unknown }

    expect(formula).toBeDefined()
    expect(turnOrder).toBeDefined()
    expect(targeting).toBeDefined()
    expect(ai.current()).toBeUndefined()
    expect(damage.current()).toBeUndefined()
    expect(policy.current()?.name).toBe('builtin')
    expect(policy.current()?.impl.create().phases()).toEqual(['validate', 'resolve', 'settle'])
    expect(policy.current()?.impl.create().rules()).toEqual([])

    const spec = { nested: { value: 1 }, tag: 'opaque' } as const
    await host.start(spec)
    const first = state.snapshot()
    expect(first).toEqual(spec)
    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.isFrozen(first.nested)).toBe(true)

    await host.dispatch({ kind: 'opaque-action' })
    expect(state.snapshot()).toEqual(spec)
    await expect(host.settle()).resolves.toEqual(spec)
    await host.stop()
    expect(state.snapshot()).toEqual({})
  })

  it('拒绝未开始、已结算后的非法生命周期调用', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    await expect(host.start(null as never)).rejects.toThrow('BattleSpec')
    await expect(host.dispatch({ kind: 'before-start' })).rejects.toThrow('尚未')
    await expect(host.settle()).rejects.toThrow('尚未')
    await host.start({})
    await expect(host.dispatch([] as never)).rejects.toThrow('BattleAction')
    await host.settle()
    await expect(host.dispatch({ kind: 'after-settle' })).rejects.toThrow('不可提交')
    await host.stop()
  })
})
