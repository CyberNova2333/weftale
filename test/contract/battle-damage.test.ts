// 原创外部插件经真实 Kernel 登记伤害实现；获选、卸载、坏值与整次回滚（Q119）。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { ENCOUNTER, RULESET, UNITS } from '../helpers/battle-pack'
import type { BattleHost, BattleState, DiscPolicy, DamagePipeline } from '../../src/core/battle/index'
import type { ImplSlot } from '../../src/shared/slots'
import type { PackState } from '../../src/core/battle/pack/state'
import { AUTO } from '../../src/core/battle/pack/engine'

let h: Harness | undefined
afterEach(async () => {
  await h?.dispose(); h = undefined
  delete (globalThis as Record<string, unknown>).__weftaleDamageCalls
  delete (globalThis as Record<string, unknown>).__weftaleDamageSwitch
})
const keys = newKeyPair()
const source = (files: Record<string, Uint8Array>) => ({ form: 'builtin', source: { files } })
const action = { kind: 'turn' as const, actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) }
const fixed = '{ resolve(input) { return { events: input.targets.map(target => ({ type: "damage", target, amount: 17 })) } } }'

async function plugin(id: string, entry = fixed, extra = '') {
  return makeUnit({ ...baseManifest, id, kind: 'plugin', entry: 'code/index.js', budget: {}, registers: [{ slot: 'battle:damage-pipeline@1', name: 'fixture' }] }, {
    'code/index.js': `export const inject = ['battle:damage-pipeline@1']; export function apply(ctx) { const slot = ctx['battle:damage-pipeline@1']; slot.register('fixture', ${entry}); ${extra} }`,
  }, await keys)
}

async function mod(id: string, hooks: Array<{ phase: 'before' | 'replace' | 'after'; body: string }>) {
  return makeUnit({ ...baseManifest, id, kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['battle@1'],
    writes: { hooks: hooks.map(({ phase }) => ({ slot: 'battle:resolve-formula', phase })), intercepts: [], isolateProvides: [] },
  }, { 'code/index.js': `export function apply(ctx) { ${hooks.map(({ phase, body }) => `ctx['battle:resolve-formula'].hook('${phase}', ${body});`).join('\n')} }` }, await keys)
}

async function setup() {
  h = await startKernel({ battle: true })
  const entries: Record<string, string> = { 'data/battle/rulesets/test/rules.json': JSON.stringify({ value: RULESET }), 'data/battle/formations/test/wedge.json': JSON.stringify({ value: { cells: { '4': { atk: 0.1, def: 0.1 } } } }) }
  for (const [id, value] of Object.entries(UNITS)) entries[`data/battle/units/test/${id.split(':')[1]}.json`] = JSON.stringify({ value })
  const data = await makeUnit({ ...baseManifest, id: 'demo.damage-data', kind: 'datapack', ir: '^1' }, entries)
  expect(await h.control.load(source(data))).toMatchObject([{ status: 'loaded' }])
  const host = h.root.get('battle:host') as BattleHost
  const state = h.root.get('battle:state') as BattleState
  const slot = h.root.get('battle:damage-pipeline@1') as ImplSlot<DamagePipeline>
  const policy = (h.root.get('battle:disc-policy@1') as ImplSlot<DiscPolicy>).current()!.impl
  const read = () => (state.snapshot() as { frame: { data: unknown } }).frame.data as PackState
  const turn = async () => {
    await host.start(policy.setup!(ENCOUNTER, 42))
    try { await host.dispatch(action); return read() } finally { await host.stop() }
  }
  return { host, state, slot, policy, read, turn }
}

