// 内置战斗包的结算（设计文稿附录 D Q93、Q94、Q96；草案「Battle 纵切片」§4，规则依据外部作品中文 Wiki）：
// 发卡、出卡（聚能／贯穿／蓄势）、MP、三连与独奏、接力、秘技与化身技、属性、伤害、敌方回合与回合结算。
// 全部在一份可变的工作副本上进行；随机数只取自 frame.random.state 这一条 mulberry32（推演模式取期望、不消耗随机数）。
// 行动顺序、目标与伤害经三个机制插槽（Q94），插槽的输出整份校验，不合格即抛错，由框架整次回滚（Q93）。
import { nextRandom } from '../../../shared/random'
import type { BattleData, BattleFrame } from '../runtime'
import type { BattleEvent, FormulaInput, TargetingInput, TurnOrderInput } from '../mechanisms'
import { readEvents, readTargets, readTurnOrder } from '../mechanisms'
import type { CardKind, Element } from './data'
import { alive, sideOf, unitOf, type CurrentAttack, type HandCard, type LogEntry, type PackState, type UnitState } from './state'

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

const addMp = (e: Engine, unit: UnitState, mp10: number) => {
  if (mp10 <= 0 || !alive(unit)) return
  const before = unit.mp10
  unit.mp10 = Math.min(unit.mpCap10, unit.mp10 + mp10)
  if (unit.mp10 !== before) log(e, { t: 'mp', unit: unit.id, mp10: unit.mp10 })
}

// —— 发卡（「行动盘」页「盘的分发机制」） ——

function shuffleTake<T>(e: Engine, items: readonly T[], count: number): T[] {
  const pool = [...items]
  const out: T[] = []
  while (out.length < count && pool.length) out.push(pool.splice(Math.floor(roll(e) * pool.length), 1)[0]!)
  return out
}

