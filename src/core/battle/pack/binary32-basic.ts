// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 单个敌对核心格及无被动横纵贯通的普通攻击实现。开战暴击与一次性防守只对纯聚能生效。
import { nextRandom } from '../../../shared/random'
import type { DamageInput, DamagePipeline } from '../damage'
import { validateRuleset, type Ruleset } from './data'
import { requireDomain, validateCriticalEffects } from './binary32-critical'
import {
  sampleBinary32Basic, validateBinary32ScalarInput,
  type Binary32ScalarInput,
} from './binary32-scalar'

const INT32_MAX = 0x7fff_ffff
const UINT32_MAX = 0xffff_ffff
const MIDPOINT_WORD = 0x8000_0000
const WORD_RANGE = 0x1_0000_0000

type Value = Record<string, unknown>
type CardKind = 'gather' | 'pierce'
type PierceDirection = 'row' | 'column'

interface BasicUnit {
  readonly id: string
  readonly side: 'ally' | 'enemy'
  readonly cell: number
  readonly hp: number
  readonly atk: number
  readonly def: number
  readonly hasPassives: boolean
  readonly hasStatuses: boolean
  readonly hasPierceCard: boolean
}
interface BasicTargetEntry {
  readonly target: string
  readonly scalar: Binary32ScalarInput
  readonly prepared?: { readonly word: number; readonly crit: number }
}
interface BasicCall {
  readonly expected: boolean
  readonly randomState: number
  readonly entries: readonly BasicTargetEntry[]
}
type BasicParameters = Omit<Binary32ScalarInput, 'atk' | 'def' | 'hp'>

const samePierceLine = (a: number, b: number, direction: PierceDirection) =>
  direction === 'row' ? Math.floor(a / 3) === Math.floor(b / 3) : a % 3 === b % 3

function object(value: unknown, label: string): Value {
  requireDomain(value !== null && typeof value === 'object' && !Array.isArray(value), label + '须为对象')
  return value as Value
}
function array(value: unknown, label: string): unknown[] {
  requireDomain(Array.isArray(value), label + '须为数组')
  return value
}
function integer(value: unknown, max: number, label: string): number {
  requireDomain(typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max, label + '不在合法整数范围')
  return value
}
function emptyObject(value: unknown, label: string): void {
  requireDomain(Object.keys(object(value, label)).length === 0, label + '须为空')
}
function emptyArray(value: unknown, label: string): void {
  requireDomain(array(value, label).length === 0, label + '须为空')
}

function readUnit(value: unknown, rules: Ruleset, expected: boolean): BasicUnit {
  const u = object(value, '单位')
  requireDomain(typeof u.id === 'string' && u.id.length > 0, '单位标识须为非空字符串')
  requireDomain(u.side === 'ally' || u.side === 'enemy', '单位阵营不合格')
  requireDomain(u.element === 'none', '只支持无属性单位')
  const cell = integer(u.cell, 8, '核心格')
  const cells = array(u.cells, '占位')
  requireDomain(cells.length === 1 && cells[0] === cell, '只支持唯一核心格占位')
  const hp = integer(u.hp, INT32_MAX, 'HP')
  const maxHp = integer(u.maxHp, INT32_MAX, '最大 HP')
  requireDomain(hp <= maxHp, 'HP 不得超过最大 HP')
  const atk = integer(u.atk, INT32_MAX, '攻击')
  const def = integer(u.def, INT32_MAX, '防御')
  const mp = integer(u.mp10, 100_000, 'MP')
  const mpCap = integer(u.mpCap10, 100_000, 'MP 上限')
  requireDomain(mp <= mpCap, 'MP 不得超过上限')
  integer(u.gauge, rules.relayGauge, '接力槽')
  requireDomain(u.stacks === 0 && u.relayDamage === 0, '不支持蓄势或接力加伤')
  requireDomain(u.finisher === undefined && u.avatar === undefined, '不支持特殊攻击定义')
  for (const field of ['skills', 'relayEffects']) emptyArray(u[field], u.id + '.' + field)
  const passives = array(u.passives, u.id + '.passives')
  const statuses = array(u.statuses, u.id + '.statuses')
  if (passives.length || statuses.length) validateCriticalEffects(u.id, u.side, passives, statuses, expected, rules.status.settle === 'split')
  emptyObject(u.cardBonus, '卡型加成')
  emptyObject(u.cellDef, '逐格防御')
  const cards = array(u.cards, '行动卡')
  requireDomain(cards.length === 5, '每个单位须恰有五张行动卡')
  let hasPierceCard = false
  for (const value of cards) {
    const card = object(value, '行动卡')
    if (card.kind === 'gather') {
      requireDomain(card.direction === undefined, '只支持无方向的聚能卡')
    } else {
      requireDomain(card.kind === 'pierce' && (card.direction === 'row' || card.direction === 'column'), '只支持聚能卡或横纵贯通卡')
      hasPierceCard = true
    }
  }
  return { id: u.id, side: u.side, cell, hp, atk, def, hasPassives: passives.length > 0, hasStatuses: statuses.length > 0, hasPierceCard }
}

