// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 内置战斗包作为 battle:disc-policy@1 的默认条目（设计文稿附录 D Q93、Q96）：规则管线的规则项与开局。
// validate 阶段整组校验；resolve 阶段依次是我方出卡（AUTO 时在管线内选择，Q111）、敌方回合、回合结算；settle 阶段给出结果与统计。
// 每个规则项都在状态副本上结算后交回新状态，框架校验整个返回值后一次提交（Q93 原子提交）。
import { nextRandom } from '../../../shared/random'
import { RulePipeline } from '../../../shared/rule-pipeline'
import type { BattleAction, BattleData, BattleFrame } from '../runtime'
import { validateEncounterData, type EncounterData } from './data'
import { checkPicks, deal, enemyPhase, enemySettle, isAuto, playTurn, roundEnd, type Ai, type AiInput, type Engine, type Slots } from './engine'
import { decideAuto } from './auto'
import { readSkillAction, triggerPassives, useSkill } from './skills'
import { setupState, sideOf, type Lookup, type PackState } from './state'
import { applySequenceContext, continuationOf, resolveSequence } from './sequence'
import type { SequenceContext } from '../sequence'
import type { Encounter } from '../command'
import type { GrowthUnitResolver } from './growth'

export interface PackDeps {
  readonly lookup: Lookup
  readonly growth?: GrowthUnitResolver
  readonly encounter?: (id: string) => Encounter | undefined
  readonly slots: Slots
  /** 经 battle:ai@1 的当前条目决定；没有条目时用 impl。 */
  readonly ai: (input: AiInput, impl: Ai) => unknown
  readonly defaultAi: Ai
}

const PHASES = ['validate', 'resolve', 'settle'] as const

/** 状态副本上的引擎。 */
const engineOf = (frame: BattleFrame, deps: PackDeps): Engine => ({
  state: structuredClone(frame.data) as unknown as PackState,
  random: frame.random.state,
  expected: false,
  slots: deps.slots,
  ai: deps.ai,
  defaultAi: deps.defaultAi,
})
const frameFrom = (e: Engine, previous: BattleFrame): BattleFrame => ({
  ...previous,
  data: e.state as unknown as BattleData,
  random: { algorithm: 'mulberry32', state: e.random },
})

export function createPipeline(deps: PackDeps): RulePipeline<BattleFrame, BattleAction, BattleData> {
  const p = new RulePipeline<BattleFrame, BattleAction, BattleData>(PHASES)
  p.register({
    id: 'pack:check',
    phase: 'validate',
    run: ({ state, action }) => {
      const data = state.data as unknown as PackState
      if (data.outcome) throw new Error('战斗已结束')
      if (action.kind === 'immediate') readSkillAction(data, action.action, 'ally')
      else {
        if (data.allyControl === 'auto' && !isAuto(action.actions)) throw new Error('AUTO 遭遇须由规则管线选择整组出卡')
        checkPicks(data, action.actions)
      }
      return undefined
    },
  })
  p.register({
    id: 'pack:player',
    phase: 'resolve',
    priority: 0,
    run: ({ state, action }) => {
      const e = engineOf(state, deps)
      e.state.log = []
      if (action.kind === 'immediate') useSkill(e, readSkillAction(e.state, action.action, 'ally'))
      else playTurn(e, (e.state.allyControl === 'auto' ? decideAuto(e) : action.actions) as never)
      return { state: frameFrom(e, state) }
    },
  })
  p.register({
    id: 'pack:enemy',
    phase: 'resolve',
    priority: 10,
    run: ({ state, action }) => {
      if (action.kind === 'immediate') return undefined
      const e = engineOf(state, deps)
      enemySettle(e)
      if (!e.state.outcome) enemyPhase(e)
      return { state: frameFrom(e, state) }
    },
  })
  p.register({
    id: 'pack:round-end',
    phase: 'resolve',
    priority: 20,
    run: ({ state, action }) => {
      if (action.kind === 'immediate') return undefined
      const e = engineOf(state, deps)
      roundEnd(e)
      return { state: frameFrom(e, state) }
    },
  })
  p.register({
    id: 'pack:victory',
    phase: 'settle',
    run: ({ state }) => {
      const data = state.data as unknown as PackState
      if (!data.outcome) return undefined
      const survivors = (side: 'ally' | 'enemy') => sideOf(data, side).map((u) => u.ref)
      return { state: { ...state, result: { outcome: data.outcome, turns: data.turn, survivors: { allies: survivors('ally'), enemies: survivors('enemy') }, stats: structuredClone(data.stats), continuation: continuationOf(data) } } }
    },
  })
  return p
}

/** 开局（Q96、Q111）：校验遭遇与可选续接，再复制单位、规则表与阵形；续接先于开战效果和发牌。 */
export function setupBattle(data: unknown, seed: number, deps: PackDeps, context?: SequenceContext): { data: BattleData; seed: number } {
  const problem = validateEncounterData(data)
  if (problem) throw new Error(`遭遇数据不合格：${problem}`)
  const encounter = data as EncounterData
  const state = setupState(encounter, deps.lookup, deps.growth?.(encounter))
  applySequenceContext(state, context)
  const e: Engine = { state, random: nextRandom(seed).state, expected: false, slots: deps.slots, ai: deps.ai, defaultAi: deps.defaultAi }
  e.state.turn = 1
  // 一起结算时双方计数相同；双方分开结算时敌方从 0 起，我方出手完毕后由它先结算（Q99）
  e.state.enemyTurn = state.ruleset.status.settle === 'split' ? 0 : 1
  e.state.log = [{ t: 'turn', turn: 1 }]
  for (const owner of e.state.units) triggerPassives(e, owner, 'battle-start', { target: owner.id, targets: [owner.id] })
  deal(e)
  return { data: e.state as unknown as BattleData, seed: e.random }
}
