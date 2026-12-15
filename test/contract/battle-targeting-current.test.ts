// 每击目标归一经真实战斗宿主执行，并保留显式格和机制子集的几何语义。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { RULESET } from '../helpers/battle-pack'
import { defaultTargeting } from '../../src/core/battle/pack/defaults'
import { setupState, type CurrentAttack, type PackState } from '../../src/core/battle/pack/state'
import type { EncounterData, Ruleset, UnitData } from '../../src/core/battle/pack/data'
import type { BattleHost, BattleState, DiscPolicy } from '../../src/core/battle/index'
import type { TargetingInput } from '../../src/core/battle/mechanisms'
import type { ImplSlot } from '../../src/shared/slots'

let h: Harness | undefined
const globals = globalThis as Record<string, unknown>
afterEach(async () => {
  await h?.dispose(); h = undefined
  delete globals.__weftaleTargetCalls
  delete globals.__weftaleTargetFormulaCalls
})
const keys = newKeyPair()
const source = (files: Record<string, Uint8Array>) => ({ form: 'builtin', source: { files } })
const makeMember = (name: string, hp: number, atk: number, def: number): UnitData => ({
  name, element: 'none', role: 'balanced', hp, atk, def,
  cards: Array.from({ length: 5 }, () => ({ kind: 'gather' })),
})
const units: Record<string, UnitData> = {
  'test:target-ally': makeMember('甲', 10000, 240, 20),
  'test:target-weak': makeMember('乙', 70, 10, 0),
  'test:target-far': makeMember('丙', 10000, 10, 80),
  'test:target-near': makeMember('丁', 1000, 10, 40),
  'test:target-wide': makeMember('戊', 10000, 10, 0),
}
const encounter: EncounterData = {
  ruleset: 'test:target-rules', allies: [{ unit: 'test:target-ally', cell: 4 }],
  enemies: [{ unit: 'test:target-weak', cell: 0 }, { unit: 'test:target-far', cell: 7 }, { unit: 'test:target-near', cell: 2 }],
}
const TARGET_RULESET: Ruleset = {
  ...structuredClone(RULESET),
  damage: { defDivisor: 2, baseMin: 64, theoreticalMin: 32, max: 4096, variance: [1, 1] },
  cardBase: { ...RULESET.cardBase, gather: [1, 1, 1, 1] },
}
const action = (targetCell?: number) => ({
  kind: 'turn' as const,
  actions: [0, 1, 2].map(hand => ({ hand, target: 'e0', ...(targetCell === undefined ? {} : { targetCell }) })),
})
async function setup(data: EncounterData = encounter, definitions = units) {
  h = await startKernel({ battle: true })
  const entries: Record<string, string> = { 'data/battle/rulesets/test/target-rules.json': JSON.stringify({ value: TARGET_RULESET }) }
  for (const [id, value] of Object.entries(definitions)) entries[`data/battle/units/test/${id.split(':')[1]}.json`] = JSON.stringify({ value })
  const files = await makeUnit({ ...baseManifest, id: 'demo.target-data', kind: 'datapack', ir: '^1' }, entries)
  expect(await h.control.load(source(files))).toMatchObject([{ status: 'loaded' }])
  const host = h.root.get('battle:host') as BattleHost
  const state = h.root.get('battle:state') as BattleState
  const policy = (h.root.get('battle:disc-policy@1') as ImplSlot<DiscPolicy>).current()!.impl
  const read = () => {
    const snapshot = state.snapshot()
    if (!('frame' in snapshot)) throw new Error('测试预期已有战斗')
    return snapshot.frame.data as unknown as PackState
  }
  const start = () => host.start(policy.setup!(data, 17))
  return { host, state, read, start }
}
async function targetMod(hooks: Array<{ phase: 'before' | 'replace'; body: string }>) {
  const formulaCalls: CurrentAttack[] = []
  globals.__weftaleTargetFormulaCalls = formulaCalls
  const writes = hooks.map(({ phase }) => ({ slot: 'battle:resolve-targeting', phase }))
  writes.push({ slot: 'battle:resolve-formula', phase: 'before' })
  const files = await makeUnit({ ...baseManifest, id: 'demo.target-observer', kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['battle@1'],
    writes: { hooks: writes, intercepts: [], isolateProvides: [] },
  }, { 'code/index.js': `export function apply(ctx) {
    ${hooks.map(({ phase, body }) => `ctx['battle:resolve-targeting'].hook('${phase}', ${body});`).join('\n')}
    ctx['battle:resolve-formula'].hook('before', i => {
      if(i.actor==='a0' && !i.frame.data.current.expected) globalThis.__weftaleTargetFormulaCalls.push(i.frame.data.current);
      return i;
    });
  }` }, await keys)
  expect(await h!.control.load(source(files))).toMatchObject([{ status: 'loaded' }])
  return formulaCalls
}

