// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 一击的结算（附录 D Q94、Q99、Q100、Q109）：行动阶段 14 步、伤害结算 13 步与 MP 计算。
// 普通攻击走全部 14 步；秘技、化身技只走目标、伤害、生存与忍耐、
// 被弱点攻击时 MP；反击、追击走伤害、生存与忍耐与两种另得 MP。
// 结算拆成若干步依次执行。推演（expected）里遇到改变「打谁」的随机项（挑衅、保护、反击、追击）时分头推演各种结果、
// 再按概率合成（Q100 沿用 Q99 的期望值折算）；其余随机项按概率折算，不掷骰。
import type { BattleEvent, FormulaInput, TargetingInput } from '../mechanisms'
import { readTargets } from '../mechanisms'
import { readDamageOutput, type FormulaSource } from '../damage'
import { applyEffects, inflictOnHit } from './apply'
import { validateBinary32BeforeRolls } from './binary32-basic'
import { checkBinary32Preparation, rollBinary32Critical } from './binary32-critical'
import type { PierceDirection, Range } from './data'
import type { Status } from './effects'
import { coveredCells, defaultFormula, defaultTargeting, matchup } from './defaults'
import { clonePackState, expectedFrame, type Engine } from './engine'
import { addMp, adopt, anyPass, byOrigin, chanceOf, consume, frameOf, judge, log, mpRate, opposite, roll, wound } from './kit'
import { alive, sideOf, unitOf, type AttackRolls, type CurrentAttack, type PackState, type UnitState } from './state'
import { triggerPassives } from './skills'
import { anyAilment, atkRate, controlled, dying, enhances, maxChance, missChance, missRolls, stat, sumChance } from './status'

/** 交给 resolveAttack 的一击。 */
export interface Attack {
  readonly actor: UnitState
  readonly kind: 'gather' | 'pierce' | 'build' | 'finisher' | 'avatar'
  readonly direction?: PierceDirection
  readonly target: string
  /** 多格单位的目标格；省略为核心格（Q109）。 */
  readonly targetCell?: number
  readonly position: number
  readonly combo: number
  readonly chain: number
  readonly relayDamage: number
  /** 首张为聚能时每张都加的 MP。 */
  readonly leadGather: boolean
}

/** 结算途中的一击：只存标识，状态在推演分头时会被复制。 */
interface Strike {
  readonly actor: string
  readonly kind: CurrentAttack['kind']
  readonly direction?: PierceDirection
  readonly range?: Range
  readonly position: number
  readonly combo: number
  readonly chain: number
  readonly relayDamage: number
  readonly leadGather: boolean
  readonly coefficient?: number
  /** 出手前的蓄势层数。 */
  readonly stacks: number
  /** 指定目标（挑衅可改）。 */
  target: string
  /** 指定目标格（挑衅改单位时重取核心格）。 */
  targetCell?: number
  /** 攻击目标列表。 */
  targets: string[]
  /** 各目标没被 miss、回避的概率（真实结算为 0 或 1）。 */
  hit: Record<string, number>
  /** 应受伤单位列表（保护之后）。 */
  damaged: string[]
  /** 每个目标本次覆盖的占位格，按格号升序（Q109）。 */
  hitCells: Record<string, readonly number[]>
}

type Fork = Array<{ readonly p: number; readonly apply: (s: Strike, e: Engine) => void }>
type Step = (e: Engine, s: Strike) => Fork | void

const isCard = (kind: CurrentAttack['kind']) => kind === 'gather' || kind === 'pierce' || kind === 'build'
const unit = (e: Engine, id: string) => unitOf(e.state, id)!

// —— 分头推演与合成 ——

/**
 * 把几份分头推演的状态按概率合成回 base（就地改写，外面拿着的单位对象仍然有效）。
 * 状态是一个带概率的多重集合：同一条状态在部分分支中不存在时，保留它并降低 weight；
 * 同一单位可以有多条同名状态，所以按身份与出现序号配对，不能只用 kind 做 key。
 */
