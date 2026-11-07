// Growth 与 Battle 数值交界（Q116）：显式关联、开局快照、校验与序列顺序。
import { describe, expect, it } from 'vitest'
import { ENCOUNTER, UNITS, lookup } from '../helpers/battle-pack'
import { setupBattle, type PackDeps } from '../../src/core/battle/pack/policy'
import { resolveGrowthUnits, validateGrowthLink, type GrowthLink, type GrowthLinkSource } from '../../src/core/battle/pack/growth'
import { continuationOf } from '../../src/core/battle/pack/sequence'
import { searchAi } from '../../src/core/battle/pack/ai'
import { unitOf, type PackState } from '../../src/core/battle/pack/state'

const encounter = { ...ENCOUNTER, allies: [{ unit: 'test:ember', cell: 4, leader: true }, { unit: 'test:brook', cell: 1 }], enemies: [{ unit: 'test:ember', cell: 3 }, { unit: 'test:slime', cell: 4 }] }
const link = { unit: 'test:ember', target: 'demo:hero', stats: { hp: 'vitality', atk: 'power', def: 'guard' }, level: true } as const
const links = (...values: GrowthLink[]): GrowthLinkSource => ({
  ids: () => values.map((_, index) => `demo:link-${index}`),
  get: (id) => values[Number(id.slice(-1))],
})
const reader = (current: { level: number; stats: Record<string, number> }) => ({ read: () => current })

function deps(current: { level: number; stats: Record<string, number> }, source = links(link)): PackDeps {
  return {
    lookup: lookup(),
    growth: (value) => resolveGrowthUnits(value, source, reader(current), (id) => UNITS[id]),
    slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
    ai: (i, f) => f(i),
    defaultAi: searchAi,
  }
}

describe('Battle 的 Growth 关联', () => {
  it('条目只接受明确的单位、目标、基础属性与等级选择', () => {
    expect(validateGrowthLink(link)).toBeUndefined()
    for (const value of [
      null,
      { ...link, unit: 'bad' },
      { ...link, target: '' },
      { ...link, stats: {} },
      { ...link, stats: { power: 'power' } },
      { ...link, stats: { hp: 'Bad' } },
      { ...link, level: false },
      { ...link, extra: 1 },
    ]) expect(validateGrowthLink(value)).toBeTypeOf('string')
  })

  it('映射在阵形前替换我方基础值，不泄露给同 ID 敌方或改写静态条目', () => {
    const state = setupBattle(encounter, 41, deps({ level: 3, stats: { vitality: 24000, power: 8000, guard: 4000 } })).data as unknown as PackState
    expect(unitOf(state, 'a0')).toMatchObject({ hp: 24000, maxHp: 24000, atk: 8800, def: 4400, level: 3 })
    expect(unitOf(state, 'a1')).toMatchObject({ hp: 18000, atk: 5000, def: 3200, level: 1 })
    expect(unitOf(state, 'e0')).toMatchObject({ hp: 20000, atk: 6000, def: 3000, level: 1 })
    expect(UNITS['test:ember']).toMatchObject({ hp: 20000, atk: 6000, def: 3000 })
  })

  it('开局保留快照；下一次开局才读新养成结果', () => {
    const current = { level: 1, stats: { vitality: 12000, power: 7000, guard: 3500 } }
    const d = deps(current)
    const first = setupBattle(encounter, 43, d).data as unknown as PackState
    current.level = 2
    current.stats = { vitality: 14000, power: 7600, guard: 3800 }
    expect(unitOf(first, 'a0')).toMatchObject({ hp: 12000, atk: 7700, level: 1 })
    const second = setupBattle(encounter, 43, d).data as unknown as PackState
    expect(unitOf(second, 'a0')).toMatchObject({ hp: 14000, maxHp: 14000, atk: 8360, level: 2 })
  })

  it('未使用关联不阻塞战斗；共享目标只读一次，等级交接仍逐项显式选择', () => {
    const first = { unit: 'test:ember', target: 'demo:hero', stats: { hp: 'vitality' } }
    const second = { unit: 'test:brook', target: 'demo:hero', stats: { hp: 'vitality' }, level: true } as const
    const unused = { unit: 'test:absent', target: 'demo:absent', stats: { hp: 'vitality' } }
    let reads = 0
    const projected = resolveGrowthUnits(encounter, links(first, second, unused), {
      read: () => { reads++; return { level: 4, stats: { vitality: 28000 } } },
    }, (id) => id === 'test:ember' ? { ...UNITS[id]!, level: 7 } : UNITS[id])
    expect(projected.size).toBe(2)
    expect(reads).toBe(1)
    expect(projected.get('test:ember')).toMatchObject({ hp: 28000, level: 7 })
    expect(projected.get('test:brook')).toMatchObject({ hp: 28000, level: 4 })
  })

  it('缺服务、缺引用、重复关联与坏数值均明确拒绝', () => {
    expect(() => resolveGrowthUnits(encounter, links(link), undefined, (id) => UNITS[id])).toThrow('养成服务不可用')
    expect(() => resolveGrowthUnits(encounter, links(link), reader({ level: 2, stats: {} }), (id) => UNITS[id])).toThrow('缺少数值属性 vitality')
    expect(() => resolveGrowthUnits(encounter, links(link), reader({ level: 2, stats: { vitality: 12000, power: 7000, guard: 3500 } }), () => undefined)).toThrow('单位不存在')
    expect(() => setupBattle(encounter, 43, deps({ level: 2, stats: { vitality: 12000.5, power: 7000, guard: 3500 } }))).toThrow('数值不合格')
    expect(() => setupBattle(encounter, 43, deps({ level: 2, stats: { vitality: 12000, power: 7000, guard: 3500 } }, links(link, link)))).toThrow('多个养成关联')
  })

  it('序列先取本步上限再继承上一步当前 HP 与 MP', () => {
    const current = { level: 1, stats: { vitality: 30000, power: 7000, guard: 3500 } }
    const d = deps(current)
    const first = setupBattle(encounter, 47, d).data as unknown as PackState
    unitOf(first, 'a0')!.hp = 1234
    unitOf(first, 'a0')!.mp10 = 321
    current.stats = { vitality: 32000, power: 7500, guard: 3700 }
    const next = setupBattle(encounter, 53, d, { result: { outcome: 'win', continuation: continuationOf(first) }, carry: 'unit', participation: 'none' }).data as unknown as PackState
    expect(unitOf(next, 'a0')).toMatchObject({ hp: 1234, maxHp: 32000, mp10: 321, atk: 8250 })
  })
})
