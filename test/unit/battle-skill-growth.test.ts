import { expect, it } from 'vitest'
import { validateUnit, type UnitData } from '../../src/core/battle/pack/data'
import { resolveGrowthUnits, type GrowthSkillReader } from '../../src/core/battle/pack/growth'
import { setupBattle, createPipeline, type PackDeps } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import { unitOf, type PackState } from '../../src/core/battle/pack/state'
import { continuationOf } from '../../src/core/battle/pack/sequence'
import { readSpec, dispatch } from '../../src/core/battle/runtime'
import { AUTO } from '../../src/core/battle/pack/engine'
import { grownSkill, grownUnit, skillEncounter } from '../helpers/battle-skill-growth'
import { lookup, RULESET } from '../helpers/battle-pack'

const links = { ids: () => [], get: () => undefined }
const result = (level = 1) => ({ target: 'demo:hero', skill: 'demo:focus', level, cap: 2 })
function fixture(read: GrowthSkillReader['read'] = () => result(), unit = grownUnit) {
  const source = { ...lookup({ 'test:ember': unit }), formation: () => ({ cells: {} }) }
  const deps: PackDeps = { lookup: source, growth: encounter => resolveGrowthUnits(encounter, links, undefined, source.unit, { read }),
    slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
    ai: (i, f) => f(i), defaultAi: searchAi }
  return deps
}
const state = (spec: ReturnType<typeof setupBattle>) => spec.data as unknown as PackState

it('逐级表校验所有行、规范连续等级、引用与未知字段；静态旧技能仍合法', () => {
  expect(validateUnit(grownUnit)).toBeUndefined()
  const row = grownSkill.growth!.levels['1']!
  const invalid = [null, {}, { ...grownSkill.growth, target: 'bad' }, { ...grownSkill.growth, skill: 'burst' }, { ...grownSkill.growth, extra: 1 },
    ...[{}, { '01': row }, { 0: row }, { 1.5: row }, { 1: row, 3: row }, { 1: row, 2: { effects: [] } },
      { 1: row, 2: { ...row, cooldown: 100 } }, { 1: row, 2: { ...row, cooldown: 0.5 } },
      { 1: row, 2: { ...row, effects: [{ ...row.effects[0], when: 'before' }] } }, { 1: { ...row, extra: 1 } },
    ].map(levels => ({ ...grownSkill.growth, levels })),
  ]
  for (const growth of invalid) expect(validateUnit({ ...grownUnit, skills: [{ ...grownSkill, growth }] })).toBeTypeOf('string')
  const { growth: _growth, ...staticSkill } = grownSkill
  expect(validateUnit({ ...grownUnit, skills: [staticSkill] })).toBeUndefined()
})

it('无需属性关联，显式技能绑定共享读数；只作用我方，运行态移除绑定和整表', () => {
  let reads = 0
  const unit = { ...grownUnit, skills: [grownSkill, { ...grownSkill, id: 'second' }] }
  const deps = fixture(() => { reads++; return result(2) }, unit)
  const encounter = { ...skillEncounter, allies: [{ unit: 'test:ember', cell: 1 }, { unit: 'test:ember', cell: 4 }] }
  const before = structuredClone(unit)
  const frame = state(setupBattle(encounter, 67, deps))
  expect(reads).toBe(1)
  expect(unitOf(frame, 'a0')!.skills.map(s => s.cooldown)).toEqual([2, 2])
  expect(unitOf(frame, 'a1')!.skills.map(s => s.cooldown)).toEqual([2, 2])
  expect(unitOf(frame, 'e0')!.skills.map(s => s.cooldown)).toEqual([8, 8])
  for (const owner of frame.units) for (const skill of owner.skills) expect(skill).not.toHaveProperty('growth')
  expect(unit).toEqual(before)
})

