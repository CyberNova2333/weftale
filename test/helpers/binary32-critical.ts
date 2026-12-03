// 原创单格对照。开战被动由正式 setupBattle 初始化，真实宿主和逐击测试共用相同的单位数据。
import { setupBattle } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import type { Effect } from '../../src/core/battle/pack/effects'
import type { UnitData } from '../../src/core/battle/pack/data'
import { BASIC_ENCOUNTER, BASIC_RULESET, BASIC_UNITS } from './binary32-basic'

export function criticalSpec(attack = 0.75, guard = 0.5, options: { automatic?: boolean; guardBothSides?: boolean } = {}) {
  const rules = structuredClone(BASIC_RULESET)
  const units: Record<string, UnitData> = {}
  for (const [id, base] of Object.entries(BASIC_UNITS)) {
    const effects: Effect[] = []
    if (attack) effects.push({ effect: 'enhance', kind: 'crit', chance: attack, turns: 3, to: 'self' })
    if (guard && (options.guardBothSides || id === BASIC_ENCOUNTER.enemies[0]!.unit)) {
      effects.push({ effect: 'enhance', kind: 'crit-guard', chance: guard, times: 1, turns: 3, to: 'self' })
    }
    units[id] = { ...base, atk: 640, def: 0, hp: 12000,
      passives: effects.length ? [{ id: 'focus', trigger: 'battle-start', effects }] : [] }
  }
  return setupBattle({ ...BASIC_ENCOUNTER, ...(options.automatic ? { allyControl: 'auto' } : {}) }, 137, {
    lookup: { unit: id => units[id], ruleset: () => ({ ...rules, deal: { ...rules.deal, hand: 3 },
      status: { ...rules.status, crit: { multiply: 2, add: 1 } },
      damage: { ...rules.damage, variance: [0.875, 1.125] } }), formation: () => undefined },
    slots: { targeting: (i, fn) => fn(i), turnOrder: (i, fn) => fn(i), formula: (i, fn) => fn(i) },
    ai: (i, fn) => fn(i), defaultAi: searchAi,
  })
}
