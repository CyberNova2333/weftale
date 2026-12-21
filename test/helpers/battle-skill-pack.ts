import type { EncounterData, UnitData } from '../../src/core/battle/pack/data'
import type { DiscPolicy } from '../../src/core/battle/index'
import type { SequenceContext } from '../../src/core/battle/sequence'
import type { Harness } from './kernel-harness'
import { baseManifest, makeUnit } from './packs'
import { RULESET, UNITS } from './battle-pack'
import { grownUnit, skillEncounter } from './battle-skill-growth'

export async function loadBattleSkills(h: Harness, unit: UnitData = grownUnit, extra: Record<string, string> = {}, flagNamespaces: string[] = []) {
  const entry = (value: unknown) => JSON.stringify({ value })
  const files = await makeUnit({ ...baseManifest, id: 'demo.skill-battle', kind: 'datapack', ir: '^1', ...(flagNamespaces.length ? { flagNamespaces } : {}) }, {
    'data/battle/rulesets/test/rules.json': entry(RULESET),
    'data/battle/formations/test/plain.json': entry({ cells: {} }),
    'data/battle/units/test/ember.json': entry(unit),
    'data/battle/units/test/slime.json': entry(UNITS['test:slime']),
    ...extra,
  })
  const outcomes = await h.control.load({ form: 'builtin', source: { files } })
  if (outcomes[0]?.status !== 'loaded') throw new Error(`战斗技能夹具装载失败：${JSON.stringify(outcomes)}`)
  const policy = (h.root.get('battle:disc-policy@1') as { current(): { impl: DiscPolicy } }).current().impl
  return (encounter: EncounterData = skillEncounter, context?: SequenceContext) => policy.setup!(encounter, 67, context)
}
