// 觉醒跨阶、失败不写与存档：使用真实装载器和旗标服务。
import { afterEach, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import type { GrowthStats, GrowthItems } from '../../src/core/growth/index'
import type { FlagsService } from '../../src/core/scriptplay/flags'
import type { VmService } from '../../src/core/scriptplay/index'
import type { SaveSlotsService } from '../../src/core/save/index'
import { validateAwakening } from '../../src/core/growth/data'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
// 觉醒包独立声明 awaken 命名空间：旗标归属校验要求写入方单元声明目标命名空间。
const awakening = { profile: 'demo:hero', tier: 1, table: 'demo:next', level: 'awaken:next-level', flag: 'awaken:awakened', cost: [{ item: 'demo:stone', count: 2 }] }
async function setup(save = false) {
  h = await startKernel({ growth: true, save })
  const e = (value: unknown) => JSON.stringify({ value })
  const files = await makeUnit({ ...baseManifest, id: 'demo.growth', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
    'data/growth/profiles/demo/hero.json': e({ table: 'demo:base', level: 'demo:level' }),
    'data/growth/tables/demo/base.json': e({ levels: { 1: { stats: { power: 10 } }, 2: { stats: { power: 20 }, cost: [{ item: 'demo:stone', count: 1 }] } } }),
    'data/growth/tables/demo/next.json': e({ levels: { 1: { stats: { power: 30 } } } }),
    'data/growth/items/demo/stone.json': e({ name: '石', count: 'demo:stones' }),
  })
  expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
  const extension = await makeUnit({ ...baseManifest, id: 'demo.awakening', kind: 'datapack', ir: '^1', flagNamespaces: ['awaken'] }, {
    'data/growth/awakenings/demo/first.json': e(awakening),
  })
  expect(await h.control.load({ form: 'builtin', source: { files: extension } })).toMatchObject([{ status: 'loaded' }])
  return { stats: h.root.get('growth:stats') as GrowthStats, items: h.root.get('growth:items') as GrowthItems, flags: h.root.get('state:flags') as FlagsService }
}

it('觉醒条目拒绝非法引用、阶、消耗与旗标', () => {
  expect(validateAwakening(awakening)).toBeUndefined()
  for (const patch of [{ tier: 0 }, { tier: 1.5 }, { profile: 'bad' }, { table: 'bad' }, { flag: 'core:x' }, { cost: [] }, { level: awakening.flag }]) {
    expect(validateAwakening({ ...awakening, ...patch })).toBeTypeOf('string')
  }
})

it('满级才能觉醒；扣款一次、独立等级未预写、旧阶封存，撤层明确报错', async () => {
  const { stats, items, flags } = await setup()
  const notices: unknown[] = []
  h!.root.on('growth:on-awaken', value => { notices.push(value) })
  items.grant('demo:stone', 3)
  const before = flags.snapshot()
  expect(() => stats.awaken('demo:hero')).toThrow('未满级')
  expect(flags.snapshot()).toEqual(before)
  stats.enhance('demo:hero')
  expect(stats.awaken('demo:hero')).toMatchObject({ tier: 1, level: 1, cap: 1, stats: { power: 30 } })
  expect(flags.snapshot()).toEqual({ 'demo:stones': 0, 'demo:level': 2, 'awaken:awakened': true })
  expect(notices).toHaveLength(1)
  expect(() => stats.awaken('demo:hero')).toThrow('觉醒上限')
  expect(notices).toHaveLength(1)
  await h!.control.unload('demo.awakening')
  expect(() => stats.read('demo:hero')).toThrow('已觉醒条目缺失')
  expect(flags.get('awaken:awakened')).toBe(true)
})

it('余额不足和新阶等级异常在写入前拒绝', async () => {
  const { stats, items, flags } = await setup()
  flags.apply({ flag: 'demo:level', op: 'set', value: 2 })
  expect(() => stats.awaken('demo:hero')).toThrow('素材不足')
  items.grant('demo:stone', 2)
  flags.apply({ flag: 'awaken:next-level', op: 'set', value: 99 })
  const before = flags.snapshot()
  expect(() => stats.awaken('demo:hero')).toThrow('没有数据')
  expect(flags.snapshot()).toEqual(before)
})

it('重复阶在装载时拒绝，原有条目仍可使用', async () => {
  const { stats } = await setup()
  const files = await makeUnit({ ...baseManifest, id: 'demo.duplicate', kind: 'datapack', ir: '^1' }, {
    'data/growth/awakenings/demo/duplicate.json': JSON.stringify({ value: awakening }),
  })
  expect(await h!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'rejected' }])
  expect(stats.read('demo:hero').tier).toBe(0)
})

it.skipIf(typeof indexedDB === 'undefined')('真实 Save 恢复觉醒旗标与各阶等级', async () => {
  const { stats, items, flags } = await setup(true)
  const slots = h!.root.get('save:slots') as SaveSlotsService
  const vm = h!.root.get('script:vm') as VmService
  const slot = `awaken-${crypto.randomUUID()}`
  vm.restore({ position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 7, visited: [] })
  try {
    items.grant('demo:stone', 3)
    stats.enhance('demo:hero'); stats.awaken('demo:hero')
    const saved = flags.snapshot()
    await slots.save(slot)
    flags.apply({ flag: 'awaken:awakened', op: 'set', value: false })
    await slots.load(slot)
    expect(flags.snapshot()).toEqual(saved)
    expect(stats.read('demo:hero').tier).toBe(1)
  } finally { await slots.remove(slot) }
})
