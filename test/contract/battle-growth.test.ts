// Growth 与 Battle 的真实根插件交界（Q116）：关联装载、公式、序列、存档与撤层。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { RULESET, UNITS } from '../helpers/battle-pack'
import type { BattleHost, BattleState, DiscPolicy, GrowthLink } from '../../src/core/battle/index'
import type { GrowthItems, GrowthStats } from '../../src/core/growth/index'
import type { FlagsService } from '../../src/core/scriptplay/flags'
import type { Registry } from '../../src/shared/registry'
import type { EncounterData } from '../../src/core/battle/pack/data'
import type { SequenceContext } from '../../src/core/battle/sequence'
import type { PackState } from '../../src/core/battle/pack/state'
import type { SaveSlotsService } from '../../src/core/save/index'
import type { SaveRecord } from '../../src/core/save/data'
import type { VmService } from '../../src/core/scriptplay/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const entry = (value: unknown) => JSON.stringify({ value })
const encounter: EncounterData = { ruleset: 'test:rules', formation: 'test:wedge', allies: [{ unit: 'test:ember', cell: 4, leader: true }], enemies: [{ unit: 'test:slime', cell: 4 }] }
const link: GrowthLink = { unit: 'test:ember', target: 'demo:hero', stats: { hp: 'vitality', atk: 'power', def: 'guard' }, level: true }
const battleEntries = {
  'data/battle/rulesets/test/rules.json': entry(RULESET),
  'data/battle/formations/test/wedge.json': entry({ cells: { 4: { atk: 0.1, def: 0.1 } } }),
  'data/battle/units/test/ember.json': entry(UNITS['test:ember']),
  'data/battle/units/test/slime.json': entry(UNITS['test:slime']),
}
const growthEntries = {
  'data/growth/profiles/demo/hero.json': entry({ table: 'demo:hero', level: 'demo:hero.level' }),
  'data/growth/tables/demo/hero.json': entry({ levels: {
    1: { stats: { vitality: 22000, power: 7000, guard: 3500 } },
    2: { stats: { vitality: 24000, power: 7200, guard: 3700 }, cost: [{ item: 'demo:shard', count: 2 }] },
    3: { stats: { vitality: 26000, power: 7400, guard: 3900 }, cost: [{ item: 'demo:shard', count: 3 }] },
  } }),
  'data/growth/items/demo/shard.json': entry({ name: '碎片', count: 'demo:shard' }),
}

async function load(id: string, files: Record<string, string>, save = false, ownsFlags = false) {
  const packed = await makeUnit({ ...baseManifest, id, kind: 'datapack', ir: '^1', ...(save ? { persistence: 'closed' as const } : {}), ...(ownsFlags ? { flagNamespaces: ['demo'] } : {}) }, files)
  const outcomes = await h!.control.load({ form: 'builtin', source: { files: packed } })
  expect(outcomes, JSON.stringify(outcomes)).toMatchObject([{ status: 'loaded' }])
}

async function setup(options: { growth?: boolean; link?: boolean; save?: boolean } = {}) {
  h = await startKernel({ battle: true, ...(options.growth === false ? {} : { growth: true }), ...(options.save ? { save: true } : {}) })
  await load('demo.bridge-data', { ...battleEntries, ...(options.growth === false ? {} : growthEntries) }, options.save, true)
  if (options.link !== false) await load('demo.growth-link', { 'data/battle/growth-links/demo/hero.json': entry(link) })
  const policy = (h.root.get('battle:disc-policy@1') as { current(): { impl: DiscPolicy } }).current().impl
  return {
    host: h.root.get('battle:host') as BattleHost,
    state: h.root.get('battle:state') as BattleState,
    stats: h.root.get('growth:stats') as GrowthStats | undefined,
    items: h.root.get('growth:items') as GrowthItems | undefined,
    flags: h.root.get('state:flags') as FlagsService,
    setup: (context?: SequenceContext) => policy.setup!(encounter, 42, context),
  }
}

function unit(state: BattleState) {
  const snapshot = state.snapshot()
  if (snapshot.status === 'idle') throw new Error('战斗尚未开始')
  return (snapshot.frame.data as unknown as PackState).units.find((unit) => unit.id === 'a0')!
}

