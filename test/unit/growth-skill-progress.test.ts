import { expect, it } from 'vitest'
import { copyGrowthSnapshot } from '../../src/shared/growth-save'
import { createGrowthProgress } from '../../src/core/growth/progress'
import type { GrowthAwakening, GrowthSkillUp } from '../../src/core/growth/data'
import type { FlagValue } from '../../src/shared/ir'

const dependency = { id: 'demo:training', target: 'demo:hero', skill: 'demo:focus', flag: 'demo:skill-level' }
const snapshot = { schema: 2 as const, awakenings: [], skillUps: [dependency] }
const definition: GrowthSkillUp = { target: dependency.target, skill: dependency.skill, level: dependency.flag, cap: 2,
  costs: { 1: [{ item: 'demo:stone', count: 1 }] } }

function source<T>() {
  const entries = new Map<string, T>(), listeners = new Set<() => void>()
  return { entries, listeners, ids: () => [...entries.keys()], get: (id: string) => entries.get(id),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    publish() { for (const listener of listeners) listener() } }
}
function harness() {
  const skills = source<GrowthSkillUp>(), entries = source<GrowthAwakening>()
  const flags: Record<string, FlagValue> = {}
  const progress = createGrowthProgress({ skills, entries, flag: name => flags[name], units: () => [] })
  return { skills, entries, flags, progress }
}

it('技能依赖严格区分 schema 1／2，拒绝坏身份、稀疏数据、重复绑定及觉醒旗标冲突', () => {
  expect(copyGrowthSnapshot(snapshot)).toEqual(snapshot)
  expect(copyGrowthSnapshot({ schema: 1, awakenings: [] })).toEqual({ schema: 1, awakenings: [] })
  expect(copyGrowthSnapshot(snapshot)).not.toBe(snapshot)
  const invalid = [
    { ...snapshot, schema: 1 }, { schema: 2, awakenings: [] }, { ...snapshot, schema: 3 },
    { ...snapshot, skillUps: Array(1) }, { ...snapshot, unresolvedSkillUnits: Array(1) },
    { ...snapshot, unresolvedSkillUnits: [{ id: 'demo.pack', version: 'bad' }] },
    ...[{ id: 'bad' }, { target: 'bad' }, { skill: 'bad' }, { flag: 'core:x' }, { flag: 2 }, { extra: true }]
      .map(patch => ({ ...snapshot, skillUps: [{ ...dependency, ...patch }] })),
    ...[{}, { id: 'demo:second' }, { id: 'demo:second', skill: 'demo:other' }]
      .map(patch => ({ ...snapshot, skillUps: [dependency, { ...dependency, ...patch }] })),
    { ...snapshot, awakenings: [{ id: 'demo:first', profile: 'demo:hero', tier: 1, flag: dependency.flag }] },
    { ...snapshot, unresolvedSkillUnits: [{ id: 'demo.pack', version: '1.0.0' }, { id: 'demo.pack', version: '2.0.0' }] },
  ]
  for (const value of invalid) expect(() => copyGrowthSnapshot(value)).toThrow()
})

it('装载即收集，保存依据传入旗标；显式 1 级也保留，未写默认值不制造进度', () => {
  const { skills, progress, flags } = harness()
  skills.entries.set(dependency.id, definition); skills.publish()
  flags[dependency.flag] = 2
  expect(progress.save.snapshot({})).toMatchObject({ schema: 2, skillUps: [] })
  for (const level of [1, 2]) expect(progress.save.snapshot({ [dependency.flag]: level })).toEqual(snapshot)
  for (const value of [false, '2', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => progress.save.snapshot({ [dependency.flag]: value })).toThrow('技能等级旗标')
  }
  skills.entries.clear(); skills.publish()
  expect(() => progress.checkSkill(dependency.target, dependency.skill)).toThrow('技能强化条目缺失')
  expect(() => progress.checkSkill(dependency.target, 'demo:other')).not.toThrow()
  expect(() => progress.checkSkill('demo:other')).not.toThrow()
  expect(progress.save.snapshot(flags)).toEqual(snapshot)
  progress.dispose()
})

it('损坏元数据不部分替换诊断；读入新槽位取代旧绑定，两类订阅全部撤销', () => {
  const { skills, entries, progress, flags } = harness()
  flags[dependency.flag] = 2
  progress.save.restore({ growth: snapshot, flags, units: [] })
  expect(() => progress.save.restore({ growth: { ...snapshot, skillUps: [dependency, dependency] }, flags, units: [] })).toThrow('重复')
  expect(() => progress.checkSkill(dependency.target)).toThrow('技能强化条目缺失')
  progress.save.restore({ growth: { schema: 2, awakenings: [], skillUps: [] }, flags: {}, units: [] })
  expect(() => progress.checkSkill(dependency.target)).not.toThrow()
  expect([skills.listeners.size, entries.listeners.size]).toEqual([1, 1])
  progress.dispose()
  expect([skills.listeners.size, entries.listeners.size]).toEqual([0, 0])
})
