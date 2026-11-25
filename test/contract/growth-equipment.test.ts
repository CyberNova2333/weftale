import { afterEach, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import type { GrowthEquipments, GrowthItems, GrowthStats } from '../../src/core/growth/index'
import type { FlagsService } from '../../src/core/scriptplay/flags'
import type { SaveSlotsService } from '../../src/core/save/index'
import type { VmService } from '../../src/core/scriptplay/index'
import { validateEquipment } from '../../src/core/growth/data'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
async function setup(save = false, power = 10) {
  h = await startKernel({ growth: true, save })
  const entries: Record<string, string> = {}
  const put = (path: string, value: unknown) => { entries[`data/growth/${path}.json`] = JSON.stringify({ value }) }
  for (const id of ['a', 'b']) put(`profiles/demo/${id}`, { table: 'demo:base', level: `demo:${id}-level`, equipments: { 'demo:blade': `demo:${id}-blade`, 'demo:huge': `demo:${id}-huge` } })
  put('tables/demo/base', { levels: { 1: { stats: { power } } } })
  put('equipments/demo/blade', { name: '剑', count: 'demo:blades', stats: { power: 5 } })
  put('equipments/demo/huge', { name: '巨剑', count: 'demo:huge-count', stats: { power: Number.MAX_VALUE } })
  const files = await makeUnit({ ...baseManifest, id: 'demo.equipment', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, entries)
  expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
  return { eq: h.root.get('growth:equipments') as GrowthEquipments, stats: h.root.get('growth:stats') as GrowthStats, flags: h.root.get('state:flags') as FlagsService }
}

it('装备校验拒绝非法字段与数值', () => {
  expect(validateEquipment({ name: '剑', count: 'demo:sword', stats: { power: 2 } })).toBeUndefined()
  for (const extra of [{ stats: { power: Infinity } }, { count: 'core:sword' }, { unknown: 1 }]) expect(validateEquipment({ name: '剑', count: 'demo:sword', stats: {}, ...extra })).toBeTypeOf('string')
})

it('跨目标占用、重复穿戴、卸下释放、外部写低库存不回溯与加算', async () => {
  const { eq, stats, flags } = await setup()
  expect(() => eq.equip('demo:a', 'demo:blade')).toThrow('持有份数不足')
  expect(eq.grant('demo:blade')).toBe(1)
  eq.equip('demo:a', 'demo:blade')
  expect(stats.read('demo:a').stats).toEqual({ power: 15 })
  expect(eq.balance('demo:blade')).toBe(1)
  expect(() => eq.equip('demo:a', 'demo:blade')).toThrow('重复穿戴')
  expect(() => eq.equip('demo:b', 'demo:blade')).toThrow('持有份数不足')
  flags.apply({ flag: 'demo:blades', op: 'set', value: 0 })
  expect(stats.read('demo:a').stats.power).toBe(15)
  eq.unequip('demo:a', 'demo:blade')
  expect(() => eq.equip('demo:b', 'demo:blade')).toThrow('持有份数不足')
  eq.grant('demo:blade')
  eq.equip('demo:b', 'demo:blade')
  expect(stats.read('demo:a').stats.power).toBe(10)
  const copy = eq.equipped('demo:b'); copy.length = 0
  expect(eq.equipped('demo:b')).toEqual(['demo:blade'])
  expect(() => eq.grant('demo:blade', 0)).toThrow('正安全整数')
  expect(() => eq.unequip('demo:a', 'demo:blade')).toThrow('尚未穿戴')
})

it('属性加算溢出在穿戴前拒绝，卸载撤层不删除旗标', async () => {
  const { eq, flags } = await setup(false, Number.MAX_VALUE)
  eq.grant('demo:huge')
  const before = flags.snapshot()
  expect(() => eq.equip('demo:a', 'demo:huge')).toThrow('有限数值')
  expect(flags.snapshot()).toEqual(before)
  await h!.control.unload('demo.equipment')
  expect(eq.list()).toEqual([])
  expect(flags.snapshot()).toEqual(before)
})

it.skipIf(typeof indexedDB === 'undefined')('装备库存与穿戴经真实 Save 往返', async () => {
  const { eq, stats } = await setup(true)
  const vm = h!.root.get('script:vm') as VmService
  const slots = h!.root.get('save:slots') as SaveSlotsService
  const slot = `equip-${crypto.randomUUID()}`
  vm.restore({ position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 1, visited: [] })
  try {
    eq.grant('demo:blade'); eq.equip('demo:a', 'demo:blade')
    await slots.save(slot)
    eq.unequip('demo:a', 'demo:blade')
    await slots.load(slot)
    expect(eq.equipped('demo:a')).toEqual(['demo:blade'])
    expect(stats.read('demo:a').stats.power).toBe(15)
  } finally { await slots.remove(slot) }
})

it('两件装备或两个道具共用同一 count 旗标时拒绝写入，不越界串改', async () => {
  h = await startKernel({ growth: true })
  const files = await makeUnit({ ...baseManifest, id: 'demo.shared-flags', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
    'data/growth/equipments/demo/eq1.json': JSON.stringify({ value: { name: '剑一', count: 'demo:shared-eq', stats: { power: 1 } } }),
    'data/growth/equipments/demo/eq2.json': JSON.stringify({ value: { name: '剑二', count: 'demo:shared-eq', stats: { power: 2 } } }),
    'data/growth/items/demo/it1.json': JSON.stringify({ value: { name: '甲材', count: 'demo:shared-item' } }),
    'data/growth/items/demo/it2.json': JSON.stringify({ value: { name: '乙材', count: 'demo:shared-item' } }),
  })
  expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
  const eq = h.root.get('growth:equipments') as GrowthEquipments
  const items = h.root.get('growth:items') as GrowthItems
  expect(() => eq.grant('demo:eq1')).toThrow('旗标不得复用：demo:shared-eq')
  expect(() => items.grant('demo:it1')).toThrow('旗标不得复用：demo:shared-item')
  expect(eq.balance('demo:eq1')).toBe(0)
  expect(items.balance('demo:it1')).toBe(0)
})
