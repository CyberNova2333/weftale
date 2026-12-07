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

async function installTestAi() {
  const files = await makeUnit({ ...baseManifest, id: 'demo.critical-ai', kind: 'plugin', entry: 'code/index.js', budget: {},
    registers: [{ slot: 'battle:ai@1', name: 'observe' }] }, {
    'code/index.js': "export function apply(ctx){ctx['battle:ai@1'].register('observe',{decide(i){return globalThis.__weftaleCriticalChoose(i)}})}",
  })
  expect(await harness.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
  ;(harness.root.get('battle:ai@1') as ImplSlot<BattleAi>).select('observe')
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
  Object.assign((altered.data as unknown as PackState).ruleset.damage, { max: 63 })
  await t.play(altered)
  await harness.control.unload('demo.critical-replace')
  await expect(t.play(altered)).rejects.toThrow('上限须')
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
  ['随机游标', ['before'], `slot.hook('before', i=>{if(${second}) i.frame.random.state = 7; return i})`],
  ['浮动字', ['before'], `slot.hook('before', i=>{if(${second}) i.frame.data.current.rolls.varianceWord++; return i})`],
  ['暴击判定', ['before'], `slot.hook('before', i=>{if(${second}) i.frame.data.current.rolls.targets.e0.crit=0; return i})`],
  ['模式', ['before'], `slot.hook('before', i=>{if(${second}) i.frame.data.current.expected=true; return i})`],
  ['目标', ['before'], `slot.hook('before', i=>{if(${second}) i.targets=[]; return i})`],
  ['上限须', ['before'], `slot.hook('before', i=>{if(${second}) i.frame.data.ruleset.damage.max=1; return i})`],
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

it.each([
  { path: '普通伤害', first: 880, second: 970 },
  { path: '暴击封顶', first: 700, second: 722.5 },
  { path: '低伤重抽', first: 76, second: 80.5 },
])('敌方与 AUTO 按存续权重试算$path，重复预览和交换候选顺序后正式帧一致', async row => {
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
  await installTestAi()
  const makeSpec = (automatic: boolean) => {
    const spec = criticalSpec(0.75, 0.5, { automatic, guardBothSides: true })
    if (row.path === '低伤重抽') return setLowDamage(spec, 0.1875)
    if (row.path === '暴击封顶') Object.assign((spec.data as unknown as PackState).ruleset.damage, { max: 800 })
    return spec
  }
  const spec = makeSpec(true)
  const action = { kind: 'turn' as const, actions: [AUTO] }
  const forward = await t.play(spec, action)
  reverse = true
  expect(await t.play(spec, action)).toEqual(forward)
  expect(observations).toContainEqual({ side: 'a0', position: 0, amount: row.first, hp: 12000, weight: 0.625 })
  expect(observations).toContainEqual({ side: 'a0', position: 1, amount: row.second, hp: 12000 - row.first, weight: 0.390625 })
  expect(observations).toContainEqual({ side: 'e0', position: 0, amount: row.first, hp: 12000, weight: 0.625 })
  const manual = await t.play(makeSpec(false))
  // 两次提交的控制模式配置不同，核对玩家真正执行的逐击记录、单位与随机状态。
  const results = (frame: typeof manual) => {
    const data = frame.data as unknown as PackState
    return [data.units, data.log.filter(x => x.t === 'formula'), frame.random]
  }
  expect(results(manual)).toEqual(results(forward))
})

const switchTurn = (ids: readonly string[]) => ({
  kind: 'turn' as const, actions: ids.map((target, hand) => ({ hand, target })),
})
const alternating = ['e0', 'e1', 'e0']
function switchSpec(guard: number, secondGuard: number, opts: { mirror?: boolean; automatic?: boolean; attack?: number; count?: 3 | 4 | 5 | 6 } = {}) {
  const side = opts.mirror ? 'ally' : 'enemy'
  const members = [{ side, cell: 1, guard: secondGuard }] satisfies { side: 'ally' | 'enemy'; cell: number; guard: number }[]
  const count = opts.count ?? 3
  if (count >= 4) members.push({ side, cell: 8, guard: 1 })
  if (count === 5) members.push({ side, cell: 6, guard: 1 })
  if (count === 6) {
    const opposite = opts.mirror ? 'enemy' : 'ally'
    members.push({ side: opposite, cell: 0, guard: 1 }, { side: opposite, cell: 8, guard: 1 })
  }
  const spec = criticalSpec(opts.attack ?? 1, guard, {
    automatic: opts.automatic, guardBothSides: opts.mirror,
    members,
  })
  const data = spec.data as unknown as PackState
  Object.assign(data.ruleset.damage, { variance: [1, 1] })
  // 六人时固定三张手牌属于同一攻击者，单独观察换目标产生的差异。
  if (count === 6) data.hand = [0, 1, 2].map(card => ({ owner: 'a0', card }))
  data.units.reverse()
  return { ...spec, seed: 16 }
}

function defender(state: PackState, id: string) {
  const unit = state.units.find(value => value.id === id)!
  const status = unit.statuses.find(value => value.key === 'crit-guard')
  return { hp: unit.hp, remaining: status?.times ?? 0, weight: status?.weight ?? (status?.times ?? 0) }
}

it.each([
  { rate: 0.8, damage: [640, 640, 1280], charges: [[0, 1], [0, 0], [0, 0]], hp: [[11360, 12000], [11360, 11360], [10080, 11360]], words: [3, 6, 8] },
  { rate: 0.5, damage: [1280, 640, 640], charges: [[1, 1], [1, 0], [0, 0]], hp: [[10720, 12000], [10720, 11360], [10080, 11360]], words: [3, 6, 9] },
])('换目标再打回时逐击核对实际扣血、两份防守与随机位置，甲防守率 $rate', async row => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = switchSpec(row.rate, 0.25)
  const observations: unknown[] = []
  globals.__weftaleCriticalObserve = (input: FormulaInput, output: FormulaOutput) => {
    const state = input.frame.data as unknown as PackState
    if (input.actor !== 'a0' || state.current!.expected) return
    const event = output.events[0]!
    const units = ['e0', 'e1'].map(id => defender(state, id))
    observations.push({
      target: event.target, amount: event.amount, remaining: units.map(u => u.remaining),
      hp: units.map((u, i) => u.hp - (event.target === 'e' + i ? event.amount! : 0)),
      random: input.frame.random.state,
    })
  }
  await loadMod('demo.target-guard-read', ['after'], "slot.hook('after',(o,i)=>{globalThis.__weftaleCriticalObserve(i,o);return o})")
  const run = async () => {
    observations.length = 0
    const frame = await t.play(spec, switchTurn(alternating))
    expect(observations).toEqual(alternating.map((target, i) => ({
      target, amount: row.damage[i], remaining: row.charges[i], hp: row.hp[i], random: step(spec.seed, row.words[i]!),
    })))
    const final = frame.data as unknown as PackState
    expect(['e0', 'e1'].map(id => defender(final, id).hp)).toEqual(row.hp[2])
    const traces = final.log.filter(v => v.t === 'formula').filter(v => v.input.actor === 'a0')
    expect(traces.map(v => [v.input.targets, v.events[0]!.target, v.random.after])).toEqual(
      alternating.map((id, i) => [[id], id, step(spec.seed, row.words[i]!)]))
    return frame
  }
  expect(await run()).toEqual(await run())
})

it('旧目标倒下后新核心格只用自己的防守，低 HP 按实际余量扣除', async () => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = switchSpec(0.8, 0.25)
  const data = spec.data as unknown as PackState
  data.units.find(u => u.id === 'e0')!.hp = 7
  const act = { kind: 'turn' as const, actions: [0, 1, 2].map(hand => ({ hand, target: 'e0', targetCell: 4 })) }
  const frame = await t.play(spec, act)
  const result = frame.data as unknown as PackState
  const hits = result.log.filter(v => v.t === 'formula').filter(v => v.input.actor === 'a0')
  expect(hits.map(v => [v.events[0]!.target, v.events[0]!.amount, v.random.after])).toEqual([
    ['e0', 640, step(16, 3)], ['e1', 640, step(16, 6)], ['e1', 1280, step(16, 8)],
  ])
  expect(defender(result, 'e0')).toMatchObject({ hp: 0, remaining: 0 })
  expect(defender(result, 'e1')).toMatchObject({ hp: 10080, remaining: 0 })
})

