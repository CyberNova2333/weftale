// 内置战斗包的测试夹具：原创数值的规则表与几名合成单位（附录 D Q96：公开框架只用原创数值）。
import type { Ruleset, UnitData } from '../../src/core/battle/pack/data'
import type { Lookup } from '../../src/core/battle/pack/state'

const steps = (start: number, step: number, n: number) => Array.from({ length: n }, (_, i) => Math.round((start + step * i) * 1000) / 1000)

export const RULESET: Ruleset = {
  damage: { defDivisor: 2.5, baseMin: 400, theoreticalMin: 200, max: 9_999_999, variance: [0.94, 1.06] },
  cardBase: { gather: [1, 1.25, 1, 1.25], pierce: [0.65, 0.95, 0.95, 1.25], build: [0.9, 1.15, 0.9, 1.15] },
  piercePosition: [1, 1.08, 1.16],
  build: { maxStacks: 15, damageCap: 4.5, gatherDamage: steps(1.08, 0.08, 15), pierceDamage: steps(1.25, 0.25, 15), gatherMp: steps(1.25, 0.25, 15), trioStacks: 2 },
  mp: { base: { gather: 6, pierce: 0, build: 2 }, position: [1, 1.5, 2], leadGather: 2.5, hit: 3.5, gatherTrio: 15, cap: [100, 150], finisherCost: 100, avatarCost: 150 },
  roles: { balanced: { attack: 1, hit: 1 }, striker: { attack: 0.9, hit: 0.8 }, support: { attack: 1.15, hit: 1 } },
  element: { advantage: 1.4, disadvantage: 0.6 },
  finisherChain: [1, 1.08, 1.16],
  deal: { hand: 5, owners: 3, priority: 2, leaderChance: 0.35 },
  relayGauge: 3,
  status: {
    settle: 'together',
    cap: [-0.9, 1.1],
    cardWeak: [0.35, 4.5],
    elementWeak: [0.35, 2.2],
    general: [0.35, 2.8],
    dying: 0.25,
    poison: { poison: 0.04, burn: 0.08, curse: 0.12 },
    poisonCap: 0.28,
    poisonMax: 9000,
    miss: { fog: 0.2, darkness: 0.3, illusion: 0.45 },
    exposed: 1.15,
    damageTakenMax: 400_000,
    crit: { multiply: 1.9, add: 0.9 },
  },
  ai: { kill: 1000, damage: 100, threat: 50, mp: 1, status: { buff: 30, debuff: 30, control: 80, poison: 40, fog: 35, seal: 25, weak: 20, other: 10, enhance: 25 } },
}

const g = { kind: 'gather' } as const
const b = { kind: 'build' } as const
const pr = { kind: 'pierce', direction: 'row' } as const
const pc = { kind: 'pierce', direction: 'column' } as const

export const UNITS: Record<string, UnitData> = {
  'test:ember': { name: '余烬', element: 'fire', role: 'striker', hp: 20000, atk: 6000, def: 3000, cards: [g, pr, pr, pc, b], finisher: { value: 3, growth: 0.25, level: 5, range: 'all' }, avatar: { value: 6, range: 'all' }, relay: { damage: 0.2 } },
  'test:brook': { name: '溪', element: 'water', role: 'support', hp: 18000, atk: 5000, def: 3200, cards: [g, g, g, pc, b], finisher: { value: 2.5, level: 1, range: 'single' }, relay: { damage: 0.1 } },
  'test:moss': { name: '苔', element: 'wood', role: 'balanced', hp: 22000, atk: 5500, def: 3500, cards: [g, b, b, pr, pc], finisher: { value: 2, level: 3, range: 'column' } },
  'test:slime': { name: '黏团', element: 'wood', role: 'balanced', hp: 30000, atk: 4000, def: 2000, cards: [g, g, b, pr, pc] },
  'test:shade': { name: '暗影', element: 'dark', role: 'striker', hp: 26000, atk: 5000, def: 2500, cards: [g, pr, pc, b, g], finisher: { value: 2, level: 1, range: 'all' } },
}

export const lookup = (overrides: Partial<Record<string, UnitData>> = {}): Lookup => ({
  unit: (id) => (overrides[id] ?? UNITS[id]) as UnitData | undefined,
  ruleset: (id) => (id === 'test:rules' ? RULESET : undefined),
  formation: (id) => (id === 'test:wedge' ? { cells: { '4': { atk: 0.1, def: 0.1 } } } : undefined),
})

export const ENCOUNTER = {
  ruleset: 'test:rules',
  formation: 'test:wedge',
  allies: [{ unit: 'test:ember', cell: 4, leader: true }, { unit: 'test:brook', cell: 1 }, { unit: 'test:moss', cell: 7 }],
  enemies: [{ unit: 'test:slime', cell: 3 }, { unit: 'test:slime', cell: 4 }, { unit: 'test:shade', cell: 5 }],
}
