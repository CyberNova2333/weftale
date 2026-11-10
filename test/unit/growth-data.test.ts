// Growth 数据校验与等级服务（Q113）：只用原创合成数值；服务用内存旗标与假机制，核对「失败一项也不写」。
import { describe, expect, it } from 'vitest'
import { validateCost, validateItem, validateProfile, validateTable } from '../../src/core/growth/data'
import { createGrowthLogic, defaultCap, defaultCost, tableFormula, type CapInput, type CostInput, type EnhanceNotice, type Formula } from '../../src/core/growth/logic'
import type { GrowthItem, GrowthProfile, GrowthTable } from '../../src/core/growth/data'
import type { FlagOp, FlagValue } from '../../src/shared/ir'

const table: GrowthTable = {
  levels: {
    1: { stats: { power: 10, guard: 4 } },
    2: { stats: { power: 13, guard: 5 }, cost: [{ item: 'demo:shard', count: 2 }] },
    3: { stats: { power: 17, guard: 7 }, cost: [{ item: 'demo:shard', count: 3 }, { item: 'demo:core', count: 1 }] },
  },
}

describe('Growth 数据校验', () => {
  it('接受连续等级与逐级消耗，拒绝未知字段、断档、前导零、缺失消耗与重复素材', () => {
    expect(validateTable(table)).toBeUndefined()
    expect(validateTable({ levels: { 1: { stats: {} } } })).toBeUndefined()
    for (const [bad, message] of [
      [{ ...table, extra: true }, '不认识的字段'],
      [{ levels: {} }, '至少需要一级'],
      [{ levels: { 1: { stats: {} }, 3: { stats: {}, cost: [{ item: 'demo:a', count: 1 }] } } }, '缺少第 2 级'],
      [{ levels: { '01': { stats: {} } } }, '前导零'],
      [{ levels: { 1: { stats: {}, cost: [{ item: 'demo:a', count: 1 }] } } }, '第 1 级不提供 cost'],
      [{ levels: { 1: { stats: {} }, 2: { stats: {} } } }, '缺少 cost'],
      [{ levels: { 1: { stats: {} }, 2: { stats: {}, cost: [] } } }, '非空数组'],
      [{ levels: { 1: { stats: {} }, 2: { stats: {}, cost: [{ item: 'demo:a', count: 1 }, { item: 'demo:a', count: 2 }] } } }, '素材重复'],
      [{ levels: { 1: { stats: { Power: 1 } } } }, '小写本地 ID'],
      [{ levels: { 1: { stats: { power: Number.NaN } } } }, '有限数值'],
      [{ levels: { 1: { stats: { power: '1' } } } }, '有限数值'],
    ] as const) expect(validateTable(bad), JSON.stringify(bad)).toContain(message)
    expect(validateCost([{ item: 'demo:a', count: 1.5 }])).toContain('正安全整数')
    expect(validateCost([{ item: 'assets/demo/x.png', count: 1 }])).toContain('素材条目 ID')
  })

  it('养成目标与素材只认合法旗标名，不得落在保留命名空间', () => {
    expect(validateProfile({ table: 'demo:hero', level: 'demo:hero.level' })).toBeUndefined()
    expect(validateProfile({ table: 'demo:hero', level: 'demo:hero.level', formula: 'table' })).toBeUndefined()
    expect(validateProfile({ table: 'demo:hero', level: 'core:level' })).toContain('保留命名空间')
    expect(validateProfile({ table: 'demo:hero', level: 'level' })).toContain('合法旗标名')
    expect(validateProfile({ table: 'demo:hero', level: 'demo:l', formula: 'Bad Name' })).toContain('实现名')
    expect(validateProfile({ table: 'demo:hero', level: 'demo:l', id: 'x' })).toContain('不认识的字段')
    expect(validateItem({ name: '碎片', description: [{ text: '说明', bold: true }], count: 'demo:shard' })).toBeUndefined()
    expect(validateItem({ name: '碎片', count: 'sui:shard' })).toContain('保留命名空间')
    expect(validateItem({ name: 3, count: 'demo:shard' })).toContain('name')
  })
})

