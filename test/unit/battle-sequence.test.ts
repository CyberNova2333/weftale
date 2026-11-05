// Q111 会话内连续遭遇：通用指令交接与内置 unit／pool／used 续接规则。
import { describe, expect, it } from 'vitest'
import { ENCOUNTER, UNITS, lookup } from '../helpers/battle-pack'
import { sequenceCommandSet, type SequenceCommandDeps } from '../../src/core/battle/sequence'
import { continuationOf, resolveSequence } from '../../src/core/battle/pack/sequence'
import { setupBattle, type PackDeps } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import { unitOf, type PackState } from '../../src/core/battle/pack/state'
import type { BattleResult } from '../../src/core/battle/runtime'
import type { EncounterData } from '../../src/core/battle/pack/data'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function commandFixture() {
  const stack = [{ name: 'core:story' }]
  const listeners = new Set<() => void>()
  const settled = new Set<(result: BattleResult) => void>()
  const contexts: unknown[] = []
  const calls: string[] = []
  const flags: string[] = []
  const controller = new AbortController()
  const plan = { steps: [{ data: { step: 1 } }, { data: { step: 2 }, stage: 'one' }], carry: 'unit' as const, participation: 'none' as const }
  const deps: SequenceCommandDeps = {
    host: {
      start: async (spec) => { calls.push(`start ${String(spec.data.step)}`) },
      stop: async () => { calls.push('stop') },
    },
    navigator: () => ({
      open: (name) => { stack.push({ name }); for (const listener of listeners) listener() },
      back: () => { stack.pop(); for (const listener of listeners) listener(); return true },
      current: () => stack.at(-1),
      subscribe: (listener) => { listeners.add(listener); return () => void listeners.delete(listener) },
    }),
    sequence: (id) => id === 'demo:chain' ? { data: {} } : undefined,
    policy: () => ({ name: 'builtin', impl: {
      sequence: () => plan,
      setup: (data, seed, context) => { contexts.push(structuredClone(context)); return { data: data as never, seed } },
    } }),
    seed: () => 53,
    onSettle: (listener) => { settled.add(listener); return () => void settled.delete(listener) },
  }
  const vm = { signal: controller.signal, flags: { apply: (op: { value: string }) => flags.push(op.value) } }
  const run = (args: Record<string, unknown> = { sequence: 'demo:chain', result: 'demo:result' }) => sequenceCommandSet(deps).commands.sequence(args, vm)
  return { calls, contexts, flags, controller, run, nav: deps.navigator()!, settle: settled }
}

describe('battle:sequence 通用生命周期', () => {
  it('两步分别开局与停止，续接来自上一步结果，最终旗标只写一次', async () => {
    const t = commandFixture()
    const done = t.run()
    await tick()
    for (const listener of t.settle) listener({ outcome: 'win', continuation: { marker: 1 } })
    t.nav.back()
    await tick()
    for (const listener of t.settle) listener({ outcome: 'complete' })
    t.nav.back()
    await done
    expect(t.calls).toEqual(['start 1', 'stop', 'start 2', 'stop'])
    expect(t.contexts[0]).toMatchObject({ carry: 'unit', participation: 'none' })
    expect(t.contexts[0]).not.toHaveProperty('result')
    expect(t.contexts[1]).toMatchObject({ carry: 'unit', stage: 'one', result: { outcome: 'win', continuation: { marker: 1 } } })
    expect(t.flags).toEqual(['complete'])
  })

  it('中止会收掉当前战斗且不写旗标；非法计划与参数不启动', async () => {
    const t = commandFixture()
    const done = t.run()
    await tick()
    t.controller.abort(new Error('停播'))
    await expect(done).rejects.toThrow('停播')
    expect(t.calls).toEqual(['start 1', 'stop'])
    expect(t.flags).toEqual([])
    await expect(t.run({ sequence: 'demo:none', result: 'demo:r' })).rejects.toThrow('不存在')
    await expect(t.run({ sequence: 'demo:chain', result: 'demo:r', resultData: {} })).rejects.toThrow('不认识')
  })
})

const deps: PackDeps = {
  lookup: lookup(),
  encounter: (id) => id === 'demo:first' || id === 'demo:second' ? { data: structuredClone(ENCOUNTER) } : undefined,
  slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
  ai: (i, f) => f(i),
  defaultAi: searchAi,
}

function resultOf(state: PackState): BattleResult {
  return { outcome: 'win', continuation: continuationOf(state) }
}