const eightUnitRosters = [{ allies: 1, enemies: 7 }, { allies: 2, enemies: 6 }, { allies: 3, enemies: 5 }, { allies: 4, enemies: 4 }, { allies: 5, enemies: 3 }]
const nineUnitRosters = [{ allies: 1, enemies: 8 }, { allies: 2, enemies: 7 }, { allies: 3, enemies: 6 }, { allies: 4, enemies: 5 }, { allies: 5, enemies: 4 }]
const tenUnitRosters = [{ allies: 1, enemies: 9 }, { allies: 2, enemies: 8 }, { allies: 3, enemies: 7 }, { allies: 4, enemies: 6 }, { allies: 5, enemies: 5 }]
const elevenToFourteenRosters = [
  { allies: 5, enemies: 6 }, { allies: 4, enemies: 7 }, { allies: 3, enemies: 8 }, { allies: 2, enemies: 9 },
  { allies: 5, enemies: 7 }, { allies: 4, enemies: 8 }, { allies: 3, enemies: 9 },
  { allies: 5, enemies: 8 }, { allies: 4, enemies: 9 },
  { allies: 5, enemies: 9 },
]

const guardRosters = [
  { allies: 5, enemies: 1 }, { allies: 4, enemies: 2 }, { allies: 2, enemies: 4 }, { allies: 1, enemies: 5 },
  { allies: 1, enemies: 6 }, { allies: 2, enemies: 5 }, { allies: 3, enemies: 4 }, { allies: 4, enemies: 3 }, { allies: 5, enemies: 2 },
  ...eightUnitRosters,
  ...nineUnitRosters,
  ...tenUnitRosters,
  ...elevenToFourteenRosters,
]

