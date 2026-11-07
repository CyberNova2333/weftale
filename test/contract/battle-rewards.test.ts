// Battle 奖励与领取幂等（Q115）：真实装载、结算、同名外观、解析机制与 Save 往返。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { ENCOUNTER, RULESET, UNITS } from '../helpers/battle-pack'
import { encounterSpec } from '../../src/core/battle/command'
import type { BattleHost, BattleRewards, BattleState, DiscPolicy, RewardGrant } from '../../src/core/battle/index'
import type { FlagsService } from '../../src/core/scriptplay/flags'
import type { Registry } from '../../src/shared/registry'
import type { SaveSlotsService } from '../../src/core/save/index'
import type { SaveRecord } from '../../src/core/save/data'
import type { VmService } from '../../src/core/scriptplay/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const entry = (value: unknown) => JSON.stringify({ value })
const encounter = { ...ENCOUNTER, allies: [{ unit: 'test:ember', cell: 4 }], enemies: [{ unit: 'test:slime', cell: 4 }], turnLimit: 1, reward: 'demo:reward' }
const fixture = (persistence: 'none' | 'closed' = 'none', extra: Record<string, string> = {}) => makeUnit({ ...baseManifest, id: 'demo.reward-data', kind: 'datapack', ir: '^1', persistence, flagNamespaces: ['demo'] }, {
  'data/battle/rulesets/test/rules.json': entry(RULESET),
  'data/battle/formations/test/wedge.json': entry({ cells: { 4: { atk: 0.1, def: 0.1 } } }),
  'data/battle/units/test/ember.json': entry(UNITS['test:ember']),
  'data/battle/units/test/slime.json': entry({ ...UNITS['test:slime']!, hp: 300_000 }),
  'data/battle/encounters/demo/fight.json': entry({ data: encounter }),
  'data/battle/rewards/demo/reward.json': entry({ when: { outcomes: ['lose'] }, claimed: 'demo:claimed', items: [{ flag: 'demo:shards', count: 2 }] }),
  ...extra,
})

async function setup(save = false) {
  h = await startKernel({ battle: true, scriptplay: true, ...(save ? { save: true } : {}) })
  const outcomes = await h.control.load({ form: 'builtin', source: { files: await fixture(save ? 'closed' : 'none') } })
  expect(outcomes, JSON.stringify(outcomes)).toMatchObject([{ status: 'loaded' }])
  const policy = (h.root.get('battle:disc-policy@1') as { current(): { impl: DiscPolicy } }).current().impl
  const spec = encounterSpec({
    encounter: (id) => (h!.root.get('battle:encounters') as { get(id: string): { data: Record<string, unknown> } | undefined }).get(id),
    policy: () => ({ name: 'builtin', impl: policy }), seed: () => 42,
  }, 'demo:fight')
  return {
    host: h.root.get('battle:host') as BattleHost,
    state: h.root.get('battle:state') as BattleState,
    rewards: h.root.get('battle:rewards') as BattleRewards,
    flags: h.root.get('state:flags') as FlagsService,
    spec,
  }
}
async function mod(id: string, body: string) {
  const files = await makeUnit({ ...baseManifest, id, kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['battle@1'], writes: { hooks: [{ slot: 'battle:resolve-reward', phase: 'replace' }], intercepts: [], isolateProvides: [] } }, {
    'code/index.js': `export const inject = ['battle:resolve-reward']
export function apply(ctx) { ctx['battle:resolve-reward'].hook('replace', ${body}) }`,
  }, await newKeyPair())
  expect(await h!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
}

describe('Battle 奖励领取', () => {
  it('结算时按数据发奖励，重复结算不重复写，停止与撤层不清长期旗标', async () => {
    const { host, state, rewards, flags, spec } = await setup()
    expect(rewards.claim('demo:reward', { outcome: 'win' })).toEqual({ reward: 'demo:reward', granted: false, claimed: false, items: [] })
    expect(flags.get('demo:shards')).toBeUndefined()
    const events: BattleResultWithReward[] = []
    h!.root.on('battle:on-settle', (payload) => { events.push(payload) })
    await host.start(spec)
    await host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })
    const result = await host.settle()
    expect(result.outcome).toBe('lose')
    expect(result.reward).toEqual({ reward: 'demo:reward', granted: true, claimed: true, items: [{ flag: 'demo:shards', count: 2 }] })
    expect(flags.snapshot()).toMatchObject({ 'demo:shards': 2, 'demo:claimed': true })
    expect((await host.settle()).reward).toMatchObject({ granted: false, claimed: true })
    expect(flags.get('demo:shards')).toBe(2)
    expect(events).toHaveLength(1)
    expect(state.snapshot().status).toBe('settled')
    await host.stop()
    expect(state.snapshot()).toEqual({ status: 'idle' })
    await h!.control.unload('demo.reward-data')
    expect((h!.root.get('battle:rewards') as unknown as Registry<unknown>).ids()).toEqual([])
    expect(flags.get('demo:shards')).toBe(2)
  })

  it('解析机制可改写实际数量；异常、坏输出与旗标冲突均不写', async () => {
    const { rewards, flags } = await setup()
    await mod('demo.reward-double', 'input => ({ items: input.items.map(item => ({ ...item, count: item.count * 2 })) })')
    expect(rewards.claim('demo:reward', { outcome: 'lose' })).toMatchObject({ granted: true, items: [{ flag: 'demo:shards', count: 4 }] })
    expect(flags.get('demo:shards')).toBe(4)
    await h!.control.unload('demo.reward-double')
    await mod('demo.reward-invalid', '() => ({ items: [{ flag: "demo:shards", count: 0 }] })')
    const before = flags.snapshot()
    expect(() => rewards.claim('demo:other', { outcome: 'lose' })).toThrow('不存在')
    expect(() => rewards.claim('demo:reward', { outcome: 'lose' })).toThrow('正安全整数')
    expect(flags.snapshot()).toEqual(before)
    await h!.control.unload('demo.reward-invalid')
    expect(h!.control.report().filter((entry) => entry.code === 'AUDIT_TRUSTED_WRITE_OFF').map((entry) => entry.target)).toContain('battle:resolve-reward')
  })

  it('不合格的奖励数据整包拒绝', async () => {
    h = await startKernel({ battle: true })
    const invalid = [
      { when: { outcomes: [] }, claimed: 'demo:claimed' },
      { claimed: 'core:claimed', items: [{ flag: 'demo:shards', count: 1 }] },
      { claimed: 'demo:claimed', items: [{ flag: 'demo:shards', count: 0 }] },
      { claimed: 'demo:claimed', items: [{ flag: 'demo:shards', count: 1 }, { flag: 'demo:shards', count: 2 }] },
    ]
    for (const value of invalid) {
      const files = await makeUnit({ ...baseManifest, id: 'demo.invalid-reward', kind: 'datapack', ir: '^1' }, { 'data/battle/rewards/demo/bad.json': entry(value) })
      expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'rejected', code: 'LOADER_MANIFEST_INVALID' }])
    }
  })
})