describe('Growth 数值进入 Battle 开局', () => {
  it('真实读取并映射属性；强化不改当前场，下一场与撤层使用对应数据', async () => {
    const { host, state, stats, items, flags, setup: spec } = await setup()
    const before = flags.snapshot()
    let notices = 0
    h!.root.on('growth:on-enhance', () => { notices++ })
    await host.start(spec())
    expect(unit(state)).toMatchObject({ hp: 22000, maxHp: 22000, atk: 7700, def: 3850, level: 1 })
    expect(flags.snapshot()).toEqual(before)
    expect(notices).toBe(0)
    items!.grant('demo:shard', 2)
    expect(stats!.enhance('demo:hero').level).toBe(2)
    expect(unit(state)).toMatchObject({ hp: 22000, atk: 7700, level: 1 })
    await host.stop()
    await host.start(spec())
    expect(unit(state)).toMatchObject({ hp: 24000, maxHp: 24000, atk: 7920, def: 4070, level: 2 })
    await h!.control.unload('demo.growth-link')
    expect((h!.root.get('battle:growth-links') as Registry<unknown>).ids()).toEqual([])
    await host.stop()
    await host.start(spec())
    expect(unit(state)).toMatchObject({ hp: 20000, atk: 6600, def: 3300, level: 1 })
    expect(flags.get('demo:hero.level')).toBe(2)
    expect(notices).toBe(1)
  })

  it('经现有公式实现改变开局数值，卸载公式后恢复读表', async () => {
    const { host, state, setup: spec } = await setup()
    const files = await makeUnit({ ...baseManifest, id: 'demo.growth-formula', kind: 'plugin', entry: 'code/index.js', budget: {}, registers: [{ slot: 'growth:formula@1', name: 'double' }] }, {
      'code/index.js': `export const inject = ['growth:formula@1']
export function apply(ctx) {
  ctx['growth:formula@1'].register('double', { calculate({ level, table }) {
    return Object.fromEntries(Object.entries(table.levels[String(level)].stats).map(([key, value]) => [key, value * 2]))
  } })
}`,
    }, await newKeyPair())
    expect(await h!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
    const formulas = h!.root.get('growth:formula@1') as { select(name?: string): void }
    formulas.select('double')
    await host.start(spec())
    expect(unit(state)).toMatchObject({ hp: 44000, atk: 15400, def: 7700, level: 1 })
    await host.stop()
    await h!.control.unload('demo.growth-formula')
    await host.start(spec())
    expect(unit(state)).toMatchObject({ hp: 22000, atk: 7700, def: 3850 })
  })

  it('实际使用关联时缺 Growth 服务明确拒绝，不创建战斗', async () => {
    const { state, setup: spec } = await setup({ growth: false })
    expect(() => spec()).toThrow('养成服务不可用')
    expect(state.snapshot()).toEqual({ status: 'idle' })
  })

  it('坏关联整包拒绝；无关联不需要 Growth，实际使用的重复关联不开局', async () => {
    const { state, setup: spec } = await setup({ link: false })
    await h!.root.get('battle:host').start(spec())
    expect(unit(state)).toMatchObject({ hp: 20000, atk: 6600, level: 1 })
    for (const value of [{}, { ...link, stats: {} }, { ...link, stats: { speed: 'speed' } }, { ...link, level: false }, { ...link, unknown: true }]) {
      const files = await makeUnit({ ...baseManifest, id: 'demo.invalid-link', kind: 'datapack', ir: '^1' }, { 'data/battle/growth-links/demo/bad.json': entry(value) })
      expect(await h!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'rejected', code: 'LOADER_MANIFEST_INVALID' }])
    }
    await load('demo.link-one', { 'data/battle/growth-links/demo/one.json': entry(link) })
    await load('demo.link-two', { 'data/battle/growth-links/demo/two.json': entry(link) })
    expect(() => spec()).toThrow('多个养成关联')
  })

  it('缺养成目标或映射属性时不回落原值', async () => {
    const { state, setup: spec } = await setup()
    await h!.control.unload('demo.growth-link')
    await load('demo.missing-target', { 'data/battle/growth-links/demo/missing.json': entry({ ...link, target: 'demo:absent' }) })
    expect(() => spec()).toThrow('养成目标不存在')
    expect(state.snapshot()).toEqual({ status: 'idle' })
    await h!.control.unload('demo.missing-target')
    await load('demo.missing-stat', { 'data/battle/growth-links/demo/missing.json': entry({ ...link, stats: { hp: 'missing' } }) })
    expect(() => spec()).toThrow('缺少数值属性 missing')
    expect(state.snapshot()).toEqual({ status: 'idle' })
  })

  it('序列按本步新上限交接并继承上一步当前值', async () => {
    const { state, flags, setup: spec } = await setup()
    const first = spec({ carry: 'unit', participation: 'none' }).data as unknown as PackState
    first.units.find((unit) => unit.id === 'a0')!.hp = 1234
    first.units.find((unit) => unit.id === 'a0')!.mp10 = 321
    flags.apply({ flag: 'demo:hero.level', op: 'set', value: 3 })
    const second = spec({ result: { outcome: 'win', continuation: { format: 1, units: [{ ref: 'test:ember', hp: 1234, mp10: 321, stacks: 0 }] } }, carry: 'unit', participation: 'none' }).data as unknown as PackState
    expect(second.units.find((unit) => unit.id === 'a0')).toMatchObject({ hp: 1234, maxHp: 26000, mp10: 321, atk: 8140, def: 4290, level: 3 })
    expect(state.snapshot()).toEqual({ status: 'idle' })
  })

  it.skipIf(typeof indexedDB === 'undefined')('Save 恢复等级后再次开局读取对应属性', async () => {
    const { host, state, flags, setup: spec } = await setup({ save: true })
    const slots = h!.root.get('save:slots') as SaveSlotsService
    const vm = h!.root.get('script:vm') as VmService
    const slot = `growth-link-${crypto.randomUUID()}`
    const start: SaveRecord = { format: 1, slot, savedAt: 1, position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 7, visited: [], units: [] }
    try {
      vm.restore(start)
      flags.apply({ flag: 'demo:hero.level', op: 'set', value: 2 })
      await slots.save(slot)
      flags.apply({ flag: 'demo:hero.level', op: 'set', value: 3 })
      await slots.load(slot)
      await host.start(spec())
      expect(unit(state)).toMatchObject({ hp: 24000, maxHp: 24000, atk: 7920, def: 4070, level: 2 })
      expect(flags.get('demo:hero.level')).toBe(2)
    } finally {
      await slots.remove(slot)
    }
  })
})