/** 按优先级选出至多 owners 个单位，再从她们的卡里随机发 hand 张。 */
export function deal(e: Engine): void {
  const { deal: rule } = e.state.ruleset
  const units = sideOf(e.state, 'ally')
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

/** 攻击 MP（「MP计算公式」页）：以 0.1 为单位逐步取整；只有聚能吃蓄势的 MP 倍率。 */
function attackMp(e: Engine, a: Attack, stacks: number): number {
  if (a.kind === 'finisher' || a.kind === 'avatar') return 0
  const { mp, build, roles } = e.state.ruleset
  const raw = Math.round((mp.base[a.kind] * mp.position[a.position]! + (a.leadGather ? mp.leadGather : 0)) * 10)
  const boosted = a.kind === 'gather' && stacks > 0 ? Math.floor(raw * build.gatherMp[stacks - 1]!) : raw
  return Math.floor(boosted * roles[a.actor.role]!.attack)
}

function resolveAttack(e: Engine, a: Attack): void {
  const stacks = a.actor.stacks
  const current: CurrentAttack = {
    actor: a.actor.id,
    kind: a.kind,
    ...(a.direction ? { direction: a.direction } : {}),
    ...(a.kind === 'finisher' ? { range: a.actor.finisher!.range } : a.kind === 'avatar' ? { range: a.actor.avatar!.range } : {}),
    target: a.target,
    position: a.position,
    combo: a.combo,
    chain: a.chain,
    relayDamage: a.relayDamage,
    expected: e.expected,
  }
  e.state.current = current
  const opponents = sideOf(e.state, a.actor.side === 'ally' ? 'enemy' : 'ally').map((u) => u.id)
  const turnAction = { kind: 'immediate' as const, action: { actor: a.actor.id } }
  const targetingInput: TargetingInput = { frame: snapshot(e), action: turnAction, actor: a.actor.id, candidates: opponents }
  const chosen = readTargets(targetingInput, e.slots.targeting(targetingInput, defaultTargeting))
  adopt(e, chosen.random)
  log(e, { t: 'act', actor: a.actor.id, kind: a.kind, ...(a.direction ? { direction: a.direction } : {}), targets: chosen.targets })
  if (chosen.targets.length > 0) {
    const formulaInput: FormulaInput = { frame: snapshot(e), action: turnAction, actor: a.actor.id, targets: chosen.targets }
    const out = readEvents(formulaInput, e.slots.formula(formulaInput, defaultFormula))
    adopt(e, out.random)
    applyEvents(e, out.events, a)
  }
  // 蓄势：蓄势卡 +1 层；聚能、贯穿用掉层数；秘技、化身技不影响
  if (a.kind === 'build') {
    a.actor.stacks = Math.min(e.state.ruleset.build.maxStacks, a.actor.stacks + 1)
    log(e, { t: 'stacks', unit: a.actor.id, stacks: a.actor.stacks })
  } else if ((a.kind === 'gather' || a.kind === 'pierce') && stacks > 0) {
    a.actor.stacks = 0
    log(e, { t: 'stacks', unit: a.actor.id, stacks: 0 })
  }
  addMp(e, a.actor, attackMp(e, a, stacks))
  delete e.state.current
}

/** 按事件顺序结算（Q94：顺序即语义）；普通攻击命中的目标得受击 MP。 */
function applyEvents(e: Engine, events: readonly BattleEvent[], a: Attack): void {
  const { mp, roles } = e.state.ruleset
  const hit = new Set<string>()
  for (const event of events) {
    if (event.type !== 'damage' || event.target === undefined || event.amount === undefined) continue
    const target = unitOf(e.state, event.target)
    if (!target || !alive(target)) continue
    const amount = Math.max(0, Math.floor(event.amount))
    target.hp = Math.max(0, target.hp - amount)
    hit.add(target.id)
    log(e, { t: 'damage', target: target.id, amount })
    if (!alive(target)) log(e, { t: 'down', unit: target.id })
  }
  if (a.kind === 'finisher' || a.kind === 'avatar') return
  for (const id of hit) {
    const target = unitOf(e.state, id)!
    addMp(e, target, Math.floor(mp.hit * 10 * roles[target.role]!.hit))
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
/** 该单位此刻能放的必杀：MP 够化身技且已解放即只能放化身技（「finisher」页）。 */
export function finisherKind(e: { state: PackState }, u: UnitState): 'finisher' | 'avatar' | undefined {
  if (!alive(u)) return undefined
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

/** 整组校验（validate 阶段）：不合格即抛错，整组不推进（Q71）。 */
export function checkPicks(state: PackState, picks: unknown): asserts picks is readonly Pick[] {
  if (!Array.isArray(picks) || picks.length !== 3) throw new Error('一组须恰好出 3 张')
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
      if (p.relayTo !== undefined) {
        const to = typeof p.relayTo === 'string' ? unitOf(state, p.relayTo) : undefined
        if (!to || to.side !== 'ally' || !alive(to) || to.id === owner.id) throw new Error(`第 ${i + 1} 张的接力对象须为另一位存活的我方单位`)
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
    if ('hand' in p) {
      const h = state.hand[p.hand]!
      const owner = unitOf(state, h.owner)!
      actor = p.relayTo ? unitOf(state, p.relayTo)! : owner
      direction = owner.cards[h.card]!.direction
      // 接力时斜等同横、反斜等同纵（「行动盘」页）
      if (p.relayTo && direction === 'slash') direction = 'row'
      if (p.relayTo && direction === 'backslash') direction = 'column'
      if (p.relayTo) relayDamage = owner.relayDamage
    } else {
      actor = unitOf(state, 'finisher' in p ? p.finisher : p.avatar)!
    }
    if (!alive(actor)) continue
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

// —— 回合结算 ——

/** 回合结算（「技能触发机制」页 8 步；状态类随 S2 加入）：回合 +1、判回合上限、发下一手。 */
export function roundEnd(e: Engine): void {
  if (decided(e)) return
  e.state.turn += 1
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

/** 伤害（「伤害公式」页分级公式；增减益与强化状态随 S2、S3 加入）。 */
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
    const base = Math.max(r.damage.baseMin, actor.atk - target.def / r.damage.defDivisor)
    let coefficient: number
    if (current.kind === 'finisher' || current.kind === 'avatar') {
      const own = current.kind === 'avatar' ? actor.avatar!.coefficient : actor.finisher!.coefficient
      coefficient = own * (current.chain >= 0 ? r.finisherChain[Math.min(current.chain, 2)]! : 1)
    } else {
      coefficient = r.cardBase[current.kind][current.combo]! * (1 + (actor.cardBonus[current.kind] ?? 0))
      if (current.kind === 'pierce') coefficient *= r.piercePosition[current.position]!
      if (actor.stacks > 0 && current.kind !== 'build') {
        const table = current.kind === 'gather' ? r.build.gatherDamage : r.build.pierceDamage
        coefficient *= Math.min(r.build.damageCap, table[actor.stacks - 1]!)
      }
    }
    const m = matchup(actor.element, target.element)
    const elementRate = m > 0 ? r.element.advantage : m < 0 ? r.element.disadvantage : 1
    const general = Math.min(3, Math.max(0.3, 1 + current.relayDamage))
    const theoretical = Math.max(r.damage.theoreticalMin, base * coefficient * elementRate * general)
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
    events.push({ type: 'damage', target: id, amount: Math.min(r.damage.max, Math.floor(theoretical * variance)) })
  }
  return used ? { events, random: { algorithm: 'mulberry32', state: random } } : { events }
}