function blendInto(base: PackState, branches: ReadonlyArray<{ readonly w: number; readonly state: PackState }>): void {
  base.units.forEach((u, i) => {
    const mix = (pick: (x: UnitState) => number) => branches.reduce((sum, b) => sum + b.w * pick(b.state.units[i]!), 0)
    u.hp = mix((x) => x.hp)
    u.mp10 = mix((x) => x.mp10)
    u.stacks = Math.round(mix((x) => x.stacks))
    const entries = new Map<string, { template: Status; weight: number; value: number; times?: number }>()
    for (const branch of branches) {
      const ordinals = new Map<string, number>()
      for (const s of branch.state.units[i]!.statuses) {
        const baseKey = JSON.stringify([
          s.effect, s.key, s.by, s.expires, s.origin ?? null, s.chance ?? null, s.tag ?? null,
          s.ward ?? null, s.ailment ?? null, s.lasts ?? null, s.parameter ?? null, s.activated ?? false,
          s.times === undefined,
        ])
        const ordinal = ordinals.get(baseKey) ?? 0
        ordinals.set(baseKey, ordinal + 1)
        const key = `${baseKey}#${ordinal}`
        const weight = branch.w * (s.weight ?? 1)
        if (weight <= 1e-9) continue
        const old = entries.get(key)
        if (old) {
          old.weight += weight
          old.value += weight * s.value
          if (old.times !== undefined && s.times !== undefined) old.times += weight * s.times
        } else {
          entries.set(key, {
            template: s,
            weight,
            value: weight * s.value,
            ...(s.times !== undefined ? { times: weight * s.times } : {}),
          })
        }
      }
    }
    u.statuses = [...entries.values()].map(({ template, weight, value, times }) => {
      const merged = {
        ...template,
        value: value / weight,
        ...(times !== undefined ? { times: times / weight } : {}),
      }
      return weight < 1 - 1e-9 ? { ...merged, weight } : merged
    })
  })
  base.log = branches[0]!.state.log
}

function runSteps(e: Engine, s: Strike, steps: readonly Step[], from = 0): void {
  for (let i = from; i < steps.length; i++) {
    const fork = steps[i]!(e, s)?.filter((o) => o.p > 1e-9)
    if (!fork || fork.length === 0) continue
    if (fork.length === 1) {
      fork[0]!.apply(s, e)
      continue
    }
    const total = fork.reduce((sum, o) => sum + o.p, 0)
    const branches = fork.map((o) => {
      const c: Engine = { ...e, state: e.expected ? clonePackState(e.state) : structuredClone(e.state) }
      const cs: Strike = e.expected
        ? { ...s, targets: [...s.targets], damaged: [...s.damaged], hit: { ...s.hit }, hitCells: { ...s.hitCells } }
        : structuredClone(s)
      o.apply(cs, c)
      runSteps(c, cs, steps, i + 1)
      // 分支也必须完成一击后的状态清理；否则分支中倒下的单位会把状态带回合成结果。
      cleanup(c)
      return { w: o.p / total, state: c.state }
    })
    blendInto(e.state, branches)
    return
  }
}

/** 独立判定的若干候选，按「谁先被选中」排好序：第 j 个被选中的概率＝P_j × 前面都没过的概率。 */
const firstOf = <T,>(ranked: ReadonlyArray<{ readonly p: number; readonly value: T }>) => {
  let none = 1
  const out = ranked.map((x) => {
    const p = x.p * none
    none *= 1 - x.p
    return { p, value: x.value }
  })
  return { out, none }
}

// —— 各步 ——

const currentOf = (e: Engine, s: Strike, rolls?: AttackRolls): CurrentAttack => ({
  actor: s.actor,
  kind: s.kind,
  ...(s.direction ? { direction: s.direction } : {}),
  ...(s.range ? { range: s.range } : {}),
  target: s.target,
  ...(s.targetCell !== undefined ? { targetCell: s.targetCell } : {}),
  ...(Object.keys(s.hitCells).length > 0 ? { hitCells: structuredClone(s.hitCells) } : {}),
  position: s.position,
  combo: s.combo,
  chain: s.chain,
  relayDamage: s.relayDamage,
  expected: e.expected,
  ...(s.coefficient !== undefined ? { coefficient: s.coefficient } : {}),
  ...(rolls ? { rolls } : {}),
})

/** 第 1 步 挑衅：防守方各自独立判定，多人通过时随机取一；攻击方无视挑衅成立则作罢（只对普通攻击）。 */
const provokeStep: Step = (e, s) => {
  const attacker = unit(e, s.actor)
  const candidates = sideOf(e.state, opposite(attacker.side)).sort((a, b) => a.cell - b.cell).map((u) => ({ u, entries: enhances(u, 'provoke') })).filter((c) => c.entries.length > 0)
  if (candidates.length === 0) return
  const ignore = enhances(attacker, 'provoke-ignore')
  const set = (id: string) => (st: Strike, en: Engine) => {
    st.target = id
    st.targetCell = undefined
    log(en, { t: 'provoke', unit: id })
  }
  if (!e.expected) {
    const passers = candidates.filter((c) => anyPass(e, c.entries).p === 1)
    if (passers.length === 0) return
    const chosen = passers.length === 1 ? passers[0]! : passers[Math.floor(roll(e) * passers.length)]!
    if (anyPass(e, ignore).p === 1) return
    set(chosen.u.id)(s, e)
    return
  }
  // 推演：第 j 人被选中的概率＝P_j × E[1／(1＋同时通过的其他人数)]
  const ps = candidates.map((c) => anyPass(e, c.entries).p)
  const q = anyPass(e, ignore).p
  const fork: Fork = []
  let taken = 0
  ps.forEach((pj, j) => {
    let dist = [1]
    ps.forEach((pk, k) => {
      if (k === j) return
      const next = new Array(dist.length + 1).fill(0)
      dist.forEach((d, n) => { next[n] += d * (1 - pk); next[n + 1] += d * pk })
      dist = next
    })
    const p = pj * dist.reduce((sum, d, n) => sum + d / (n + 1), 0) * (1 - q)
    taken += p
    fork.push({ p, apply: set(candidates[j]!.u.id) })
  })
  fork.unshift({ p: 1 - taken, apply: () => {} })
  return fork
}

