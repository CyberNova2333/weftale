// 结算页奖励（Q115）：读取结果中的实际奖励，错误可见，继续与撤下不重复领取。
import { afterEach, describe, expect, it } from 'vitest'
import { battleScreen } from '../../src/core/battle/pack/screen'
import { setupBattle } from '../../src/core/battle/pack/policy'
import { ENCOUNTER, lookup } from '../helpers/battle-pack'
import { searchAi } from '../../src/core/battle/pack/ai'
import type { BattleResult } from '../../src/core/battle/runtime'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { ENCOUNTER as FULL_ENCOUNTER, RULESET, UNITS } from '../helpers/battle-pack'
import { encounterSpec } from '../../src/core/battle/command'
import type { BattleHost, DiscPolicy } from '../../src/core/battle/index'

const nodes: HTMLElement[] = []
const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  for (const node of nodes.splice(0)) node.remove()
})
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function setup(result: BattleResult, failing = false) {
  const spec = setupBattle(ENCOUNTER, 7, { lookup: lookup(), slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) }, ai: (i, f) => f(i), defaultAi: searchAi })
  const scene = { bg: async () => {}, cast: async () => {}, dispose() {} }
  const host = document.createElement('div')
  document.body.append(host)
  nodes.push(host)
  const dispose = battleScreen({
    host: { dispatch: async () => {}, settle: async () => result },
    state: { snapshot: () => ({ status: 'ended' as const, frame: { data: spec.data, random: { algorithm: 'mulberry32' as const, state: 1 }, result } }) },
    scenes: () => ({ create: () => scene }),
    delay: async () => {}, warn: () => {},
    reward: (_encounter, value) => {
      if (failing) throw new Error('奖励读取失败')
      return value.reward
    },
  }).render(host, { params: { encounter: 'demo:fight' }, navigate: () => {}, back: () => true })
  cleanups.push(dispose)
  return { host, dispose }
}