/** 空目标也校验同一组规则参数，不为校验而制造对手的攻防或 HP。 */
function readParameters(rules: Ruleset, kind: CardKind, combo: number, position: number): BasicParameters {
  const { defDivisor, baseMin, theoreticalMin, max, variance } = rules.damage
  requireDomain(Number.isFinite(defDivisor) && defDivisor >= 0.01 && defDivisor <= 1000, '防御除数不在合法范围')
  integer(baseMin, INT32_MAX, '基础下限')
  requireDomain(baseMin >= 1 && Math.fround(baseMin) === baseMin, '基础下限须为正的精确 binary32 整数')
  integer(max, INT32_MAX, '上限')
  requireDomain(Math.fround(max) === max && max >= baseMin, '上限须为不小于基础下限的精确 binary32 int32 整数')
  requireDomain(theoreticalMin === baseMin / 2, '理论下限须严格等于基础下限的一半')
  requireDomain(Array.isArray(variance) && variance.length === 2, '浮动区间须有两个端点')
  const [lo, hi] = variance
  requireDomain(Number.isFinite(lo) && Number.isFinite(hi) && lo >= 0 && lo <= 1 && hi >= 1 && hi <= 2 && lo + hi === 2 && lo === 2 - hi, '浮动区间须在合法范围内精确关于 1 对称')
  const cardCoefficient = rules.cardBase[kind][combo]!
  requireDomain(Number.isFinite(cardCoefficient) && cardCoefficient >= 0 && cardCoefficient <= 100, '卡型系数不在合法范围')
  if (kind === 'gather') return { defDivisor, baseMin, theoreticalMin, max, variance, cardCoefficient }
  const positionMultiplier = rules.piercePosition[position]!
  requireDomain(Number.isFinite(positionMultiplier) && positionMultiplier >= 1 && positionMultiplier <= 100, '位置倍率不在合法范围')
  return { defDivisor, baseMin, theoreticalMin, max, variance, cardCoefficient, positionMultiplier }
}

