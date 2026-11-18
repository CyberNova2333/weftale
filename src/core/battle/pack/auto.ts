// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// C5 AUTO（Q111）：我方整组候选、只读期望推演与 AI 随机状态交接；不改变普通人工提交。
import type { AiDecision, AiInput, Engine, Pick, PlayerPlan } from './engine'
import { checkPicks, enemyPhase, enemySettle, finisherKind, gaugesAfter, mustPass, playTurn, roundEnd } from './engine'
import { adopt, snapshot } from './kit'
import { sideOf, type PackState } from './state'
import { controlled } from './status'

/** 稳定枚举所有合法整组；不设置隐藏的数量上限或概率。 */
export function autoOptions(state: PackState): PlayerPlan[] {
  if (mustPass(state)) return [{ picks: [{ pass: true }] }]
  const targets = sideOf(state, 'enemy').flatMap((unit) => unit.cells.map((cell) => ({
    target: unit.id,
    ...(unit.cells.length > 1 ? { targetCell: cell } : {}),
  })))
  const options: PlayerPlan[] = []
  const usedHand = new Set<number>()
  const usedSpecial = new Set<string>()
  const visit = (picks: readonly Pick[]) => {
    if (picks.length === 3) {
      checkPicks(state, picks)
      options.push({ picks })
      return
    }
    for (const [hand] of state.hand.entries()) {
      if (usedHand.has(hand)) continue
      usedHand.add(hand)
      const owner = state.hand[hand]!.owner
      const relays: (string | undefined)[] = (gaugesAfter(state, picks).get(owner) ?? 0) >= state.ruleset.relayGauge
        ? [undefined, ...sideOf(state, 'ally').filter((unit) => unit.id !== owner && !controlled(unit)).map((unit) => unit.id)]
        : [undefined]
      for (const target of targets) for (const relayTo of relays) {
        visit([...picks, { hand, ...target, ...(relayTo !== undefined ? { relayTo } : {}) }])
      }
      usedHand.delete(hand)
    }
    for (const unit of sideOf(state, 'ally')) {
      if (usedSpecial.has(unit.id)) continue
      const kind = finisherKind({ state }, unit)
      if (!kind) continue
      usedSpecial.add(unit.id)
      for (const target of targets) {
        const special = kind === 'avatar' ? { avatar: unit.id } : { finisher: unit.id }
        visit([...picks, { ...special, ...target }])
      }
      usedSpecial.delete(unit.id)
    }
  }
  visit([])
  return options
}

/** 与真实提交相同地走我方、敌方结算／行动和回合结束，但只在副本上取期望。 */
function previewAuto(e: Engine, plan: PlayerPlan): PackState {
  const copy: Engine = { ...e, state: structuredClone(e.state), expected: true }
  copy.state.log = []
  playTurn(copy, plan.picks as readonly Pick[])
  enemySettle(copy)
  if (!copy.state.outcome) enemyPhase(copy)
  roundEnd(copy)
  return copy.state
}

/** 在规则管线内选择 AUTO 行动；随机状态只有校验通过才并入（Q93／Q111）。 */
export function decideAuto(e: Engine): PlayerPlan['picks'] {
  const options = autoOptions(e.state)
  if (options.length === 0) throw new Error('AUTO 没有合法的整组行动')
  const input: AiInput = { frame: snapshot(e), side: 'ally', options, preview: (plan) => previewAuto(e, plan) }
  const decision = e.ai(input, e.defaultAi)
  if (typeof decision !== 'object' || decision === null) throw new Error('AUTO 的 AI 输出须为对象')
  const output = decision as AiDecision
  const plan = options.find((option) => JSON.stringify(option) === JSON.stringify(output.action))
  if (!plan) throw new Error('AUTO 的 AI 选的行动不在合法候选之内')
  const random = output.random
  if (random !== undefined && (typeof random !== 'object' || random === null || random.algorithm !== 'mulberry32' || !Number.isInteger(random.state) || random.state < 0 || random.state > 0xffff_ffff)) {
    throw new Error('AUTO 的 AI 交回的随机状态不合格')
  }
  adopt(e, random)
  return plan.picks
}