it('缺服务、坏读数、异常与 cap 不匹配拒绝；不会回落静态冷却', () => {
  const deps = fixture()
  expect(() => resolveGrowthUnits(skillEncounter, links, undefined, deps.lookup.unit)).toThrow('技能养成服务不可用')
  expect(() => setupBattle(skillEncounter, 67, { ...deps, growth: undefined })).toThrow('尚未解析')
  for (const read of [null, {}, { ...result(), target: 'demo:other' }, { ...result(), skill: 'demo:other' },
    { ...result(), level: 0 }, { ...result(), level: 1.5 }, { ...result(), level: 3 }, { ...result(), cap: 1 },
    { ...result(), cap: 2.5 }, { ...result(), cap: Number.MAX_SAFE_INTEGER + 1 }, { ...result(), cap: 3 },
  ]) expect(() => setupBattle(skillEncounter, 67, fixture(() => read as ReturnType<GrowthSkillReader['read']>))).toThrow()
  expect(() => setupBattle(skillEncounter, 67, fixture(() => { throw new Error('读数失败') }))).toThrow('读数失败')
  expect(grownUnit.skills![0]!.cooldown).toBe(8)
})

it('没有绑定的当前我方不读取技能服务，敌方和未出场单位的绑定不构成依赖', () => {
  const deps = fixture(() => { throw new Error('不应调用') })
  const current = { ...skillEncounter, allies: [{ unit: 'test:brook', cell: 4 }] }
  expect(() => setupBattle(current, 67, deps)).not.toThrow()
  expect(unitOf(state(setupBattle(current, 67, deps)), 'e0')!.skills[0]!.cooldown).toBe(8)
})

it('开场半冷却取强化后值；连续遭遇重新读取，不继承技能冷却', () => {
  let level = 1
  const deps = fixture(() => result(level), { ...grownUnit, skills: [{ ...grownSkill, opening: 'ruleset' }] })
  const withHalf: PackDeps = { ...deps, lookup: { ...deps.lookup, ruleset: () => ({ ...RULESET, cooldown: { initial: 'half' } }) } }
  const first = state(setupBattle(skillEncounter, 67, withHalf))
  const actor = unitOf(first, 'a0')!
  expect(actor.skills[0]).toMatchObject({ cooldown: 4, remaining: 2 })
  actor.hp = 123; actor.skills[0]!.remaining = 9
  level = 2
  const second = state(setupBattle(skillEncounter, 67, withHalf, { carry: 'unit', participation: 'none', result: { continuation: continuationOf(first) } }))
  expect(unitOf(second, 'a0')).toMatchObject({ hp: 123, skills: [{ cooldown: 2, remaining: 1 }] })
})

it('开局后强化不改变即时技能与 AUTO 推演快照，下场才读取新效果', () => {
  let level = 1, reads = 0, previews = 0
  const deps = fixture(() => { reads++; return result(level) })
  const spec = setupBattle({ ...skillEncounter, allyControl: 'auto' }, 67, deps)
  level = 2
  const used = dispatch(readSpec(spec), { kind: 'immediate', action: { unit: 'a0', skill: 'burst' } }, createPipeline(deps)).runtime
  const actor = unitOf(used.frame.data as unknown as PackState, 'a0')!
  expect(actor.skills[0]).toMatchObject({ cooldown: 4, remaining: 4 })
  expect(actor.statuses).toContainEqual(expect.objectContaining({ key: 'atk', value: 0.2 }))
  const autoDeps: PackDeps = { ...deps, ai(input) {
    if (input.side === 'ally') {
      expect(unitOf(input.frame.data as unknown as PackState, 'a0')!.skills[0]!.cooldown).toBe(4)
      const preview = input.preview(input.options[0]!)
      expect(unitOf(preview, 'a0')!.skills[0]!.cooldown).toBe(4)
      previews++
    }
    return { action: input.options[0]! }
  } }
  dispatch(used, { kind: 'turn', actions: [AUTO] }, createPipeline(autoDeps))
  expect(previews).toBe(1)
  expect(reads).toBe(1)
  const next = setupBattle(skillEncounter, 67, deps)
  const changed = dispatch(readSpec(next), { kind: 'immediate', action: { unit: 'a0', skill: 'burst' } }, createPipeline(deps)).runtime
  expect(unitOf(changed.frame.data as unknown as PackState, 'a0')!.statuses).toContainEqual(expect.objectContaining({ key: 'atk', value: 0.4 }))
  expect(reads).toBe(2)
})
