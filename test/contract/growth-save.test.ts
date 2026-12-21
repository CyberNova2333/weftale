import { afterEach, describe, expect, it } from 'vitest'
import { copyGrowthSnapshot } from '../../src/shared/growth-save'
import { awakeningDependency, growthSaveHarness, loadAwakening, type GrowthSaveHarness } from '../helpers/growth-save-pack'
import { baseManifest, makeUnit } from '../helpers/packs'
import { RULESET, UNITS } from '../helpers/battle-pack'
import type { DiscPolicy, BattleState } from '../../src/core/battle/index'

let f: GrowthSaveHarness | undefined
const slots: string[] = []
const slot = () => { const name = `growth-dependency-${crypto.randomUUID()}`; slots.push(name); return name }
afterEach(async () => {
  if (f) { for (const name of slots.splice(0)) await f.slots.remove(name); await f.h.dispose(); f = undefined }
})
const active = { schema: 2 as const, awakenings: [awakeningDependency], skillUps: [] }
async function restart(awakenings = false) { await f!.h.dispose(); f = await growthSaveHarness(awakenings) }
async function saveAwakened(name: string) { f!.items.grant('demo:stone'); f!.stats.awaken('demo:hero'); await f!.slots.save(name) }

it('觉醒依赖严格校验：坏身份、阶数、旗标、重复映射、稀疏数组与版本均拒绝', () => {
  expect(copyGrowthSnapshot(active)).toEqual(active)
  expect(copyGrowthSnapshot({ schema: 1, awakenings: [awakeningDependency] })).toEqual({ schema: 1, awakenings: [awakeningDependency] })
  expect(copyGrowthSnapshot(active).awakenings[0]).not.toBe(awakeningDependency)
  for (const data of [
    { ...active, schema: 3 }, { ...active, unexpected: true }, { ...active, awakenings: Array(1) },
    ...[{ id: 'bad' }, { profile: 'bad' }, { tier: 0 }, { tier: Number.MAX_SAFE_INTEGER + 1 }, { flag: 'core:flag' }]
      .map(patch => ({ ...active, awakenings: [{ ...awakeningDependency, ...patch }] })),
    ...[{}, { id: 'demo:second' }, { id: 'demo:second', tier: 2 }].map(patch => ({ ...active, awakenings: [awakeningDependency, { ...awakeningDependency, ...patch }] })),
    { ...active, unresolvedUnits: Array(1) }, { ...active, unresolvedUnits: [{ id: 'demo.pack', version: 'bad' }] },
  ]) expect(() => copyGrowthSnapshot(data)).toThrow()
})

it('无需先读取目标：装载时记录关系，直接写入旗标后撤层仍拒绝', async () => {
  f = await growthSaveHarness()
  f.flags.apply({ flag: awakeningDependency.flag, op: 'set', value: true })
  await f.h.control.unload('demo.awakening')
  expect(() => f!.stats.read('demo:hero')).toThrow('已觉醒条目缺失')
  expect(f.stats.read('demo:other').tier).toBe(0)
})

