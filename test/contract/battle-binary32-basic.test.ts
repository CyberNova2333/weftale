// 非默认单精度条目经真实 Kernel、Battle 宿主和完整回合执行。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { BASIC_ENCOUNTER, BASIC_RULESET, BASIC_UNITS } from '../helpers/binary32-basic'
import type { BattleHost, BattleState, DiscPolicy, DamagePipeline } from '../../src/core/battle/index'
import type { ImplSlot } from '../../src/shared/slots'
import type { PackState } from '../../src/core/battle/pack/state'
import type { Ruleset, UnitData } from '../../src/core/battle/pack/data'
import { AUTO } from '../../src/core/battle/pack/engine'

let h: Harness | undefined
const globals = globalThis as Record<string, unknown>
afterEach(async () => {
  await h?.dispose(); h = undefined
  delete globals.__weftaleBasicCalls
  delete globals.__weftaleBasicSwitch
})
const keys = newKeyPair()
const source = (files: Record<string, Uint8Array>) => ({ form: 'builtin', source: { files } })
const manual = { kind: 'turn' as const, actions: [0, 1, 2].map(hand => ({ hand, target: 'e0' })) }
const auto = { kind: 'turn' as const, actions: [AUTO] }
const increment = 0x6d2b79f5
const afterSamples = (before: number, samples: number) => (before + increment * samples) >>> 0

async function mod(id: string, hooks: Array<{ phase: 'before' | 'replace' | 'after'; body: string }>) {
  return makeUnit({ ...baseManifest, id, kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['battle@1'],
    writes: { hooks: hooks.map(({ phase }) => ({ slot: 'battle:resolve-formula', phase })), intercepts: [], isolateProvides: [] },
  }, { 'code/index.js': `export function apply(ctx) { ${hooks.map(({ phase, body }) => `ctx['battle:resolve-formula'].hook('${phase}', ${body});`).join('\n')} }` }, await keys)
}
async function loadMod(id: string, hooks: Array<{ phase: 'before' | 'replace' | 'after'; body: string }>) {
  expect(await h!.control.load(source(await mod(id, hooks)))).toMatchObject([{ status: 'loaded' }])
}
async function setup(options: { ruleset?: Ruleset; enemy?: UnitData; automatic?: boolean } = {}) {
  h = await startKernel({ battle: true })
  const units = { ...BASIC_UNITS, ...(options.enemy ? { 'test:basic-enemy': options.enemy } : {}) }
  const entries: Record<string, string> = { 'data/battle/rulesets/test/basic-rules.json': JSON.stringify({ value: options.ruleset ?? BASIC_RULESET }) }
  for (const [id, value] of Object.entries(units)) entries[`data/battle/units/test/${id.split(':')[1]}.json`] = JSON.stringify({ value })
  const data = await makeUnit({ ...baseManifest, id: 'demo.basic-data', kind: 'datapack', ir: '^1' }, entries)
  expect(await h.control.load(source(data))).toMatchObject([{ status: 'loaded' }])
  const host = h.root.get('battle:host') as BattleHost
  const state = h.root.get('battle:state') as BattleState
  const slot = h.root.get('battle:damage-pipeline@1') as ImplSlot<DamagePipeline>
  const policy = (h.root.get('battle:disc-policy@1') as ImplSlot<DiscPolicy>).current()!.impl
  const encounter = { ...BASIC_ENCOUNTER, ...(options.automatic ? { allyControl: 'auto' as const } : {}) }
  const read = () => {
    const snapshot = state.snapshot()
    if (!('frame' in snapshot)) throw new Error('测试预期已有战斗')
    return snapshot.frame.data as unknown as PackState
  }
  const start = () => host.start(policy.setup!(encounter, 17))
  const turn = async () => {
    await start()
    try { await host.dispatch(options.automatic ? auto : manual); return read() } finally { await host.stop() }
  }
  return { host, state, slot, read, start, turn }
}

