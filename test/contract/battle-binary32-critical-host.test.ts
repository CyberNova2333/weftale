// 真实 Cordis 战斗宿主。调试 Mod 经常规批准装载，逐击检查真实与候选状态以及事务回滚。
import { afterEach, expect, it } from 'vitest'
import type { BattleAi, BattleHost, BattleState, DamagePipeline } from '../../src/core/battle/index'
import { AUTO, type AiInput } from '../../src/core/battle/pack/engine'
import type { FormulaInput, FormulaOutput } from '../../src/core/battle/mechanisms'
import type { PackState } from '../../src/core/battle/pack/state'
import type { ImplSlot } from '../../src/shared/slots'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import { criticalSpec } from '../helpers/binary32-critical'

const globals = globalThis as Record<string, unknown>
const turn = { kind: 'turn' as const, actions: [0, 1, 2].map(hand => ({ hand, target: 'e0' })) }
let harness: Harness
afterEach(async () => {
  await harness?.dispose()
  delete globals.__weftaleCriticalChoose
  delete globals.__weftaleCriticalObserve
  delete globals.__weftaleCriticalRelease
})

async function fixture() {
  harness = await startKernel({ battle: true, channel: 'debug' })
  const host = harness.root.get('battle:host') as BattleHost
  const state = harness.root.get('battle:state') as BattleState
  const slot = harness.root.get('battle:damage-pipeline@1') as ImplSlot<DamagePipeline>
  const frame = () => {
    const v = state.snapshot()
    if (!('frame' in v)) throw Error('测试需要正在进行的战斗')
    return v.frame
  }
  const play = async (spec = criticalSpec(), action: Parameters<BattleHost['dispatch']>[0] = turn) => {
    await host.start(spec)
    try { await host.dispatch(action); return frame() } finally { await host.stop() }
  }
  return { host, slot, frame, play }
}

type Phase = 'before' | 'replace' | 'after'
async function loadMod(id: string, phases: Phase[], body: string) {
  const files = await makeUnit({ ...baseManifest, id, kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['battle@1'],
    writes: { hooks: phases.map(phase => ({ slot: 'battle:resolve-formula', phase })), intercepts: [], isolateProvides: [] },
  }, { 'code/index.js': `export function apply(ctx) { const slot = ctx['battle:resolve-formula']; ${body} }` })
  const results = await harness.control.load({ form: 'builtin', source: { files } })
  expect(results, JSON.stringify(results)).toMatchObject([{ status: 'loaded' }])
}

const step = (seed: number, n: number) => (seed + n * 0x6d2b79f5) >>> 0
it('未选择、显式选择、切回与清除选择在各自的顺序取样，整帧可重放', async () => {
  const t = await fixture()
  const spec = criticalSpec()
  const base = await t.play(spec)
  t.slot.select('binary32-basic')
  const selected = await t.play(spec)
  const facts = (data: unknown) => (data as PackState).log.filter(x => x.t === 'formula').slice(0, 2)
  const extended = facts(selected.data), plain = facts(base.data)
  expect(extended.map(x => x.events[0]!.amount)).toEqual([682, 1307])
  expect(plain.map(x => x.events[0]!.amount)).toEqual([636, 1165])
  expect(extended.map(x => x.events[0]!.tags ?? [])).toEqual([[], ['crit']])
  expect(extended.map(x => x.random)).toEqual([3, 5].map(n => ({ before: step(spec.seed, n), after: step(spec.seed, n) })))
  expect(plain.map(x => x.random)).toEqual([2, 4].map(n => ({ before: step(spec.seed, n), after: step(spec.seed, n + 1) })))
  expect(await t.play(spec)).toEqual(selected)
  t.slot.select('builtin')
  expect(await t.play(spec)).toEqual(base)
  t.slot.select(undefined)
  expect(await t.play(spec)).toEqual(base)
})

