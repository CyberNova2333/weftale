// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置战斗包的回合流程（设计文稿附录 D Q93、Q94、Q96、Q99、Q100、Q109）：
// 发卡、整组校验与出卡（三连与独奏、接力、必杀）、敌方回合、回合结算与胜负。一击的结算在 strike.ts，附带效果的施加在 apply.ts，
// 三个机制插槽的默认实现在 defaults.ts。全部在一份可变的工作副本上进行；随机数只取自 frame.random.state 这一条 mulberry32
// （推演模式取期望、不消耗随机数）。插槽的输出整份校验，不合格即抛错，由框架整次回滚（Q93）。
import type { BattleFrame } from '../runtime'
import type { TurnOrderInput, TargetingInput, FormulaInput } from '../mechanisms'
import type { DamageResolution } from '../damage'
import { readTurnOrder } from '../mechanisms'
import type { CardKind } from './data'
import { isRedraw, NO_HEAL } from './effects'
import { applyEffects } from './apply'
import { defaultTurnOrder } from './defaults'
import { addMp, adopt, chanceOf, frameOf, hurt, judge, log, mpRate, roll, shuffleTake, snapshot } from './kit'
import { resolveAttack } from './strike'
import { settleSkills, useSkill } from './skills'
import { alive, sideOf, unitOf, type CurrentAttack, type HandCard, type PackState, type Side, type UnitState } from './state'
import { controlled, counterOf, enhances, finisherSealed, has, poisonDamage, presence } from './status'

export { matchup, defaultTurnOrder, defaultTargeting, defaultFormula } from './defaults'
export { frameOf } from './kit'

type Targeted = { readonly target: string; readonly targetCell?: number }

/** 玩家的一张出卡：手牌里的第几张，或某单位的秘技／化身技；可指定目标、目标格与接力对象。 */
export type Pick =
  | (Targeted & { readonly hand: number; readonly relayTo?: string })
  | (Targeted & { readonly finisher: string })
  | (Targeted & { readonly avatar: string })

/** 敌方单位的一次出手（AI 从 options 里选）。 */
export type EnemyMove =
  | (Targeted & { readonly card: number })
  | (Targeted & { readonly finisher: true })
  | (Targeted & { readonly avatar: true })
  | { readonly skill: string; readonly target?: string }

/** 三个机制插槽（由规则包的创建方接上 MechanismSlot.run；默认实现见本文件末尾）。 */
export interface Slots {
  turnOrder(input: TurnOrderInput, impl: (input: TurnOrderInput) => unknown): unknown
  targeting(input: TargetingInput, impl: (input: TargetingInput) => unknown): unknown
  formula(input: FormulaInput, impl: (input: FormulaInput) => unknown): unknown
  /** 根插件接入当前伤害实现；单独运行规则包时仍使用内置公式。 */
  damage?(input: FormulaInput, expected: boolean): DamageResolution
}

/** AUTO 的一整组出卡；pass 只用于既有全员无法行动路径（Q111）。 */
export interface PlayerPlan { readonly picks: readonly (Pick | { readonly pass: true })[] }
export type AiAction = EnemyMove | PlayerPlan

export interface AiDecision { readonly action: AiAction; readonly random?: { readonly algorithm: 'mulberry32'; readonly state: number } }
interface AiBase {
  readonly frame: BattleFrame
  readonly side: Side
}
export interface EnemyAiInput extends AiBase {
  readonly side: 'enemy'
  readonly actor: string
  readonly options: readonly EnemyMove[]
  readonly preview: (move: EnemyMove) => PackState
}
export interface AllyAiInput extends AiBase {
  readonly side: 'ally'
  readonly options: readonly PlayerPlan[]
  readonly preview: (plan: PlayerPlan) => PackState
}
/** 敌方单次行动或 AUTO 的我方整组行动；两者都只读期望推演（Q111）。 */
export type AiInput = EnemyAiInput | AllyAiInput
export type Ai = (input: AiInput) => unknown

