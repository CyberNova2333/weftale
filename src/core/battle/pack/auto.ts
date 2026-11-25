// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// C5 AUTO（Q111）：我方整组候选、只读期望推演与 AI 随机状态交接；不改变普通人工提交。
import type { AiDecision, AiInput, Engine, Pick, PlayerPlan } from './engine'
import { checkPicks, clonePackState, enemyPhase, enemySettle, finisherKind, mustPass, playTurn, roundEnd } from './engine'
import { adopt, snapshot } from './kit'
import { alive, sideOf, type HandCard, type LogEntry, type PackState, type UnitState } from './state'
import { controlled } from './status'

/** 稳定枚举所有合法整组；不设置隐藏的数量上限或概率。 */
export function autoOptions(state: PackState): PlayerPlan[] {
  if (mustPass(state)) return [{ picks: [{ pass: true }] }]
  const targets = sideOf(state, 'enemy').flatMap((unit) => unit.cells.map((cell) => ({
    target: unit.id,
    ...(unit.cells.length > 1 ? { targetCell: cell } : {}),
  })))
  if (targets.length === 0) return []
  const allyList = sideOf(state, 'ally')
  const unitById = new Map(state.units.map((u) => [u.id, u]))
  const activeAllies = allyList.filter((unit) => !controlled(unit)).map((unit) => unit.id)
  const relayOptions = new Map<string, readonly (string | undefined)[]>()
  for (const owner of activeAllies) {
    relayOptions.set(owner, [undefined, ...activeAllies.filter((id) => id !== owner)])
  }
  const hasInvalidHand = state.hand.some((h) => {
    const owner = unitById.get(h.owner)
    return !owner || !alive(owner) || controlled(owner)
  })
  const specials = allyList.flatMap((unit) => {
    const kind = finisherKind({ state }, unit)
    return kind ? [{ id: unit.id, kind }] : []
  })
  const relayCap = state.ruleset.relayGauge
  const gauge = new Map(state.units.map((u) => [u.id, u.gauge]))
  const options: PlayerPlan[] = []
  const usedHand = new Array<boolean>(state.hand.length).fill(false)
  const usedSpecial = new Array<boolean>(specials.length).fill(false)
  const picks: Pick[] = []

  const visit = () => {
    if (picks.length === 3) {
      if (hasInvalidHand) checkPicks(state, picks)
      options.push({ picks: [...picks] })
      return
    }
    for (let hand = 0; hand < state.hand.length; hand++) {
      if (usedHand[hand]) continue
      usedHand[hand] = true
      const owner = state.hand[hand]!.owner
      const prevOwnerGauge = gauge.get(owner) ?? 0
      const relays = prevOwnerGauge >= relayCap
        ? (relayOptions.get(owner) ?? [undefined])
        : ([undefined] as const)
      for (const relayTo of relays) {
        const prevTargetGauge = relayTo !== undefined ? (gauge.get(relayTo) ?? 0) : 0
        if (relayTo !== undefined) {
          gauge.set(owner, 0)
          gauge.set(relayTo, Math.min(relayCap, prevTargetGauge + 1))
        } else {
          gauge.set(owner, Math.min(relayCap, prevOwnerGauge + 1))
        }
        for (const target of targets) {
          picks.push({ hand, ...target, ...(relayTo !== undefined ? { relayTo } : {}) })
          visit()
          picks.pop()
        }
        gauge.set(owner, prevOwnerGauge)
        if (relayTo !== undefined) gauge.set(relayTo, prevTargetGauge)
      }
      usedHand[hand] = false
    }
    for (let s = 0; s < specials.length; s++) {
      if (usedSpecial[s]) continue
      usedSpecial[s] = true
      const spec = specials[s]!
      const base = spec.kind === 'avatar' ? { avatar: spec.id } : { finisher: spec.id }
      for (const target of targets) {
        picks.push({ ...base, ...target })
        visit()
        picks.pop()
      }
      usedSpecial[s] = false
    }
  }
  visit()
  return options
}

interface CachedPostEnemy {
  readonly turn: number
  readonly enemyTurn: number
  readonly outcome: PackState['outcome']
  readonly random: number
  readonly hand: readonly HandCard[]
  readonly previous: PackState['previous']
  readonly units: ReadonlyArray<{
    readonly hp: number
    readonly mp10: number
    readonly stacks: number
    readonly gauge: number
    readonly skillRemaining: ReadonlyArray<number | 'pending'>
    readonly statuses: UnitState['statuses']
  }>
  readonly log: readonly LogEntry[]
}

