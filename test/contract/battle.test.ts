// Battle 根插件的生命周期外壳（附录 D Q71、Q72、Q93）：插槽、空快照、显式种子与默认盘策略的边界。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import type { BattleHost, BattleState, DiscPolicy } from '../../src/core/battle/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

describe('Battle 生命周期外壳', () => {
  it('提供插槽与默认盘策略的空阶段；未开始时快照为 idle', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    const state = h.root.get('battle:state') as BattleState
    const policy = h.root.get('battle:disc-policy@1') as { current(): { name: string; impl: DiscPolicy } | undefined }
    const ai = h.root.get('battle:ai@1') as { current(): unknown }
    const damage = h.root.get('battle:damage-pipeline@1') as { current(): unknown }

    expect(h.root.get('battle:resolve-formula')).toBeDefined()
    expect(h.root.get('battle:resolve-turn-order')).toBeDefined()
    expect(h.root.get('battle:resolve-targeting')).toBeDefined()
    expect(ai.current()).toBeUndefined()
    expect(damage.current()).toBeUndefined()
    expect(policy.current()?.name).toBe('builtin')
    expect(policy.current()?.impl.create().phases()).toEqual(['validate', 'resolve', 'settle'])
    expect(policy.current()?.impl.create().rules()).toEqual([])
    expect(state.snapshot()).toEqual({ status: 'idle' })
    expect(Object.isFrozen(state.snapshot())).toBe(true)

    await expect(host.dispatch({ kind: 'immediate', action: {} })).rejects.toThrow('Battle 尚未开始')
    await expect(host.settle()).rejects.toThrow('Battle 尚未开始')
    await host.stop()
  })

  it('start 校验显式种子与数据形状，快照记下随机状态；stop 回到 idle', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    const state = h.root.get('battle:state') as BattleState

    for (const bad of [{}, { seed: -1, data: {} }, { seed: 1.5, data: {} }, { seed: 2 ** 32, data: {} }, { seed: 1, data: [] }]) {
      await expect(host.start(bad as never)).rejects.toThrow()
    }
    expect(state.snapshot()).toEqual({ status: 'idle' })

    await host.start({ seed: 42, data: { hp: 10 } })
    expect(state.snapshot()).toEqual({
      status: 'active',
      frame: { data: { hp: 10 }, random: { algorithm: 'mulberry32', state: 42 } },
    })
    await expect(host.start({ seed: 1, data: {} })).rejects.toThrow('已经开始')
    await host.stop()
    expect(state.snapshot()).toEqual({ status: 'idle' })
  })

  it('默认盘策略没有规则：合法封装被接受但状态不变，形状不对即拒绝', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    const state = h.root.get('battle:state') as BattleState
    await host.start({ seed: 5, data: { hp: 2 } })
    await host.dispatch({ kind: 'immediate', action: { skill: 'a' } })
    await host.dispatch({ kind: 'turn', actions: [{}, {}] })
    expect(state.snapshot()).toEqual({
      status: 'active',
      frame: { data: { hp: 2 }, random: { algorithm: 'mulberry32', state: 5 } },
    })
    await expect(host.dispatch({ kind: 'turn', actions: [] } as never)).rejects.toThrow('非空')
    await expect(host.dispatch({ kind: 'other' } as never)).rejects.toThrow('immediate 或 turn')
    await expect(host.settle()).rejects.toThrow('尚未进入终局')
    await host.stop()
  })
})