export interface Engine {
  state: PackState
  random: number
  readonly expected: boolean
  /** 仅 AUTO／AI 内部推演置 true：跳过不会消费的运行日志与状态指纹序列化（C-6）。 */
  readonly quiet?: boolean
  readonly slots: Slots
  readonly ai: (input: AiInput, impl: Ai) => unknown
  readonly defaultAi: Ai
}

// —— 发卡 ——

/** 按优先级选出至多 owners 个可行动的单位（被控制的不发，Q99），再从她们的卡里随机发 hand 张。 */
export function deal(e: Engine): void {
  const { deal: rule } = e.state.ruleset
  const units = sideOf(e.state, 'ally').filter((u) => !controlled(u))
  const priority = new Map(units.map((u) => [u.id, rule.priority]))
  for (const id of e.state.previous.owners) if (priority.has(id)) priority.set(id, 0)
  if (e.state.leader && priority.has(e.state.leader) && roll(e) < rule.leaderChance) priority.set(e.state.leader, priority.get(e.state.leader)! + 1)
  if (e.state.previous.solo && priority.has(e.state.previous.solo)) priority.set(e.state.previous.solo, -1)
  const levels = [...new Set(priority.values())].sort((a, b) => b - a)
  const chosen: string[] = []
  for (const level of levels) {
    if (chosen.length >= rule.owners) break
    const group = units.filter((u) => priority.get(u.id) === level).map((u) => u.id)
    chosen.push(...shuffleTake(e, group, rule.owners - chosen.length))
  }
  const pool: HandCard[] = chosen.flatMap((owner) => unitOf(e.state, owner)!.cards.map((_, card) => ({ owner, card })))
  e.state.hand = shuffleTake(e, pool, rule.hand)
  log(e, { t: 'deal', hand: e.state.hand })
}

const decided = (e: Engine): boolean => {
  if (sideOf(e.state, 'enemy').length === 0) e.state.outcome = 'win'
  else if (sideOf(e.state, 'ally').length === 0) e.state.outcome = 'lose'
  if (e.state.outcome && !e.state.log.some((l) => l.t === 'outcome')) log(e, { t: 'outcome', outcome: e.state.outcome })
  return e.state.outcome !== undefined
}

// —— 玩家的一组出卡 ——

const finisherCost = (e: Engine, u: UnitState, kind: 'finisher' | 'avatar') => Math.round((kind === 'avatar' ? e.state.ruleset.mp.avatarCost : e.state.ruleset.mp.finisherCost) * 10)
/** 该单位此刻能放的必杀：MP 够化身技且已解放即只能放化身技；被控制或秘技封印时都不能放（Q99）。 */
export function finisherKind(e: { state: PackState }, u: UnitState): 'finisher' | 'avatar' | undefined {
  if (!alive(u) || controlled(u) || finisherSealed(u)) return undefined
  const { mp } = e.state.ruleset
  if (u.avatar && u.mp10 >= Math.round(mp.avatarCost * 10)) return 'avatar'
  if (u.finisher && u.mp10 >= Math.round(mp.finisherCost * 10)) return 'finisher'
  return undefined
}

/** 按顺序选了这些卡之后各单位的接力槽（选中即变）：界面据此判断下一张能否接力。 */
export function gaugesAfter(state: PackState, picks: readonly Pick[]): Map<string, number> {
  const gauge = new Map(state.units.map((u) => [u.id, u.gauge]))
  const cap = state.ruleset.relayGauge
  for (const p of picks) {
    if (!('hand' in p)) continue
    const owner = state.hand[p.hand]?.owner
    if (owner === undefined) continue
    if (p.relayTo) {
      gauge.set(owner, 0)
      gauge.set(p.relayTo, Math.min(cap, (gauge.get(p.relayTo) ?? 0) + 1))
    } else {
      gauge.set(owner, Math.min(cap, (gauge.get(owner) ?? 0) + 1))
    }
  }
  return gauge
}