function rosterSpec({ allies, enemies }: { allies: number; enemies: number }, automatic = false) {
  const pool = [0, 8, 2, 6, 5, 1, 3, 7]
  const members = allies + enemies <= 10
    ? (() => {
        const cells = pool.slice(0, allies + enemies - 2)
        // 保留三对三的四个旁观者，在原有两种七人分队中把新增成员放在格 5。
        const enemyCells = (cells.length === 5 ? [0, 8, 5, 2, 6] : cells).slice(0, enemies - 1)
        return cells.map(cell => ({ side: enemyCells.includes(cell) ? 'enemy' as const : 'ally' as const, cell, guard: 1 }))
      })()
    : [
        ...pool.slice(0, allies - 1).map(cell => ({ side: 'ally' as const, cell, guard: 1 })),
        ...pool.slice(0, enemies - 1).map(cell => ({ side: 'enemy' as const, cell, guard: 1 })),
      ]
  const spec = criticalSpec(1, 1, { members, guardBothSides: true, automatic })
  const data = spec.data as unknown as PackState
  Object.assign(data.ruleset.damage, { variance: [1, 1] })
  data.hand = [0, 1, 2].map(card => ({ owner: 'a0', card }))
  return { ...spec, seed: 16 }
}

function outerTargets(enemyCount: number) {
  return ['e0', 'e' + (enemyCount - 1), 'e0']
}

it.each(guardRosters.flatMap(roster => [1, 0].map(remaining => ({ ...roster, remaining }))))(
  '$allies 对 $enemies，第二击目标起始有 $remaining 次防守时逐击核对全体状态', async ({ allies, enemies, remaining }) => {
    const t = await fixture()
    t.slot.select('binary32-basic')
    const spec = rosterSpec({ allies, enemies })
    const state = spec.data as unknown as PackState
    const targets = outerTargets(enemies)
    const second = state.units.find(u => u.id === targets[1])!
    const guard = second.statuses.findIndex(s => s.key === 'crit-guard')
    second.statuses[guard] = { ...second.statuses[guard]!, times: remaining }
    // 第一击挡住，第二击面对已耗尽的目标时，后两击各取两个随机数。
    let damage = [640, 1280, 1280]
    let words = [3, 5, 7]
    if (enemies === 1 && remaining === 0) {
      damage = [1280, 1280, 1280]
      words = [2, 4, 6]
    } else if (enemies > 1 && remaining === 1) {
      damage = [640, 640, 1280]
      words = [3, 6, 8]
    }
    const expected = new Map(state.units.map(u => [u.id, { hp: u.hp, remaining: defender(state, u.id).remaining }]))
    let hit = 0
    globals.__weftaleCriticalObserve = (input: FormulaInput, output: FormulaOutput) => {
      const current = input.frame.data as unknown as PackState
      if (input.actor !== 'a0' || current.current!.expected) return
      const target = targets[hit]!
      const victim = expected.get(target)!
      const ev = output.events[0]!
      expect([ev.target, ev.amount, input.frame.random.state]).toEqual([target, damage[hit], step(spec.seed, words[hit]!)])
      victim.remaining = 0
      for (const [id, unit] of expected) expect(defender(current, id)).toMatchObject(unit)
      victim.hp -= damage[hit]!
      hit++
    }
    await loadMod('demo.six-unit-turn', ['after'], "slot.hook('after',(o,i)=>{globalThis.__weftaleCriticalObserve(i,o);return o})")
    const frame = await t.play(spec, switchTurn(targets))
    expect(hit).toBe(3)
    const end = frame.data as unknown as PackState
    for (const u of end.units.filter(u => u.side === 'enemy')) expect(u.hp).toBe(expected.get(u.id)!.hp)
  })

it.each(guardRosters)('$allies 对 $enemies 时，双方试算顺序不影响正式行动', async ({ allies, enemies }) => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  let reverse = false
  const seen = new Set<string>()
  globals.__weftaleCriticalChoose = (i: AiInput) => {
    const before = t.frame()
    function choose<T>(options: readonly T[], preview: (v: T) => PackState) {
      const picks = [options[0]!, options[options.length - 1]!]
      if (reverse) picks.reverse()
      for (const pick of picks) {
        const sample = preview(pick)
        expect(preview(pick)).toEqual(sample)
        expect(sample.units).toHaveLength(allies + enemies)
      }
      expect(t.frame()).toEqual(before)
      seen.add(i.side)
      return { action: options[0]! }
    }
    return i.side === 'ally' ? choose(i.options, i.preview) : choose(i.options, i.preview)
  }
  await installTestAi()
  const action = { kind: 'turn' as const, actions: [AUTO] }
  const spec = rosterSpec({ allies, enemies }, true)
  const first = await t.play(spec, action)
  reverse = true
  expect(await t.play(spec, action)).toEqual(first)
  expect([...seen].sort()).toEqual(['ally', 'enemy'])
})

