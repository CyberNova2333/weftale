// 内置战斗包的结算（设计文稿附录 D Q93、Q94、Q96、Q99；草案「Battle 纵切片」§4、§10，规则依据外部作品中文 Wiki）：
// 发卡、出卡（聚能／贯穿／蓄势）、MP、三连与独奏、接力、秘技与化身技、属性、伤害、增减益与异常、敌方回合与回合结算。
// 全部在一份可变的工作副本上进行；随机数只取自 frame.random.state 这一条 mulberry32（推演模式取期望、不消耗随机数）。
// 行动顺序、目标与伤害经三个机制插槽（Q94），插槽的输出整份校验，不合格即抛错，由框架整次回滚（Q93）。
import { nextRandom } from '../../../shared/random'
import type { BattleData, BattleFrame } from '../runtime'
import type { BattleEvent, FormulaInput, TargetingInput, TurnOrderInput } from '../mechanisms'
import { readEvents, readTargets, readTurnOrder } from '../mechanisms'
import type { CardKind, Element, Ruleset } from './data'
import { POISONS, type Effect, type Recipient } from './effects'
import { alive, sideOf, unitOf, type CurrentAttack, type HandCard, type LogEntry, type PackState, type Side, type UnitState } from './state'
import {
  atkRate, controlled, counterOf, defRate, elementWeakness, exposedRate, finisherSealed, missChance, missRolls, poisonDamage, stat, weakBonus,
} from './status'

/** 玩家的一张出卡：手牌里的第几张，或某单位的秘技／化身技；可指定目标与接力对象。 */
export type Pick =
  | { readonly hand: number; readonly target: string; readonly relayTo?: string }
  | { readonly finisher: string; readonly target: string }
  | { readonly avatar: string; readonly target: string }

/** 敌方单位的一次出手（AI 从 options 里选）。 */
export type EnemyMove =
  | { readonly card: number; readonly target: string }
  | { readonly finisher: true; readonly target: string }
  | { readonly avatar: true; readonly target: string }

/** 三个机制插槽（由规则包的创建方接上 MechanismSlot.run；默认实现见本文件末尾）。 */
export interface Slots {
  turnOrder(input: TurnOrderInput, impl: (input: TurnOrderInput) => unknown): unknown
  targeting(input: TargetingInput, impl: (input: TargetingInput) => unknown): unknown
  formula(input: FormulaInput, impl: (input: FormulaInput) => unknown): unknown
}

export interface AiDecision { readonly action: EnemyMove; readonly random?: { readonly algorithm: 'mulberry32'; readonly state: number } }
export interface AiInput {
  readonly frame: BattleFrame
  readonly actor: string
  readonly options: readonly EnemyMove[]
  /** 只读推演：在状态副本上按期望值走一遍这个行动，返回推演后的状态（不动真实状态与随机状态）。 */
  readonly preview: (move: EnemyMove) => PackState
}
export type Ai = (input: AiInput) => unknown

export interface Engine {
  state: PackState
  random: number
  readonly expected: boolean
  readonly slots: Slots
  readonly ai: (input: AiInput, impl: Ai) => unknown
  readonly defaultAi: Ai
}

const BEATS: Readonly<Record<Element, readonly Element[]>> = {
  fire: ['wood'], wood: ['water'], water: ['fire'], light: ['dark'], dark: ['light'], none: [],
}

/** 克制 1、被克 −1、无关 0。 */
export const matchup = (attacker: Element, defender: Element) => (BEATS[attacker].includes(defender) ? 1 : BEATS[defender].includes(attacker) ? -1 : 0)

const opposite = (side: Side): Side => (side === 'ally' ? 'enemy' : 'ally')
const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v))

const roll = (e: Engine): number => {
  const r = nextRandom(e.random)
  e.random = r.state
  return r.value
}

