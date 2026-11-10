// Battle 根插件（附录 D Q71、Q72、Q93、Q96）：插槽、registry、空快照、显式种子，内置战斗包与 AI 默认条目的边界。
// 内置战斗包的完整对局见 test/unit/battle-pack.test.ts，剧本指令见 test/unit/battle-command.test.ts。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import type { BattleHost, BattleState, DiscPolicy } from '../../src/core/battle/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

describe('Battle 生命周期外壳', () => {
  it('提供插槽与 registry；盘策略与 AI 的默认条目是内置战斗包；未开始时快照为 idle', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    const state = h.root.get('battle:state') as BattleState
    const policy = h.root.get('battle:disc-policy@1') as { current(): { name: string; impl: DiscPolicy } | undefined }
    const ai = h.root.get('battle:ai@1') as { current(): unknown }
    const damage = h.root.get('battle:damage-pipeline@1') as { current(): unknown }

    expect(h.root.get('battle:resolve-formula')).toBeDefined()
    expect(h.root.get('battle:resolve-turn-order')).toBeDefined()
    expect(h.root.get('battle:resolve-targeting')).toBeDefined()
    expect((ai.current() as { name: string } | undefined)?.name).toBe('builtin')
    for (const r of ['battle:encounters', 'battle:sequences', 'battle:units', 'battle:rulesets', 'battle:formations']) expect(h.root.get(r)).toBeDefined()
    expect(damage.current()).toMatchObject({ name: 'builtin', impl: { resolve: expect.any(Function) } })
    expect(policy.current()?.name).toBe('builtin')
    expect(policy.current()?.impl.create().phases()).toEqual(['validate', 'resolve', 'settle'])
    expect(policy.current()?.impl.create().rules()).toEqual(['pack:check', 'pack:player', 'pack:enemy', 'pack:round-end', 'pack:victory'])
    expect(typeof policy.current()?.impl.setup).toBe('function')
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

  it('内置战斗包：形状不对的整组与无效即时技能即拒绝，状态与随机状态都不动（原子提交）', async () => {
    h = await startKernel({ battle: true })
    const host = h.root.get('battle:host') as BattleHost
    const state = h.root.get('battle:state') as BattleState
    await host.start({ seed: 5, data: { hp: 2 } })
    const before = state.snapshot()
    await expect(host.dispatch({ kind: 'immediate', action: { skill: 'a' } })).rejects.toThrow('unit 与 skill')
    await expect(host.dispatch({ kind: 'turn', actions: [{}, {}] })).rejects.toThrow('恰好出 3 张')
    await expect(host.dispatch({ kind: 'turn', actions: [] } as never)).rejects.toThrow('非空')
    await expect(host.dispatch({ kind: 'other' } as never)).rejects.toThrow('immediate 或 turn')
    expect(state.snapshot()).toEqual(before)
    await expect(host.settle()).rejects.toThrow('尚未进入终局')
    await host.stop()
  })
})