const enemyRosters = [
  { allies: 4, enemies: 3 }, { allies: 1, enemies: 6 }, { allies: 2, enemies: 5 }, { allies: 5, enemies: 2 },
  ...eightUnitRosters,
  ...nineUnitRosters,
  ...tenUnitRosters,
  ...elevenToFourteenRosters,
]

it.each([
  { label: '我方超五人（六对五）', base: { allies: 5, enemies: 5 }, message: '我方须为 1–5 人' },
  { label: '超出十四人上限（六对九）', base: { allies: 5, enemies: 9 }, message: '完整编成须有 2–14 个单位' },
])('$label 时，在取数前拒绝提交并保持快照和零通知', async ({ base, message }) => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = rosterSpec(base)
  const data = spec.data as unknown as PackState
  const used = new Set(data.units.filter(u => u.side === 'ally').map(u => u.cell))
  const freeCell = [0, 1, 2, 3, 5, 6, 7, 8].find(c => !used.has(c))!
  data.units.push({ ...structuredClone(data.units.find(u => u.id === 'a0')!), id: 'a5', cell: freeCell, cells: [freeCell] })
  let notices = 0
  harness.root.on('battle:on-action', () => { notices++ })
  harness.root.on('battle:on-turn', () => { notices++ })
  await t.host.start(spec)
  const before = t.frame()
  await expect(t.host.dispatch(switchTurn(outerTargets(base.enemies)))).rejects.toThrow(message)
  expect(t.frame()).toEqual(before)
  expect(notices).toBe(0)
})

it.each(enemyRosters.flatMap(roster => [0, 1].map(remaining => ({ ...roster, remaining }))))(
  '$allies 对 $enemies，我方末位开场有 $remaining 次防守时逐手核对敌方命中', async ({ allies, enemies, remaining }) => {
    const t = await fixture()
    t.slot.select('binary32-basic')
    const spec = rosterSpec({ allies, enemies })
    const state = spec.data as unknown as PackState
    const target = 'a' + (allies - 1)
    const unit = state.units.find(u => u.id === target)!
    const index = unit.statuses.findIndex(s => s.key === 'crit-guard')
    unit.statuses[index] = { ...unit.statuses[index]!, times: remaining }
    let hp = unit.hp
    let guard = remaining
    let start: number | undefined
    const actors: string[] = []
    globals.__weftaleCriticalChoose = (i: AiInput) => {
      if (i.side !== 'enemy') throw Error('本例用手动出牌')
      const move = i.options.find(m => 'card' in m && m.card === 0 && m.target === target)!
      start = i.frame.random.state
      expect(defender(i.frame.data as unknown as PackState, target)).toMatchObject({ hp, remaining: guard })
      const before = t.frame()
      expect(i.preview(move)).toEqual(i.preview(move))
      expect(t.frame()).toEqual(before)
      return { action: move }
    }
    await installTestAi()
    globals.__weftaleCriticalObserve = (i: FormulaInput, out: FormulaOutput) => {
      const data = i.frame.data as unknown as PackState
      if (!i.actor.startsWith('e') || data.current!.expected) return
      expect(start).toBeDefined()
      const amount = guard ? 640 : 1280
      expect(out.events[0]).toMatchObject({ target, amount })
      expect(i.frame.random.state).toBe(step(start!, guard ? 3 : 2))
      expect(defender(data, target)).toMatchObject({ hp, remaining: 0 })
      hp -= amount
      guard = 0
      actors.push(i.actor)
      start = undefined
    }
    await loadMod('demo.ally-guard', ['after'], "slot.hook('after',(o,i)=>{globalThis.__weftaleCriticalObserve(i,o);return o})")
    const result = await t.play(spec, switchTurn(outerTargets(enemies)))
    expect([...actors].sort()).toEqual(state.units.filter(u => u.side === 'enemy').map(u => u.id).sort())
    expect(defender(result.data as unknown as PackState, target)).toMatchObject({ hp, remaining: 0 })
  })