/** 第 2 步 目标：经目标插槽；记一条 act。 */
const targetStep: Step = (e, s) => {
  const attacker = unit(e, s.actor)
  const opponents = sideOf(e.state, opposite(attacker.side))
  if (opponents.length > 0 && !opponents.some((u) => u.id === s.target)) {
    s.target = opponents.reduce((first, u) => u.cell < first.cell ? u : first).id
    s.targetCell = undefined
  }
  e.state.current = currentOf(e, s)
  const input: TargetingInput = { frame: expectedFrame(e), action: { kind: 'immediate', action: { actor: s.actor } }, actor: s.actor, candidates: opponents.map((u) => u.id) }
  const chosen = readTargets(input, e.slots.targeting(input, defaultTargeting))
  adopt(e, chosen.random)
  s.targets = [...chosen.targets]
  s.hit = Object.fromEntries(s.targets.map((id) => [id, 1]))
  s.damaged = [...s.targets]
  const picked = unitOf(e.state, s.target)
  const origin = s.targetCell ?? picked?.cell
  if (origin === undefined || (picked && !picked.cells.includes(origin))) throw new Error('目标格不属于该单位的占位')
  s.hitCells = Object.fromEntries(s.targets.map((id) => [id, coveredCells(e.state.current, unit(e, id), origin)]))
  e.state.current = currentOf(e, s)
  log(e, { t: 'act', actor: s.actor, kind: s.kind, ...(s.direction ? { direction: s.direction } : {}), targets: s.targets })
}

// 目标插槽（以及后续保护）可能改变参与单位；被动使用本次分支实际确定的对象。
const involvedIn = (s: Strike) => [...new Set([s.actor, ...s.targets, ...s.damaged])]
const beforeAction: Step = (e, s) => triggerPassives(e, unit(e, s.actor), 'before-action', { target: s.actor, targets: involvedIn(s) })
const afterAction: Step = (e, s) => triggerPassives(e, unit(e, s.actor), 'after-action', { target: s.actor, targets: involvedIn(s) })

/** 第 3–5 步 回避无效、雾系 miss、回避（只对普通攻击）：处于任何异常时不能回避；回避无效对每个目标都有效。 */
const evadeStep: Step = (e, s) => {
  const attacker = unit(e, s.actor)
  const rules = e.state.ruleset
  const sure = anyPass(e, enhances(attacker, 'sure-hit')).p
  const fogs = missRolls(attacker, rules)
  const fogP = missChance(attacker, rules)
  for (const id of s.targets) {
    const t = unit(e, id)
    if (e.expected) {
      s.hit[id] = s.hit[id]! * (1 - fogP) * (1 - maxChance(t, 'evade') * (1 - sure) * (1 - anyAilment(t)))
      continue
    }
    if (fogs.length > 0 && fogs.some((p) => roll(e) < p)) {
      s.hit[id] = 0
      log(e, { t: 'miss', target: id })
      continue
    }
    const evade = maxChance(t, 'evade')
    if (evade > 0 && sure === 0 && anyAilment(t) === 0 && judge(e, evade) === 1) {
      s.hit[id] = 0
      log(e, { t: 'evade', target: id })
    }
  }
  s.damaged = s.targets.filter((id) => s.hit[id]! > 0)
}

/** 保护者的取舍：HP × 属性系数（保护者打攻击方的克制系数，即「残余 HP 最多、且属性不被克制」）最高者。 */
function guardScore(e: Engine, u: UnitState, attacker: UnitState): number {
  const m = matchup(u.element, attacker.element)
  const r = e.state.ruleset.element
  return u.hp * (m > 0 ? r.advantage : m < 0 ? r.disadvantage : 1)
}