/** 在取样之前校验支持域；空目标仍须验证完整基础域。 */
function readCall(input: DamageInput, preparing = false): BasicCall {
  const value = object(input, '输入')
  requireDomain(typeof value.expected === 'boolean', '须明确给出推演模式')
  const frame = object(value.frame, '战斗帧')
  const random = object(frame.random, '随机状态')
  requireDomain(random.algorithm === 'mulberry32', '随机算法不受支持')
  const randomState = integer(random.state, UINT32_MAX, '随机状态')
  const state = object(frame.data, '战斗数据')
  requireDomain(state.format === 1, '只支持内置战斗数据格式')
  const problem = validateRuleset(state.ruleset)
  requireDomain(problem === undefined, '规则表不合格：' + (problem ?? ''))
  const rules = state.ruleset as Ruleset
  requireDomain(rules.deal.hand >= 3, '发卡数量须至少为三')
  // 通用规则校验的数组遍历会略过缺位，这里逐一下标检查完整支持域。
  const gather = rules.cardBase.gather
  requireDomain([0, 1, 2, 3].every(index => Number.isFinite(gather[index]) && gather[index]! >= 0 && gather[index]! <= 100), '聚能系数四项须为 0–100 的有限数')
  requireDomain(rules.element.none === undefined || rules.element.none === 1, '无属性系数须为一')
  requireDomain(rules.modifiers?.damage?.card === undefined || rules.modifiers.damage.card === 1, '不支持普通攻击场景加成')
  requireDomain(rules.status.cap[0] <= 0 && rules.status.cap[1] >= 0, '状态区间须包含零')
  for (const interval of [rules.status.cardWeak, rules.status.elementWeak, rules.status.general]) {
    requireDomain(interval[0] <= 1 && interval[1] >= 1, '无效果系数的区间须包含一')
  }
  const members = array(state.units, '单位列表')
  requireDomain(members.length >= 2 && members.length <= 14, '完整编成须有 2–14 个单位')
  const units = Array.from(members, member => readUnit(member, rules, input.expected))
  const critical = units.some(u => u.hasPassives)
  const hasEffects = units.some(u => u.hasPassives || u.hasStatuses)
  const hasPierceCard = units.some(u => u.hasPierceCard)
  requireDomain(!hasEffects || !hasPierceCard, '带开战暴击或防守效果的编成不支持贯通卡')
  const ids = new Set<string>()
  const cells = { ally: new Set<number>(), enemy: new Set<number>() }
  for (const unit of units) {
    requireDomain(!ids.has(unit.id), '单位标识须全局唯一')
    requireDomain(!cells[unit.side].has(unit.cell), '同侧单位核心格不得重叠')
    ids.add(unit.id)
    cells[unit.side].add(unit.cell)
  }
  requireDomain(cells.ally.size >= 1 && cells.ally.size <= 5 && cells.enemy.size >= 1 && cells.enemy.size <= 9, '我方须为 1–5 人，敌方须为 1–9 人')
  if (critical) {
    requireDomain(rules.status.crit.multiply === 2, '带暴击时暴击倍率须为二')
  }
  requireDomain(typeof value.actor === 'string', '攻击方标识须为字符串')
  const actor = units.find(unit => unit.id === value.actor)
  requireDomain(actor !== undefined, '攻击方不在本场战斗中')
  const current = object(state.current, '当前攻击')
  requireDomain(current.actor === actor.id, '当前攻击须由指定单位发动')
  let kind: CardKind
  let direction: PierceDirection | undefined
  if (current.kind === 'gather') {
    requireDomain(current.direction === undefined, '不支持额外系数、方向或范围')
    kind = 'gather'
  } else {
    requireDomain(current.kind === 'pierce' && (current.direction === 'row' || current.direction === 'column'), '只支持聚能卡或横纵贯通卡')
    requireDomain(!hasEffects, '带开战暴击或防守效果的编成不支持横纵贯通攻击')
    kind = 'pierce'
    direction = current.direction
  }
  if (!hasEffects && (hasPierceCard || kind === 'pierce')) {
    const pierce = rules.cardBase.pierce
    requireDomain([0, 1, 2, 3].every(index => Number.isFinite(pierce[index]) && pierce[index]! >= 0 && pierce[index]! <= 100), '贯通系数四项须为 0–100 的有限数')
    requireDomain([0, 1, 2].every(index => Number.isFinite(rules.piercePosition[index]) && rules.piercePosition[index]! >= 1 && rules.piercePosition[index]! <= 100), '贯通位置倍率三项须为 1–100 的有限数')
  }
  if (critical) requireDomain(current.expected === input.expected, '本击推演模式不一致')
  const position = integer(current.position, 2, '出卡位置')
  const combo = integer(current.combo, 3, '组合')
  requireDomain(current.chain === -1 && current.relayDamage === 0, '不支持特殊连位或接力加伤')
  requireDomain(current.coefficient === undefined && current.range === undefined, '不支持额外系数、方向或范围')
  const parameters = readParameters(rules, kind, combo, position)
  if (critical) requireDomain(parameters.cardCoefficient <= 1, '带暴击时本击聚能系数须在零到一之间')
  const targets = array(value.targets, '目标列表')
  requireDomain(targets.length <= (kind === 'gather' ? 1 : 3), kind === 'gather' ? '只支持零或一个目标' : '横纵贯通最多支持三个目标')
  if (targets.length === 0) return { entries: [], expected: value.expected, randomState }
  let targetUnits: readonly BasicUnit[]
  if (kind === 'gather') {
    const opponent = units.find(unit => unit.id === targets[0])
    requireDomain(opponent !== undefined && opponent.side !== actor.side && current.target === opponent.id, '目标须为当前攻击指定的敌对单位')
    requireDomain(current.targetCell === undefined || current.targetCell === opponent.cell, '目标格须为对方核心格')
    targetUnits = [opponent]
  } else {
    const primary = units.find(unit => unit.id === current.target)
    requireDomain(primary !== undefined && primary.side !== actor.side && primary.hp > 0, '主目标须为在场的敌对单位')
    requireDomain(current.targetCell === undefined || current.targetCell === primary.cell, '目标格须为主目标核心格')
    const expectedTargets = units
      .filter(unit => unit.side !== actor.side && unit.hp > 0 && samePierceLine(unit.cell, primary.cell, direction!))
      .sort((a, b) => a.cell - b.cell)
    requireDomain(
      expectedTargets.length >= 1 && expectedTargets.length <= 3 &&
        targets.length === expectedTargets.length &&
        expectedTargets.every((unit, index) => targets[index] === unit.id),
      '横纵贯通目标须按核心格升序包含该线全部在场敌对单位',
    )
    targetUnits = expectedTargets
  }
  const entries = targetUnits.map(unit => {
    const scalar: Binary32ScalarInput = { ...parameters, atk: actor.atk, def: unit.def, hp: unit.hp }
    validateBinary32ScalarInput(scalar)
    return { target: unit.id, scalar }
  })
  const hitCells = object(current.hitCells, '命中格')
  requireDomain(
    Object.keys(hitCells).length === targetUnits.length && targetUnits.every(unit => Object.hasOwn(hitCells, unit.id)),
    '命中格须只含本次目标',
  )
  for (const unit of targetUnits) {
    const hit = array(hitCells[unit.id], '目标命中格')
    requireDomain(hit.length === 1 && hit[0] === unit.cell, '只支持单个核心格命中')
  }
  if (critical && preparing) return { entries, expected: input.expected, randomState }
  const rolls = object(current.rolls, '判定结果')
  const rollTargets = object(rolls.targets, '目标判定')
  requireDomain(
    Object.keys(rollTargets).length === targetUnits.length && targetUnits.every(unit => Object.hasOwn(rollTargets, unit.id)),
    '判定须只含本次目标',
  )
  emptyObject(rolls.linear, '线性状态判定')
  if (rolls.cells !== undefined) emptyObject(rolls.cells, '逐格判定')
  if (critical) {
    const result = object(rollTargets[targetUnits[0]!.id], '目标判定结果')
    requireDomain(Object.keys(result).length === 4 && ['ignoreDef', 'variable', 'ignoreCut'].every(flag => result[flag] === 0), '只支持暴击以外均为零的判定')
    const crit = result.crit
    requireDomain(typeof crit === 'number' && (value.expected ? crit >= 0 && crit <= 1 : crit === 0 || crit === 1), '暴击判定不合格')
    if (value.expected) requireDomain(!Object.hasOwn(rolls, 'varianceWord'), '推演不得携带真实浮动字')
    const word = value.expected ? MIDPOINT_WORD : integer(rolls.varianceWord, UINT32_MAX, '本击预取的浮动字')
    return { entries: [{ ...entries[0]!, prepared: { crit, word } }], expected: value.expected, randomState }
  }
  requireDomain(!Object.hasOwn(rolls, 'varianceWord'), '无暴击定义时只支持中性判定')
  for (const unit of targetUnits) {
    const result = object(rollTargets[unit.id], '目标判定结果')
    requireDomain(
      Object.keys(result).length === 4 && ['crit', 'ignoreDef', 'variable', 'ignoreCut'].every(flag => result[flag] === 0),
      '无暴击定义时只支持中性判定',
    )
  }
  return { entries, expected: value.expected, randomState }
}