describe('伤害实现位接入', () => {
  it('默认公式可重放；登记不会自动生效，显式选择后生效，卸载后恢复', async () => {
    const t = await setup()
    const baseline = await t.turn()
    expect(await t.turn()).toEqual(baseline)
    expect(await h!.control.load(source(await plugin('demo.damage')))).toMatchObject([{ status: 'loaded' }])
    expect(t.slot.current()?.name).toBe('builtin')
    expect(await t.turn()).toEqual(baseline)
    t.slot.select('fixture')
    const changed = await t.turn()
    expect(changed.log.filter(e => e.t === 'damage').length).toBeGreaterThan(3)
    expect(changed.log.filter(e => e.t === 'damage').every(e => e.amount === 17)).toBe(true)
    expect(await t.turn()).toEqual(changed)
    await h!.control.unload('demo.damage')
    expect(t.slot.current()?.name).toBe('builtin')
    expect(await t.turn()).toEqual(baseline)
    expect(h!.control.report().filter(r => r.code.startsWith('AUDIT_') && r.target === 'battle:damage-pipeline@1')).toEqual([])
  })

  it('两次提交之间卸载只影响下一次公式，不重算已提交的状态', async () => {
    const t = await setup()
    expect(await h!.control.load(source(await plugin('demo.damage')))).toMatchObject([{ status: 'loaded' }])
    t.slot.select('fixture')
    await t.host.start(t.policy.setup!(ENCOUNTER, 42))
    await t.host.dispatch(action)
    const before = t.state.snapshot()
    await h!.control.unload('demo.damage')
    expect(t.state.snapshot()).toEqual(before)
    await t.host.dispatch(action)
    expect(t.read().log.some(e => e.t === 'damage' && e.amount !== 17)).toBe(true)
  })

  it('缺方法、抛错、异步与坏事件都回滚整次行动，且不广播成功通知', async () => {
    const t = await setup()
    let notices = 0
    h!.root.on('battle:on-action', () => { notices++ })
    h!.root.on('battle:on-turn', () => { notices++ })
    const entries = ['{}', '{ resolve() { throw new Error("夹具失败") } }', '{ resolve() { return Promise.resolve({events:[]}) } }', '{ resolve() { return {events:[{type:"damage",target:"outside",amount:1}]} } }', '{ resolve() { return {events:new Array(1)} } }', '{ resolve() { return {events:[], random:{algorithm:"mulberry32",state:-1}} } }']
    for (const entry of entries) {
      expect(await h!.control.load(source(await plugin('demo.bad-damage', entry)))).toMatchObject([{ status: 'loaded' }])
      t.slot.select('fixture')
      await t.host.start(t.policy.setup!(ENCOUNTER, 42))
      const before = t.state.snapshot()
      await expect(t.host.dispatch(action)).rejects.toThrow()
      expect(t.state.snapshot()).toEqual(before)
      expect(notices).toBe(0)
      await t.host.stop()
      await h!.control.unload('demo.bad-damage')
    }
  })

  it('外部单元不得代用户选择；无法同名顶替默认条目', async () => {
    const t = await setup()
    const denied = await h!.control.load(source(await plugin('demo.select-damage', fixed, "slot.select('fixture')")))
    expect(denied.some(r => r.status === 'loaded')).toBe(false)
    expect(t.slot.current()?.name).toBe('builtin')
    const files = await makeUnit({ ...baseManifest, id: 'demo.override-damage', kind: 'plugin', entry: 'code/index.js', budget: {}, registers: [{ slot: 'battle:damage-pipeline@1', name: 'builtin' }] }, {
      'code/index.js': `export function apply(ctx) { ctx['battle:damage-pipeline@1'].register('builtin', ${fixed}) }`,
    }, await keys)
    expect((await h!.control.load(source(files))).some(r => r.status === 'loaded')).toBe(false)
    expect(t.slot.current()?.name).toBe('builtin')
  })

  it('before、当前实现、after 按顺序执行；replace 接管与撤下恢复均有准确记录及准入审计', async () => {
    const t = await setup()
    const entry = '{ resolve(i) { if (i.action.action.amount !== 23) throw new Error("before 未执行"); return {events:i.targets.map(target=>({type:"damage",target,amount:i.action.action.amount}))} } }'
    expect(await h!.control.load(source(await plugin('demo.damage', entry)))).toMatchObject([{ status: 'loaded' }])
    t.slot.select('fixture')
    expect(await h!.control.load(source(await mod('demo.formula-around', [
      { phase: 'before', body: 'i => ({...i, action:{kind:"immediate",action:{amount:23}}})' },
      { phase: 'after', body: 'o => ({...o, events:o.events.map(e=>({...e, amount:e.amount+1}))})' },
    ])))).toMatchObject([{ status: 'loaded' }])
    const first = await t.turn()
    expect(first.log.filter(e => e.t === 'damage').every(e => e.amount === 24)).toBe(true)
    const traces = first.log.filter(e => e.t === 'formula')
    expect(traces.length).toBeGreaterThan(3)
    for (const trace of traces) {
      expect(trace.source).toEqual({ kind: 'implementation', name: 'fixture' })
      expect(trace.slot).toBe('battle:resolve-formula')
      expect(trace.input.actionKind).toBe('immediate')
      expect(trace.events.every(e => e.amount === 24 && trace.input.targets.includes(e.target!))).toBe(true)
      expect(trace.random.after).toBe(trace.random.before)
    }
    expect(await h!.control.load(source(await mod('demo.formula-replace', [{ phase: 'replace', body: 'i=>({events:i.targets.map(target=>({type:"damage",target,amount:70}))})' }])))).toMatchObject([{ status: 'loaded' }])
    const replaced = await t.turn()
    expect(replaced.log.filter(e => e.t === 'damage').every(e => e.amount === 71)).toBe(true)
    expect(replaced.log.filter(e => e.t === 'formula').every(e => e.source.kind === 'replace')).toBe(true)
    await h!.control.unload('demo.formula-replace')
    expect(await t.turn()).toEqual(first)
    const audit = h!.control.report().filter(r => r.unitId === 'demo.formula-replace' && r.code.startsWith('AUDIT_'))
    expect(audit.map(r => r.code)).toEqual(['AUDIT_TRUSTED_WRITE_ON', 'AUDIT_TRUSTED_WRITE_OFF'])
    expect(audit.every(r => r.target === 'battle:resolve-formula')).toBe(true)
  })

  it('replace 不执行坏实现；实现坏输出不能由 after 修补；原始目标范围不能被 before 扩大', async () => {
    const t = await setup()
    expect(await h!.control.load(source(await plugin('demo.damage', '{ resolve() { throw new Error("不应执行") } }')))).toMatchObject([{ status: 'loaded' }])
    t.slot.select('fixture')
    expect(await h!.control.load(source(await mod('demo.replacement', [{ phase: 'replace', body: 'i=>({events:i.targets.map(target=>({type:"damage",target,amount:19}))})' }])))).toMatchObject([{ status: 'loaded' }])
    expect((await t.turn()).log.filter(e => e.t === 'formula').every(e => e.source.kind === 'replace')).toBe(true)
    await h!.control.unload('demo.replacement')
    expect(await h!.control.load(source(await mod('demo.repair', [{ phase: 'after', body: '()=>({events:[]})' }])))).toMatchObject([{ status: 'loaded' }])
    await expect(t.turn()).rejects.toThrow('不应执行')
    await h!.control.unload('demo.repair')
    await h!.control.unload('demo.damage')
    expect(await h!.control.load(source(await plugin('demo.damage')))).toMatchObject([{ status: 'loaded' }])
    t.slot.select('fixture')
    expect(await h!.control.load(source(await mod('demo.targets', [{ phase: 'before', body: 'i=>({...i,targets:["outside"]})' }])))).toMatchObject([{ status: 'loaded' }])
    await expect(t.turn()).rejects.toThrow('不在本次目标')
  })

  it('AUTO 与敌方推演均使用获选实现；只为真实调用记录公式', async () => {
    const t = await setup()
    const calls: Array<{ expected: boolean; actor: string }> = []
    ;(globalThis as Record<string, unknown>).__weftaleDamageCalls = calls
    const entry = '{ resolve(i) { globalThis.__weftaleDamageCalls.push({expected:i.expected,actor:i.actor}); return {events:i.targets.map(target=>({type:"damage",target,amount:17}))} } }'
    expect(await h!.control.load(source(await plugin('demo.damage', entry)))).toMatchObject([{ status: 'loaded' }])
    t.slot.select('fixture')
    const spec = t.policy.setup!({ ...ENCOUNTER, enemies: [{ unit: 'test:slime', cell: 4 }], allyControl: 'auto', turnLimit: 1 }, 47)
    const initial = spec.data as unknown as PackState
    initial.hand = [{ owner: 'a0', card: 0 }, { owner: 'a1', card: 0 }, { owner: 'a2', card: 0 }]
    await t.host.start(spec)
    await t.host.dispatch({ kind: 'turn', actions: [AUTO] })
    expect(calls.some(c => c.expected && c.actor.startsWith('a'))).toBe(true)
    expect(calls.some(c => c.expected && c.actor.startsWith('e'))).toBe(true)
    const traces = t.read().log.filter(e => e.t === 'formula')
    expect(traces.length).toBe(calls.filter(c => !c.expected).length)
    expect(traces.every(e => e.source.kind === 'implementation' && e.source.name === 'fixture')).toBe(true)
    expect(t.read().stats.damage).toBe(51)
  })

  it('实现与 after 在推演交回随机状态都拒绝整次行动，真实伤害和记录不残留', async () => {
    const t = await setup()
    const entry = '{ resolve(i) { return {events:i.targets.map(target=>({type:"damage",target,amount:17})), ...(i.expected?{random:i.frame.random}:{})} } }'
    expect(await h!.control.load(source(await plugin('demo.damage', entry)))).toMatchObject([{ status: 'loaded' }])
    t.slot.select('fixture')
    await t.host.start(t.policy.setup!(ENCOUNTER, 42))
    const before = t.state.snapshot()
    await expect(t.host.dispatch(action)).rejects.toThrow('不得交回随机')
    expect(t.state.snapshot()).toEqual(before)
    await h!.control.unload('demo.damage')
    expect(await h!.control.load(source(await mod('demo.random', [{ phase: 'after', body: '(o,i)=>i.frame.data.current.expected?{...o,random:i.frame.random}:o' }])))).toMatchObject([{ status: 'loaded' }])
    await expect(t.host.dispatch(action)).rejects.toThrow('不得交回随机')
    expect(t.state.snapshot()).toEqual(before)
  })

  it('机制不能把推演伪装成真实结算；同步控制面切走再切回也回滚', async () => {
    const t = await setup()
    expect(await h!.control.load(source(await mod('demo.mode', [{ phase: 'before', body: 'i=>{i.frame.data.current.expected=false;return i}' }])))).toMatchObject([{ status: 'loaded' }])
    // 内置适配器从调用方拿 expected，before 改动提示字段不导致推演掷骰。
    await expect(t.turn()).resolves.toBeDefined()
    await h!.control.unload('demo.mode')
    ;(globalThis as Record<string, unknown>).__weftaleDamageSwitch = () => { t.slot.select('builtin'); t.slot.select('fixture') }
    expect(await h!.control.load(source(await plugin('demo.damage', '{ resolve() { globalThis.__weftaleDamageSwitch(); return {events:[]} } }')))).toMatchObject([{ status: 'loaded' }])
    t.slot.select('fixture')
    await t.host.start(t.policy.setup!(ENCOUNTER, 42))
    const before = t.state.snapshot()
    await expect(t.host.dispatch(action)).rejects.toThrow('发生变更')
    expect(t.state.snapshot()).toEqual(before)
  })
})
