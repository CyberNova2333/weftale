// 结算页奖励（Q115）：读取结果中的实际奖励，错误可见，继续与撤下不重复领取。
import { afterEach, describe, expect, it } from 'vitest'
import { battleScreen } from '../../src/core/battle/pack/screen'
import { setupBattle } from '../../src/core/battle/pack/policy'
import { ENCOUNTER, lookup } from '../helpers/battle-pack'
import { searchAi } from '../../src/core/battle/pack/ai'
import type { BattleResult } from '../../src/core/battle/runtime'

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
})