describe('内置连续遭遇续接', () => {
  it('unit 按引用继承 HP／MP，新单位普通开局；倒下单位不得继续出场', () => {
    const plan = resolveSequence({
      steps: [
        { encounter: 'demo:first' },
        { encounter: 'demo:second', allies: [{ unit: 'test:ember', cell: 4 }, { unit: 'test:shade', cell: 5 }] },
      ],
      carry: 'unit', participation: 'downed',
    }, deps)
    const first = setupBattle(plan.steps[0]!.data, 59, deps, { carry: plan.carry, participation: plan.participation })
    unitOf(first.data as unknown as PackState, 'a0')!.hp = 1234
    unitOf(first.data as unknown as PackState, 'a0')!.mp10 = 321
    unitOf(first.data as unknown as PackState, 'a1')!.hp = 0
    const context = { result: resultOf(first.data as unknown as PackState), carry: plan.carry, participation: plan.participation }
    const second = setupBattle(plan.steps[1]!.data, 61, deps, context).data as unknown as PackState
    expect(unitOf(second, 'a0')!.hp).toBe(1234)
    expect(unitOf(second, 'a0')!.mp10).toBe(321)
    expect(unitOf(second, 'a1')!.hp).toBe(UNITS['test:shade']!.hp)
    expect(unitOf(second, 'a1')!.mp10).toBe(0)
    expect(unitOf(second, 'a0')!.stacks).toBe(0)
    const withDowned = { ...plan.steps[1]!.data as EncounterData, allies: [{ unit: 'test:brook', cell: 1 }, { unit: 'test:shade', cell: 5 }] }
    expect(() => setupBattle(withDowned, 61, deps, context)).toThrow('倒下')
  })

  it('used 在同一 stage 拒绝重复出场，进入新 stage 重置', () => {
    const plan = resolveSequence({
      steps: [{ encounter: 'demo:first', stage: 'one' }, { encounter: 'demo:second', stage: 'one' }, { encounter: 'demo:second', stage: 'two' }],
      carry: 'none', participation: 'used',
    }, deps)
    const first = setupBattle(plan.steps[0]!.data, 67, deps, { carry: plan.carry, participation: plan.participation, stage: 'one' }).data as unknown as PackState
    const result = resultOf(first)
    expect(() => setupBattle(plan.steps[1]!.data, 71, deps, { result, carry: plan.carry, participation: plan.participation, stage: 'one' })).toThrow('已经出场')
    const next = setupBattle(plan.steps[2]!.data, 71, deps, { result, carry: plan.carry, participation: plan.participation, stage: 'two' }).data as unknown as PackState
    expect(next.units).toHaveLength(first.units.length)
    expect(next.sequence?.used).toEqual([])
  })

  it('pool 均分 MP、舍弃余数与超上限部分；蓄势按引用，HP 不继承', () => {
    const plan = resolveSequence({
      steps: [{ encounter: 'demo:first' }, { encounter: 'demo:second', allies: [{ unit: 'test:ember', cell: 4 }, { unit: 'test:shade', cell: 5 }] }],
      carry: 'pool', participation: 'none',
    }, deps)
    const first = setupBattle(plan.steps[0]!.data, 73, deps, { carry: plan.carry, participation: plan.participation }).data as unknown as PackState
    const previous = first.units.filter((unit) => unit.side === 'ally')
    for (const [index, unit] of previous.entries()) {
      unit.hp = 1
      unit.mp10 = [10, 11, 12][index]!
      unit.stacks = index + 3
    }
    const context = { result: resultOf(first), carry: plan.carry, participation: plan.participation }
    const second = setupBattle(plan.steps[1]!.data, 79, deps, context).data as unknown as PackState
    expect(second.units.filter((unit) => unit.side === 'ally').map((unit) => unit.mp10)).toEqual([16, 16])
    expect(unitOf(second, 'a0')!.stacks).toBe(3)
    expect(unitOf(second, 'a1')!.stacks).toBe(0)
    expect(second.units.filter((unit) => unit.side === 'ally').every((unit) => unit.hp === unit.maxHp)).toBe(true)
    for (const unit of previous) unit.mp10 = 1000
    const capped = setupBattle(plan.steps[1]!.data, 79, deps, { result: resultOf(first), carry: plan.carry, participation: plan.participation }).data as unknown as PackState
    expect(capped.units.filter((unit) => unit.side === 'ally').map((unit) => unit.mp10)).toEqual([1500, 1000])
  })

  it('数据校验拒绝未知字段、缺失遭遇与缺 stage 的限出场计划', () => {
    expect(() => resolveSequence({ steps: [{ encounter: 'demo:none' }], carry: 'none', participation: 'none' }, deps)).toThrow('不存在')
    expect(() => resolveSequence({ steps: [{ encounter: 'demo:first' }], carry: 'other', participation: 'none' }, deps)).toThrow('carry')
    expect(() => resolveSequence({ steps: [{ encounter: 'demo:first' }], carry: 'none', participation: 'used' }, deps)).toThrow('stage')
    expect(() => resolveSequence({ steps: [{ encounter: 'demo:first' }], carry: 'none', participation: 'none', extra: true }, deps)).toThrow('不认识')
    const duplicated = { ...ENCOUNTER, allies: [{ unit: 'test:ember', cell: 1 }, { unit: 'test:ember', cell: 4 }] }
    expect(() => setupBattle(duplicated, 83, deps, { carry: 'unit', participation: 'none' })).toThrow('不得重复')
  })
})