/** 第 6 步 保护（只对普通攻击）：先指定保护、再濒死保护、再普通保护；保护者替被保护者受伤。 */
const protectStep: Step = (e, s) => {
  const attacker = unit(e, s.actor)
  const list = s.damaged.map((id) => unit(e, id))
  if (list.length === 0) return
  const others = sideOf(e.state, opposite(attacker.side)).filter((u) => !s.damaged.includes(u.id) && !controlled(u))
  const swap = (protector: string, guarded: string) => (st: Strike, en: Engine) => {
    st.damaged = st.damaged.map((id) => (id === guarded ? protector : id))
    st.hit[protector] = st.hit[guarded] ?? 1
    // 保护按整个单位替换；保护者只按核心格承受一次（Q109）。
    st.hitCells[protector] = [unit(en, protector).cell]
    log(en, { t: 'protect', protector, protected: guarded })
  }
  const best = (us: readonly UnitState[]) => us.reduce((a, b) => (guardScore(e, b, attacker) > guardScore(e, a, attacker) ? b : a))
  // 指定保护：不必判定
  const wards = others.filter((u) => enhances(u, 'protect-ward').some((x) => list.some((t) => t.ref === x.s.ward)))
  if (wards.length > 0) {
    const protector = best(wards)
    const refs = enhances(protector, 'protect-ward').map((x) => x.s.ward)
    const guarded = list.filter((t) => refs.includes(t.ref)).reduce((a, b) => (b.hp < a.hp ? b : a))
    swap(protector.id, guarded.id)(s, e)
    return
  }
  const lowest = (us: readonly UnitState[]) => us.reduce((a, b) => (b.hp < a.hp || (b.hp === a.hp && b.maxHp > a.maxHp) ? b : a))
  const rules = e.state.ruleset
  const dyingList = list.filter((u) => dying(u, rules))
  const tiers: Array<{ guarded: UnitState; kind: 'protect-dying' | 'protect' }> = []
  if (dyingList.length > 0) tiers.push({ guarded: lowest(dyingList), kind: 'protect-dying' })
  // 普通保护：残余 HP 最低者；并列时先定第一个，再逐个以 50% 改成下一个
  const minHp = Math.min(...list.map((u) => u.hp))
  const ties = list.filter((u) => u.hp === minHp)
  let normal = ties[0]!
  if (!e.expected) for (const u of ties.slice(1)) if (roll(e) < 0.5) normal = u
  tiers.push({ guarded: normal, kind: 'protect' })
  const ranked = (kind: 'protect-dying' | 'protect') => others
    .map((u) => ({ u, entries: enhances(u, kind) }))
    .filter((c) => c.entries.length > 0)
    .sort((a, b) => guardScore(e, b.u, attacker) - guardScore(e, a.u, attacker))
  if (!e.expected) {
    for (const tier of tiers) {
      const passers = ranked(tier.kind).filter((c) => anyPass(e, c.entries).p === 1)
      if (passers.length > 0) {
        swap(passers[0]!.u.id, tier.guarded.id)(s, e)
        return
      }
    }
    return
  }
  const fork: Fork = []
  let none = 1
  for (const tier of tiers) {
    const { out, none: rest } = firstOf(ranked(tier.kind).map((c) => ({ p: anyPass(e, c.entries).p, value: c.u.id })))
    for (const o of out) fork.push({ p: none * o.p, apply: swap(o.value, tier.guarded.id) })
    none *= rest
  }
  fork.push({ p: none, apply: () => {} })
  return fork
}

