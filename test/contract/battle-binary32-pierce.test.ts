// 原创无被动横纵贯通单精度契约；核验 0–3 目标按格序结算、位置倍率顺序舍入、共享随机游标及全合法分队约束。
import { describe, expect, it } from 'vitest'
import { binary32Basic } from '../../src/core/battle/pack/binary32-basic'
import { BASIC_RULESET } from '../helpers/binary32-basic'
import type { DamageInput } from '../../src/core/battle/damage'

interface UnitSpec {
  readonly id: string
  readonly side: 'ally' | 'enemy'
  readonly cell: number
  readonly hp: number
  readonly atk: number
  readonly def: number
  readonly cards?: readonly { kind: 'gather' | 'pierce'; direction?: 'row' | 'column' | 'slash' | 'backslash' }[]
  readonly passives?: readonly unknown[]
  readonly statuses?: readonly unknown[]
}

const zeroRoll = { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 }
const defaultCards = [
  { kind: 'pierce' as const, direction: 'row' as const },
  { kind: 'pierce' as const, direction: 'column' as const },
  { kind: 'gather' as const },
  { kind: 'gather' as const },
  { kind: 'pierce' as const, direction: 'row' as const },
]

function makeUnit(spec: UnitSpec) {
  return {
    id: spec.id, ref: spec.id, name: spec.id, side: spec.side,
    cell: spec.cell, cells: [spec.cell],
    hp: spec.hp, maxHp: Math.max(spec.hp, 5000),
    atk: spec.atk, def: spec.def,
    mp10: 0, mpCap10: 1500, gauge: 0, stacks: 0, relayDamage: 0,
    element: 'none' as const, role: 'balanced' as const,
    cards: spec.cards ?? defaultCards,
    skills: [], passives: spec.passives ?? [], statuses: spec.statuses ?? [],
    cardBonus: {}, relayEffects: [], cellDef: {},
  }
}

function makePierceInput(opts: {
  units: readonly UnitSpec[]
  actor: string
  direction: 'row' | 'column'
  primary: string
  targetCell?: number
  targets: readonly string[]
  position: 0 | 1 | 2
  combo: 0 | 1 | 2 | 3
  seed: number
  expected?: boolean
  defDivisor?: number
  baseMin?: number
  theoreticalMin?: number
  max?: number
  pierceBase?: readonly [number, number, number, number]
  piercePosition?: readonly [number, number, number]
}): { input: DamageInput; data: Record<string, unknown> } {
  const ruleset = {
    ...structuredClone(BASIC_RULESET),
    cardBase: { ...BASIC_RULESET.cardBase, pierce: [...(opts.pierceBase ?? [0.65, 0.95, 0.95, 1.25])] },
    piercePosition: [...(opts.piercePosition ?? [1, 1.08, 1.16])],
    damage: {
      ...BASIC_RULESET.damage,
      defDivisor: opts.defDivisor ?? 3,
      baseMin: opts.baseMin ?? 64,
      theoreticalMin: opts.theoreticalMin ?? 32,
      max: opts.max ?? 9999999,
      variance: [0.95, 1.05] as const,
    },
  }
  const byId = new Map(opts.units.map(u => [u.id, u]))
  const hitCells = Object.fromEntries(opts.targets.map(id => [id, [byId.get(id)!.cell]]))
  const rollTargets = Object.fromEntries(opts.targets.map(id => [id, { ...zeroRoll }]))
  const data: Record<string, unknown> = {
    format: 1,
    ruleset,
    units: opts.units.map(makeUnit),
    current: {
      actor: opts.actor,
      kind: 'pierce',
      direction: opts.direction,
      target: opts.primary,
      ...(opts.targetCell === undefined ? {} : { targetCell: opts.targetCell }),
      hitCells,
      position: opts.position,
      combo: opts.combo,
      chain: -1,
      relayDamage: 0,
      expected: opts.expected ?? false,
      rolls: { targets: rollTargets, linear: {} },
    },
  }
  const input: DamageInput = {
    frame: { random: { algorithm: 'mulberry32', state: opts.seed >>> 0 }, data: data as DamageInput['frame']['data'] },
    action: { kind: 'immediate', action: { actor: opts.actor } },
    actor: opts.actor,
    targets: [...opts.targets],
    expected: opts.expected ?? false,
  }
  return { input, data }
}