describe.skipIf(typeof indexedDB === 'undefined')('觉醒依赖真实存档', () => {
  it('全新内核缺包读档、另存再重建仍拒绝；无关目标可读，装回恢复且不重复通知', async () => {
    f = await growthSaveHarness()
    const first = slot(), second = slot()
    await saveAwakened(first)
    expect((await f.backend.read(first))!.growth).toEqual(active)
    const flags = f.flags.snapshot()
    await restart()
    await f!.slots.load(first)
    expect(() => f!.stats.read('demo:hero')).toThrow('已觉醒条目缺失')
    expect(() => f!.stats.enhance('demo:hero')).toThrow('已觉醒条目缺失')
    expect(() => f!.stats.awaken('demo:hero')).toThrow('已觉醒条目缺失')
    expect(f!.stats.read('demo:other').stats.power).toBe(10)
    await f!.slots.save(second)
    expect((await f!.backend.read(second))!.growth).toEqual(active)
    await restart()
    await f!.slots.load(second)
    expect(() => f!.stats.read('demo:hero')).toThrow('已觉醒条目缺失')
    let notices = 0
    f!.h.root.on('growth:on-awaken', () => { notices++ })
    await loadAwakening(f!.h)
    expect(f!.stats.read('demo:hero')).toMatchObject({ tier: 1, stats: { power: 30 } })
    expect(f!.flags.snapshot()).toEqual(flags)
    expect(notices).toBe(0)
  })

  it('旧档缺包保守阻断全部数值，另存保留清单；错误版本不解除，原版本装回恢复', async () => {
    f = await growthSaveHarness()
    const legacy = slot(), resaved = slot()
    await saveAwakened(legacy)
    const record = (await f.backend.read(legacy))!
    delete record.growth
    await f.backend.write(legacy, record)
    await restart()
    await f!.slots.load(legacy)
    expect(() => f!.stats.read('demo:other')).toThrow('旧存档的觉醒依赖尚未确认')
    await f!.slots.save(resaved)
    expect((await f!.backend.read(resaved))!.growth!.unresolvedUnits).toEqual(record.units)
    await restart()
    await f!.slots.load(resaved)
    await loadAwakening(f!.h, '2.0.0', awakeningDependency.flag, 2)
    expect(() => f!.stats.read('demo:hero')).toThrow('尚未确认')
    await f!.slots.save(resaved)
    expect((await f!.backend.read(resaved))!.growth!.awakenings).toEqual([])
    await restart()
    await f!.slots.load(resaved)
    await loadAwakening(f!.h)
    expect(f!.stats.read('demo:hero').tier).toBe(1)
    await f!.slots.save(resaved)
    expect((await f!.backend.read(resaved))!.growth).toEqual(active)
  })

  it('完整旧档建立关系；已有记录的绑定改变拒绝，读取其他槽位不会串入旧依赖', async () => {
    f = await growthSaveHarness()
    const first = slot(), clean = slot()
    await f.slots.save(clean)
    await saveAwakened(first)
    const record = (await f.backend.read(first))!
    delete record.growth
    await f.backend.write(first, record)
    await f.slots.load(first)
    await f.slots.save(first)
    expect((await f.backend.read(first))!.growth).toEqual(active)
    await restart()
    await f!.slots.load(first)
    await loadAwakening(f!.h, '1.0.0', 'awaken:changed')
    expect(() => f!.stats.read('demo:hero')).toThrow('绑定不相容')
    await f!.h.control.unload('demo.awakening')
    await f!.slots.load(clean)
    expect(f!.stats.read('demo:hero').tier).toBe(0)
  })

  it('损坏的依赖字段在恢复 VM 或旗标前拒绝', async () => {
    f = await growthSaveHarness()
    const name = slot()
    await saveAwakened(name)
    const record = (await f.backend.read(name))!
    // 模拟持久存储损坏，绕过正常写入入口的校验。
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('adv-save'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('slots', 'readwrite')
        tx.objectStore('slots').put({ ...record, growth: { schema: 999, awakenings: [] } }, name)
        tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error)
      })
    } finally { db.close() }
    f.vm.restore({ ...record, flags: { 'demo:sentinel': 7 }, rng: 99 })
    const before = f.vm.snapshot()
    await expect(f.slots.load(name)).rejects.toThrow('存档养成依赖')
    expect(f.vm.snapshot()).toEqual(before)
  })

  it('缺觉醒定义的数值不能进入关联 Battle 开局', async () => {
    f = await growthSaveHarness()
    const name = slot()
    await saveAwakened(name)
    await restart()
    await f!.slots.load(name)
    const e = (v: unknown) => JSON.stringify({ value: v })
    const files = await makeUnit({ ...baseManifest, id: 'demo.growth-battle', kind: 'datapack', ir: '^1' }, {
      'data/battle/rulesets/test/rules.json': e(RULESET),
      'data/battle/formations/test/plain.json': e({ cells: {} }),
      'data/battle/units/test/ember.json': e(UNITS['test:ember']),
      'data/battle/units/test/slime.json': e(UNITS['test:slime']),
      'data/battle/growth-links/demo/hero.json': e({ unit: 'test:ember', target: 'demo:hero', stats: { atk: 'power' } }),
    })
    expect(await f!.h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
    const policy = (f!.h.root.get('battle:disc-policy@1') as { current(): { impl: DiscPolicy } }).current().impl
    expect(() => policy.setup!({ ruleset: 'test:rules', formation: 'test:plain', allies: [{ unit: 'test:ember', cell: 4 }], enemies: [{ unit: 'test:slime', cell: 4 }] }, 7)).toThrow('已觉醒条目缺失')
    expect((f!.h.root.get('battle:state') as BattleState).snapshot()).toEqual({ status: 'idle' })
  })
})