/** 引擎替伤害插槽事先判定的随机项；多格目标逐格判定，单格仍走原路径（Q109）。 */
function rollsFor(e: Engine, attacker: UnitState, ids: readonly string[], kind: CurrentAttack['kind'], hitCells: Readonly<Record<string, readonly number[]>>): AttackRolls {
  const card = isCard(kind)
  const linear: Record<string, number> = {}
  const pre = (u: UnitState, kinds: readonly string[]) => {
    for (const k of kinds) for (const { s, i } of enhances(u, k)) if ((s.chance ?? 1) < 1) linear[`${u.id}#${i}`] = judge(e, s.chance!)
  }
  pre(attacker, ['damage-up', 'damage-up-ailing', 'damage-up-tag'])
  const cutKinds = ['damage-cut', 'cut-gather', 'cut-pierce', 'cut-finisher', 'cut-fire', 'cut-water', 'cut-wood', 'cut-light', 'cut-dark']
  const targets: Record<string, AttackRolls['targets'][string]> = {}
  const cells: Record<string, AttackRolls['targets'][string]> = {}
  let multi = false
  for (const id of ids) {
    const t = unit(e, id)
    pre(t, cutKinds)
    const makeRoll = (): AttackRolls['targets'][string] => {
      const ignoreDef = card ? anyPass(e, enhances(attacker, 'ignore-def')).p : 0
      const variable = anyPass(e, enhances(attacker, 'variable')).p
      const hasCut = cutKinds.some((k) => enhances(t, k).length > 0)
      const ignoreCut = hasCut ? judge(e, maxChance(attacker, 'ignore-cut')) : 0
      let crit = card ? judge(e, maxChance(attacker, 'crit')) : 0
      if (crit > 0) {
        // 暴击无效：逐格独立判定，成立即消耗一次（按主动→接力→被动）
        const guard = anyPass(e, enhances(t, 'crit-guard').sort(byOrigin))
        if (guard.hit && guard.p > 0) {
          consume(t, guard.hit.i, crit * guard.p)
          crit *= 1 - guard.p
        }
      }
      return { crit, ignoreDef, variable, ignoreCut }
    }
    if (t.cells.length > 1) {
      multi = true
      targets[id] = { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 }
      for (const cell of hitCells[id] ?? [t.cell]) cells[`${id}:${cell}`] = makeRoll()
    } else {
      targets[id] = makeRoll()
    }
  }
  return multi ? { targets, cells, linear } : { targets, linear }
}

/** 被弱点属性攻击时 MP 上升；多格单位按命中格逐格计入（Q109）。 */
function weakHitMp(e: Engine, attacker: UnitState, ids: readonly string[], s: Strike, rolls: AttackRolls): void {
  const rules = e.state.ruleset
  for (const id of ids) {
    const t = unit(e, id)
    const bonus = enhances(t, 'weak-hit-mp').reduce((sum, { s: st }) => sum + st.value * judge(e, chanceOf(st)), 0)
    if (bonus === 0) continue
    for (const cell of s.hitCells[id] ?? [t.cell]) {
      const cellRoll = rolls.cells?.[`${id}:${cell}`] ?? rolls.targets[id]
      const weak = matchup(attacker.element, t.element) > 0 ? 1 : cellRoll?.variable ?? 0
      if (weak === 0) continue
      addMp(e, t, Math.floor(bonus * 10 * (rules.modifiers?.mp?.hit ?? 1) * rules.roles[t.role]!.hit * mpRate(rules, t) * weak * (s.hit[id] ?? 1)))
    }
  }
}

/** 第 7 步 结算伤害：经伤害插槽，屏障先扣；致命伤先挂起，待生存与忍耐。 */
const damageStep: Step = (e, s) => {
  const attacker = unit(e, s.actor)
  const ids = s.damaged.filter((id) => alive(unit(e, id)))
  if (ids.length === 0) return
  const before = new Map(ids.map((id) => [id, unit(e, id).hp]))
  const action = { kind: 'immediate' as const, action: { actor: s.actor } }
  const route = e.slots.binary32Route?.()
  const hasPassives = route !== undefined && e.state.units.some(u => u.passives.length > 0)
  const prepared = hasPassives && !route.replaced
  let rolls: AttackRolls
  if (prepared) {
    e.state.current = currentOf(e, s)
    validateBinary32BeforeRolls({ frame: frameOf(e.state, e.random), action, actor: s.actor, targets: ids, expected: e.expected })
    rolls = rollBinary32Critical(e.state, attacker, unit(e, ids[0]!), e.expected, () => roll(e) * 2 ** 32)
  } else {
    rolls = rollsFor(e, attacker, ids, s.kind, s.hitCells)
  }
  e.state.current = currentOf(e, s, rolls)
  const input: FormulaInput = { frame: expectedFrame(e), action, actor: s.actor, targets: ids }
  const checkInput = route && ((adjusted: FormulaInput) => {
    if (hasPassives) route.check()
    if (!route.replaced) checkBinary32Preparation(input, adjusted, hasPassives)
  })
  let source: FormulaSource = { kind: 'replace' }
  const resolved = e.slots.damage?.(input, e.expected, checkInput)
  const out = resolved?.output ?? readDamageOutput(input, e.slots.formula(structuredClone(input), (value) => {
    source = { kind: 'implementation', name: 'builtin' }
    return defaultFormula(value, e.expected)
  }), e.expected)
  if (hasPassives) route.check()
  adopt(e, out.random)
  if (!e.expected) log(e, {
    t: 'formula', slot: 'battle:resolve-formula', source: resolved?.source ?? source,
    input: { actor: input.actor, targets: [...input.targets], actionKind: input.action.kind },
    events: out.events, random: { before: input.frame.random.state, after: e.random },
  })
  applyDamage(e, out.events, s)
  const involved = involvedIn(s)
  for (const id of ids) {
    const target = unit(e, id)
    if (target.hp < before.get(id)!) triggerPassives(e, target, 'on-damaged', { target: attacker.id, targets: involved })
  }
  weakHitMp(e, attacker, ids, s, rolls)
}