/** 在工作副本抽数及扣次以前校验支持域；before 调整数值后，公式入口还会重新校验。 */
export function validateBinary32BeforeRolls(input: DamageInput): void {
  readCall(input, true)
}

export const binary32Basic: DamagePipeline = Object.freeze({
  resolve(input: DamageInput) {
    const call = readCall(input)
    if (call.entries.length === 0) return { events: [] }
    let nextState: number | undefined
    const takeWord = () => {
      if (call.expected) return MIDPOINT_WORD
      const next = nextRandom(nextState ?? call.randomState)
      nextState = next.state
      return next.value * WORD_RANGE
    }
    const events = call.entries.map(({ target, scalar, prepared }) => {
      const amountFor = (critical: boolean) =>
        sampleBinary32Basic(scalar, takeWord, prepared && { word: prepared.word, critical }).requested
      const crit = prepared?.crit ?? 0
      let amount = amountFor(crit === 1)
      // 试算分开处理低伤边界和整数化，再按未被挡住的暴击概率加权。
      if (crit > 0 && crit < 1) amount += (amountFor(true) - amount) * crit
      const tags = !call.expected && crit === 1 ? { tags: ['crit'] } : {}
      return { type: 'damage' as const, target, amount, ...tags }
    })
    return nextState === undefined ? { events } : { events, random: { algorithm: 'mulberry32' as const, state: nextState } }
  },
})
