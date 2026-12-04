// 原创单格对照。开战被动由正式 setupBattle 初始化，真实宿主和逐击测试共用相同的单位数据。
import { setupBattle } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import type { Effect } from '../../src/core/battle/pack/effects'
import type { UnitData } from '../../src/core/battle/pack/data'
import { BASIC_ENCOUNTER, BASIC_RULESET, BASIC_UNITS } from './binary32-basic'

interface CriticalOptions {
  automatic?: boolean
  guardBothSides?: boolean
  members?: readonly { side: 'ally' | 'enemy'; cell: number; guard: number }[]
}

export function criticalSpec(attack = 0.75, guard = 0.5, options: CriticalOptions = {}) {
  const rules = structuredClone(BASIC_RULESET)
  const ally = BASIC_ENCOUNTER.allies[0]!
  const enemy = BASIC_ENCOUNTER.enemies[0]!
  const allies = [ally], enemies = [enemy]
  const units: Record<string, UnitData> = {}
  function make(base: UnitData, guardChance: number): UnitData {
    const effects: Effect[] = []
    if (attack) effects.push({ effect: 'enhance', kind: 'crit', chance: attack, turns: 3, to: 'self' })
    if (guardChance) effects.push({ effect: 'enhance', kind: 'crit-guard', chance: guardChance, times: 1, turns: 3, to: 'self' })
    return { ...base, atk: 640, def: 0, hp: 12000,
      passives: effects.length ? [{ id: 'focus', trigger: 'battle-start', effects }] : [] }
  }
  units[ally.unit] = make(BASIC_UNITS[ally.unit]!, options.guardBothSides ? guard : 0)
  units[enemy.unit] = make(BASIC_UNITS[enemy.unit]!, guard)
  for (const member of options.members ?? []) {
    const side = member.side === 'ally' ? allies : enemies
    const id = 'test:guard-' + member.side + '-' + member.cell
    units[id] = make(BASIC_UNITS[side[0]!.unit]!, member.guard)
    side.push({ unit: id, cell: member.cell })
  }
  return setupBattle({ ...BASIC_ENCOUNTER, allies, enemies, ...(options.automatic ? { allyControl: 'auto' } : {}) }, 137, {
    lookup: { unit: id => units[id], ruleset: () => ({ ...rules, deal: { ...rules.deal, hand: 3 },
      status: { ...rules.status, crit: { multiply: 2, add: 1 } },
      damage: { ...rules.damage, variance: [0.875, 1.125] } }), formation: () => undefined },
    slots: { targeting: (i, fn) => fn(i), turnOrder: (i, fn) => fn(i), formula: (i, fn) => fn(i) },
    ai: (i, fn) => fn(i), defaultAi: searchAi,
  })
}