/** 按事件顺序扣血（Q94：顺序即语义）；屏障吃攻击伤害，余下的才扣 HP。 */
function applyDamage(e: Engine, events: readonly BattleEvent[], s: Strike): void {
  for (const event of events) {
    if (event.type !== 'damage' || event.target === undefined || event.amount === undefined) continue
    const target = unit(e, event.target)
    if (!alive(target)) continue
    const gross = Math.max(0, Math.floor(event.amount))
    const hit = e.expected ? s.hit[target.id] ?? 1 : 1
    let amount = gross * hit
    let absorbed = 0
    const b = target.statuses.findIndex((x) => x.effect === 'enhance' && x.key === 'barrier' && x.value > 0)
    if (b >= 0) {
      const barrier = target.statuses[b]!
      // 推演里先按每个分支的命中概率扣屏障；整块扣除会让后续分支错误地失去屏障。
      absorbed = Math.min(barrier.value, gross) * hit
      target.statuses[b] = { ...barrier, value: barrier.value - absorbed }
      amount = Math.max(0, gross - barrier.value) * hit
    }
    const hp = target.hp
    wound(e, target, amount, { ...(event.tags?.includes('crit') ? { crit: true } : {}), ...(absorbed > 0 ? { absorbed } : {}) })
    if (!e.expected && target.side === 'enemy') e.state.stats.damage += hp - target.hp
  }
}

/** 第 9 步 致命伤：已激活的生存锁 1 HP；否则激活一个生存（取回血量最大的）；否则消耗一个忍耐；都没有即倒下。 */
function lethal(e: Engine, ids: readonly string[], actorId: string, involved: readonly string[]): void {
  for (const id of new Set(ids)) {
    const u = unit(e, id)
    if (u.hp > 0) continue
    if (u.statuses.some((x) => x.effect === 'enhance' && x.key === 'survive' && x.activated)) {
      u.hp = 1
      log(e, { t: 'survive', unit: id })
      continue
    }
    const survive = enhances(u, 'survive').filter((x) => !x.s.activated).sort((a, b) => b.s.value - a.s.value)[0]
    if (survive) {
      u.statuses[survive.i] = { ...survive.s, activated: true }
      u.hp = 1
      log(e, { t: 'survive', unit: id })
      continue
    }
    const endure = anyPass(e, enhances(u, 'endure').sort(byOrigin))
    if (endure.hit && endure.p > 0) {
      consume(u, endure.hit.i, endure.p)
      u.hp = endure.p
      if (!e.expected) log(e, { t: 'endure', unit: id })
      if (endure.p >= 1) continue
    }
    if (!e.expected || u.hp <= 0) log(e, { t: 'down', unit: id })
    if (!alive(u)) {
      const actor = unit(e, actorId)
      triggerPassives(e, u, 'on-down', { target: actor.id, targets: involved })
      if (!alive(u) && alive(actor)) triggerPassives(e, actor, 'on-kill', { target: u.id, targets: involved })
    }
  }
}

const inflictStep: Step = (e, s) => inflictOnHit(e, unit(e, s.actor), s.damaged, (id) => (e.expected ? s.hit[id] ?? 1 : 1))
const lethalStep: Step = (e, s) => lethal(e, s.damaged, s.actor, involvedIn(s))

/**
 * 攻击 MP：floor(floor(round(单卡原始 MP × 聚能 MP) × 蓄势倍率) × 场景修正 × 攻击 MP 率 × MP 获得量)，
 * 以 0.1 为单位逐步取整；只有聚能吃聚能 MP 与蓄势的 MP 倍率。
 */
function attackMp(e: Engine, s: Strike, actor: UnitState): number {
  const rules = e.state.ruleset
  const { mp, build, roles } = rules
  const kind = s.kind as 'gather' | 'pierce' | 'build'
  let raw = Math.round((mp.base[kind] * mp.position[s.position]! + (s.leadGather ? mp.leadGather : 0)) * 10)
  if (kind === 'gather') {
    raw = Math.round(raw * Math.max(0, 1 + stat(actor, 'gather-mp', rules)))
    if (s.stacks > 0) raw = Math.floor(raw * build.gatherMp[s.stacks - 1]!)
  }
  raw = Math.round(raw * (rules.modifiers?.mp?.attack ?? 1))
  return Math.floor(raw * roles[actor.role]!.attack * mpRate(rules, actor))
}

