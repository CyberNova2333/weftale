import { afterEach, describe, expect, it } from 'vitest'
import { growthSaveHarness, loadSkillUpgrade, type GrowthSaveHarness } from '../helpers/growth-save-pack'
import { grownSkill, grownUnit, skillEncounter } from '../helpers/battle-skill-growth'
import { loadBattleSkills } from '../helpers/battle-skill-pack'
import { baseManifest, makeUnit } from '../helpers/packs'
import { startKernel } from '../helpers/kernel-harness'
import type { BattleHost, BattleState } from '../../src/core/battle/index'
import type { GrowthEquipments } from '../../src/core/growth/index'
import type { PackState } from '../../src/core/battle/pack/state'
import type { Registry } from '../../src/shared/registry'

let f: GrowthSaveHarness | undefined
const slots: string[] = []
const slot = () => { const name = `battle-skill-${crypto.randomUUID()}`; slots.push(name); return name }
const value = (v: unknown) => JSON.stringify({ value: v })
afterEach(async () => {
  if (f) { for (const name of slots.splice(0)) await f.slots.remove(name); await f.h.dispose(); f = undefined }
})
function battle() {
  const host = f!.h.root.get('battle:host') as BattleHost, state = f!.h.root.get('battle:state') as BattleState
  return { host, state, actor() {
    const current = state.snapshot()
    if (current.status === 'idle') throw new Error('战斗未开始')
    return (current.frame.data as unknown as PackState).units.find(unit => unit.id === 'a0')!
  } }
}

it('真实根插件读技能等级；本场强化不追溯，下场采用新冷却与实际效果，撤层不改当前场', async () => {
  f = await growthSaveHarness(false, true)
  const spec = await loadBattleSkills(f.h)
  const b = battle(), original = f.flags.snapshot()
  expect((f.h.root.get('battle:growth-links') as Registry<unknown>).ids()).toEqual([])
  await b.host.start(spec())
  expect(f.flags.snapshot()).toEqual(original)
  expect(b.actor().skills[0]).toMatchObject({ id: 'burst', cooldown: 4, remaining: 0 })
  f.items.grant('demo:stone'); f.skills.enhance('demo:hero', 'demo:focus')
  await b.host.dispatch({ kind: 'immediate', action: { unit: 'a0', skill: 'burst' } })
  expect(b.actor().statuses).toContainEqual(expect.objectContaining({ key: 'atk', value: 0.2 }))
  expect(b.actor().skills[0]!.remaining).toBe(4)
  await b.host.stop(); await b.host.start(spec())
  await b.host.dispatch({ kind: 'immediate', action: { unit: 'a0', skill: 'burst' } })
  expect(b.actor().statuses).toContainEqual(expect.objectContaining({ key: 'atk', value: 0.4 }))
  expect(b.actor().skills[0]).toMatchObject({ cooldown: 2, remaining: 2 })
  const before = b.state.snapshot(), flags = f.flags.snapshot()
  await f.h.control.unload('demo.skill-data')
  expect(b.state.snapshot()).toEqual(before)
  expect(() => spec()).toThrow('技能强化条目缺失')
  expect(b.state.snapshot()).toEqual(before)
  expect(f.flags.snapshot()).toEqual(flags)
})

it('实际使用技能绑定才依赖 Growth，静态旧单位在缺服务时仍可开局', async () => {
  const h = await startKernel({ battle: true })
  try {
    const spec = await loadBattleSkills(h)
    const state = h.root.get('battle:state') as BattleState
    expect(() => spec()).toThrow('技能养成服务不可用')
    expect(state.snapshot()).toEqual({ status: 'idle' })
    const staticSpec = spec({ ...skillEncounter, allies: [{ unit: 'test:slime', cell: 4 }] })
    await (h.root.get('battle:host') as BattleHost).start(staticSpec)
    expect(state.snapshot().status).toBe('active')
  } finally { await h.dispose() }
})