/** 我方全员被控制、手里没有卡时，这一回合只能空过：交只有这一项的一组（框架不收空的一组，Q71）。 */
export const PASS = Object.freeze({ pass: true as const })
/** AUTO 只是请求规则管线选择的标记，不包含玩家自行填写的出卡（Q111）。 */
export const AUTO = Object.freeze({ auto: true as const })
export const isAuto = (picks: readonly unknown[]) => picks.length === 1 && JSON.stringify(picks[0]) === JSON.stringify(AUTO)
export const mustPass = (state: PackState) => Array.isArray(state.hand) && state.hand.length === 0
const isPass = (picks: readonly unknown[]) => picks.length === 1 && JSON.stringify(picks[0]) === JSON.stringify(PASS)

/** 整组校验（validate 阶段）：不合格即抛错，整组不推进（Q71）。 */
export function checkPicks(state: PackState, picks: unknown): asserts picks is readonly Pick[] {
  if (!Array.isArray(picks)) throw new Error('一组须为数组')
  if (isAuto(picks)) {
    if (state.allyControl === 'auto') return
    throw new Error('当前遭遇未启用 AUTO')
  }
  if (mustPass(state)) {
    if (isPass(picks)) return
    throw new Error('我方无人能行动，这一回合只能空过（交 { pass: true }）')
  }
  if (picks.length !== 3) throw new Error('一组须恰好出 3 张')
  const usedHand = new Set<number>()
  const usedFinisher = new Set<string>()
  const gauge = new Map(state.units.map((u) => [u.id, u.gauge]))
  const enemies = new Set(sideOf(state, 'enemy').map((u) => u.id))
  for (const [i, pick] of (picks as unknown[]).entries()) {
    if (typeof pick !== 'object' || pick === null) throw new Error(`第 ${i + 1} 张须为对象`)
    const p = pick as Record<string, unknown>
    if (typeof p.target !== 'string' || !enemies.has(p.target)) throw new Error(`第 ${i + 1} 张的目标须为存活的敌方单位`)
    const target = unitOf(state, p.target)!
    if (p.targetCell !== undefined && (!Number.isInteger(p.targetCell) || (p.targetCell as number) < 0 || (p.targetCell as number) > 8 || !target.cells.includes(p.targetCell as number))) {
      throw new Error(`第 ${i + 1} 张的目标格须属于该单位的占位`)
    }
    if ('hand' in p) {
      if (!Number.isInteger(p.hand) || (p.hand as number) < 0 || (p.hand as number) >= state.hand.length) throw new Error(`第 ${i + 1} 张不在手牌里`)
      if (usedHand.has(p.hand as number)) throw new Error(`手牌第 ${(p.hand as number) + 1} 张重复出了`)
      usedHand.add(p.hand as number)
      const owner = unitOf(state, state.hand[p.hand as number]!.owner)!
      if (!alive(owner)) throw new Error(`第 ${i + 1} 张的原主已倒下`)
      if (controlled(owner)) throw new Error(`第 ${i + 1} 张的原主被控制，不能出卡`)
      if (p.relayTo !== undefined) {
        const to = typeof p.relayTo === 'string' ? unitOf(state, p.relayTo) : undefined
        if (!to || to.side !== 'ally' || !alive(to) || to.id === owner.id) throw new Error(`第 ${i + 1} 张的接力对象须为另一位存活的我方单位`)
        if (controlled(to)) throw new Error(`第 ${i + 1} 张的接力对象被控制，不能接力`)
        if (gauge.get(owner.id)! < state.ruleset.relayGauge) throw new Error(`第 ${i + 1} 张的原主接力槽未满，不能接力`)
        gauge.set(owner.id, 0)
        gauge.set(to.id, Math.min(state.ruleset.relayGauge, gauge.get(to.id)! + 1))
      } else {
        gauge.set(owner.id, Math.min(state.ruleset.relayGauge, gauge.get(owner.id)! + 1))
      }
      for (const k of Object.keys(p)) if (!['hand', 'target', 'targetCell', 'relayTo'].includes(k)) throw new Error(`第 ${i + 1} 张不认识的字段：${k}`)
    } else if ('finisher' in p || 'avatar' in p) {
      const kind = 'avatar' in p ? 'avatar' : 'finisher'
      const id = p[kind]
      const u = typeof id === 'string' ? unitOf(state, id) : undefined
      if (!u || u.side !== 'ally') throw new Error(`第 ${i + 1} 张的必杀须属于我方单位`)
      if (finisherKind({ state }, u) !== kind) throw new Error(`第 ${i + 1} 张：${u.name} 此刻不能放这一必杀`)
      if (usedFinisher.has(u.id)) throw new Error(`第 ${i + 1} 张：同一单位一回合只放一次必杀`)
      usedFinisher.add(u.id)
      for (const k of Object.keys(p)) if (![kind, 'target', 'targetCell'].includes(k)) throw new Error(`第 ${i + 1} 张不认识的字段：${k}`)
    } else {
      throw new Error(`第 ${i + 1} 张须为手牌、秘技或化身技`)
    }
  }
}

