// 剧本指令 battle:encounter（附录 D Q96）：开局 → 打开 core:battle（剧情被盖住）→ 等结算并退栈 → 写旗标、收掉战斗；
// 剧本被停下时收掉战斗并退回；没结算就离开、遭遇指定的规则未生效都报错。
import { describe, expect, it } from 'vitest'
import { encounterCommandSet, validateEncounter, type CommandDeps } from '../../src/core/battle/command'
import type { BattleResult } from '../../src/core/battle/runtime'

function fixture(options: { policy?: string } = {}) {
  const stack: Array<{ name: string }> = [{ name: 'core:home' }, { name: 'core:story' }]
  const listeners = new Set<() => void>()
  const changed = () => { for (const l of [...listeners]) l() }
  const settle = new Set<(r: BattleResult) => void>()
  const calls: string[] = []
  const flags: Array<[string, string]> = []
  const deps: CommandDeps = {
    host: {
      start: async (spec) => { calls.push(`start ${JSON.stringify(spec)}`) },
      stop: async () => { calls.push('stop') },
    },
    navigator: () => ({
      open: (name) => { stack.push({ name }); changed() },
      back: () => { if (stack.length <= 1) return false; stack.pop(); changed(); return true },
      current: () => stack.at(-1),
      subscribe: (l) => { listeners.add(l); return () => void listeners.delete(l) },
    }),
    encounter: (id) => (id === 'demo:fight' ? { ...(options.policy ? { policy: options.policy } : {}), data: { foe: 1 } } : undefined),
    policy: () => ({ name: 'builtin', impl: { setup: (data, seed) => ({ data: { from: data as never }, seed: seed + 1 }) } }),
    seed: () => 41,
    onSettle: (l) => { settle.add(l); return () => void settle.delete(l) },
  }
  const controller = new AbortController()
  const vm = { signal: controller.signal, flags: { apply: (op: { flag: string; value: string }) => void flags.push([op.flag, op.value]) } }
  const run = (args: Record<string, unknown>) => encounterCommandSet(deps).commands.encounter(args, vm)
  return { stack, settle, calls, flags, controller, run, nav: deps.navigator()! }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('battle:encounter', () => {
  it('开局后打开战斗界面；结算、退栈后把结果写进旗标并收掉战斗', async () => {
    const t = fixture()
    const done = t.run({ encounter: 'demo:fight', result: 'demo:fight-result' })
    await tick()
    expect(t.calls).toEqual(['start {"data":{"from":{"foe":1}},"seed":42}'])
    expect(t.stack.map((s) => s.name)).toEqual(['core:home', 'core:story', 'core:battle'])
    // 战斗里再开设置、退回，不算离开战斗
    t.nav.open('core:settings')
    t.nav.back()
    for (const l of t.settle) l({ outcome: 'win', turns: 3 })
    t.nav.back()
    await done
    expect(t.flags).toEqual([['demo:fight-result', 'win']])
    expect(t.calls.at(-1)).toBe('stop')
  })
  it('剧本被停下：退回剧情之下、收掉战斗，指令以中止结束', async () => {
    const t = fixture()
    const done = t.run({ encounter: 'demo:fight', result: 'demo:r' })
    await tick()
    t.controller.abort(new Error('停播'))
    await expect(done).rejects.toThrow('停播')
    expect(t.stack.map((s) => s.name)).toEqual(['core:home', 'core:story'])
    expect(t.calls.at(-1)).toBe('stop')
    expect(t.flags).toEqual([])
  })
  it('没结算就离开战斗界面即报错；参数与遭遇不合格即报错', async () => {
    const t = fixture()
    const done = t.run({ encounter: 'demo:fight', result: 'demo:r' })
    await tick()
    t.nav.back()
    await expect(done).rejects.toThrow('未结算')
    await expect(fixture().run({ encounter: 'demo:none', result: 'demo:r' })).rejects.toThrow('遭遇不存在')
    await expect(fixture().run({ encounter: 'demo:fight' })).rejects.toThrow('旗标名')
    await expect(fixture().run({ encounter: 'demo:fight', result: 'demo:r', extra: 1 })).rejects.toThrow('不认识的参数')
    await expect(fixture({ policy: 'other' }).run({ encounter: 'demo:fight', result: 'demo:r' })).rejects.toThrow('未生效')
  })
  it('遭遇条目：{ policy?, data }，data 由所用规则校验', () => {
    expect(validateEncounter({ data: {} })).toBeUndefined()
    expect(validateEncounter({ policy: 'builtin', data: { a: 1 } })).toBeUndefined()
    expect(validateEncounter({ data: [] })).toContain('data')
    expect(validateEncounter({ data: {}, x: 1 })).toContain('不认识')
  })
  it('complete 是限回合评价的正常结果，可写旗标并分支（Q111）', async () => {
    const t = fixture()
    const done = t.run({ encounter: 'demo:fight', result: 'demo:r' })
    await tick()
    for (const l of t.settle) l({ outcome: 'complete', turns: 1 })
    t.nav.back()
    await done
    expect(t.flags).toEqual([['demo:r', 'complete']])
    expect(t.calls.at(-1)).toBe('stop')
  })
})
