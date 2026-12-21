import { afterEach, describe, expect, it } from 'vitest'
import { growthSaveHarness, loadAwakening, loadSkillUpgrade, skillDependency, type GrowthSaveHarness } from '../helpers/growth-save-pack'

let f: GrowthSaveHarness | undefined
const slots: string[] = []
const slot = () => { const name = `skill-dependency-${crypto.randomUUID()}`; slots.push(name); return name }
const active = { schema: 2 as const, awakenings: [], skillUps: [skillDependency] }
afterEach(async () => {
  if (f) { for (const name of slots.splice(0)) await f.slots.remove(name); await f.h.dispose(); f = undefined }
})
async function restart(skills = false) { await f!.h.dispose(); f = await growthSaveHarness(false, skills) }
async function saveEnhanced(name: string) { f!.items.grant('demo:stone'); f!.skills.enhance('demo:hero', 'demo:focus'); await f!.slots.save(name) }

it('无需首次读取即可捕获撤层；同一目标的无关技能和其他目标仍可读取', async () => {
  f = await growthSaveHarness(false, true)
  f.flags.apply({ flag: skillDependency.flag, op: 'set', value: 2 })
  await f.h.control.unload('demo.skill-data')
  const before = f.flags.snapshot()
  expect(() => f!.skills.read('demo:hero', 'demo:focus')).toThrow('技能强化条目缺失')
  expect(() => f!.skills.enhance('demo:hero', 'demo:focus')).toThrow('技能强化条目缺失')
  expect(() => f!.skills.list('demo:hero')).toThrow('技能强化条目缺失')
  expect(f.skills.read('demo:hero', 'demo:steady').level).toBe(1)
  expect(f.skills.read('demo:other', 'demo:focus').level).toBe(1)
  expect(f.stats.read('demo:hero').tier).toBe(0)
  expect(f.flags.snapshot()).toEqual(before)
})

it('技能也遵守目标的觉醒依赖诊断，失败不扣素材', async () => {
  f = await growthSaveHarness(true, true)
  f.flags.apply({ flag: 'awaken:awakened', op: 'set', value: true })
  f.items.grant('demo:stone')
  await f.h.control.unload('demo.awakening')
  const before = f.flags.snapshot()
  for (const action of [() => f!.skills.read('demo:hero', 'demo:focus'), () => f!.skills.list('demo:hero'), () => f!.skills.enhance('demo:hero', 'demo:focus')]) {
    expect(action).toThrow('已觉醒条目缺失')
  }
  expect(f.skills.read('demo:other', 'demo:focus').level).toBe(1)
  expect(f.flags.snapshot()).toEqual(before)
  await loadAwakening(f.h)
  expect(f.skills.enhance('demo:hero', 'demo:focus').level).toBe(2)
})

describe.skipIf(typeof indexedDB === 'undefined')('技能依赖真实存档', () => {
  it('缺包读档、另存及全新内核仍拒绝；错绑拒绝，相容定义恢复原等级且不扣款', async () => {
    f = await growthSaveHarness(false, true)
    const first = slot(), second = slot()
    await saveEnhanced(first)
    expect((await f.backend.read(first))!.growth).toEqual(active)
    const flags = f.flags.snapshot()
    await restart()
    await f!.slots.load(first)
    expect(() => f!.skills.read('demo:hero', 'demo:focus')).toThrow('技能强化条目缺失')
    await f!.slots.save(second)
    expect((await f!.backend.read(second))!.growth).toEqual(active)
    await restart()
    await f!.slots.load(second)
    expect(() => f!.skills.list('demo:hero')).toThrow('技能强化条目缺失')
    await loadSkillUpgrade(f!.h, '1.0.0', 'skill:changed-level')
    expect(() => f!.skills.read('demo:hero', 'demo:focus')).toThrow('绑定不相容')
    await f!.h.control.unload('demo.skill-data')
    await loadSkillUpgrade(f!.h)
    let notices = 0
    f!.h.root.on('growth:on-enhance', () => { notices++ })
    f!.h.root.on('growth:on-awaken', () => { notices++ })
    expect(f!.skills.read('demo:hero', 'demo:focus').level).toBe(2)
    expect(f!.flags.snapshot()).toEqual(flags)
    expect(notices).toBe(0)
  })

  it('schema 1 原包未齐时仅保留技能待核清单；错版本定义不被学入，原包全部恢复后解除', async () => {
    f = await growthSaveHarness(false, true)
    const legacy = slot(), resaved = slot()
    await saveEnhanced(legacy)
    const record = (await f.backend.read(legacy))!
    record.growth = { schema: 1, awakenings: [] }
    await f.backend.write(legacy, record)
    await restart()
    await f!.slots.load(legacy)
    expect(f!.stats.read('demo:hero').tier).toBe(0)
    expect(() => f!.skills.read('demo:other', 'demo:focus')).toThrow('旧存档的技能依赖尚未确认')
    await loadSkillUpgrade(f!.h, '2.0.0', 'skill:temporary-level')
    await f!.slots.save(resaved)
    expect((await f!.backend.read(resaved))!.growth).toEqual({ schema: 2, awakenings: [], skillUps: [], unresolvedSkillUnits: record.units })
    // 原先匹配的基础包在核对期间也可能被撤下，必须继续保留整份原清单。
    await f!.h.control.unload('demo.growth-save')
    await f!.h.control.unload('demo.skill-data')
    await loadSkillUpgrade(f!.h)
    expect(() => f!.skills.read('demo:hero', 'demo:focus')).toThrow('尚未确认')
    await f!.slots.save(resaved)
    expect((await f!.backend.read(resaved))!.growth).toMatchObject({ unresolvedSkillUnits: record.units, skillUps: [] })
    await restart(true)
    await f!.slots.load(resaved)
    expect(f!.skills.read('demo:hero', 'demo:focus').level).toBe(2)
    await f!.slots.save(resaved)
    expect((await f!.backend.read(resaved))!.growth).toEqual(active)
  })

  it('无字段旧档与完整 schema 1 均可迁移；切换干净槽位后不残留之前的技能依赖', async () => {
    f = await growthSaveHarness(false, true)
    const clean = slot(), saved = slot()
    await f.slots.save(clean)
    await saveEnhanced(saved)
    for (const growth of [undefined, { schema: 1 as const, awakenings: [] }]) {
      const record = (await f.backend.read(saved))!
      if (growth) record.growth = growth
      else delete record.growth
      await f.backend.write(saved, record)
      await f.slots.load(saved)
      expect(f.skills.read('demo:hero', 'demo:focus').level).toBe(2)
      await f.slots.save(saved)
      expect((await f.backend.read(saved))!.growth).toEqual(active)
    }
    await restart()
    await f!.slots.load(saved)
    expect(() => f!.skills.list('demo:hero')).toThrow('缺失')
    await f!.slots.load(clean)
    expect(f!.skills.list('demo:hero').map(entry => entry.skill)).toEqual(['demo:steady'])
  })
})