export function playTurn(e: Engine, picks: readonly Pick[]): void {
  const state = e.state
  if (isPass(picks)) {
    for (const u of sideOf(state, 'ally')) log(e, { t: 'skip', unit: u.id })
    state.previous = { owners: [] }
    state.hand = []
    return
  }
  // 每张卡的归属：普通卡归原主，接力卡两人共用，必杀不计入独奏
  const kinds: Array<CardKind | 'finisher' | 'avatar'> = []
  const shared: Array<Set<string>> = []
  for (const p of picks) {
    if ('hand' in p) {
      const h = state.hand[p.hand]!
      kinds.push(unitOf(state, h.owner)!.cards[h.card]!.kind)
      shared.push(new Set(p.relayTo ? [h.owner, p.relayTo] : [h.owner]))
    } else {
      kinds.push('finisher' in p ? 'finisher' : 'avatar')
      shared.push(new Set())
    }
  }
  const soloUnit = [...shared[0]!].find((id) => shared.every((s) => s.has(id)))
  const trio = kinds.every((k) => k === kinds[0]) && kinds[0] !== 'finisher' && kinds[0] !== 'avatar' ? kinds[0] as CardKind : undefined
  const combo = (soloUnit ? 1 : 0) + (trio ? 2 : 0)
  log(e, { t: 'combo', solo: !!soloUnit, ...(trio ? { trio } : {}) })
  const leadGather = kinds[0] === 'gather'
  // 选中时接力槽先变（发起方清零、接收方 +1；未接力的原主 +1）
  const owners: string[] = []
  for (const p of picks) {
    if (!('hand' in p)) continue
    const owner = unitOf(state, state.hand[p.hand]!.owner)!
    owners.push(owner.id)
    if (p.relayTo) {
      owner.gauge = 0
      const to = unitOf(state, p.relayTo)!
      to.gauge = Math.min(state.ruleset.relayGauge, to.gauge + 1)
      if (!e.expected) e.state.stats.relays += 1
      log(e, { t: 'relay', from: owner.id, to: to.id })
    } else {
      owner.gauge = Math.min(state.ruleset.relayGauge, owner.gauge + 1)
    }
  }
  if (trio === 'gather') for (const u of sideOf(state, 'ally')) addMp(e, u, Math.round(state.ruleset.mp.gatherTrio * 10))
  // 必杀先扣 MP（选中即消耗）
  for (const p of picks) {
    if ('finisher' in p) unitOf(state, p.finisher)!.mp10 -= finisherCost(e, unitOf(state, p.finisher)!, 'finisher')
    if ('avatar' in p) unitOf(state, p.avatar)!.mp10 -= finisherCost(e, unitOf(state, p.avatar)!, 'avatar')
  }
  let chain = -1
  for (const [position, p] of picks.entries()) {
    if (decided(e)) break
    const kind = kinds[position]!
    chain = kind === 'finisher' || kind === 'avatar' ? chain + 1 : -1
    let actor: UnitState
    let direction: CurrentAttack['direction']
    let relayDamage = 0
    let relayFrom: UnitState | undefined
    if ('hand' in p) {
      const h = state.hand[p.hand]!
      const owner = unitOf(state, h.owner)!
      actor = p.relayTo ? unitOf(state, p.relayTo)! : owner
      direction = owner.cards[h.card]!.direction
      // 接力时斜等同横、反斜等同纵
      if (p.relayTo && direction === 'slash') direction = 'row'
      if (p.relayTo && direction === 'backslash') direction = 'column'
      if (p.relayTo) {
        relayDamage = owner.relayDamage
        relayFrom = owner
      }
    } else {
      actor = unitOf(state, 'finisher' in p ? p.finisher : p.avatar)!
    }
    if (!alive(actor)) continue
    // 本组前几张给自己带来的控制（如秘技的副作用）会让后面轮到她的卡落空
    if (controlled(actor)) {
      log(e, { t: 'skip', unit: actor.id })
      continue
    }
    // 接力效果在接力成立时、打出这张卡之前给接收方（Q99）
    if (relayFrom) applyEffects(e, relayFrom, relayFrom.relayEffects, { receiver: actor.id }, 'relay')
    if (!e.expected && kind === 'finisher') e.state.stats.finishers += 1
    if (!e.expected && kind === 'avatar') e.state.stats.avatars += 1
    resolveAttack(e, { actor, kind, ...(direction ? { direction } : {}), target: p.target, ...(p.targetCell !== undefined ? { targetCell: p.targetCell } : {}), position, combo, chain, relayDamage, leadGather })
  }
  if (trio === 'build') {
    let extra = 0
    for (const id of new Set(owners)) {
      const owner = unitOf(state, id)!
      for (const { s } of enhances(owner, 'trio-build-plus')) extra += s.value * judge(e, chanceOf(s))
    }
    extra = Math.round(extra)
    for (const p of picks) {
      if (!('hand' in p)) continue
      const u = unitOf(state, p.relayTo ?? state.hand[p.hand]!.owner)!
      if (!alive(u)) continue
      u.stacks = Math.min(state.ruleset.build.maxStacks, u.stacks + state.ruleset.build.trioStacks + extra)
      log(e, { t: 'stacks', unit: u.id, stacks: u.stacks })
    }
  }
  state.previous = { owners: [...new Set(owners)], ...(soloUnit ? { solo: soloUnit } : {}) }
  state.hand = []
}

