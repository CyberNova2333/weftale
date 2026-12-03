// 受限单精度实现的原创最小战斗数据；不携带外部内容或参数映射。
import type { Ruleset, UnitData, EncounterData } from '../../src/core/battle/pack/data'
import type { DamageInput } from '../../src/core/battle/damage'
import type { BattleData } from '../../src/core/battle/runtime'
import { setupState, type PackState } from '../../src/core/battle/pack/state'
import { RULESET } from './battle-pack'

export const BASIC_RULESET: Ruleset = {
  ...structuredClone(RULESET),
  damage: { defDivisor: 2, baseMin: 64, theoreticalMin: 32, max: 4096, variance: [1, 1] },
  cardBase: { ...RULESET.cardBase, gather: [1, 1, 1, 1] },
}
export const BASIC_UNITS: Record<string, UnitData> = {
  'test:basic-ally': { name: '测试甲', element: 'none', role: 'balanced', hp: 20000, atk: 273, def: 1, initialMp: 90, cards: Array.from({ length: 5 }, () => ({ kind: 'gather' })) },
  'test:basic-enemy': { name: '测试乙', element: 'none', role: 'balanced', hp: 20000, atk: 65, def: 1, initialMp: 90, cards: Array.from({ length: 5 }, () => ({ kind: 'gather' })) },
}
export const BASIC_ENCOUNTER: EncounterData = {
  ruleset: 'test:basic-rules', allies: [{ unit: 'test:basic-ally', cell: 4 }], enemies: [{ unit: 'test:basic-enemy', cell: 4 }],
}
export function basicDamageInput(expected = false): { input: DamageInput; state: PackState } {
  const state = setupState(BASIC_ENCOUNTER, {
    unit: id => BASIC_UNITS[id], ruleset: () => BASIC_RULESET, formation: () => undefined,
  })
  state.current = {
    actor: 'a0', kind: 'gather', target: 'e0', position: 0, combo: 0, chain: -1, relayDamage: 0, expected,
    hitCells: { e0: [4] },
    rolls: { targets: { e0: { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 } }, linear: {} },
  }
  return { state, input: {
    actor: 'a0', targets: ['e0'], expected, action: { kind: 'immediate', action: {} },
    frame: { data: state as unknown as BattleData, random: { algorithm: 'mulberry32', state: 17 } },
  } }
}