describe('每击目标与命中格的一致性', () => {
  it.each([undefined, 0])('前击击倒原目标后，旧格 %s 按最小存活核心格重定向', async targetCell => {
    const t = await setup()
    const calls: Array<{ target: string; targetCell?: number; candidates: string[]; position: number }> = []
    globals.__weftaleTargetCalls = calls
    const formulaCalls = await targetMod([{ phase: 'before', body: `i => {
      const c=i.frame.data.current;
      if(i.actor==='a0' && !c.expected) globalThis.__weftaleTargetCalls.push({target:c.target,targetCell:c.targetCell,candidates:i.candidates,position:c.position});
      return i;
    }` }])
    await t.start()
    await t.host.dispatch(action(targetCell))
    const state = t.read()
    expect(calls).toEqual([
      { target: 'e0', targetCell, candidates: ['e0', 'e1', 'e2'], position: 0 },
      { target: 'e2', targetCell: undefined, candidates: ['e1', 'e2'], position: 1 },
      { target: 'e2', targetCell: undefined, candidates: ['e1', 'e2'], position: 2 },
    ])
    const traces = state.log.filter(e => e.t === 'formula').filter(e => e.input.actor === 'a0')
    expect(traces.map(e => e.input.targets)).toEqual([['e0'], ['e2'], ['e2']])
    expect(formulaCalls.map(current => current.hitCells)).toEqual([{ e0: [0] }, { e2: [2] }, { e2: [2] }])
    expect(traces.map(e => e.events)).toEqual([
      [{ type: 'damage', target: 'e0', amount: 240 }],
      [{ type: 'damage', target: 'e2', amount: 220 }],
      [{ type: 'damage', target: 'e2', amount: 220 }],
    ])
    expect(state.units.map(u => [u.id, u.hp]).slice(1)).toEqual([['e0', 0], ['e1', 10000], ['e2', 560]])
    expect(state.stats.damage).toBe(510)
  })

  it('仍有效的多格目标保留显式格，非法格继续整次拒绝', async () => {
    const data: EncounterData = { ...encounter, enemies: [{ unit: 'test:target-wide', cell: 4, cells: [1, 4, 5] }] }
    const t = await setup(data)
    const formulaCalls = await targetMod([])
    await t.start()
    const before = t.state.snapshot()
    await expect(t.host.dispatch(action(2))).rejects.toThrow('目标格')
    expect(t.state.snapshot()).toEqual(before)
    await t.host.dispatch(action(1))
    const traces = t.read().log.filter(e => e.t === 'formula').filter(e => e.input.actor === 'a0')
    expect(traces).toHaveLength(3)
    for (const [index, trace] of traces.entries()) {
      const current = formulaCalls[index]!
      expect(current).toMatchObject({ target: 'e0', targetCell: 1, hitCells: { e0: [1] } })
      expect(trace.events).toEqual([{ type: 'damage', target: 'e0', amount: 240, tags: ['cell:1'] }])
    }
  })

  it('机制只返回范围内子集时，仍以原选中格求交而不取首个返回目标核心格', async () => {
    const data: EncounterData = { ...encounter, enemies: [
      { unit: 'test:target-wide', cell: 4, cells: [1, 4] },
      { unit: 'test:target-wide', cell: 3, cells: [0, 3] },
      { unit: 'test:target-far', cell: 2 },
    ] }
    const definitions = { ...units, 'test:target-ally': {
      ...units['test:target-ally']!, cards: Array.from({ length: 5 }, () => ({ kind: 'pierce' as const, direction: 'row' as const })),
    } }
    const t = await setup(data, definitions)
    const formulaCalls = await targetMod([{ phase: 'replace', body: "i=>({targets:i.actor==='a0'?['e1']:[i.frame.data.current.target]})" }])
    await t.start()
    await t.host.dispatch(action(1))
    const traces = t.read().log.filter(e => e.t === 'formula').filter(e => e.input.actor === 'a0')
    expect(traces).toHaveLength(3)
    for (const [index, trace] of traces.entries()) {
      expect(trace.input.targets).toEqual(['e1'])
      expect(formulaCalls[index]).toMatchObject({ target: 'e0', targetCell: 1, hitCells: { e1: [0] } })
      expect(trace.events).toHaveLength(1)
      expect(trace.events[0]).toMatchObject({ type: 'damage', target: 'e1', tags: ['cell:0'] })
    }
  })

  it('机制合法空集不制造伤害目标', async () => {
    const t = await setup()
    await targetMod([{ phase: 'replace', body: "i=>({targets:i.actor==='a0'?[]:[i.frame.data.current.target]})" }])
    await t.start()
    await t.host.dispatch(action())
    const state = t.read()
    expect(state.log.filter(e => e.t === 'act').filter(e => e.actor === 'a0').map(e => e.targets)).toEqual([[], [], []])
    expect(state.log.filter(e => e.t === 'formula').filter(e => e.input.actor === 'a0')).toHaveLength(0)
    expect(state.stats.damage).toBe(0)
    expect(state.units.slice(1).map(u => u.hp)).toEqual([70, 10000, 1000])
  })

  it('直接调用默认目标函数时失效旧格回落，空候选仍为空', () => {
    const state = setupState(encounter, { unit: id => units[id], ruleset: () => TARGET_RULESET, formation: () => undefined })
    state.current = { actor: 'a0', kind: 'gather', target: 'e0', targetCell: 0, position: 0, combo: 0, chain: -1, relayDamage: 0, expected: false }
    const input = {
      frame: { data: state, random: { algorithm: 'mulberry32', state: 17 } },
      action: { kind: 'immediate', action: {} }, actor: 'a0', candidates: ['e1', 'e2'],
    } as unknown as TargetingInput
    const before = structuredClone(input)
    expect(defaultTargeting(input)).toEqual({ targets: ['e2'] })
    expect(input).toEqual(before)
    expect(defaultTargeting({ ...input, candidates: [] })).toEqual({ targets: [] })
  })
})
