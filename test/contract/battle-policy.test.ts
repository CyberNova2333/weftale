// Phase 3 出口：外部插件登记并获选盘策略后，宿主生命周期保持不变；卸载回落，不冒充 Mod 机制改写。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { ENCOUNTER, RULESET, UNITS } from '../helpers/battle-pack'
import type { BattleHost, BattleState, DiscPolicy } from '../../src/core/battle/index'

let h: Harness | undefined
afterEach(async () => {
  delete (globalThis as Record<string, unknown>).__weftaleBattlePolicyCalls
  await h?.dispose()
  h = undefined
})

describe('可替换盘策略的生命周期', () => {
  it('插件策略完成开局、行动、结算与停止；卸载后恢复内置策略', async () => {
    h = await startKernel({ battle: true })
    const entries: Record<string, string> = {
      'data/battle/rulesets/test/rules.json': JSON.stringify({ value: RULESET }),
      'data/battle/formations/test/wedge.json': JSON.stringify({ value: { cells: { 4: { atk: 0.1, def: 0.1 } } } }),
    }
    for (const [id, unit] of Object.entries(UNITS)) entries[`data/battle/units/test/${id.split(':')[1]}.json`] = JSON.stringify({ value: unit })
    const data = await makeUnit({ ...baseManifest, id: 'demo.policy-data', kind: 'datapack', ir: '^1' }, entries)
    expect(await h.control.load({ form: 'builtin', source: { files: data } })).toMatchObject([{ status: 'loaded' }])

    const policy = h.root.get('battle:disc-policy@1') as { current(): { name: string; impl: DiscPolicy }; select(name?: string): void }
    const encounter = { ...ENCOUNTER, turnLimit: 1 }
    const spec = policy.current().impl.setup!(encounter, 42)
    const plugin = await makeUnit({ ...baseManifest, id: 'demo.policy', kind: 'plugin', entry: 'code/index.js', budget: {}, registers: [{ slot: 'battle:disc-policy@1', name: 'fixture' }] }, {
      'code/index.js': `export const inject = ['battle:disc-policy@1']
export function apply(ctx) {
  const slot = ctx['battle:disc-policy@1']
  globalThis.__weftaleBattlePolicyCalls = 0
  slot.register('fixture', {
    create() {
      globalThis.__weftaleBattlePolicyCalls++
      return slot.get('builtin').create()
    },
  })
}`,
    }, await newKeyPair())
    expect(await h.control.load({ form: 'builtin', source: { files: plugin } })).toMatchObject([{ status: 'loaded', kind: 'plugin' }])
    policy.select('fixture')
    const host = h.root.get('battle:host') as BattleHost
    const state = h.root.get('battle:state') as BattleState
    await host.start(spec)
    expect(state.snapshot()).toMatchObject({ status: 'active' })
    expect((globalThis as unknown as Record<string, number>).__weftaleBattlePolicyCalls).toBe(1)
    await host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })
    const result = await host.settle()
    expect(['win', 'lose', 'complete']).toContain(result.outcome)
    expect(state.snapshot().status).toBe('settled')
    await host.stop()
    expect(state.snapshot()).toEqual({ status: 'idle' })
    expect(h.control.report().filter((entry) => entry.code.startsWith('AUDIT_') && entry.target === 'battle:disc-policy@1')).toEqual([])

    await h.control.unload('demo.policy')
    expect(policy.current().name).toBe('builtin')
    await host.start(policy.current().impl.setup!(encounter, 42))
    expect(state.snapshot().status).toBe('active')
    await host.stop()
  })
})