/** 交给机制插槽与 AI 的只读快照：带上当前这一击（Q94 的 frame）。 */
export const frameOf = (state: PackState, random: number): BattleFrame => ({
  data: state as unknown as BattleData,
  random: { algorithm: 'mulberry32', state: random },
})
const snapshot = (e: Engine): BattleFrame => structuredClone(frameOf(e.state, e.random))
const log = (e: Engine, entry: LogEntry) => { e.state.log.push(entry) }
const adopt = (e: Engine, random: { state: number } | undefined) => { if (random) e.random = random.state }

/** MP 获得量的倍率＝1 ＋ MP 获得量 ＋ MP 达到秘技消耗以上时的 MP 获得量（「MP计算公式」页；聚能三连的固定 MP 不吃）。 */
function mpRate(rules: Ruleset, u: UnitState): number {
  const high = u.mp10 >= Math.round(rules.mp.finisherCost * 10) ? stat(u, 'mp-gain-high', rules) : 0
  return Math.max(0, 1 + stat(u, 'mp-gain', rules) + high)
}

const addMp = (e: Engine, unit: UnitState, mp10: number) => {
  if (mp10 <= 0 || !alive(unit)) return
  const before = unit.mp10
  unit.mp10 = Math.min(unit.mpCap10, unit.mp10 + mp10)
  if (unit.mp10 !== before) log(e, { t: 'mp', unit: unit.id, mp10: unit.mp10 })
}

/** 掉血：倒下时身上的状态一并清空。 */
function hurt(e: Engine, target: UnitState, amount: number, source?: 'poison'): void {
  target.hp = Math.max(0, target.hp - amount)
  log(e, { t: 'damage', target: target.id, amount, ...(source ? { source } : {}) })
  if (!alive(target)) {
    target.statuses = []
    log(e, { t: 'down', unit: target.id })
  }
}

// —— 发卡（「行动盘」页「盘的分发机制」） ——

function shuffleTake<T>(e: Engine, items: readonly T[], count: number): T[] {
  const pool = [...items]
  const out: T[] = []
  while (out.length < count && pool.length) out.push(pool.splice(Math.floor(roll(e) * pool.length), 1)[0]!)
  return out
}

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

// —— 附带效果（Q99） ——

interface EffectContext {
  /** 指定目标（重定向之后）。 */
  readonly target?: string
  /** 这一击打到的全部目标。 */
  readonly targets?: readonly string[]
  /** 接力接收方。 */
  readonly receiver?: string
}

function recipients(e: Engine, source: UnitState, to: Recipient, ctx: EffectContext): UnitState[] {
  const pick = (ids: readonly (string | undefined)[]) => ids.map((id) => (id === undefined ? undefined : unitOf(e.state, id))).filter((u): u is UnitState => !!u && alive(u))
  switch (to) {
    case 'self': return pick([source.id])
    case 'target': return pick([ctx.target])
    case 'targets': return pick(ctx.targets ?? [])
    case 'allies': return sideOf(e.state, source.side)
    case 'enemies': return sideOf(e.state, opposite(source.side))
    case 'receiver': return pick([ctx.receiver])
  }
}

/**
 * 按列表顺序施加效果：持续回合按施加方的回合计数（施加时记下到期的计数）。
 * 异常的成功率＝chance − 目标的异常耐性（「伤害公式」页叠加规则）；真实结算掷骰，推演按成功率折算为 weight。
 */
