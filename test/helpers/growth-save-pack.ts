// 最小原创夹具：基础目标与觉醒定义分别属于两个数据包。
import { startKernel, type Harness } from './kernel-harness'
import { baseManifest, makeUnit } from './packs'
import type { GrowthStats, GrowthItems, GrowthSkills } from '../../src/core/growth/index'
import type { FlagsService } from '../../src/core/scriptplay/flags'
import type { VmService } from '../../src/core/scriptplay/index'
import type { SaveSlotsService } from '../../src/core/save/index'
import type { SaveBackend } from '../../src/core/save/data'
import type { ImplSlot } from '../../src/shared/slots'

export const awakeningDependency = { id: 'demo:first', profile: 'demo:hero', tier: 1, flag: 'awaken:awakened' }
export const skillDependency = { id: 'demo:training', target: 'demo:hero', skill: 'demo:focus', flag: 'skill:level' }
const value = (data: unknown) => JSON.stringify({ value: data })
export async function loadAwakening(h: Harness, version = '1.0.0', flag = 'awaken:awakened', tier = 1) {
  const files = await makeUnit({ ...baseManifest, id: 'demo.awakening', version, kind: 'datapack', ir: '^1', flagNamespaces: ['awaken'] }, {
    'data/growth/awakenings/demo/first.json': value({ profile: 'demo:hero', tier, flag, table: 'demo:next', level: 'awaken:next-level', cost: [{ item: 'demo:stone', count: 1 }] }),
  })
  const result = await h.control.load({ form: 'builtin', source: { files } })
  if (result[0]?.status !== 'loaded') throw new Error(`觉醒夹具装载失败：${JSON.stringify(result)}`)
}
export async function loadSkillUpgrade(h: Harness, version = '1.0.0', flag = skillDependency.flag) {
  const files = await makeUnit({ ...baseManifest, id: 'demo.skill-data', version, kind: 'datapack', ir: '^1', flagNamespaces: ['skill'] }, {
    'data/growth/skill-ups/demo/training.json': value({ target: 'demo:hero', skill: 'demo:focus', level: flag, cap: 2, costs: { 1: [{ item: 'demo:stone', count: 1 }] } }),
  })
  const result = await h.control.load({ form: 'builtin', source: { files } })
  if (result[0]?.status !== 'loaded') throw new Error(`技能夹具装载失败：${JSON.stringify(result)}`)
}
export async function growthSaveHarness(awakening = true, skills = false) {
  const h = await startKernel({ growth: true, save: true, battle: true })
  try {
    const files = await makeUnit({ ...baseManifest, id: 'demo.growth-save', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
      'data/growth/profiles/demo/hero.json': value({ table: 'demo:base', level: 'demo:level' }),
      'data/growth/profiles/demo/other.json': value({ table: 'demo:base', level: 'demo:other-level' }),
      'data/growth/tables/demo/base.json': value({ levels: { 1: { stats: { power: 10 } } } }),
      'data/growth/tables/demo/next.json': value({ levels: { 1: { stats: { power: 30 } } } }),
      'data/growth/items/demo/stone.json': value({ name: '石', count: 'demo:stones' }),
      'data/growth/skill-ups/demo/steady.json': value({ target: 'demo:hero', skill: 'demo:steady', level: 'demo:steady-level', cap: 2, costs: { 1: [{ item: 'demo:stone', count: 1 }] } }),
      'data/growth/skill-ups/demo/other.json': value({ target: 'demo:other', skill: 'demo:focus', level: 'demo:other-skill', cap: 2, costs: { 1: [{ item: 'demo:stone', count: 1 }] } }),
    })
    const result = await h.control.load({ form: 'builtin', source: { files } })
    if (result[0]?.status !== 'loaded') throw new Error(`基础夹具装载失败：${JSON.stringify(result)}`)
    if (awakening) await loadAwakening(h)
    if (skills) await loadSkillUpgrade(h)
    const vm = h.root.get('script:vm') as VmService
    vm.restore({ position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 7, visited: [] })
    return { h, vm, stats: h.root.get('growth:stats') as GrowthStats, items: h.root.get('growth:items') as GrowthItems,
      skills: h.root.get('growth:skill-ups') as GrowthSkills,
      flags: h.root.get('state:flags') as FlagsService, slots: h.root.get('save:slots') as SaveSlotsService,
      backend: (h.root.get('save:backend@1') as ImplSlot<SaveBackend>).current()!.impl }
  } catch (error) { await h.dispose(); throw error }
}
export type GrowthSaveHarness = Awaited<ReturnType<typeof growthSaveHarness>>