it.each([
  { name: '三人', make: () => switchSpec(0.8, 0.25), targets: alternating },
  { name: '三对三', make: () => switchSpec(0.8, 0.25, { count: 6 }), targets: alternating },
  ...guardRosters.map(roster => ({ name: roster.allies + '对' + roster.enemies, make: () => rosterSpec(roster), targets: outerTargets(roster.enemies) })),
])('$name 第三击失败时撤销前两击的扣血与防守，重试结果一致', async ({ make, targets }) => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = make()
  const act = switchTurn(targets)
  const normal = await t.play(spec, act)
  await loadMod('demo.target-guard-stop', ['after'], "slot.hook('after',(o,i)=>{const c=i.frame.data.current;if(!c.expected && i.actor==='a0' && c.position===2)throw Error('第三击中断');return o})")
  let notices = 0
  harness.root.on('battle:on-action', () => { notices++ })
  harness.root.on('battle:on-turn', () => { notices++ })
  await t.host.start(spec)
  const before = t.frame()
  await expect(t.host.dispatch(act)).rejects.toThrow('第三击中断')
  expect(t.frame()).toEqual(before)
  expect(notices).toBe(0)
  await harness.control.unload('demo.target-guard-stop')
  await t.host.dispatch(act)
  expect(t.frame()).toEqual(normal)
})

it.each([3, 4, 5, 6] as const)('AUTO 按目标保存试算权重，交换候选顺序后与手动一致，双方共 %i 人', async count => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  let reverse = false, previews = 0
  globals.__weftaleCriticalChoose = (i: AiInput) => {
    if (i.side === 'enemy') return { action: i.options[0] }
    const before = t.frame()
    const patterns = [alternating, ['e1', 'e0', 'e1']]
    const plans = patterns.map(ids => i.options.find(o => o.picks.every((p, k) => 'hand' in p && p.hand === k && p.target === ids[k]))!)
    const positions = reverse ? [1, 0] : [0, 1]
    for (const index of positions) {
      const sample = i.preview(plans[index]!)
      expect(i.preview(plans[index]!)).toEqual(sample)
      expect(sample.log.some(l => l.t === 'formula')).toBe(false)
      const a = defender(sample, 'e0'), b = defender(sample, 'e1')
      expect([a.remaining, b.remaining]).toEqual([1, 1])
      expect([a.weight, b.weight]).toEqual(index === 0 ? [0.390625, 0.8125] : [0.625, 0.66015625])
      const input = i.frame.data as unknown as PackState
      for (const unit of input.units.filter(u => u.side === 'enemy' && u.id !== 'e0' && u.id !== 'e1')) {
        expect(defender(sample, unit.id)).toEqual(defender(input, unit.id))
      }
      if (index === 0) expect([a.hp, b.hp]).toEqual([10150, 11000])
      previews++
    }
    expect(t.frame()).toEqual(before)
    return { action: plans[0] }
  }
  await installTestAi()
  const first = await t.play(switchSpec(0.5, 0.25, { automatic: true, attack: 0.75, count }), { kind: 'turn', actions: [AUTO] })
  reverse = true
  expect(await t.play(switchSpec(0.5, 0.25, { automatic: true, attack: 0.75, count }), { kind: 'turn', actions: [AUTO] })).toEqual(first)
  expect(previews).toBe(4)
  const manual = await t.play(switchSpec(0.5, 0.25, { attack: 0.75, count }), switchTurn(alternating))
  const actual = (frame: typeof manual) => {
    const state = frame.data as unknown as PackState
    return [state.units, frame.random, state.log.filter(l => l.t === 'formula')]
  }
  expect(actual(manual)).toEqual(actual(first))
})

it.each([3, 4, 5, 6] as const)('我方守方各自保留次数，敌方预览只改候选目标，双方共 %i 人', async count => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  let enemyPreviews = 0
  globals.__weftaleCriticalChoose = (i: AiInput) => {
    if (i.side !== 'enemy') throw Error('本例的玩家手动出牌')
    if (i.actor !== 'e0') return { action: i.options.find(move => 'card' in move && move.target === 'a2')! }
    const before = t.frame()
    const moves = ['a0', 'a1'].map(id => i.options.find(m => 'card' in m && m.target === id)!)
    for (const [k, move] of moves.entries()) {
      const sample = i.preview(move)
      expect(i.preview(move)).toEqual(sample)
      expect(['a0', 'a1'].map(id => defender(sample, id).weight)).toEqual(k === 0 ? [0.625, 1] : [1, 0.8125])
      const input = i.frame.data as unknown as PackState
      for (const unit of input.units.filter(u => u.side === 'ally' && u.id !== 'a0' && u.id !== 'a1')) {
        expect(defender(sample, unit.id)).toEqual(defender(input, unit.id))
      }
      enemyPreviews++
    }
    expect(t.frame()).toEqual(before)
    return { action: moves[1] }
  }
  await installTestAi()
  const frame = await t.play(switchSpec(0.5, 0.25, { mirror: true, attack: 0.75, count }))
  const data = frame.data as unknown as PackState
  expect(enemyPreviews).toBeGreaterThan(0)
  expect(defender(data, 'a0')).toMatchObject({ hp: 12000, remaining: 1 })
  expect(data.log.filter(v => v.t === 'formula').filter(v => v.input.actor === 'e0').map(v => v.events[0]!.target)).toEqual(['a1'])
})