function applyEffects(e: Engine, source: UnitState, effects: readonly Effect[], ctx: EffectContext, only?: (effect: Effect) => boolean): void {
  const rules = e.state.ruleset
  const changed: UnitState[] = []
  const expires = (turns: number) => counterOf(e.state, source.side) + turns
  for (const effect of effects) {
    if (only && !only(effect)) continue
    for (const u of recipients(e, source, effect.to, ctx)) {
      if (effect.effect === 'ailment') {
        const p = Math.min(1, Math.max(0, (effect.chance ?? 1) - stat(u, 'resist', rules)))
        let weight: number | undefined
        if (p <= 0 || (!e.expected && p < 1 && !(roll(e) < p))) {
          if (!e.expected) log(e, { t: 'resist', unit: u.id, kind: effect.kind })
          continue
        }
        if (e.expected && p < 1) weight = p
        const value = effect.kind === 'weak' ? effect.value! : POISONS.includes(effect.kind) ? effect.value ?? rules.status.poison[effect.kind as 'poison' | 'burn' | 'curse'] : 0
        u.statuses.push({ effect: 'ailment', key: effect.kind, value, by: source.side, expires: expires(effect.turns), ...(weight !== undefined ? { weight } : {}) })
      } else {
        u.statuses.push({ effect: effect.effect, key: effect.stat, value: effect.value, by: source.side, expires: expires(effect.turns) })
      }
      if (!changed.includes(u)) changed.push(u)
    }
  }
  for (const u of changed) log(e, { t: 'status', unit: u.id, statuses: structuredClone(u.statuses) })
}

// —— 一击的结算 ——

interface Attack {
  readonly actor: UnitState
  readonly kind: CurrentAttack['kind']
  readonly direction?: CurrentAttack['direction']
  readonly target: string
  readonly position: number
  readonly combo: number
  readonly chain: number
  readonly relayDamage: number
  /** 首张为聚能时每张都加的 MP（十倍整数）。 */
  readonly leadGather: boolean
}

/**
 * 攻击 MP（「MP计算公式」页）：floor(floor(round(单卡原始 MP × 聚能 MP) × 蓄势倍率) × 攻击 MP 率 × MP 获得量)，
 * 以 0.1 为单位逐步取整；只有聚能吃聚能 MP 与蓄势的 MP 倍率。
 */
function attackMp(e: Engine, a: Attack, stacks: number): number {
  if (a.kind === 'finisher' || a.kind === 'avatar') return 0
  const rules = e.state.ruleset
  const { mp, build, roles } = rules
  let raw = Math.round((mp.base[a.kind] * mp.position[a.position]! + (a.leadGather ? mp.leadGather : 0)) * 10)
  if (a.kind === 'gather') {
    raw = Math.round(raw * Math.max(0, 1 + stat(a.actor, 'gather-mp', rules)))
    if (stacks > 0) raw = Math.floor(raw * build.gatherMp[stacks - 1]!)
  }
  return Math.floor(raw * roles[a.actor.role]!.attack * mpRate(rules, a.actor))
}

