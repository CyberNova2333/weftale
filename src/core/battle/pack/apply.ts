// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 附带效果的施加（附录 D Q99、Q100）：行动阶段第 8 步与辅助效果的处理。
// 增益、减益（减益反射、减益无效）、异常（成功率减异常耐性、某异常无效、状态异常无效）、强化状态（屏障只接受更高的）、
// 辅助效果（回复、复活、解除、延长、对自己伤害）。持续回合按施加方的回合计数；推演里带概率的结果按概率折算为 weight。
import { NO_HEAL, POISONS, type Ailment, type Effect, type Origin, type Recipient, type Status } from './effects'
import type { Engine } from './engine'
import { addMp, anyPass, byOrigin, chanceOf, consume, judge, log, logStatusChanges, mpRate, opposite, statusMarks, wound } from './kit'
import { alive, sideOf, unitOf, type Side, type UnitState } from './state'
import { atkRate, counterOf, defRate, enhances, has, presence, stat } from './status'
import { redraw } from './redraw'

export interface EffectContext {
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

const withWeight = (s: Status, w: number): Status => (w < 1 ? { ...s, weight: (s.weight ?? 1) * w } : s)

/**
 * 附加异常：成功率＝chance − 目标的异常耐性；成立后先过「某异常无效」（独立判定），再过「状态异常无效」（一次性，按主动→接力→被动消耗）。
 * scale 为这一击落到该目标上的概率（推演里 miss、回避折算进来）。
 */
export function applyAilment(e: Engine, by: Side, u: UnitState, kind: Ailment, chance: number, turns: number, value: number, scale = 1): void {
  const p = Math.min(1, Math.max(0, chance - stat(u, 'resist', e.state.ruleset))) * scale
  const pass = judge(e, p)
  if (pass === 0) {
    if (!e.expected) log(e, { t: 'resist', unit: u.id, kind })
    return
  }
  let w = pass
  const immune = anyPass(e, enhances(u, 'immune').filter((x) => x.s.ailment === kind))
  if (!e.expected && immune.p === 1) return log(e, { t: 'resist', unit: u.id, kind, by: 'immune' })
  w *= 1 - (e.expected ? immune.p : 0)
  const guardList = enhances(u, 'ailment-guard')
  const guard = anyPass(e, guardList.length > 1 ? [...guardList].sort(byOrigin) : guardList)
  if (guard.hit && guard.p > 0) {
    if (!e.expected) {
      consume(u, guard.hit.i)
      return log(e, { t: 'resist', unit: u.id, kind, by: 'guard' })
    }
    consume(u, guard.hit.i, w * guard.p)
    w *= 1 - guard.p
  }
  if (w <= 0) return
  u.statuses.push(withWeight({ effect: 'ailment', key: kind, value, by, expires: counterOf(e.state, by) + turns }, w))
}

/** 减益：先看减益反射（改落到施加方身上），再看减益无效（一次性）。 */
function applyDebuff(e: Engine, source: UnitState, u: UnitState, effect: Extract<Effect, { effect: 'buff' | 'debuff' }>): void {
  const status: Status = { effect: 'debuff', key: effect.stat, value: effect.value, by: source.side, expires: counterOf(e.state, source.side) + effect.turns }
  if (u !== source) {
    const reflect = anyPass(e, enhances(u, 'debuff-reflect'))
    if (reflect.p > 0) {
      if (!e.expected) {
        log(e, { t: 'resist', unit: u.id, kind: effect.stat, by: 'reflect' })
        if (alive(source)) source.statuses.push(status)
        return
      }
      if (alive(source)) source.statuses.push(withWeight(status, reflect.p))
      if (reflect.p < 1) u.statuses.push(withWeight(status, 1 - reflect.p))
      return
    }
  }
  const guardList = enhances(u, 'debuff-guard')
  const guard = anyPass(e, guardList.length > 1 ? [...guardList].sort(byOrigin) : guardList)
  if (guard.hit && guard.p > 0) {
    if (!e.expected) {
      consume(u, guard.hit.i)
      return log(e, { t: 'resist', unit: u.id, kind: effect.stat, by: 'guard' })
    }
    consume(u, guard.hit.i, guard.p)
    if (guard.p < 1) u.statuses.push(withWeight(status, 1 - guard.p))
    return
  }
  u.statuses.push(status)
}

/** 强化状态：记下来源；屏障不叠加，已有的不低于新的就不变，否则换成新的。 */
function applyEnhance(e: Engine, source: UnitState, u: UnitState, effect: Extract<Effect, { effect: 'enhance' }>, origin: Origin): void {
  const status: Status = {
    effect: 'enhance', key: effect.kind, value: effect.value ?? 0, by: source.side, expires: counterOf(e.state, source.side) + effect.turns, origin,
    ...(effect.chance !== undefined ? { chance: effect.chance } : {}),
    ...(effect.times !== undefined ? { times: effect.times } : {}),
    ...(effect.tag !== undefined ? { tag: effect.tag } : {}),
    ...(effect.ward !== undefined ? { ward: effect.ward } : {}),
    ...(effect.ailment !== undefined ? { ailment: effect.ailment } : {}),
    ...(effect.lasts !== undefined ? { lasts: effect.lasts } : {}),
    ...(effect.parameter !== undefined ? { parameter: effect.parameter } : {}),
  }
  if (effect.kind === 'barrier') {
    const i = u.statuses.findIndex((s) => s.effect === 'enhance' && s.key === 'barrier' && s.value > 0)
    if (i >= 0) {
      if (u.statuses[i]!.value >= status.value) return
      u.statuses[i] = status
      return
    }
  }
  u.statuses.push(status)
}

/** 「解除强化状态」比附加参数：屏障、减益无效、减益反射缺省为 1（通常解除不掉），其余为 0；被动能力不算状态，不解除。 */
const DEFAULT_PARAMETER: Readonly<Record<string, number>> = { barrier: 1, 'debuff-guard': 1, 'debuff-reflect': 1 }

function applySupport(e: Engine, source: UnitState, effect: Extract<Effect, { effect: 'support' }>, ctx: EffectContext): void {
  if (effect.kind === 'redraw') return redraw(e, source, effect)
  const rules = e.state.ruleset
  if (effect.kind === 'revive') {
    // 单人复活：倒下的己方里先比等级、再比 HP＋ATK＋DEF（含增减益）（Q100）
    const fallen = e.state.units.filter((u) => u.side === source.side && !alive(u))
    if (fallen.length === 0) return
    const strength = (u: UnitState) => u.maxHp + u.atk * atkRate(u, rules) + u.def * defRate(u, rules)
    const u = fallen.reduce((best, x) => (x.level > best.level || (x.level === best.level && strength(x) > strength(best)) ? x : best))
    u.statuses = []
    u.hp = Math.max(1, Math.round(effect.value! * u.maxHp))
    log(e, { t: 'revive', unit: u.id, hp: u.hp })
    return
  }
  for (const u of recipients(e, source, effect.to, ctx)) {
    switch (effect.kind) {
      case 'heal': {
        // 拘束、诅咒、幻惑与 HP 回复禁止期间不能回复 HP
        const open = e.expected ? 1 - presence(u, NO_HEAL) : has(u, NO_HEAL) ? 0 : 1
        const amount = Math.round(effect.value! * u.maxHp) * open
        const before = u.hp
        u.hp = Math.min(u.maxHp, u.hp + amount)
        if (u.hp > before) log(e, { t: 'heal', unit: u.id, amount: u.hp - before })
        break
      }
      case 'restore-mp': {
        // MP 回复禁止期间不能回复；即时回复 MP＝floor(效果值 × MP 获得量)
        const open = e.expected ? 1 - presence(u, ['no-mp-recovery']) : has(u, ['no-mp-recovery']) ? 0 : 1
        addMp(e, u, Math.floor(effect.value! * 10 * mpRate(rules, u)) * open)
        break
      }
      case 'cleanse': {
        const power = effect.parameter ?? 0
        u.statuses = u.statuses.filter((s) => {
          if (s.effect !== effect.what) return true
          if (s.effect !== 'enhance') return false
          return (s.origin ?? 'active') === 'passive' || (s.parameter ?? DEFAULT_PARAMETER[s.key] ?? 0) > power
        })
        break
      }
      case 'extend':
        u.statuses = u.statuses.map((s) => (s.effect === effect.what ? { ...s, expires: s.expires + effect.value! } : s))
        break
      case 'self-damage': {
        // 按当前 HP 的比例扣血，不经屏障、不会因此倒下
        let amount = Math.round(u.hp * effect.value!)
        if (amount >= u.hp) amount = u.hp - 1
        if (amount > 0) wound(e, u, amount, { source: 'self' })
        break
      }
    }
  }
}

/**
 * 按列表顺序施加效果；状态有变化的单位各记一条 status。origin 为强化状态的来源（秘技与化身技为主动、接力为接力）。
 */
export function applyEffects(e: Engine, source: UnitState, effects: readonly Effect[], ctx: EffectContext, origin: Origin, only?: (effect: Effect) => boolean): void {
  const rules = e.state.ruleset
  const marks = e.quiet ? [] : statusMarks(e.state)
  for (const effect of effects) {
    if (only && !only(effect)) continue
    if (effect.effect === 'support') {
      applySupport(e, source, effect, ctx)
      continue
    }
    for (const u of recipients(e, source, effect.to, ctx)) {
      switch (effect.effect) {
        case 'buff':
          u.statuses.push({ effect: 'buff', key: effect.stat, value: effect.value, by: source.side, expires: counterOf(e.state, source.side) + effect.turns })
          break
        case 'debuff':
          applyDebuff(e, source, u, effect)
          break
        case 'ailment': {
          const value = effect.kind === 'weak' ? effect.value! : POISONS.includes(effect.kind) ? effect.value ?? rules.status.poison[effect.kind as 'poison' | 'burn' | 'curse'] : 0
          applyAilment(e, source.side, u, effect.kind, effect.chance ?? 1, effect.turns, value)
          break
        }
        case 'enhance':
          applyEnhance(e, source, u, effect, origin)
          break
      }
    }
  }
  logStatusChanges(e, marks)
}

/** 攻击时按概率附加异常（行动阶段第 8 步）：攻击方每条「附加异常」对每个受伤单位各判定一次。 */
export function inflictOnHit(e: Engine, attacker: UnitState, ids: readonly string[], scale: (id: string) => number): void {
  const rules = e.state.ruleset
  const sources = enhances(attacker, 'inflict')
  if (sources.length === 0) return
  const marks = e.quiet ? [] : statusMarks(e.state)
  for (const id of ids) {
    const u = unitOf(e.state, id)!
    for (const { s } of sources) {
      const kind = s.ailment!
      const value = POISONS.includes(kind) ? (s.value > 0 ? s.value : rules.status.poison[kind as 'poison' | 'burn' | 'curse']) : 0
      applyAilment(e, attacker.side, u, kind, chanceOf(s), s.lasts ?? 1, value, scale(id))
    }
  }
  logStatusChanges(e, marks)
}