function setLowDamage(spec: ReturnType<typeof criticalSpec>, coefficient: number) {
  const state = spec.data as unknown as PackState
  Object.assign(state.ruleset.damage, { baseMin: 128, theoreticalMin: 64, variance: [1, 1] })
  Object.assign(state.ruleset.cardBase, { gather: Array(4).fill(coefficient) })
  for (const unit of state.units) Object.assign(unit, { atk: 256 })
  return { ...spec, seed: 16 }
}

const lowSpec = (coefficient: number, defence: number) => setLowDamage(criticalSpec(1, defence), coefficient)

it.each([
  { label: '挡住后略低', blocked: true, coefficient: 0.25 - 2 ** -26, redraw: true },
  { label: '挡住后恰等', blocked: true, coefficient: 0.25, redraw: false },
  { label: '挡住后略高', blocked: true, coefficient: 0.25 + 2 ** -25, redraw: false },
  { label: '暴击后略低', blocked: false, coefficient: 0.125 - 2 ** -27, redraw: true },
  { label: '暴击后恰等', blocked: false, coefficient: 0.125, redraw: false },
  { label: '暴击后略高', blocked: false, coefficient: 0.125 + 2 ** -26, redraw: false },
])('$label 时核对第二击的起点和防守次数', async ({ blocked, coefficient, redraw }) => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = lowSpec(coefficient, blocked ? 1 : 0.001)
  const charges: number[] = []
  await loadMod('demo.redraw-observe', ['after'], `
    slot.hook('after', (o,i) => { globalThis.__weftaleCriticalObserve(i); return o })
  `)
  globals.__weftaleCriticalObserve = (input: FormulaInput) => {
    const data = input.frame.data as unknown as PackState
    if (input.actor === 'a0' && !data.current!.expected) charges.push(defender(data, 'e0').remaining)
  }
  const played = await t.play(spec)
  const events = (played.data as unknown as PackState).log.filter(x => x.t === 'formula').filter(x => x.input.actor === 'a0')
  const first = 3 + Number(redraw)
  const secondPrepared = first + (blocked ? 2 : 3)
  expect(events.slice(0, 2).map(x => x.random)).toEqual([
    { before: step(spec.seed, 3), after: step(spec.seed, first) },
    { before: step(spec.seed, secondPrepared), after: step(spec.seed, secondPrepared + Number(!blocked && redraw)) },
  ])
  expect(events.slice(0, 2).map(x => x.events[0]!.amount)).toEqual([64, blocked ? 128 : 64])
  expect(charges.slice(0, 2)).toEqual(blocked ? [0, 0] : [1, 1])
})

it('before 改低首击伤害会补抽，换成替换公式后由该公式交回随机状态', async () => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = lowSpec(0.25, 1)
  await loadMod('demo.redraw-before', ['before'], `
    slot.hook('before', i => { if (i.actor === 'a0') i.frame.data.units.find(u => u.id === i.actor).atk = 192; return i })
  `)
  const read = (data: unknown) => (data as PackState).log.find(x => x.t === 'formula')
  expect(read((await t.play(spec)).data)).toMatchObject({ events: [{ amount: 64 }], random: { before: step(16, 3), after: step(16, 4) } })
  await loadMod('demo.redraw-replace', ['replace'], `
    slot.hook('replace', i => ({events:[{type:'damage',target:i.targets[0],amount:7}]}))
  `)
  const replaced = read((await t.play(spec)).data)!
  expect(replaced).toMatchObject({ events: [{ amount: 7 }], source: { kind: 'replace' } })
  if (replaced.t !== 'formula') throw Error('应有公式记录')
  expect(replaced.random.before).toBe(replaced.random.after)
})

it.each([
  { path: '补抽', make: () => lowSpec(0, 1) },
  { path: '封顶', make: () => criticalSpec(1, 1) },
  { path: '四人封顶', make: () => switchSpec(1, 1, { count: 4 }) },
  { path: '五人封顶', make: () => switchSpec(1, 1, { count: 5 }) },
  { path: '三对三封顶', make: () => switchSpec(1, 1, { count: 6 }) },
])('首击走「$path」后第二击失败，重试从原随机数和防守余量开始', async ({ path, make }) => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = make()
  if (path !== '补抽') Object.assign((spec.data as unknown as PackState).ruleset.damage, { max: 512 })
  const baseline = await t.play(spec)
  await loadMod('demo.redraw-retry', ['after'], `
    slot.hook('after', (o,i) => { if (i.frame.data.current.position === 1) globalThis.__weftaleCriticalObserve(); return o })
  `)
  let abort = true
  globals.__weftaleCriticalObserve = () => { if (abort) throw Error('中断本例的第二击') }
  await t.host.start(spec)
  const before = t.frame()
  await expect(t.host.dispatch(turn)).rejects.toThrow('中断本例的第二击')
  expect(t.frame()).toEqual(before)
  abort = false
  await t.host.dispatch(turn)
  expect(t.frame()).toEqual(baseline)
})