interface Fixture {
  store: Map<string, FlagValue>
  applied: FlagOp[]
  notices: EnhanceNotice[]
  owners: Set<string>
  formulas: Map<string, Formula>
  pick: string
  cap?: (input: CapInput) => unknown
  cost?: (input: CostInput) => unknown
  failAt?: string
}

function setup(overrides: Partial<Fixture> = {}) {
  const fx: Fixture = {
    store: new Map(), applied: [], notices: [], owners: new Set(['demo']),
    formulas: new Map([['table', tableFormula]]), pick: 'table', ...overrides,
  }
  const profiles = new Map<string, GrowthProfile>([
    ['demo:hero', { table: 'demo:hero', level: 'demo:hero.level' }],
    ['demo:pinned', { table: 'demo:hero', level: 'demo:pinned.level', formula: 'other' }],
  ])
  const tables = new Map<string, GrowthTable>([
    ['demo:hero', table],
    ['demo:clash', { levels: { 1: { stats: {} }, 2: { stats: {}, cost: [{ item: 'demo:shard', count: 1 }] } } }],
  ])
  const items = new Map<string, GrowthItem>([
    ['demo:shard', { name: '碎片', count: 'demo:shard' }],
    ['demo:core', { name: '核心', count: 'demo:core' }],
  ])
  const logic = createGrowthLogic({
    units: () => [],
    skillUps: { ids: () => [], get: () => undefined },
    equipments: { ids: () => [], get: () => undefined },
    awakenings: { ids: () => [], get: () => undefined }, awakened: () => {},
    profiles: Object.assign(profiles, { ids: () => [...profiles.keys()] }), tables,
    items: Object.assign(items, { ids: () => [...items.keys()] }),
    flags: () => ({
      get: (name) => fx.store.get(name),
      apply(op) {
        if (fx.failAt === op.flag) throw new Error('写入失败')
        fx.applied.push(op)
        fx.store.set(op.flag, op.value!)
      },
    }),
    owners: () => fx.owners,
    formula: () => ({ name: fx.pick, impl: fx.formulas.get(fx.pick)! }),
    resolveCap: (input) => (fx.cap ?? defaultCap)(input),
    resolveCost: (input) => (fx.cost ?? defaultCost)(input),
    enhanced: (payload) => fx.notices.push(payload),
  })
  return { fx, profiles, ...logic }
}

