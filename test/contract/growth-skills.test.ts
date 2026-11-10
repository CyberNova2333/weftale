import { afterEach, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import type { GrowthSkills, GrowthItems } from '../../src/core/growth/index'
import type { FlagsService } from '../../src/core/scriptplay/flags'
import type { SaveSlotsService } from '../../src/core/save/index'
import type { VmService } from '../../src/core/scriptplay/index'
import { validateSkillUp } from '../../src/core/growth/data'

const skill = { target: 'demo:hero', skill: 'demo:strike', level: 'demo:skill-level', cap: 3, costs: { 1: [{ item: 'demo:stone', count: 2 }], 2: [{ item: 'demo:stone', count: 3 }] } }
let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
async function setup(save = false, level = skill.level) {
  h = await startKernel({ growth: true, save })
  const e = (value: unknown) => JSON.stringify({ value })
  const files = await makeUnit({ ...baseManifest, id: 'demo.skills', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
    'data/growth/profiles/demo/hero.json': e({ table: 'demo:base', level: 'demo:level' }),
    'data/growth/tables/demo/base.json': e({ levels: { 1: { stats: {} } } }),
    'data/growth/items/demo/stone.json': e({ name: '石', count: 'demo:stones' }),
    'data/growth/skill-ups/demo/strike.json': e({ ...skill, level }),
  })
  expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
  return { skills: h.root.get('growth:skill-ups') as GrowthSkills, items: h.root.get('growth:items') as GrowthItems, flags: h.root.get('state:flags') as FlagsService }
}
it('技能只检查稳定 ID 形状，拒绝坏 cap、缺级消耗及未知字段', () => {
  expect(validateSkillUp(skill)).toBeUndefined()
  for (const patch of [{ cap: 1 }, { cap: 2.5 }, { cap: Number.MAX_SAFE_INTEGER }, { costs: { 1: [] } }, { costs: { 1: skill.costs[1], 3: skill.costs[2] } }, { skill: 'bad id' }, { other: 1 }]) expect(validateSkillUp({ ...skill, ...patch })).toBeTypeOf('string')
})
it('余额不足不写；每级使用各自消耗、到顶拒绝、返回副本、卸载撤层', async () => {
  const { skills, items, flags } = await setup()
  expect(skills.read('demo:hero', 'demo:strike')).toMatchObject({ level: 1, cap: 3 })
  expect(() => skills.enhance('demo:hero', 'demo:strike')).toThrow('素材不足')
  expect(flags.snapshot()).toEqual({})
  items.grant('demo:stone', 5)
  expect(skills.enhance('demo:hero', 'demo:strike')).toMatchObject({ level: 2, next: { level: 3 } })
  expect(items.balance('demo:stone')).toBe(3)
  expect(skills.enhance('demo:hero', 'demo:strike')).toEqual({ target: 'demo:hero', skill: 'demo:strike', level: 3, cap: 3 })
  const before = flags.snapshot()
  expect(() => skills.enhance('demo:hero', 'demo:strike')).toThrow('上限')
  expect(flags.snapshot()).toEqual(before)
  const list = skills.list('demo:hero'); list.length = 0
  expect(skills.list('demo:hero')).toHaveLength(1)
  expect(() => skills.read('demo:hero', 'demo:absent')).toThrow('缺失或重复')
  await h!.control.unload('demo.skills')
  expect(flags.snapshot()).toEqual(before)
})
it('等级旗标与其他进度字段冲突时不扣素材', async () => {
  const { skills, flags } = await setup(false, 'demo:level')
  flags.apply({ flag: 'demo:stones', op: 'set', value: 5 })
  const before = flags.snapshot()
  expect(() => skills.enhance('demo:hero', 'demo:strike')).toThrow('不得复用')
  expect(flags.snapshot()).toEqual(before)
})
it.skipIf(typeof indexedDB === 'undefined')('技能等级与素材经真实 Save 往返', async () => {
  const { skills, items, flags } = await setup(true)
  const slots = h!.root.get('save:slots') as SaveSlotsService
  const vm = h!.root.get('script:vm') as VmService
  const slot = `skill-${crypto.randomUUID()}`
  vm.restore({ position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 1, visited: [] })
  try {
    items.grant('demo:stone', 5); skills.enhance('demo:hero', 'demo:strike')
    const saved = flags.snapshot()
    await slots.save(slot)
    skills.enhance('demo:hero', 'demo:strike')
    await slots.load(slot)
    expect(flags.snapshot()).toEqual(saved)
    expect(skills.read('demo:hero', 'demo:strike').level).toBe(2)
  } finally { await slots.remove(slot) }
})