it('坏等级表和重复强化定义整包装载拒绝；缺目标与上限不匹配不开局', async () => {
  f = await growthSaveHarness(false, true)
  const spec = await loadBattleSkills(f.h)
  const b = battle()
  const files = await makeUnit({ ...baseManifest, id: 'demo.bad-skill', kind: 'datapack', ir: '^1' }, {
    'data/battle/units/test/bad.json': value({ ...grownUnit, skills: [{ ...grownSkill, growth: { ...grownSkill.growth, levels: { 1: { cooldown: 2, effects: [] }, 3: { cooldown: 1, effects: [] } } } }] }),
  })
  expect(await f.h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'rejected', code: 'LOADER_MANIFEST_INVALID' }])
  expect((f.h.root.get('battle:units') as Registry<unknown>).get('test:bad')).toBeUndefined()
  const duplicate = await makeUnit({ ...baseManifest, id: 'demo.duplicate-skill', kind: 'datapack', ir: '^1' }, {
    'data/growth/skill-ups/demo/second.json': value({ target: 'demo:hero', skill: 'demo:focus', level: 'demo:second-level', cap: 2, costs: { 1: [{ item: 'demo:stone', count: 1 }] } }),
  })
  expect(await f.h.control.load({ form: 'builtin', source: { files: duplicate } })).toMatchObject([{ status: 'rejected', code: 'LOADER_MANIFEST_INVALID' }])
  expect(() => spec()).not.toThrow()
  await f.h.control.unload('demo.skill-battle')
  const absent = await loadBattleSkills(f.h, { ...grownUnit, skills: [{ ...grownSkill, growth: { ...grownSkill.growth!, target: 'demo:absent' } }] })
  expect(() => absent()).toThrow('养成目标不存在')
  await f.h.control.unload('demo.skill-battle')
  const incomplete = await loadBattleSkills(f.h, { ...grownUnit, skills: [{ ...grownSkill, growth: { ...grownSkill.growth!, levels: { 1: grownSkill.growth!.levels['1']! } } }] })
  expect(() => incomplete()).toThrow('完整覆盖')
  expect(b.state.snapshot()).toEqual({ status: 'idle' })
  expect(f.flags.snapshot()).toEqual({})
})

it('技能独立于基础属性映射；可与觉醒换表和装备加算共同进入同一开局', async () => {
  f = await growthSaveHarness(true, true)
  // 覆写的 profile 与新增装备按「最后修改者拥有条目」归属本包，旗标须落在自声明命名空间。
  const spec = await loadBattleSkills(f.h, grownUnit, {
    'data/growth/profiles/demo/hero.json': value({ table: 'demo:base', level: 'armory:level', equipments: { 'demo:band': 'armory:equipped' } }),
    'data/growth/equipments/demo/band.json': value({ name: '护环', stats: { power: 5 }, count: 'armory:bands' }),
    'data/battle/growth-links/demo/hero.json': value({ unit: 'test:ember', target: 'demo:hero', stats: { atk: 'power' } }),
  }, ['armory'])
  const equipment = f.h.root.get('growth:equipments') as GrowthEquipments
  equipment.grant('demo:band'); equipment.equip('demo:hero', 'demo:band')
  f.items.grant('demo:stone', 2)
  f.stats.awaken('demo:hero'); f.skills.enhance('demo:hero', 'demo:focus')
  const flags = f.flags.snapshot(), b = battle()
  await b.host.start(spec())
  expect(b.actor()).toMatchObject({ atk: 35, skills: [{ cooldown: 2 }] })
  expect(f.flags.snapshot()).toEqual(flags)
})

describe.skipIf(typeof indexedDB === 'undefined')('技能等级与实际 Save 后开局', () => {
  it('新档缺定义拒绝开局、另存仍保留；补齐后使用原等级，当前状态不部分创建', async () => {
    f = await growthSaveHarness(false, true)
    await loadBattleSkills(f.h)
    const saved = slot(), resaved = slot()
    f.items.grant('demo:stone'); f.skills.enhance('demo:hero', 'demo:focus')
    await f.slots.save(saved)
    await f.h.dispose(); f = await growthSaveHarness(false)
    const spec = await loadBattleSkills(f.h), b = battle()
    await f.slots.load(saved)
    const before = f.flags.snapshot()
    expect(() => spec()).toThrow('技能强化条目缺失')
    expect(b.state.snapshot()).toEqual({ status: 'idle' })
    await f.slots.save(resaved)
    await f.slots.load(resaved)
    expect(() => spec()).toThrow('技能强化条目缺失')
    await loadSkillUpgrade(f.h)
    await b.host.start(spec())
    expect(b.actor().skills[0]!.cooldown).toBe(2)
    expect(f.flags.snapshot()).toEqual(before)
  })

  it('schema 1 原包未核完时，只有技能绑定的战斗也拒绝；补齐再开局', async () => {
    f = await growthSaveHarness(false, true)
    await loadBattleSkills(f.h)
    const saved = slot()
    f.items.grant('demo:stone'); f.skills.enhance('demo:hero', 'demo:focus')
    await f.slots.save(saved)
    const record = (await f.backend.read(saved))!
    record.growth = { schema: 1, awakenings: [] }
    await f.backend.write(saved, record)
    await f.h.dispose(); f = await growthSaveHarness(false)
    const spec = await loadBattleSkills(f.h), b = battle()
    await f.slots.load(saved)
    expect(() => spec()).toThrow('旧存档的技能依赖尚未确认')
    expect(f.stats.read('demo:hero').tier).toBe(0)
    expect(b.state.snapshot()).toEqual({ status: 'idle' })
    await loadSkillUpgrade(f.h)
    await b.host.start(spec())
    expect(b.actor().skills[0]!.cooldown).toBe(2)
  })
})