// —— 敌方回合 ——

/** 某敌方单位此刻的全部合法行动：五张卡 × 存活的我方单位，另加能放的必杀。 */
export function enemyOptions(state: PackState, actor: UnitState): EnemyMove[] {
  const targets = sideOf(state, 'ally').map((u) => u.id)
  const out: EnemyMove[] = []
  const special = finisherKind({ state }, actor)
  for (const target of targets) {
    if (special === 'avatar') out.push({ avatar: true, target })
    if (special === 'finisher') out.push({ finisher: true, target })
  }
  // 被控制或技能封印时没有主动技能可用（Q102、Q105）
  for (const skill of controlled(actor) || has(actor, ['skill-seal']) ? [] : actor.skills) {
    if (skill.remaining !== 0 || skill.effects.some(isRedraw)) continue
    if (skill.target === 'target') for (const u of state.units.filter(alive)) out.push({ skill: skill.id, target: u.id })
    else out.push({ skill: skill.id })
  }
  for (const [card] of actor.cards.entries()) for (const target of targets) out.push({ card, target })
  return out
}

/** 敌方单位按这一手出手（真实结算与 AI 推演共用）。 */
export function enemyAct(e: Engine, actor: UnitState, move: EnemyMove): void {
  if ('skill' in move) {
    useSkill(e, { unit: actor.id, skill: move.skill, ...(move.target === undefined ? {} : { target: move.target }) })
  } else if ('card' in move) {
    const card = actor.cards[move.card]!
    resolveAttack(e, { actor, kind: card.kind, ...(card.direction ? { direction: card.direction } : {}), target: move.target, ...(move.targetCell !== undefined ? { targetCell: move.targetCell } : {}), position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false })
  } else {
    const kind = 'avatar' in move ? 'avatar' : 'finisher'
    actor.mp10 -= finisherCost(e, actor, kind)
    resolveAttack(e, { actor, kind, target: move.target, ...(move.targetCell !== undefined ? { targetCell: move.targetCell } : {}), position: 0, combo: 0, chain: 0, relayDamage: 0, leadGather: false })
  }
}