it.each([
  { edge: '低于', compared: 511, blocked: true },
  { edge: '等于', compared: 512, blocked: true },
  { edge: '超过', compared: 513, blocked: true },
  { edge: '低于', compared: 511, blocked: false },
  { edge: '等于', compared: 512, blocked: false },
  { edge: '超过', compared: 513, blocked: false },
])('首击$edge上限且防守为 $blocked 时，第二击接续原随机序列', async ({ compared, blocked }) => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = criticalSpec(1, blocked ? 1 : 0.001)
  const state = spec.data as unknown as PackState
  Object.assign(state.units.find(u => u.id === 'a0')!, { atk: 1024 })
  Object.assign(state.ruleset.damage, { max: 512, variance: [1, 1] })
  Object.assign(state.ruleset.cardBase, { gather: Array(4).fill(compared / (blocked ? 1024 : 2048)) })
  const charges: number[] = []
  globals.__weftaleCriticalObserve = (input: FormulaInput) => {
    const data = input.frame.data as unknown as PackState
    if (input.actor === 'a0' && !data.current!.expected) charges.push(defender(data, 'e0').remaining)
  }
  await loadMod('demo.ceiling-observe', ['after'], "slot.hook('after',(o,i)=>{globalThis.__weftaleCriticalObserve(i);return o})")
  const frame = await t.play({ ...spec, seed: 16 })
  const records = (frame.data as unknown as PackState).log.filter(x => x.t === 'formula').filter(x => x.input.actor === 'a0').slice(0, 2)
  const firstAmount = Math.min(compared, 512)
  expect(records.map(x => x.events[0]!.amount)).toEqual([firstAmount, blocked ? 512 : firstAmount])
  expect(records.map(x => x.events[0]!.tags ?? [])).toEqual([blocked ? [] : ['crit'], ['crit']])
  expect(charges.slice(0, 2)).toEqual(blocked ? [0, 0] : [1, 1])
  // 首击用三字，封顶不再取样。第二击仍从第四字开始，已耗尽的防守不再取防守字。
  expect(records.map(x => x.random)).toEqual([3, blocked ? 5 : 6].map(n => ({ before: step(16, n), after: step(16, n) })))
})

it('before 提高攻击后按上限结算，替换公式可独立给出伤害', async () => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = criticalSpec(1, 1)
  const data = spec.data as unknown as PackState
  Object.assign(data.ruleset.damage, { max: 900, variance: [1, 1] })
  await loadMod('demo.ceiling-before', ['before'], "slot.hook('before', i => { if (i.actor === 'a0') i.frame.data.units.find(u => u.id === i.actor).atk *= 2; return i })")
  const first = async () => {
    const frame = await t.play(spec)
    return (frame.data as unknown as PackState).log.find(x => x.t === 'formula')
  }
  expect(await first()).toMatchObject({ events: [{ amount: 900 }], random: { before: step(spec.seed, 3), after: step(spec.seed, 3) } })
  await loadMod('demo.ceiling-replace', ['replace'], "slot.hook('replace', i => ({ events: [{ type: 'damage', target: i.targets[0], amount: 901 }] }))")
  expect(await first()).toMatchObject({ events: [{ amount: 901 }], source: { kind: 'replace' } })
})