it('替换公式使用常规预判，卸载后恢复；域内的 before 与 after 各执行一次', async () => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = criticalSpec()
  const original = await t.play(spec)
  // 两个钩子传递替换公式自己的输入副本，只保留它要用的目标。
  await loadMod('demo.critical-replace', ['before', 'replace'], `
    slot.hook('before', i => ({ ...i, frame: { ...i.frame, data: {} } }))
    slot.hook('replace', i => ({events:[{type:'damage',target:i.targets[0],amount:37}]}))
  `)
  const replaced = await t.play(spec)
  const traces = (replaced.data as unknown as PackState).log.filter(x => x.t === 'formula').slice(0, 2)
  expect(traces.map(x => x.source)).toEqual([{ kind: 'replace' }, { kind: 'replace' }])
  expect(traces.map(x => x.events[0]!.amount)).toEqual([37, 37])
  expect(traces.map(x => x.random)).toEqual([2, 3].map(n => ({ before: step(spec.seed, n), after: step(spec.seed, n) })))
  // 未执行的实现不校验其专有域。
  const altered = criticalSpec()
  Object.assign((altered.data as unknown as PackState).ruleset.damage, { max: 900 })
  await t.play(altered)
  await harness.control.unload('demo.critical-replace')
  expect(await t.play(spec)).toEqual(original)
  await loadMod('demo.critical-around', ['before', 'after'], `
    slot.hook('before', i => { i.frame.data.units.find(u => u.id === i.actor).atk *= 2; return i })
    slot.hook('after', o => { for (const event of o.events) event.amount += 7; return o })
  `)
  const changed = await t.play(spec)
  expect((changed.data as unknown as PackState).log.filter(x => x.t === 'formula').slice(0, 2)
    .map(x => x.events[0]!.amount)).toEqual([1372, 2622])
})

it('真实 after 交回的随机状态从下一击起生效，推演交回随机状态会回滚', async () => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  await loadMod('demo.critical-random', ['after'], `
    slot.hook('after', (out, input) => {
      const current = input.frame.data.current
      if (input.actor === 'a0' && !current.expected && current.position === 0) {
        return { ...out, random: { algorithm: 'mulberry32', state: 0 } }
      }
      return out
    })
  `)
  const spec = criticalSpec()
  const real = await t.play(spec)
  const hits = (real.data as unknown as PackState).log.filter(x => x.t === 'formula').slice(0, 2)
  expect(hits.map(x => x.random)).toEqual([
    { before: step(spec.seed, 3), after: 0 },
    { before: step(0, 2), after: step(0, 2) },
  ])
  await harness.control.unload('demo.critical-random')
  await loadMod('demo.critical-expected-random', ['after'], `
    slot.hook('after', (out, input) => input.frame.data.current.expected
      ? { ...out, random: input.frame.random } : out)
  `)
  await t.host.start(criticalSpec(0.75, 0.5, { automatic: true }))
  const before = t.frame()
  await expect(t.host.dispatch({ kind: 'turn', actions: [AUTO] })).rejects.toThrow('不得交回随机状态')
  expect(t.frame()).toEqual(before)
})

const second = "i.actor==='a0' && !i.frame.data.current.expected && i.frame.data.current.position===1"
it.each([
  ['浮动字', ['before'], `slot.hook('before', i=>{if(${second}) i.frame.data.current.rolls.varianceWord++; return i})`],
  ['暴击判定', ['before'], `slot.hook('before', i=>{if(${second}) i.frame.data.current.rolls.targets.e0.crit=0; return i})`],
  ['模式', ['before'], `slot.hook('before', i=>{if(${second}) i.frame.data.current.expected=true; return i})`],
  ['目标', ['before'], `slot.hook('before', i=>{if(${second}) i.targets=[]; return i})`],
  ['伤害上限', ['before'], `slot.hook('before', i=>{if(${second}) i.frame.data.units[0].atk=4096; return i})`],
  ['夹具中断', ['after'], `slot.hook('after', (o,i)=>{if(${second}) throw Error('夹具中断'); return o})`],
  ['目标', ['after'], `slot.hook('after', (o,i)=>{if(${second}) o.events[0].target='outside'; return o})`],
  ['发生变更', ['before', 'replace'], `globalThis.__weftaleCriticalRelease=slot.hook('replace',()=>({events:[]})); slot.hook('before', i=>{if(${second}) { const off=slot.hook('replace',()=>({events:[]})); off() } return i})`],
  ['发生变更', ['after', 'replace'], `let off=slot.hook('replace',()=>({events:[]})); slot.hook('after', (o,i)=>{if(${second}) {off(); off=slot.hook('replace',()=>({events:[]}))} return o})`],
] as const)('第二击出现「%s」时整次提交回滚并可重试', async (message, phases, body) => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const normal = await t.play()
  await loadMod('demo.critical-failure', [...phases], body)
  // 在行动开始前正常撤下一次已登记的替换项，以观察原本没有替换的那一击。
  if (typeof globals.__weftaleCriticalRelease === 'function') globals.__weftaleCriticalRelease()
  let notices = 0
  harness.root.on('battle:on-action', () => { notices++ })
  harness.root.on('battle:on-turn', () => { notices++ })
  await t.host.start(criticalSpec())
  const before = t.frame()
  await expect(t.host.dispatch(turn)).rejects.toThrow(message)
  expect(t.frame()).toEqual(before)
  expect(notices).toBe(0)
  await harness.control.unload('demo.critical-failure')
  await t.host.dispatch(turn)
  expect(t.frame()).toEqual(normal)
})

