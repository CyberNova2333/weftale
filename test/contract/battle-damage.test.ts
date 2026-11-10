// 原创外部插件经真实 Kernel 登记伤害实现；获选、卸载、坏值与整次回滚（Q119）。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { ENCOUNTER, RULESET, UNITS } from '../helpers/battle-pack'
import type { BattleHost, BattleState, DiscPolicy, DamagePipeline } from '../../src/core/battle/index'
import type { ImplSlot } from '../../src/shared/slots'
import type { PackState } from '../../src/core/battle/pack/state'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const keys = newKeyPair()
const source = (files: Record<string, Uint8Array>) => ({ form: 'builtin', source: { files } })
const action = { kind: 'turn' as const, actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) }
const fixed = '{ resolve(input) { return { events: input.targets.map(target => ({ type: "damage", target, amount: 17 })) } } }'

async function plugin(id: string, entry = fixed, extra = '') {
  return makeUnit({ ...baseManifest, id, kind: 'plugin', entry: 'code/index.js', budget: {}, registers: [{ slot: 'battle:damage-pipeline@1', name: 'fixture' }] }, {
    'code/index.js': `export const inject = ['battle:damage-pipeline@1']; export function apply(ctx) { const slot = ctx['battle:damage-pipeline@1']; slot.register('fixture', ${entry}); ${extra} }`,
  }, await keys)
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
})