/** 第 10–12 步：攻击 MP 与贯穿攻击时 MP 获得 → 逐格受击 MP（miss 也算，Q99／Q109）→ 被攻击时 MP 上升。 */
const mpStep: Step = (e, s) => {
  const rules = e.state.ruleset
  const actor = unit(e, s.actor)
  addMp(e, actor, attackMp(e, s, actor))
  if (s.kind === 'pierce') {
    const cells = s.damaged.reduce((sum, id) => sum + (s.hitCells[id]?.length ?? 1) * (s.hit[id] ?? 1), 0)
    const bonus = enhances(actor, 'pierce-mp').reduce((sum, { s: st }) => sum + st.value * judge(e, chanceOf(st)), 0)
    addMp(e, actor, Math.round(bonus * 10 * cells))
  }
  for (const id of new Set([...s.targets, ...s.damaged])) {
    const t = unit(e, id)
    for (const _cell of s.hitCells[id] ?? [t.cell]) {
      addMp(e, t, Math.floor(rules.mp.hit * 10 * (rules.modifiers?.mp?.hit ?? 1) * rules.roles[t.role]!.hit * mpRate(rules, t)))
    }
  }
  hitExtras(e, s)
}

function hitExtras(e: Engine, s: Strike): void {
  const rules = e.state.ruleset
  for (const id of s.damaged) {
    const t = unit(e, id)
    const bonus = enhances(t, 'hit-mp').reduce((sum, { s: st }) => sum + st.value * judge(e, chanceOf(st)), 0)
    for (const _cell of s.hitCells[id] ?? [t.cell]) {
      addMp(e, t, Math.floor(bonus * 10 * (rules.modifiers?.mp?.hit ?? 1) * rules.roles[t.role]!.hit * mpRate(rules, t) * (s.hit[id] ?? 1)))
    }
  }
}

/** 反击、追击的人选：各自独立判定，系数取通过的最大值；多人通过时取「有效 ATK × 系数」最高者。 */
function strikers(e: Engine, us: readonly UnitState[], kind: 'counter' | 'chase') {
  const rules = e.state.ruleset
  return us
    .filter((u) => alive(u) && !controlled(u))
    .map((u) => {
      const entries = enhances(u, kind)
      return { u, entries, coefficient: Math.max(0, ...entries.map((x) => x.s.value)) }
    })
    .filter((c) => c.entries.length > 0)
    .sort((a, b) => b.u.atk * atkRate(b.u, rules) * b.coefficient - a.u.atk * atkRate(a.u, rules) * a.coefficient)
}

/** 反击或追击的那一下：伤害 → 生存与忍耐 → 被攻击时 MP 上升（行动阶段第 13、14 步）。 */
function extraStrike(kind: 'counter' | 'chase', actor: string, target: string, coefficient: number) {
  return (st: Strike, en: Engine) => {
    const strike: Strike = {
      actor, kind, position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false, coefficient, stacks: unit(en, actor).stacks,
      target, targets: [target], hit: { [target]: 1 }, damaged: [target], hitCells: { [target]: [unit(en, target).cell] },
    }
    log(en, { t: 'act', actor, kind, targets: [target] })
    runSteps(en, strike, [damageStep, lethalStep, (e2, s2) => hitExtras(e2, s2)])
    void st
  }
}

/** 第 13 步 反击：受伤单位里没倒下、没被控制的各自判定；攻击方反击无效成立则作罢。 */
const counterStep: Step = (e, s) => {
  const attacker = unit(e, s.actor)
  if (!alive(attacker)) return
  const cands = strikers(e, s.damaged.map((id) => unit(e, id)), 'counter')
  if (cands.length === 0) return
  const blocks = enhances(attacker, 'counter-block')
  if (!e.expected) {
    const passers = cands.map((c) => ({ ...c, pass: c.entries.filter((x) => judge(e, chanceOf(x.s)) === 1) })).filter((c) => c.pass.length > 0)
    // 防守方即将反击时，攻击方才判定反击无效
    if (passers.length === 0 || anyPass(e, blocks).p === 1) return
    const chosen = passers.map((c) => ({ u: c.u, coefficient: Math.max(...c.pass.map((x) => x.s.value)) }))
      .sort((a, b) => b.u.atk * atkRate(b.u, e.state.ruleset) * b.coefficient - a.u.atk * atkRate(a.u, e.state.ruleset) * a.coefficient)[0]!
    extraStrike('counter', chosen.u.id, attacker.id, chosen.coefficient)(s, e)
    return
  }
  const block = anyPass(e, blocks).p
  const { out, none } = firstOf(cands.map((c) => ({ p: anyPass(e, c.entries).p * (1 - block), value: c })))
  return [...out.map((o) => ({ p: o.p, apply: extraStrike('counter', o.value.u.id, attacker.id, o.value.coefficient) })), { p: none, apply: () => {} }]
}