function resolveAttack(e: Engine, a: Attack): void {
  const rules = e.state.ruleset
  const stacks = a.actor.stacks
  const special = a.kind === 'finisher' ? a.actor.finisher! : a.kind === 'avatar' ? a.actor.avatar! : undefined
  const current: CurrentAttack = {
    actor: a.actor.id,
    kind: a.kind,
    ...(a.direction ? { direction: a.direction } : {}),
    ...(special ? { range: special.range } : {}),
    target: a.target,
    position: a.position,
    combo: a.combo,
    chain: a.chain,
    relayDamage: a.relayDamage,
    expected: e.expected,
  }
  e.state.current = current
  const opponents = sideOf(e.state, opposite(a.actor.side)).map((u) => u.id)
  const turnAction = { kind: 'immediate' as const, action: { actor: a.actor.id } }
  const targetingInput: TargetingInput = { frame: snapshot(e), action: turnAction, actor: a.actor.id, candidates: opponents }
  const chosen = readTargets(targetingInput, e.slots.targeting(targetingInput, defaultTargeting))
  adopt(e, chosen.random)
  log(e, { t: 'act', actor: a.actor.id, kind: a.kind, ...(a.direction ? { direction: a.direction } : {}), targets: chosen.targets })
  const ctx: EffectContext = { target: chosen.targets.includes(a.target) ? a.target : chosen.targets[0], targets: chosen.targets }
  if (special) applyEffects(e, a.actor, special.effects, ctx, (x) => x.when === 'before')
  // 雾系：只对普通攻击；攻击方的每条雾系异常对每个目标独立判定，任一通过即 miss（「技能触发机制」页行动阶段第 4 步）
  let landed: readonly string[] = chosen.targets
  let missRate = 0
  if (!special && chosen.targets.length > 0) {
    if (e.expected) {
      missRate = missChance(a.actor, rules)
    } else {
      const rolls = missRolls(a.actor, rules)
      if (rolls.length > 0) {
        landed = chosen.targets.filter((id) => {
          const miss = rolls.some((p) => roll(e) < p)
          if (miss) log(e, { t: 'miss', target: id })
          return !miss
        })
      }
    }
  }
  if (landed.length > 0) {
    const formulaInput: FormulaInput = { frame: snapshot(e), action: turnAction, actor: a.actor.id, targets: [...landed] }
    const out = readEvents(formulaInput, e.slots.formula(formulaInput, defaultFormula))
    adopt(e, out.random)
    const events = missRate > 0
      ? out.events.map((ev) => (ev.type === 'damage' && ev.amount !== undefined ? { ...ev, amount: ev.amount * (1 - missRate) } : ev))
      : out.events
    applyEvents(e, events)
  }
  // 受击 MP：普通攻击的全部目标都结算，miss 的也照样结算（Q99：取「MP计算公式」页）
  if (!special) {
    for (const id of chosen.targets) {
      const target = unitOf(e.state, id)!
      addMp(e, target, Math.floor(rules.mp.hit * 10 * rules.roles[target.role]!.hit * mpRate(rules, target)))
    }
  }
  if (special) applyEffects(e, a.actor, special.effects, ctx, (x) => x.when !== 'before')
  // 蓄势：蓄势卡 +1 层；聚能、贯穿用掉层数；秘技、化身技不影响
  if (a.kind === 'build') {
    a.actor.stacks = Math.min(rules.build.maxStacks, a.actor.stacks + 1)
    log(e, { t: 'stacks', unit: a.actor.id, stacks: a.actor.stacks })
  } else if ((a.kind === 'gather' || a.kind === 'pierce') && stacks > 0) {
    a.actor.stacks = 0
    log(e, { t: 'stacks', unit: a.actor.id, stacks: 0 })
  }
  addMp(e, a.actor, attackMp(e, a, stacks))
  delete e.state.current
}

/** 按事件顺序结算伤害（Q94：顺序即语义）。 */
function applyEvents(e: Engine, events: readonly BattleEvent[]): void {
  for (const event of events) {
    if (event.type !== 'damage' || event.target === undefined || event.amount === undefined) continue
    const target = unitOf(e.state, event.target)
    if (!target || !alive(target)) continue
    hurt(e, target, Math.max(0, Math.floor(event.amount)))
  }
}

const decided = (e: Engine): boolean => {
  if (sideOf(e.state, 'enemy').length === 0) e.state.outcome = 'win'
  else if (sideOf(e.state, 'ally').length === 0) e.state.outcome = 'lose'
  if (e.state.outcome && !e.state.log.some((l) => l.t === 'outcome')) log(e, { t: 'outcome', outcome: e.state.outcome })
  return e.state.outcome !== undefined
}

// —— 玩家的一组出卡 ——

const finisherCost = (e: Engine, u: UnitState, kind: 'finisher' | 'avatar') => Math.round((kind === 'avatar' ? e.state.ruleset.mp.avatarCost : e.state.ruleset.mp.finisherCost) * 10)
/** 该单位此刻能放的必杀：MP 够化身技且已解放即只能放化身技（「finisher」页）；被控制或秘技封印时都不能放（Q99）。 */
export function finisherKind(e: { state: PackState }, u: UnitState): 'finisher' | 'avatar' | undefined {
  if (!alive(u) || controlled(u) || finisherSealed(u)) return undefined
  const { mp } = e.state.ruleset
  if (u.avatar && u.mp10 >= Math.round(mp.avatarCost * 10)) return 'avatar'
  if (u.finisher && u.mp10 >= Math.round(mp.finisherCost * 10)) return 'finisher'
  return undefined
}