describe('Battle 奖励的 Save 与序列边界', () => {
  it.skipIf(typeof indexedDB === 'undefined')('真实 Save 保存并读回奖励进度与领取事实', async () => {
    const { host, flags, spec } = await setup(true)
    const slots = h!.root.get('save:slots') as SaveSlotsService
    const vm = h!.root.get('script:vm') as VmService
    const slot = `reward-${crypto.randomUUID()}`
    const start: SaveRecord = { format: 1, slot, savedAt: 1, position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 7, visited: [], units: [] }
    try {
      vm.restore(start)
      await host.start(spec)
      await host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })
      expect((await host.settle()).reward).toMatchObject({ granted: true })
      await slots.save(slot)
      flags.apply({ flag: 'demo:shards', op: 'set', value: 99 })
      await slots.load(slot)
      expect(flags.get('demo:shards')).toBe(2)
      expect(flags.get('demo:claimed')).toBe(true)
    } finally {
      await slots.remove(slot)
    }
  })

  it('序列后续中止不撤回已提交的奖励，最终旗标不伪造', async () => {
    h = await startKernel({ battle: true, scriptplay: true })
    const files = await fixture('none', {
      'data/battle/sequences/demo/chain.json': entry({ data: { steps: [{ encounter: 'demo:fight' }, { encounter: 'demo:fight' }], carry: 'none', participation: 'none' } }),
    })
    expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
    const host = h.root.get('battle:host') as BattleHost
    const state = h.root.get('battle:state') as BattleState
    const flags = h.root.get('state:flags') as FlagsService
    const nav = h.root.get('ui:navigator') as { open(name: string): void; back(): boolean }
    const commands = (h.root.get('script:command-set@1') as { get(name: string): { commands: Record<string, (args: Record<string, unknown>, vm: unknown) => Promise<void>> } }).get('battle').commands
    const controller = new AbortController()
    nav.open('core:story')
    const done = commands.sequence!({ sequence: 'demo:chain', result: 'demo:result' }, { signal: controller.signal, flags })
    for (let index = 0; index < 50 && state.snapshot().status !== 'active'; index++) await new Promise((resolve) => setTimeout(resolve, 0))
    await host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })
    expect((await host.settle()).reward).toMatchObject({ granted: true })
    nav.back()
    for (let index = 0; index < 50 && state.snapshot().status !== 'active'; index++) await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort(new Error('中止后续遭遇'))
    await expect(done).rejects.toThrow('中止后续遭遇')
    expect(flags.get('demo:shards')).toBe(2)
    expect(flags.get('demo:claimed')).toBe(true)
    expect(flags.get('demo:result')).toBeUndefined()
    expect(state.snapshot()).toEqual({ status: 'idle' })
  })
})

type BattleResultWithReward = { outcome?: string; reward?: RewardGrant }