it.each([
  { sides: ['enemy', 'enemy'] }, { sides: ['ally', 'enemy'] }, { sides: ['ally', 'ally'] },
  { sides: ['enemy', 'enemy', 'enemy'] }, { sides: ['ally', 'enemy', 'enemy'] },
  { sides: ['ally', 'ally', 'enemy'] }, { sides: ['ally', 'ally', 'ally'] },
  { sides: ['ally', 'enemy', 'ally', 'enemy'] },
] as const)(
  '旁观者阵营为 $sides 时，换站位和防守余量后三击仍从相同位置取数', async ({ sides }) => {
    const t = await fixture()
    t.slot.select('binary32-basic')
    await loadMod('demo.roster-watch', ['after'],
      "slot.hook('after',(o,i)=>{globalThis.__weftaleCriticalObserve(i,o);return o})")
    for (const variant of ['初始', '移位且耗尽', '旁观者已倒下']) {
      const spent = variant === '移位且耗尽'
      const cells = spent ? [8, 0, 5, 3] : [0, 8, 2, 6]
      const members = sides.map((side, i) => ({ side, cell: cells[i]!, guard: 1 }))
      const spec = criticalSpec(1, 1, { members })
      const state = spec.data as unknown as PackState
      // 从一份合法的发牌后状态开始，三张卡的主人和第一字固定。
      state.hand = [0, 1, 2].map(card => ({ owner: 'a0', card }))
      Object.assign(state.ruleset.damage, { variance: [1, 1] })
      const others = state.units.filter(u => u.id !== 'a0' && u.id !== 'e0')
      if (spent) {
        state.units.reverse()
        for (const u of others) {
          const i = u.statuses.findIndex(s => s.key === 'crit-guard')
          u.statuses[i] = { ...u.statuses[i]!, times: 0 }
        }
      }
      const fallen = variant === '旁观者已倒下' ? others.find(u => u.cell === members.at(-1)!.cell)! : undefined
      if (fallen) fallen.hp = 0
      const observed: unknown[] = []
      globals.__weftaleCriticalObserve = (i: FormulaInput, o: FormulaOutput) => {
        const frame = i.frame.data as unknown as PackState
        if (i.actor !== 'a0' || frame.current!.expected) return
        for (const u of others) {
          const cleared = u === fallen && observed.length > 0
          expect(defender(frame, u.id)).toMatchObject({ hp: u.hp, remaining: spent || cleared ? 0 : 1 })
          if (cleared) expect(frame.units.find(unit => unit.id === u.id)!.statuses).toEqual([])
        }
        observed.push([o.events[0]!.amount, defender(frame, 'e0').remaining, i.frame.random.state])
      }
      const final = await t.play({ ...spec, seed: 16 })
      expect(observed).toEqual([[640, 0, step(16, 3)], [1280, 0, step(16, 5)], [1280, 0, step(16, 7)]])
      expect(defender(final.data as unknown as PackState, 'e0').hp).toBe(8800)
    }
  })

it.each([1, 0])('第二击改打第五名单位时只检查它剩下的 %i 次防守', async remaining => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = switchSpec(1, 1, { count: 5 })
  const state = spec.data as unknown as PackState
  state.hand = [0, 1, 2].map(card => ({ owner: 'a0', card }))
  const fifth = state.units.find(u => u.id === 'e3')!
  const guardIndex = fifth.statuses.findIndex(s => s.key === 'crit-guard')
  fifth.statuses[guardIndex] = { ...fifth.statuses[guardIndex]!, times: remaining }
  const frame = await t.play(spec, switchTurn(['e0', 'e3', 'e0']))
  const result = frame.data as unknown as PackState
  const hits = result.log.filter(v => v.t === 'formula').filter(v => v.input.actor === 'a0')
  expect(hits.map(v => [v.events[0]!.target, v.events[0]!.amount, v.random.after])).toEqual([
    ['e0', 640, step(spec.seed, 3)],
    ['e3', remaining ? 640 : 1280, step(spec.seed, remaining ? 6 : 5)],
    ['e0', 1280, step(spec.seed, remaining ? 8 : 7)],
  ])
  expect(defender(result, 'e3')).toMatchObject({ hp: remaining ? 11360 : 10720, remaining: 0 })
  for (const id of ['e1', 'e2']) expect(defender(result, id)).toMatchObject({ hp: 12000, remaining: 1 })
})

it.each([1, 0])('三对三依次打甲、乙、甲时，乙的 %i 次防守决定第三击取数位置', async remaining => {
  const t = await fixture()
  t.slot.select('binary32-basic')
  const spec = switchSpec(1, 1, { count: 6 })
  const state = spec.data as unknown as PackState
  const second = state.units.find(u => u.id === 'e1')!
  const i = second.statuses.findIndex(s => s.key === 'crit-guard')
  second.statuses[i] = { ...second.statuses[i]!, times: remaining }
  const observed: unknown[] = []
  globals.__weftaleCriticalObserve = (input: FormulaInput, output: FormulaOutput) => {
    const frame = input.frame.data as unknown as PackState
    if (input.actor !== 'a0' || frame.current!.expected) return
    for (const id of ['a1', 'a2', 'e2']) expect(defender(frame, id)).toMatchObject({ hp: 12000, remaining: 1 })
    expect(defender(frame, 'a0')).toMatchObject({ hp: 12000, remaining: 0 })
    const event = output.events[0]!
    observed.push([event.target, event.amount, defender(frame, 'e0').remaining, defender(frame, 'e1').remaining, input.frame.random.state])
  }
  await loadMod('demo.three-on-three', ['after'], "slot.hook('after',(o,i)=>{globalThis.__weftaleCriticalObserve(i,o);return o})")
  const final = await t.play(spec, switchTurn(alternating))
  expect(observed).toEqual([
    ['e0', 640, 0, remaining, step(spec.seed, 3)],
    ['e1', remaining ? 640 : 1280, 0, 0, step(spec.seed, remaining ? 6 : 5)],
    ['e0', 1280, 0, 0, step(spec.seed, remaining ? 8 : 7)],
  ])
  const result = final.data as unknown as PackState
  expect(defender(result, 'e0').hp).toBe(10080)
  expect(defender(result, 'e1').hp).toBe(remaining ? 11360 : 10720)
})