/** 按顺序选了这些卡之后各单位的接力槽（选中即变，「连携」页）：界面据此判断下一张能否接力。 */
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
export const mustPass = (state: PackState) => Array.isArray(state.hand) && state.hand.length === 0
const isPass = (picks: readonly unknown[]) => picks.length === 1 && JSON.stringify(picks[0]) === JSON.stringify(PASS)

/** 整组校验（validate 阶段）：不合格即抛错，整组不推进（Q71）。 */
export function checkPicks(state: PackState, picks: unknown): asserts picks is readonly Pick[] {
  if (!Array.isArray(picks)) throw new Error('一组须为数组')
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
      for (const k of Object.keys(p)) if (!['hand', 'target', 'relayTo'].includes(k)) throw new Error(`第 ${i + 1} 张不认识的字段：${k}`)
    } else if ('finisher' in p || 'avatar' in p) {
      const kind = 'avatar' in p ? 'avatar' : 'finisher'
      const id = p[kind]
      const u = typeof id === 'string' ? unitOf(state, id) : undefined
      if (!u || u.side !== 'ally') throw new Error(`第 ${i + 1} 张的必杀须属于我方单位`)
      if (finisherKind({ state }, u) !== kind) throw new Error(`第 ${i + 1} 张：${u.name} 此刻不能放这一必杀`)
      if (usedFinisher.has(u.id)) throw new Error(`第 ${i + 1} 张：同一单位一回合只放一次必杀`)
      usedFinisher.add(u.id)
      for (const k of Object.keys(p)) if (![kind, 'target'].includes(k)) throw new Error(`第 ${i + 1} 张不认识的字段：${k}`)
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
  // 每张卡的归属：普通卡归原主，接力卡两人共用（「连携」页），必杀不计入独奏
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
      // 接力时斜等同横、反斜等同纵（「行动盘」页）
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
    if (relayFrom) applyEffects(e, relayFrom, relayFrom.relayEffects, { receiver: actor.id })
    resolveAttack(e, { actor, kind, ...(direction ? { direction } : {}), target: p.target, position, combo, chain, relayDamage, leadGather })
  }
  if (trio === 'build') {
    for (const p of picks) {
      if (!('hand' in p)) continue
      const u = unitOf(state, p.relayTo ?? state.hand[p.hand]!.owner)!
      if (!alive(u)) continue
      u.stacks = Math.min(state.ruleset.build.maxStacks, u.stacks + state.ruleset.build.trioStacks)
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
  for (const [card] of actor.cards.entries()) for (const target of targets) out.push({ card, target })
  return out
}

/** 敌方单位按这一手出手（真实结算与 AI 推演共用）。 */
export function enemyAct(e: Engine, actor: UnitState, move: EnemyMove): void {
  if ('card' in move) {
    const card = actor.cards[move.card]!
    resolveAttack(e, { actor, kind: card.kind, ...(card.direction ? { direction: card.direction } : {}), target: move.target, position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false })
  } else {
    const kind = 'avatar' in move ? 'avatar' : 'finisher'
    actor.mp10 -= finisherCost(e, actor, kind)
    resolveAttack(e, { actor, kind, target: move.target, position: 0, combo: 0, chain: 0, relayDamage: 0, leadGather: false })
  }
}

/** 推演：在副本上按期望值走一遍，返回推演后的状态（不动真实状态与随机状态）。 */
export function previewMove(e: Engine, actorId: string, move: EnemyMove): PackState {
  const copy: Engine = { ...e, state: structuredClone(e.state), random: e.random, expected: true }
  copy.state.log = []
  enemyAct(copy, unitOf(copy.state, actorId)!, move)
  return copy.state
}

export function enemyPhase(e: Engine): void {
  const enemies = sideOf(e.state, 'enemy').map((u) => u.id)
  if (enemies.length === 0) return
  const orderInput: TurnOrderInput = { frame: snapshot(e), units: enemies }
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
    const input: AiInput = { frame: snapshot(e), actor: id, options, preview: (move) => previewMove(e, id, move) }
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
  const key = JSON.stringify(d.action)
  const move = options.find((o) => JSON.stringify(o) === key)
  if (!move) throw new Error('AI 选的行动不在合法行动之内')
  if (d.random !== undefined) {
    const r = d.random as Record<string, unknown>
    if (typeof r !== 'object' || r === null || r.algorithm !== 'mulberry32' || !Number.isInteger(r.state) || (r.state as number) < 0 || (r.state as number) > 0xffff_ffff) {
      throw new Error('AI 交回的随机状态不合格')
    }
  }
  return move
}

// —— 回合结算（「技能触发机制」页「回合结算时的技能触发」8 步；冷却与自动回复随 S3、S4 插入） ——

/** 第 2 步：这些方施加的、计数已到期的增减益与异常消失。 */
function expire(e: Engine, by: readonly Side[]): void {
  for (const u of e.state.units) {
    if (!alive(u)) continue
    const kept = u.statuses.filter((s) => !(by.includes(s.by) && counterOf(e.state, s.by) >= s.expires))
    if (kept.length === u.statuses.length) continue
    u.statuses = kept
    log(e, { t: 'status', unit: u.id, statuses: structuredClone(kept) })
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

/** 按双方分开结算时，我方出手完毕后由敌方先结算（Q99）；一起结算时什么也不做。 */
export function enemySettle(e: Engine): void {
  if (e.state.ruleset.status.settle !== 'split' || decided(e)) return
  e.state.enemyTurn += 1
  expire(e, ['enemy'])
  poisonTick(e, ['enemy'])
  decided(e)
}

/** 回合结算：计数 +1 → 到期消失 → 毒系伤害 → 判回合上限 → 发下一手。一起结算时双方同时进行；分开结算时只结算我方。 */
export function roundEnd(e: Engine): void {
  if (decided(e)) return
  const sides: Side[] = e.state.ruleset.status.settle === 'split' ? ['ally'] : ['ally', 'enemy']
  e.state.turn += 1
  if (sides.includes('enemy')) e.state.enemyTurn += 1
  expire(e, sides)
  poisonTick(e, sides)
  if (decided(e)) return
  if (e.state.turnLimit !== undefined && e.state.turn > e.state.turnLimit) {
    e.state.outcome = 'lose'
    log(e, { t: 'outcome', outcome: 'lose' })
    return
  }
  log(e, { t: 'turn', turn: e.state.turn })
  deal(e)
}

// —— 三个插槽的默认实现（规则项交给插槽的默认值；Mod 可整体替换） ——

/** 敌方按站位从前到后（格号从小到大）行动。 */
export function defaultTurnOrder(input: TurnOrderInput): { order: string[] } {
  const state = input.frame.data as unknown as PackState
  return { order: [...input.units].sort((a, b) => unitOf(state, a)!.cell - unitOf(state, b)!.cell) }
}

const row = (cell: number) => Math.floor(cell / 3)
const col = (cell: number) => cell % 3

/** 目标：指定目标已倒下时取同侧格号最小的存活单位；贯穿按方向展开为一行／一列／一斜线，必杀按范围展开。 */
export function defaultTargeting(input: TargetingInput): { targets: string[] } {
  const state = input.frame.data as unknown as PackState
  const current = state.current!
  const candidates = input.candidates.map((id) => unitOf(state, id)!).sort((a, b) => a.cell - b.cell)
  if (candidates.length === 0) return { targets: [] }
  const picked = candidates.find((u) => u.id === current.target) ?? candidates[0]!
  const shape = current.kind === 'pierce' ? current.direction : current.range
  const within = (u: UnitState) => {
    switch (shape) {
      case 'row': return row(u.cell) === row(picked.cell)
      case 'column': return col(u.cell) === col(picked.cell)
      case 'slash': return row(u.cell) + col(u.cell) === row(picked.cell) + col(picked.cell)
      case 'backslash': return row(u.cell) - col(u.cell) === row(picked.cell) - col(picked.cell)
      case 'all': return true
      default: return u === picked
    }
  }
  return { targets: candidates.filter(within).map((u) => u.id) }
}

/**
 * 伤害（「伤害公式」页分级公式；强化状态项随 S3 加入）：
 * 基础伤害＝有效 ATK − 有效 DEF / defDivisor；普通攻击＝基础伤害（下限）× 卡型系数 × 属性系数 × 通用加伤，
 * 秘技／化身技＝（基础伤害 × 必杀系数）（下限）× 属性系数 × 通用加伤；
 * 最终伤害＝（理论伤害（下限）× 随机浮动）（上限）＋ 受伤害上升（上限），再限定在上限之内。
 */
export function defaultFormula(input: FormulaInput): { events: BattleEvent[]; random?: { algorithm: 'mulberry32'; state: number } } {
  const state = input.frame.data as unknown as PackState
  const r = state.ruleset
  const current = state.current!
  const actor = unitOf(state, input.actor)!
  let random = input.frame.random.state
  let used = false
  const events: BattleEvent[] = []
  for (const id of input.targets) {
    const target = unitOf(state, id)!
    const raw = actor.atk * atkRate(actor, r) - (target.def * defRate(target, r)) / r.damage.defDivisor
    let amount: number
    if (current.kind === 'finisher' || current.kind === 'avatar') {
      const own = current.kind === 'avatar' ? actor.avatar!.coefficient : actor.finisher!.coefficient
      const chain = current.chain >= 0 ? r.finisherChain[Math.min(current.chain, 2)]! : 1
      amount = Math.max(r.damage.baseMin, raw * own * Math.max(0, 1 + stat(actor, 'finisher-damage', r)) * chain)
    } else {
      let coefficient = r.cardBase[current.kind][current.combo]! * (1 + (actor.cardBonus[current.kind] ?? 0))
      if (current.kind === 'pierce') coefficient *= r.piercePosition[current.position]!
      const built = actor.stacks > 0 && current.kind !== 'build'
      if (built) {
        const table = current.kind === 'gather' ? r.build.gatherDamage : r.build.pierceDamage
        coefficient *= Math.min(r.build.damageCap, table[actor.stacks - 1]! * Math.max(0, 1 + stat(actor, 'built-damage', r)))
      }
      const cardWeak = 1 + (current.kind === 'pierce' ? stat(target, 'pierce-taken', r) : 0) + (built ? stat(target, 'built-taken', r) : 0)
      coefficient *= clamp(cardWeak, r.status.cardWeak)
      amount = Math.max(r.damage.baseMin, raw) * coefficient
    }
    const m = matchup(actor.element, target.element)
    const elementRate = (m > 0 ? r.element.advantage * exposedRate(target, r) : m < 0 ? r.element.disadvantage : 1) * elementWeakness(target, actor, r)
    const kindDamage = current.kind === 'pierce' ? stat(actor, 'pierce-damage', r)
      : current.kind === 'build' ? stat(actor, 'build-card-damage', r)
        : current.kind === 'avatar' ? stat(actor, 'avatar-damage', r) : 0
    const general = clamp(1 + stat(actor, 'damage', r) + kindDamage + current.relayDamage + weakBonus(target), r.status.general)
    const theoretical = Math.max(r.damage.theoreticalMin, amount * elementRate * general)
    const [lo, hi] = r.damage.variance
    let variance: number
    if (current.expected) {
      variance = (lo + hi) / 2
    } else {
      const next = nextRandom(random)
      random = next.state
      used = true
      variance = lo + (hi - lo) * next.value
    }
    const dealt = Math.min(r.damage.max, Math.floor(theoretical * variance))
    const taken = Math.floor(Math.min(r.status.damageTakenMax, stat(target, 'damage-taken', r)))
    events.push({ type: 'damage', target: id, amount: Math.min(r.damage.max, dealt + taken) })
  }
  return used ? { events, random: { algorithm: 'mulberry32', state: random } } : { events }
}