/** 推演用轻量状态复制：保留只读 ruleset 与静态定义引用，仅复制可变战斗字段。 */
export function clonePackState(state: PackState, emptyLog = false): PackState {
  const units = new Array<UnitState>(state.units.length)
  for (let i = 0; i < state.units.length; i++) {
    const u = state.units[i]!
    units[i] = {
      ...u,
      skills: u.skills.length > 0 ? u.skills.map((s) => ({ ...s })) : [],
      statuses: u.statuses.length > 0 ? u.statuses.map((s) => ({ ...s })) : [],
    }
  }
  return {
    ...state,
    units,
    hand: state.hand,
    previous: state.previous,
    ...(state.current !== undefined ? { current: { ...state.current } } : {}),
    log: emptyLog ? [] : [...state.log],
    stats: state.stats,
  }
}

/** 推演时免去 ruleset 等静态数据及运行日志的重复深拷贝；真实结算仍交完整快照。 */
export const expectedFrame = (e: Engine): BattleFrame =>
  (e.expected ? frameOf(clonePackState(e.state, true), e.random) : snapshot(e))

/** 推演：在副本上按期望值走一遍，返回推演后的状态（不动真实状态与随机状态）。 */
export function previewMove(e: Engine, actorId: string, move: EnemyMove): PackState {
  const copy: Engine = { ...e, state: clonePackState(e.state, true), random: e.random, expected: true, quiet: true }
  enemyAct(copy, unitOf(copy.state, actorId)!, move)
  return copy.state
}

export function enemyPhase(e: Engine): void {
  const enemies = sideOf(e.state, 'enemy').map((u) => u.id)
  if (enemies.length === 0) return
  const orderInput: TurnOrderInput = { frame: expectedFrame(e), units: enemies }
  const order = readTurnOrder(orderInput, e.slots.turnOrder(orderInput, defaultTurnOrder))
  adopt(e, order.random)
  for (const id of order.order) {
    if (decided(e)) return
    const actor = unitOf(e.state, id)!
    if (!alive(actor)) continue
    if (controlled(actor)) {
      log(e, { t: 'skip', unit: id })
      continue
    }
    const options = enemyOptions(e.state, actor)
    if (options.length === 0) continue
    const input: AiInput = { frame: expectedFrame(e), side: 'enemy', actor: id, options, preview: (move: EnemyMove) => previewMove(e, id, move) }
    const decision = e.ai(input, e.defaultAi)
    const move = readMove(options, decision)
    adopt(e, (decision as AiDecision).random)
    enemyAct(e, actor, move)
  }
  decided(e)
}

/** AI 的输出须是 options 之一（与 Q94 同一纪律）。 */
function readMove(options: readonly EnemyMove[], decision: unknown): EnemyMove {
  if (typeof decision !== 'object' || decision === null) throw new Error('AI 的输出须为对象')
  const d = decision as Record<string, unknown>
  const move = options.includes(d.action as EnemyMove)
    ? (d.action as EnemyMove)
    : (() => {
        const key = JSON.stringify(d.action)
        return options.find((o) => JSON.stringify(o) === key)
      })()
  if (!move) throw new Error('AI 选的行动不在合法行动之内')
  if (d.random !== undefined) {
    const r = d.random as Record<string, unknown>
    if (typeof r !== 'object' || r === null || r.algorithm !== 'mulberry32' || !Number.isInteger(r.state) || (r.state as number) < 0 || (r.state as number) > 0xffff_ffff) {
      throw new Error('AI 交回的随机状态不合格')
    }
  }
  return move
}

// —— 回合结算（按 8 步依次触发） ——

/** 第 2 步：这些方施加的、计数已到期的增减益与异常消失。 */
function expire(e: Engine, by: readonly Side[]): void {
  for (const u of e.state.units) {
    if (!alive(u)) continue
    const kept = u.statuses.filter((s) => {
      // 生存已经触发后要留到本次回合结算的回血步骤，再按 Q100 消失。
      const activatedSurvive = s.effect === 'enhance' && s.key === 'survive' && s.activated
      return activatedSurvive || !(by.includes(s.by) && counterOf(e.state, s.by) >= s.expires)
    })
    if (kept.length === u.statuses.length) continue
    u.statuses = kept
    log(e, { t: 'status', unit: u.id, statuses: structuredClone(kept) })
  }
}