describe('Growth 等级与素材服务', () => {
  it('默认精确读表：缺省一级、按最大键封顶，并给出下一级的实际消耗', () => {
    const { stats } = setup()
    expect(stats.read('demo:hero')).toEqual({
      target: 'demo:hero', tier: 0, level: 1, cap: 3, stats: { power: 10, guard: 4 },
      next: { level: 2, cost: [{ item: 'demo:shard', count: 2 }] },
    })
    const copy = stats.read('demo:hero') as { stats: Record<string, number> }
    copy.stats.power = 999
    expect(stats.read('demo:hero').stats.power).toBe(10)
    expect(() => stats.read('demo:missing')).toThrow('养成目标不存在')
  })

  it('余额足够时一次提交扣减与新等级，只发一次通知；到顶后拒绝', () => {
    const { fx, stats, items } = setup()
    expect(items.grant('demo:shard', 5)).toBe(5)
    items.grant('demo:core')
    fx.applied.length = 0
    const after = stats.enhance('demo:hero')
    expect(after).toMatchObject({ level: 2, cap: 3, stats: { power: 13, guard: 5 }, next: { level: 3 } })
    expect(fx.applied).toEqual([
      { flag: 'demo:shard', op: 'set', value: 3 },
      { flag: 'demo:hero.level', op: 'set', value: 2 },
    ])
    expect(fx.notices).toEqual([{ target: 'demo:hero', previous: 1, level: 2, stats: { power: 13, guard: 5 }, cost: [{ item: 'demo:shard', count: 2 }] }])
    expect(stats.enhance('demo:hero')).toMatchObject({ level: 3, cap: 3 })
    expect(stats.read('demo:hero').next).toBeUndefined()
    expect(items.list()).toEqual([])
    expect(() => stats.enhance('demo:hero')).toThrow('已达等级上限')
    expect(fx.notices).toHaveLength(2)
  })

  it('余额不足、非法旗标值、无主命名空间、旗标重叠与机制异常都不写旗标、不发通知', () => {
    const cases: Array<[Partial<Fixture>, (s: ReturnType<typeof setup>) => void, string]> = [
      [{}, (s) => s.fx.store.set('demo:shard', 1), '素材不足'],
      [{}, (s) => s.fx.store.set('demo:hero.level', 1.5), '正整数'],
      [{}, (s) => s.fx.store.set('demo:shard', -1), '非负整数'],
      [{}, (s) => { s.fx.store.set('demo:shard', 9); s.fx.owners.clear() }, '没有已装载的所有者'],
      [{ cap: () => ({ cap: 0 }) }, (s) => s.fx.store.set('demo:shard', 9), 'cap 须为正整数'],
      [{ cost: () => ({ cost: [] }) }, (s) => s.fx.store.set('demo:shard', 9), '非空数组'],
      [{ cost: () => { throw new Error('消耗机制失败') } }, (s) => s.fx.store.set('demo:shard', 9), '消耗机制失败'],
      [{ formulas: new Map([['table', { calculate: () => ({ power: Number.POSITIVE_INFINITY }) }]]) }, (s) => s.fx.store.set('demo:shard', 9), '有限数值'],
    ]
    for (const [overrides, prepare, message] of cases) {
      const s = setup(overrides)
      prepare(s)
      const before = new Map(s.fx.store)
      expect(() => s.stats.enhance('demo:hero'), message).toThrow(message)
      expect(s.fx.store).toEqual(before)
      expect(s.fx.applied).toEqual([])
      expect(s.fx.notices).toEqual([])
    }
    const clash = setup()
    clash.profiles.set('demo:clash', { table: 'demo:clash', level: 'demo:shard' })
    clash.fx.store.set('demo:shard', 1) // 同一旗标既当等级（1 级）又当余额（1 件）
    expect(() => clash.stats.enhance('demo:clash')).toThrow('互不相同')
    expect(clash.fx.applied).toEqual([])
  })

  it('新等级的属性在提交前先算好：公式在新等级出错时一项也不写', () => {
    const failing: Formula = { calculate: ({ level, table: t }) => { if (level === 2) throw new Error('第二级算不出'); return tableFormula.calculate({ target: '', level, table: t }) } }
    const s = setup({ formulas: new Map([['table', failing]]) })
    s.fx.store.set('demo:shard', 5)
    expect(() => s.stats.enhance('demo:hero')).toThrow('第二级算不出')
    expect(s.fx.applied).toEqual([])
  })

  it('上限低于当前等级、当前等级缺表或指定公式不在生效时明确报错', () => {
    expect(() => setup({ cap: () => ({ cap: 1 }) }).stats.read('demo:hero')).not.toThrow()
    const low = setup({ cap: () => ({ cap: 1 }) })
    low.fx.store.set('demo:hero.level', 2)
    expect(() => low.stats.read('demo:hero')).toThrow('小于当前等级')
    const beyond = setup()
    beyond.fx.store.set('demo:hero.level', 4)
    expect(() => beyond.stats.read('demo:hero')).toThrow('没有数据')
    expect(() => setup().stats.read('demo:pinned')).toThrow('当前生效的是 table')
    const other = setup({ formulas: new Map([['other', { calculate: () => ({ power: 1 }) }]]), pick: 'other' })
    expect(other.stats.read('demo:pinned').stats).toEqual({ power: 1 })
  })

  it('素材余额只读显式旗标：未知条目、非法数量与溢出都报错', () => {
    const { fx, items } = setup()
    expect(items.balance('demo:shard')).toBe(0)
    expect(() => items.balance('demo:missing')).toThrow('素材不存在')
    expect(() => items.grant('demo:shard', 0)).toThrow('正整数')
    expect(() => items.grant('demo:shard', 1.5)).toThrow('正整数')
    fx.store.set('demo:shard', Number.MAX_SAFE_INTEGER)
    expect(() => items.grant('demo:shard')).toThrow('精确表示')
    fx.store.set('demo:core', 'many')
    expect(() => items.list()).toThrow('非负整数')
  })
})