function postPlayerKey(copy: Engine): string {
  const st = copy.state
  return JSON.stringify([
    st.turn,
    st.enemyTurn,
    st.outcome ?? null,
    copy.random,
    st.previous.solo ?? null,
    st.previous.owners,
    st.units.map((u) => [u.hp, u.mp10, u.stacks, u.gauge, u.skills.map((s) => s.remaining), u.statuses]),
  ])
}

/** 与真实提交相同地走我方、敌方结算／行动和回合结束，但只在副本上取期望；同后手态复用敌方与回合结算推演。 */
function previewAuto(e: Engine, plan: PlayerPlan, cache?: Map<string, CachedPostEnemy>): PackState {
  const copy: Engine = { ...e, state: clonePackState(e.state, true), expected: true }
  playTurn(copy, plan.picks as readonly Pick[])
  enemySettle(copy)
  if (!cache) {
    if (!copy.state.outcome) enemyPhase(copy)
    roundEnd(copy)
    return copy.state
  }
  const key = postPlayerKey(copy)
  const hit = cache.get(key)
  if (hit) {
    copy.state.turn = hit.turn
    copy.state.enemyTurn = hit.enemyTurn
    copy.state.outcome = hit.outcome
    copy.random = hit.random
    copy.state.hand = [...hit.hand]
    copy.state.previous = { owners: [...hit.previous.owners], ...(hit.previous.solo !== undefined ? { solo: hit.previous.solo } : {}) }
    for (let i = 0; i < copy.state.units.length; i++) {
      const target = copy.state.units[i]!
      const saved = hit.units[i]!
      target.hp = saved.hp
      target.mp10 = saved.mp10
      target.stacks = saved.stacks
      target.gauge = saved.gauge
      for (let j = 0; j < target.skills.length; j++) target.skills[j]!.remaining = saved.skillRemaining[j]!
      target.statuses = saved.statuses.map((s) => ({ ...s }))
    }
    copy.state.log.push(...hit.log)
    return copy.state
  }
  const baseLog = copy.state.log.length
  if (!copy.state.outcome) enemyPhase(copy)
  roundEnd(copy)
  cache.set(key, {
    turn: copy.state.turn,
    enemyTurn: copy.state.enemyTurn,
    outcome: copy.state.outcome,
    random: copy.random,
    hand: [...copy.state.hand],
    previous: { owners: [...copy.state.previous.owners], ...(copy.state.previous.solo !== undefined ? { solo: copy.state.previous.solo } : {}) },
    units: copy.state.units.map((u) => ({
      hp: u.hp,
      mp10: u.mp10,
      stacks: u.stacks,
      gauge: u.gauge,
      skillRemaining: u.skills.map((s) => s.remaining),
      statuses: u.statuses.map((s) => ({ ...s })),
    })),
    log: copy.state.log.slice(baseLog),
  })
  return copy.state
}

/** 在规则管线内选择 AUTO 行动；随机状态只有校验通过才并入（Q93／Q111）。 */
export function decideAuto(e: Engine): PlayerPlan['picks'] {
  const options = autoOptions(e.state)
  if (options.length === 0) throw new Error('AUTO 没有合法的整组行动')
  const cache = new Map<string, CachedPostEnemy>()
  const input: AiInput = { frame: snapshot(e), side: 'ally', options, preview: (plan) => previewAuto(e, plan, cache) }
  const decision = e.ai(input, e.defaultAi)
  if (typeof decision !== 'object' || decision === null) throw new Error('AUTO 的 AI 输出须为对象')
  const output = decision as AiDecision
  const plan = options.includes(output.action as PlayerPlan)
    ? (output.action as PlayerPlan)
    : options.find((option) => JSON.stringify(option) === JSON.stringify(output.action))
  if (!plan) throw new Error('AUTO 的 AI 选的行动不在合法候选之内')
  const random = output.random
  if (random !== undefined && (typeof random !== 'object' || random === null || random.algorithm !== 'mulberry32' || !Number.isInteger(random.state) || random.state < 0 || random.state > 0xffff_ffff)) {
    throw new Error('AUTO 的 AI 交回的随机状态不合格')
  }
  adopt(e, random)
  return plan.picks
}