describe('无被动编成的横纵贯通单精度契约', () => {
  it('横向贯通整行 3 名敌人（乱序名册按核心格升序交回事件，position=1 顺序舍入）', () => {
    const units: UnitSpec[] = [
      { id: 'e2', side: 'enemy', cell: 8, hp: 5000, atk: 100, def: 150 },
      { id: 'a0', side: 'ally', cell: 4, hp: 5000, atk: 500, def: 20 },
      { id: 'e0', side: 'enemy', cell: 6, hp: 5000, atk: 100, def: 30 },
      { id: 'e1', side: 'enemy', cell: 7, hp: 5000, atk: 100, def: 90 },
      { id: 'e-off', side: 'enemy', cell: 2, hp: 5000, atk: 100, def: 0 },
    ]
    const { input } = makePierceInput({
      units, actor: 'a0', direction: 'row', primary: 'e1',
      targets: ['e0', 'e1', 'e2'], position: 1, combo: 1, seed: 7,
    })
    expect(binary32Basic.resolve(input)).toEqual({
      events: [
        { type: 'damage', target: 'e0', amount: 527 },
        { type: 'damage', target: 'e1', amount: 503 },
        { type: 'damage', target: 'e2', amount: 440 },
      ],
      random: { algorithm: 'mulberry32', state: 1199730150 },
    })
  })

  it('首行单目标位置 0 等效于无位置加成，纵向整列跳过已倒下单位仅击中两活目标', () => {
    const single = makePierceInput({
      units: [
        { id: 'a0', side: 'ally', cell: 0, hp: 1000, atk: 320, def: 10 },
        { id: 'e0', side: 'enemy', cell: 1, hp: 1000, atk: 100, def: 12 },
      ],
      actor: 'a0', direction: 'row', primary: 'e0', targets: ['e0'],
      position: 0, combo: 0, seed: 11, defDivisor: 2,
    })
    expect(binary32Basic.resolve(single.input)).toEqual({
      events: [{ type: 'damage', target: 'e0', amount: 204 }],
      random: { algorithm: 'mulberry32', state: 1831565824 },
    })

    const col = makePierceInput({
      units: [
        { id: 'a0', side: 'ally', cell: 4, hp: 1000, atk: 410, def: 10 },
        { id: 'e2', side: 'enemy', cell: 6, hp: 3000, atk: 100, def: 75 },
        { id: 'e-dead', side: 'enemy', cell: 3, hp: 0, atk: 100, def: 1 },
        { id: 'e0', side: 'enemy', cell: 0, hp: 3000, atk: 100, def: 15 },
      ],
      actor: 'a0', direction: 'column', primary: 'e0', targets: ['e0', 'e2'],
      position: 2, combo: 3, seed: 19,
    })
    expect(binary32Basic.resolve(col.input)).toEqual({
      events: [
        { type: 'damage', target: 'e0', amount: 613 },
        { type: 'damage', target: 'e2', amount: 568 },
      ],
      random: { algorithm: 'mulberry32', state: 3663131645 },
    })
  })

  it('首目标触发低尾补抽会多消费一字，令同列后续目标与末态随机数同步位移', () => {
    const baseUnits: UnitSpec[] = [
      { id: 'a0', side: 'ally', cell: 4, hp: 5000, atk: 150, def: 10 },
      { id: 'e1', side: 'enemy', cell: 4, hp: 5000, atk: 100, def: 0 },
      { id: 'e2', side: 'enemy', cell: 7, hp: 5000, atk: 100, def: 20 },
    ]
    const lowTailHit = makePierceInput({
      units: [{ id: 'e0', side: 'enemy', cell: 1, hp: 5000, atk: 100, def: 1200 }, ...baseUnits],
      actor: 'a0', direction: 'column', primary: 'e1', targets: ['e0', 'e1', 'e2'],
      position: 1, combo: 0, seed: 42, pierceBase: [0.45, 0.95, 0.95, 1.25],
    })
    const ordinaryHit = makePierceInput({
      units: [{ id: 'e0', side: 'enemy', cell: 1, hp: 5000, atk: 100, def: 0 }, ...baseUnits],
      actor: 'a0', direction: 'column', primary: 'e1', targets: ['e0', 'e1', 'e2'],
      position: 1, combo: 0, seed: 42, pierceBase: [0.45, 0.95, 0.95, 1.25],
    })
    // e1 与 e2 的属性在两组输入里完全相同，仅 e0 是否进入低尾决定后续共享随机数序号。
    expect(binary32Basic.resolve(lowTailHit.input)).toEqual({
      events: [
        { type: 'damage', target: 'e0', amount: 32 },
        { type: 'damage', target: 'e1', amount: 70 },
        { type: 'damage', target: 'e2', amount: 68 },
      ],
      random: { algorithm: 'mulberry32', state: 3031295998 },
    })
    expect(binary32Basic.resolve(ordinaryHit.input)).toEqual({
      events: [
        { type: 'damage', target: 'e0', amount: 72 },
        { type: 'damage', target: 'e1', amount: 73 },
        { type: 'damage', target: 'e2', amount: 67 },
      ],
      random: { algorithm: 'mulberry32', state: 1199730185 },
    })
  })

  it('上限截断与低尾补抽可在同一次贯通攻击里分别落到不同目标，推演模式使用中点且省略 random', () => {
    const mixed = makePierceInput({
      units: [
        { id: 'a0', side: 'ally', cell: 2, hp: 5000, atk: 1000, def: 10 },
        { id: 'e0', side: 'enemy', cell: 2, hp: 100, atk: 100, def: 0 },
        { id: 'e1', side: 'enemy', cell: 5, hp: 5000, atk: 100, def: 4000 },
      ],
      actor: 'a0', direction: 'column', primary: 'e0', targets: ['e0', 'e1'],
      position: 2, combo: 3, seed: 55, defDivisor: 2, max: 150, pierceBase: [0.65, 0.95, 0.95, 0.35],
    })
    expect(binary32Basic.resolve(mixed.input)).toEqual({
      events: [
        { type: 'damage', target: 'e0', amount: 150 },
        { type: 'damage', target: 'e1', amount: 31 },
      ],
      random: { algorithm: 'mulberry32', state: 1199730198 },
    })

    const expected = makePierceInput({
      units: [
        { id: 'a0', side: 'ally', cell: 1, hp: 5000, atk: 600, def: 10 },
        { id: 'e0', side: 'enemy', cell: 1, hp: 5000, atk: 100, def: 10 },
        { id: 'e1', side: 'enemy', cell: 4, hp: 5000, atk: 100, def: 100 },
        { id: 'e2', side: 'enemy', cell: 7, hp: 5000, atk: 100, def: 2000 },
      ],
      actor: 'a0', direction: 'column', primary: 'e2', targetCell: 7, targets: ['e0', 'e1', 'e2'],
      position: 2, combo: 2, seed: 7, expected: true,
    })
    const out = binary32Basic.resolve(expected.input)
    expect(out).toEqual({
      events: [
        { type: 'damage', target: 'e0', amount: 658 },
        { type: 'damage', target: 'e1', amount: 624 },
        { type: 'damage', target: 'e2', amount: 71 },
      ],
    })
    expect(Object.hasOwn(out, 'random')).toBe(false)
  })

  it('敌方主动纵向贯通我方三名与五对九满编成横向贯通、以及无效果全员空目标', () => {
    const enemyStrike = makePierceInput({
      units: [
        { id: 'a0', side: 'ally', cell: 2, hp: 1000, atk: 100, def: 6 },
        { id: 'a1', side: 'ally', cell: 5, hp: 1000, atk: 100, def: 36 },
        { id: 'a2', side: 'ally', cell: 8, hp: 1000, atk: 100, def: 96 },
        { id: 'e0', side: 'enemy', cell: 4, hp: 2000, atk: 360, def: 20 },
      ],
      actor: 'e0', direction: 'column', primary: 'a1', targets: ['a0', 'a1', 'a2'],
      position: 1, combo: 2, seed: 77,
    })
    expect(binary32Basic.resolve(enemyStrike.input)).toEqual({
      events: [
        { type: 'damage', target: 'a0', amount: 370 },
        { type: 'damage', target: 'a1', amount: 373 },
        { type: 'damage', target: 'a2', amount: 330 },
      ],
      random: { algorithm: 'mulberry32', state: 1199730220 },
    })

    const allies = [0, 1, 4, 6, 8].map((cell, i) => ({ id: `a${i}`, side: 'ally' as const, cell, hp: 5000, atk: 540, def: 10 }))
    const enemies: UnitSpec[] = [
      { id: 'e0', side: 'enemy', cell: 0, hp: 5000, atk: 100, def: 5 },
      { id: 'e1', side: 'enemy', cell: 1, hp: 5000, atk: 100, def: 5 },
      { id: 'e2', side: 'enemy', cell: 2, hp: 5000, atk: 100, def: 5 },
      { id: 'e5', side: 'enemy', cell: 5, hp: 5000, atk: 100, def: 120 },
      { id: 'e3', side: 'enemy', cell: 3, hp: 5000, atk: 100, def: 10 },
      { id: 'e4', side: 'enemy', cell: 4, hp: 5000, atk: 100, def: 40 },
      { id: 'e6', side: 'enemy', cell: 6, hp: 5000, atk: 100, def: 5 },
      { id: 'e7', side: 'enemy', cell: 7, hp: 5000, atk: 100, def: 5 },
      { id: 'e8', side: 'enemy', cell: 8, hp: 5000, atk: 100, def: 5 },
    ]
    const full = makePierceInput({
      units: [...allies, ...enemies], actor: 'a0', direction: 'row', primary: 'e4',
      targets: ['e3', 'e4', 'e5'], position: 2, combo: 3, seed: 101,
    })
    expect(binary32Basic.resolve(full.input)).toEqual({
      events: [
        { type: 'damage', target: 'e3', amount: 807 },
        { type: 'damage', target: 'e4', amount: 743 },
        { type: 'damage', target: 'e5', amount: 722 },
      ],
      random: { algorithm: 'mulberry32', state: 1199730244 },
    })

    const empty = makePierceInput({
      units: [...allies, ...enemies], actor: 'a0', direction: 'row', primary: 'e4',
      targets: [], position: 2, combo: 3, seed: 101,
    })
    Reflect.deleteProperty(empty.data.current as Record<string, unknown>, 'hitCells')
    Reflect.deleteProperty(empty.data.current as Record<string, unknown>, 'rolls')
    expect(binary32Basic.resolve(empty.input)).toEqual({ events: [] })
  })
})