describe('单精度基础伤害的真实宿主契约', () => {
  it('登记不改变默认结果，显式选中生效，清除选择与选回 builtin 均恢复', async () => {
    const t = await setup()
    expect(t.slot.current()?.name).toBe('builtin')
    const baseline = await t.turn()
    expect(baseline.log.filter(e => e.t === 'damage').filter(e => e.target === 'e0').map(e => e.amount)).toEqual([272, 272, 272])
    t.slot.select('binary32-basic')
    const selected = await t.turn()
    expect(selected.log.filter(e => e.t === 'damage').filter(e => e.target === 'e0').map(e => e.amount)).toEqual([273, 273, 273])
    expect(selected.stats.damage).toBe(819)
    expect(await t.turn()).toEqual(selected)
    t.slot.select(undefined)
    expect(t.slot.current()?.name).toBe('builtin')
    expect(await t.turn()).toEqual(baseline)
    t.slot.select('binary32-basic')
    t.slot.select('builtin')
    expect(await t.turn()).toEqual(baseline)
  })

  it.each(['手动', 'AUTO'] as const)('%s 完整多回合覆盖敌方推演、自然 MP／接力槽增长和权威 expected', async mode => {
    const t = await setup({ automatic: mode === 'AUTO' })
    t.slot.select('binary32-basic')
    const calls: Array<{ expected: boolean; actor: string }> = []
    globals.__weftaleBasicCalls = calls
    await loadMod('demo.basic-observe', [{ phase: 'before', body: `i => {
      globalThis.__weftaleBasicCalls.push({expected:i.frame.data.current.expected,actor:i.actor});
      i.frame.data.current.expected=false; return i;
    }` }])
    await t.start()
    let realTraces = 0
    for (let round = 0; round < 4; round++) {
      await t.host.dispatch(mode === 'AUTO' ? auto : manual)
      const traces = t.read().log.filter(e => e.t === 'formula')
      realTraces += traces.length
      expect(traces.length).toBeGreaterThan(3)
      for (const trace of traces) {
        expect(trace.source).toEqual({ kind: 'implementation', name: 'binary32-basic' })
        expect(trace.random.after).toBe(afterSamples(trace.random.before, 1))
      }
      expect(t.read().log.filter(e => e.t === 'act').every(e => e.kind === 'gather')).toBe(true)
    }
    const state = t.read()
    expect(state.stats.damage).toBe(4 * 3 * 273)
    expect(state.units[0]!.mp10).toBe(state.units[0]!.mpCap10)
    expect(state.units[0]!.gauge).toBeGreaterThan(0)
    expect(calls.some(c => c.expected && c.actor === 'e0')).toBe(true)
    if (mode === 'AUTO') expect(calls.some(c => c.expected && c.actor === 'a0')).toBe(true)
    expect(realTraces).toBe(calls.filter(c => !c.expected).length)
  })

  it('过量伤害保留请求事件，实际扣血与统计受剩余 HP 限制', async () => {
    const t = await setup({ enemy: { ...BASIC_UNITS['test:basic-enemy']!, hp: 107 } })
    t.slot.select('binary32-basic')
    const state = await t.turn()
    expect(state.outcome).toBe('win')
    expect(state.units[1]!.hp).toBe(0)
    expect(state.stats.damage).toBe(107)
    expect(state.log.filter(e => e.t === 'damage')).toEqual([{ t: 'damage', target: 'e0', amount: 273 }])
    const trace = state.log.find(e => e.t === 'formula')!
    expect(trace.events).toEqual([{ type: 'damage', target: 'e0', amount: 273 }])
    expect(trace.random.after).toBe(afterSamples(trace.random.before, 1))
  })

  it.each([
    { label: '上限', coefficient: 1, max: 128, requested: 128, samples: 1 },
    { label: '低尾一次替换', coefficient: 0.0625, max: 4096, requested: 32, samples: 2 },
  ])('$label 在实际事件中采用对应数值和准确公式取样次数', async row => {
    const t = await setup({ ruleset: { ...BASIC_RULESET,
      damage: { ...BASIC_RULESET.damage, max: row.max },
      cardBase: { ...BASIC_RULESET.cardBase, gather: [row.coefficient, row.coefficient, row.coefficient, row.coefficient] },
    } })
    t.slot.select('binary32-basic')
    const state = await t.turn()
    const traces = state.log.filter(e => e.t === 'formula').filter(e => e.input.actor === 'a0')
    expect(traces).toHaveLength(3)
    for (const trace of traces) {
      expect(trace.events).toEqual([{ type: 'damage', target: 'e0', amount: row.requested }])
      expect(trace.random.after).toBe(afterSamples(trace.random.before, row.samples))
    }
    expect(state.stats.damage).toBe(3 * row.requested)
  })

  it('第二击遇到域外输入时，先前计算的 HP、随机、统计和通知一并回滚', async () => {
    const t = await setup()
    t.slot.select('binary32-basic')
    let notices = 0
    h!.root.on('battle:on-action', () => { notices++ })
    h!.root.on('battle:on-turn', () => { notices++ })
    await loadMod('demo.basic-invalid', [{ phase: 'before', body: `i => {
      if(i.actor==='a0' && i.frame.data.current.position===1) i.frame.data.units[0].cardBonus.gather=0.1;
      return i;
    }` }])
    await t.start()
    const before = t.state.snapshot()
    await expect(t.host.dispatch(manual)).rejects.toThrow('binary32-basic')
    expect(t.state.snapshot()).toEqual(before)
    expect(notices).toBe(0)
  })

  it('before 与 after 生效；replace 完全接管域外输入且不记候选实现执行', async () => {
    const t = await setup()
    t.slot.select('binary32-basic')
    await loadMod('demo.basic-around', [
      { phase: 'before', body: 'i=>{i.frame.data.units.find(u=>u.id===i.actor).atk+=100;return i}' },
      { phase: 'after', body: 'o=>{for(const e of o.events)e.amount+=2;return o}' },
    ])
    const first = await t.turn()
    expect(first.log.filter(e => e.t === 'damage').filter(e => e.target === 'e0').every(e => e.amount === 375)).toBe(true)
    await loadMod('demo.basic-outside', [{ phase: 'before', body: 'i=>{i.frame.data.current.kind="counter";return i}' }])
    await loadMod('demo.basic-replace', [{ phase: 'replace', body: 'i=>({events:i.targets.map(target=>({type:"damage",target,amount:23}))})' }])
    const replaced = await t.turn()
    const traces = replaced.log.filter(e => e.t === 'formula')
    expect(traces.length).toBeGreaterThan(3)
    for (const trace of traces) {
      expect(trace.source).toEqual({ kind: 'replace' })
      expect(trace.events.every(e => e.amount === 25)).toBe(true)
      expect(trace.random.after).toBe(trace.random.before)
    }
    await h!.control.unload('demo.basic-replace')
    await expect(t.turn()).rejects.toThrow('binary32-basic')
    await h!.control.unload('demo.basic-outside')
    expect(await t.turn()).toEqual(first)
  })

  it('同次公式里控制面切走又切回仍拒绝整次提交', async () => {
    const t = await setup()
    t.slot.select('binary32-basic')
    globals.__weftaleBasicSwitch = () => { t.slot.select('builtin'); t.slot.select('binary32-basic') }
    await loadMod('demo.basic-switch', [{ phase: 'before', body: 'i=>{globalThis.__weftaleBasicSwitch();return i}' }])
    await t.start()
    const before = t.state.snapshot()
    await expect(t.host.dispatch(manual)).rejects.toThrow('发生变更')
    expect(t.state.snapshot()).toEqual(before)
  })
})