/** 第 14 步 追击：指定目标没倒下时，攻击方的队友（不含本人、没被控制）各自判定，对指定目标追击。 */
const chaseStep: Step = (e, s) => {
  const attacker = unit(e, s.actor)
  const target = unitOf(e.state, s.target)
  if (!target || !alive(target)) return
  const cands = strikers(e, sideOf(e.state, attacker.side).filter((u) => u.id !== attacker.id), 'chase')
  if (cands.length === 0) return
  if (!e.expected) {
    const passers = cands.map((c) => ({ ...c, pass: c.entries.filter((x) => judge(e, chanceOf(x.s)) === 1) })).filter((c) => c.pass.length > 0)
    if (passers.length === 0) return
    const chosen = passers.map((c) => ({ u: c.u, coefficient: Math.max(...c.pass.map((x) => x.s.value)) }))
      .sort((a, b) => b.u.atk * atkRate(b.u, e.state.ruleset) * b.coefficient - a.u.atk * atkRate(a.u, e.state.ruleset) * a.coefficient)[0]!
    extraStrike('chase', chosen.u.id, target.id, chosen.coefficient)(s, e)
    return
  }
  const { out, none } = firstOf(cands.map((c) => ({ p: anyPass(e, c.entries).p, value: c })))
  return [...out.map((o) => ({ p: o.p, apply: extraStrike('chase', o.value.u.id, target.id, o.value.coefficient) })), { p: none, apply: () => {} }]
}

const CARD_STEPS: readonly Step[] = [provokeStep, targetStep, beforeAction, evadeStep, protectStep, damageStep, inflictStep, lethalStep, mpStep, counterStep, chaseStep, afterAction]

/** 一击结束后的整理：倒下的清空状态；用完次数的一次性状态与打空的屏障撤下（记 status）。 */
function cleanup(e: Engine): void {
  for (const u of e.state.units) {
    if (!alive(u)) {
      u.statuses = []
      continue
    }
    const kept = u.statuses.filter((x) => !(x.times !== undefined && x.times <= 1e-9) && !(x.effect === 'enhance' && x.key === 'barrier' && x.value <= 1e-9))
    if (kept.length === u.statuses.length) continue
    u.statuses = kept
    log(e, { t: 'status', unit: u.id, statuses: structuredClone(kept) })
  }
}

export function resolveAttack(e: Engine, a: Attack): void {
  const special = a.kind === 'finisher' ? a.actor.finisher! : a.kind === 'avatar' ? a.actor.avatar! : undefined
  const s: Strike = {
    actor: a.actor.id, kind: a.kind, ...(a.direction ? { direction: a.direction } : {}), ...(special ? { range: special.range } : {}),
    position: a.position, combo: a.combo, chain: a.chain, relayDamage: a.relayDamage, leadGather: a.leadGather, stacks: a.actor.stacks,
    target: a.target, ...(a.targetCell !== undefined ? { targetCell: a.targetCell } : {}), targets: [], hit: {}, damaged: [], hitCells: {},
  }
  if (special) {
    const ctx = (st: Strike) => ({ target: st.targets.includes(st.target) ? st.target : st.targets[0], targets: st.targets })
    runSteps(e, s, [
      targetStep,
      beforeAction,
      (en, st) => applyEffects(en, unit(en, st.actor), special.effects, ctx(st), 'active', (x) => 'when' in x && x.when === 'before'),
      damageStep,
      lethalStep,
      (en, st) => applyEffects(en, unit(en, st.actor), special.effects, ctx(st), 'active', (x) => !('when' in x) || x.when !== 'before'),
      afterAction,
    ])
  } else {
    runSteps(e, s, CARD_STEPS)
    // 蓄势：蓄势卡 +1 层；聚能、贯穿用掉层数（蓄势不消耗按概率求和判定）；秘技、化身技不影响
    const actor = a.actor
    const rules = e.state.ruleset
    if (a.kind === 'build') {
      actor.stacks = Math.min(rules.build.maxStacks, actor.stacks + 1)
      log(e, { t: 'stacks', unit: actor.id, stacks: actor.stacks })
    } else if (s.stacks > 0) {
      const keep = sumChance(actor, 'build-keep')
      const kept = e.expected ? keep >= 0.5 : judge(e, keep) === 1
      if (!kept) {
        actor.stacks = 0
        log(e, { t: 'stacks', unit: actor.id, stacks: 0 })
      }
    }
  }
  cleanup(e)
  delete e.state.current
}
