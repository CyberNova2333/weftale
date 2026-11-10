// 原创合成技能：战斗内 ID 与养成稳定 ID 有意不同。
import type { ActiveSkill, EncounterData, UnitData } from '../../src/core/battle/pack/data'
import { UNITS } from './battle-pack'

export const grownSkill: ActiveSkill = {
  id: 'burst', name: '鼓舞', cooldown: 8, target: 'self',
  effects: [{ effect: 'buff', stat: 'atk', value: 0.1, turns: 3, to: 'self' }],
  growth: { target: 'demo:hero', skill: 'demo:focus', levels: {
    1: { cooldown: 4, effects: [{ effect: 'buff', stat: 'atk', value: 0.2, turns: 3, to: 'self' }] },
    2: { cooldown: 2, effects: [{ effect: 'buff', stat: 'atk', value: 0.4, turns: 3, to: 'self' }] },
  } },
}
export const grownUnit: UnitData = { ...UNITS['test:ember']!, skills: [grownSkill] }
export const skillEncounter: EncounterData = { ruleset: 'test:rules', formation: 'test:plain',
  allies: [{ unit: 'test:ember', cell: 4 }], enemies: [{ unit: 'test:ember', cell: 4 }] }