/**
 * 第 5、6 步：自动回复 HP（含已激活的生存回血，之后生存消失；拘束、诅咒、幻惑与 HP 回复禁止期间不回）与自动回复 MP（MP 回复禁止期间不回）。
 * 被控制与否不影响；非必定的逐条判定后相加。
 */
function regen(e: Engine, sides: readonly Side[]): void {
  const rules = e.state.ruleset
  for (const u of e.state.units) {
    if (!alive(u) || !sides.includes(u.side)) continue
    // enhances() 同时处理受控单位的来源限制、次数耗尽和推演权重。
    const sum = (kind: string) => enhances(u, kind).reduce((acc, { s }) => acc + s.value * judge(e, chanceOf(s)), 0)
    let ratio = sum('regen-hp')
    const before = u.statuses.length
    for (const s of u.statuses) if (s.effect === 'enhance' && s.key === 'survive' && s.activated) ratio += s.value
    u.statuses = u.statuses.filter((s) => !(s.effect === 'enhance' && s.key === 'survive' && s.activated))
    if (u.statuses.length !== before) log(e, { t: 'status', unit: u.id, statuses: structuredClone(u.statuses) })
    const hpRecovery = 1 - presence(u, NO_HEAL)
    if (ratio > 0 && hpRecovery > 0) {
      const old = u.hp
      u.hp = Math.min(u.maxHp, u.hp + Math.round(ratio * u.maxHp * hpRecovery))
      if (u.hp > old) log(e, { t: 'heal', unit: u.id, amount: u.hp - old })
    }
    const mp = sum('regen-mp')
    const mpRecovery = 1 - presence(u, ['no-mp-recovery'])
    if (mp > 0 && mpRecovery > 0) addMp(e, u, Math.floor(mp * 10 * mpRate(rules, u) * mpRecovery))
  }
}

/** 第 7 步：这些方的单位结算毒系伤害（不经伤害插槽，也不吃受伤害上升）。 */
function poisonTick(e: Engine, sides: readonly Side[]): void {
  for (const u of e.state.units) {
    if (!alive(u) || !sides.includes(u.side)) continue
    const amount = poisonDamage(u, e.state.ruleset)
    if (amount > 0) hurt(e, u, amount, 'poison')
  }
}

/** 双方分开结算时，我方出手完毕后由敌方先结算（Q99）；一起结算时什么也不做。 */
export function enemySettle(e: Engine): void {
  if (e.state.ruleset.status.settle !== 'split' || decided(e)) return
  e.state.enemyTurn += 1
  expire(e, ['enemy'])
  settleSkills(e, ['enemy'])
  regen(e, ['enemy'])
  poisonTick(e, ['enemy'])
  decided(e)
}

/** 回合结算：计数 +1 → 到期消失 → 回合被动与冷却 → 冷却加速 → 自动回复 → 毒系伤害 → 判回合上限 → 发下一手。一起结算时双方同时进行；分开结算时只结算我方。 */
export function roundEnd(e: Engine): void {
  if (decided(e)) return
  const sides: Side[] = e.state.ruleset.status.settle === 'split' ? ['ally'] : ['ally', 'enemy']
  e.state.turn += 1
  if (sides.includes('enemy')) e.state.enemyTurn += 1
  expire(e, sides)
  settleSkills(e, sides)
  regen(e, sides)
  poisonTick(e, sides)
  if (decided(e)) return
  if (e.state.turnLimit !== undefined && e.state.turn > e.state.turnLimit) {
    e.state.outcome = e.state.onTurnLimit ?? 'lose'
    log(e, { t: 'outcome', outcome: e.state.outcome })
    return
  }
  log(e, { t: 'turn', turn: e.state.turn })
  deal(e)
}