describe('Battle 结算奖励', () => {
  it('显示本次实际奖励与数量，继续不再次执行领取', async () => {
    const t = setup({ outcome: 'win', turns: 1, reward: { reward: 'demo:reward', granted: true, claimed: true, items: [{ flag: 'demo:shards', count: 2 }] } })
    await tick()
    expect(t.host.querySelector('.adv-battle-reward')?.textContent).toBe('本次获得：demo:shards × 2')
    expect(t.host.querySelector('.adv-battle-result')?.textContent).toContain('胜利')
    t.host.querySelector<HTMLButtonElement>('.adv-battle-result button')!.click()
    t.dispose()
    expect(t.host.querySelector('.adv-battle')).toBeNull()
  })

  it('奖励读取失败在结果区明确显示，不遮挡战斗结果与继续按钮', async () => {
    const t = setup({ outcome: 'win', turns: 1 }, true)
    await tick()
    expect(t.host.querySelector('.adv-battle-reward-error')?.textContent).toContain('奖励读取失败')
    expect(t.host.querySelector('.adv-battle-result')?.textContent).toContain('胜利')
    expect(t.host.querySelector<HTMLButtonElement>('.adv-battle-result button')?.disabled).toBe(false)
  })

  it('以 sequence 传入参数也能读取奖励失败，且真实 Battle 结算出错不会静默吞掉错误', async () => {
    const spec = setupBattle(ENCOUNTER, 7, { lookup: lookup(), slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) }, ai: (i, f) => f(i), defaultAi: searchAi })
    const host1 = document.createElement('div')
    document.body.append(host1)
    nodes.push(host1)
    const seqSeen: string[] = []
    cleanups.push(battleScreen({
      host: { dispatch: async () => {}, settle: async () => ({ outcome: 'win', turns: 1 }) },
      state: { snapshot: () => ({ status: 'ended', frame: { data: spec.data, random: { algorithm: 'mulberry32', state: 1 }, result: { outcome: 'win', turns: 1 } } }) },
      scenes: () => undefined,
      delay: async () => {},
      warn: () => {},
      reward: (source) => {
        seqSeen.push(source)
        throw new Error('序列奖励读取失败')
      },
    }).render(host1, { params: { sequence: 'demo:chain' }, navigate: () => {}, back: () => true }))
    await tick()
    expect(seqSeen).toEqual(['demo:chain'])
    expect(host1.querySelector('.adv-battle-reward-error')?.textContent).toContain('序列奖励读取失败')

    // 真实内核：resolve-reward 抛错时 settle() 保留 BattleResult 形状，且 core:battle 展示错误
    const h: Harness = await startKernel({ battle: true, scriptplay: true })
    try {
      const encounter = { ...FULL_ENCOUNTER, allies: [{ unit: 'test:ember', cell: 4 }], enemies: [{ unit: 'test:slime', cell: 4 }], turnLimit: 1, reward: 'demo:reward' }
      const entry = (value: unknown) => JSON.stringify({ value })
      const pack = await makeUnit({ ...baseManifest, id: 'demo.reward-fail-data', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
        'data/battle/rulesets/test/rules.json': entry(RULESET),
        'data/battle/formations/test/wedge.json': entry({ cells: { 4: { atk: 0.1, def: 0.1 } } }),
        'data/battle/units/test/ember.json': entry(UNITS['test:ember']),
        'data/battle/units/test/slime.json': entry({ ...UNITS['test:slime']!, hp: 300_000 }),
        'data/battle/encounters/demo/fight.json': entry({ data: encounter }),
        'data/battle/rewards/demo/reward.json': entry({ when: { outcomes: ['lose'] }, claimed: 'demo:claimed', items: [{ flag: 'demo:shards', count: 2 }] }),
      })
      const mod = await makeUnit({
        ...baseManifest, id: 'demo.reward-boom', kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['battle@1'],
        writes: { hooks: [{ slot: 'battle:resolve-reward', phase: 'replace' }], intercepts: [], isolateProvides: [] },
      }, {
        'code/index.js': `export const inject = ['battle:resolve-reward']
export function apply(ctx) { ctx['battle:resolve-reward'].hook('replace', () => { throw new Error('模组结算失败') }) }`,
      }, await newKeyPair())
      expect(await h.control.load({ form: 'builtin', source: { files: pack } })).toMatchObject([{ status: 'loaded' }])
      expect(await h.control.load({ form: 'builtin', source: { files: mod } })).toMatchObject([{ status: 'loaded' }])

      const policy = (h.root.get('battle:disc-policy@1') as { current(): { impl: DiscPolicy } }).current().impl
      const realSpec = encounterSpec({
        encounter: (id) => (h.root.get('battle:encounters') as { get(id: string): { data: Record<string, unknown> } | undefined }).get(id),
        policy: () => ({ name: 'builtin', impl: policy }),
        seed: () => 42,
      }, 'demo:fight')
      const battleHost = h.root.get('battle:host') as BattleHost
      let settlePayload: BattleResult | undefined
      h.root.on('battle:on-settle', (payload) => { settlePayload = payload })
      await battleHost.start(realSpec)
      await battleHost.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })

      const host2 = document.createElement('div')
      document.body.append(host2)
      nodes.push(host2)
      const screen = (h.root.get('ui:screen@1') as { get(name: string): { render(c: unknown, o: { params: Record<string, unknown>; navigate(): void; back(): boolean }): () => void } }).get('core:battle')
      cleanups.push(screen.render(host2, { params: { encounter: 'demo:fight' }, navigate: () => {}, back: () => true }))
      for (let i = 0; i < 20 && !host2.querySelector('.adv-battle-result'); i++) await tick()
      expect(settlePayload).toMatchObject({ outcome: 'lose', stats: expect.any(Object), survivors: expect.any(Object) })
      expect(settlePayload!.reward).toBeUndefined()
      expect(host2.querySelector('.adv-battle-reward-error')?.textContent).toContain('模组结算失败')
      expect(host2.querySelector<HTMLButtonElement>('.adv-battle-result button')?.disabled).toBe(false)
    } finally {
      await h.dispose()
    }
  })
})