it('敌方与 AUTO 推演使用中点和存续权重。候选顺序、缓存命中和重复预览不影响正式帧', async () => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  type Observation = { side: string; position: number; amount: number; hp: number; weight?: number }
  const observations: Observation[] = []
  globals.__weftaleCriticalObserve = (i: FormulaInput, o: FormulaOutput) => {
    const state = i.frame.data as unknown as PackState
    if (!state.current!.expected) return
    expect(o).not.toHaveProperty('random')
    const target = state.units.find(u => u.id === i.targets[0])!
    const guard = target.statuses.find(s => s.key === 'crit-guard')
    observations.push({ side: i.actor, position: state.current!.position, amount: o.events[0]!.amount!, hp: target.hp, weight: guard?.weight })
  }
  await loadMod('demo.critical-observer', ['after'], "slot.hook('after',(o,i)=>{globalThis.__weftaleCriticalObserve(i,o);return o})")
  let reverse = false
  globals.__weftaleCriticalChoose = (input: AiInput) => {
    const before = t.frame()
    const inspect = <T>(values: readonly T[], preview: (v: T) => PackState) => {
      const order = reverse ? [...values].reverse() : values
      for (const value of order) {
        const first = preview(value)
        const again = preview(value)
        expect(again).toEqual(first)
        expect(first.log.some(x => x.t === 'formula')).toBe(false)
      }
      expect(t.frame()).toEqual(before)
      return { action: values[0] }
    }
    return input.side === 'ally' ? inspect(input.options, input.preview) : inspect(input.options, input.preview)
  }
  const files = await makeUnit({ ...baseManifest, id: 'demo.critical-ai', kind: 'plugin', entry: 'code/index.js', budget: {},
    registers: [{ slot: 'battle:ai@1', name: 'observe' }] }, {
    'code/index.js': "export function apply(ctx){ctx['battle:ai@1'].register('observe',{decide(i){return globalThis.__weftaleCriticalChoose(i)}})}",
  })
  expect(await harness.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
  ;(harness.root.get('battle:ai@1') as ImplSlot<BattleAi>).select('observe')
  const spec = criticalSpec(0.75, 0.5, { automatic: true, guardBothSides: true })
  const action = { kind: 'turn' as const, actions: [AUTO] }
  const forward = await t.play(spec, action)
  reverse = true
  expect(await t.play(spec, action)).toEqual(forward)
  expect(observations).toContainEqual({ side: 'a0', position: 0, amount: 880, hp: 12000, weight: 0.625 })
  expect(observations).toContainEqual({ side: 'a0', position: 1, amount: 970, hp: 11120, weight: 0.390625 })
  expect(observations).toContainEqual({ side: 'e0', position: 0, amount: 880, hp: 12000, weight: 0.625 })
  const manual = await t.play(criticalSpec(0.75, 0.5, { guardBothSides: true }))
  // 两次提交的控制模式配置不同，核对玩家真正执行的逐击记录、单位与随机状态。
  const results = (frame: typeof manual) => {
    const data = frame.data as unknown as PackState
    return [data.units, data.log.filter(x => x.t === 'formula'), frame.random]
  }
  expect(results(manual)).toEqual(results(forward))
})
