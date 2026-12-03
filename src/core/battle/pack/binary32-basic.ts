// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 单个敌对核心格的普通攻击实现。开战暴击与一次性防守使用本击预先取得的浮动字。
import { nextRandom } from '../../../shared/random'
import type { DamageInput, DamagePipeline } from '../damage'
import { validateRuleset, type Ruleset } from './data'
import { requireDomain, validateCriticalEffects } from './binary32-critical'
import { roundAndApplyDamage } from './damage-stages'
import {
  calculateBinary32Basic, sampleBinary32Basic, validateBinary32ScalarInput,
  type Binary32ScalarInput,
} from './binary32-scalar'

const INT32_MAX = 0x7fff_ffff
const UINT32_MAX = 0xffff_ffff
const MIDPOINT_WORD = 0x8000_0000
const WORD_RANGE = 0x1_0000_0000

type Value = Record<string, unknown>
interface BasicUnit {
  readonly id: string
  readonly side: 'ally' | 'enemy'
  readonly cell: number
  readonly hp: number
  readonly atk: number
  readonly def: number
  readonly hasPassives: boolean
}
type BasicCall = {
  readonly expected: boolean
  readonly randomState: number
} & ({ readonly target: undefined } | {
  readonly target: string
  readonly scalar: Binary32ScalarInput
  readonly prepared?: { readonly word: number; readonly crit: number }
})
type BasicParameters = Omit<Binary32ScalarInput, 'atk' | 'def' | 'hp'>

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
  for (const value of cards) {
    const card = object(value, '行动卡')
    requireDomain(card.kind === 'gather' && card.direction === undefined, '只支持无方向的聚能卡')
  }
  return { id: u.id, side: u.side, cell, hp, atk, def, hasPassives: passives.length > 0 }
}

/** 空目标也校验同一组规则参数，不为校验而制造对手的攻防或 HP。 */
function readParameters(rules: Ruleset, combo: number): BasicParameters {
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
  const cardCoefficient = rules.cardBase.gather[combo]!
  requireDomain(Number.isFinite(cardCoefficient) && cardCoefficient >= 0 && cardCoefficient <= 100, '卡型系数不在合法范围')
  return { defDivisor, baseMin, theoreticalMin, max, variance, cardCoefficient }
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
  if (critical) {
    requireDomain(units.length <= 3, '带暴击或防守被动时只支持一对一、一对二或二对一编成')
    requireDomain(rules.status.crit.multiply === 2, '带暴击时暴击倍率须为二')
  }
  const ids = new Set<string>()
  const cells = { ally: new Set<number>(), enemy: new Set<number>() }
  for (const unit of units) {
    requireDomain(!ids.has(unit.id), '单位标识须全局唯一')
    requireDomain(!cells[unit.side].has(unit.cell), '同侧单位核心格不得重叠')
    ids.add(unit.id)
    cells[unit.side].add(unit.cell)
  }
  requireDomain(cells.ally.size >= 1 && cells.ally.size <= 5 && cells.enemy.size >= 1 && cells.enemy.size <= 9, '我方须为 1–5 人，敌方须为 1–9 人')
  requireDomain(typeof value.actor === 'string', '攻击方标识须为字符串')
  const actor = units.find(unit => unit.id === value.actor)
  requireDomain(actor !== undefined, '攻击方不在本场战斗中')
  const current = object(state.current, '当前攻击')
  requireDomain(current.actor === actor.id && current.kind === 'gather', '当前攻击须由指定单位使用聚能卡')
  if (critical) requireDomain(current.expected === input.expected, '本击推演模式不一致')
  integer(current.position, 2, '出卡位置')
  const combo = integer(current.combo, 3, '组合')
  requireDomain(current.chain === -1 && current.relayDamage === 0, '不支持特殊连位或接力加伤')
  requireDomain(current.coefficient === undefined && current.direction === undefined && current.range === undefined, '不支持额外系数、方向或范围')
  const parameters = readParameters(rules, combo)
  if (critical) requireDomain(parameters.cardCoefficient === 1, '带暴击时本击聚能系数须为一')
  const targets = array(value.targets, '目标列表')
  requireDomain(targets.length <= 1, '只支持零或一个目标')
  if (targets.length === 0) return { target: undefined, expected: value.expected, randomState }
  const opponent = units.find(unit => unit.id === targets[0])
  requireDomain(opponent !== undefined && opponent.side !== actor.side && current.target === opponent.id, '目标须为当前攻击指定的敌对单位')
  const scalar: Binary32ScalarInput = { ...parameters, atk: actor.atk, def: opponent.def, hp: opponent.hp }
  validateBinary32ScalarInput(scalar)
  requireDomain(current.targetCell === undefined || current.targetCell === opponent.cell, '目标格须为对方核心格')
  const hitCells = object(current.hitCells, '命中格')
  requireDomain(Object.keys(hitCells).length === 1 && Object.hasOwn(hitCells, opponent.id), '命中格须只含本次目标')
  const hit = array(hitCells[opponent.id], '目标命中格')
  requireDomain(hit.length === 1 && hit[0] === opponent.cell, '只支持单个核心格命中')
  if (critical) {
    // 两端值覆盖所有单精度浮动结果；用常量检查，不推进战斗随机状态。
    const low = calculateBinary32Basic(scalar, [UINT32_MAX, UINT32_MAX])
    const high = calculateBinary32Basic(scalar, [0, 0])
    requireDomain(low.branch === 'ordinary' && high.branch === 'ordinary' && Math.fround(high.ordinary * 2) <= scalar.max,
      '带暴击时浮动区间可能触发低尾重抽或伤害上限')
    if (preparing) return { scalar, target: opponent.id, expected: input.expected, randomState }
  }
  const rolls = object(current.rolls, '判定结果')
  const rollTargets = object(rolls.targets, '目标判定')
  requireDomain(Object.keys(rollTargets).length === 1 && Object.hasOwn(rollTargets, opponent.id), '判定须只含本次目标')
  const result = object(rollTargets[opponent.id], '目标判定结果')
  requireDomain(Object.keys(result).length === 4 && ['ignoreDef', 'variable', 'ignoreCut'].every(flag => result[flag] === 0), '只支持暴击以外均为零的判定')
  emptyObject(rolls.linear, '线性状态判定')
  if (rolls.cells !== undefined) emptyObject(rolls.cells, '逐格判定')
  if (critical) {
    const crit = result.crit
    requireDomain(typeof crit === 'number' && (value.expected ? crit >= 0 && crit <= 1 : crit === 0 || crit === 1), '暴击判定不合格')
    if (value.expected) requireDomain(!Object.hasOwn(rolls, 'varianceWord'), '推演不得携带真实浮动字')
    const word = value.expected ? MIDPOINT_WORD : integer(rolls.varianceWord, UINT32_MAX, '本击预取的浮动字')
    return { scalar, target: opponent.id, expected: value.expected, randomState, prepared: { crit, word } }
  }
  requireDomain(result.crit === 0 && !Object.hasOwn(rolls, 'varianceWord'), '无暴击定义时只支持中性判定')
  return { scalar, target: opponent.id, expected: value.expected, randomState }
}

/** 在工作副本抽数及扣次以前校验支持域；before 调整数值后，公式入口还会重新校验。 */
export function validateBinary32BeforeRolls(input: DamageInput): void {
  readCall(input, true)
}

export const binary32Basic: DamagePipeline = Object.freeze({
  resolve(input: DamageInput) {
    const call = readCall(input)
    if (call.target === undefined) return { events: [] }
    if (call.prepared) {
      const { word, crit } = call.prepared
      const normal = calculateBinary32Basic(call.scalar, [word])
      const doubled = roundAndApplyDamage(Math.fround(normal.ordinary * 2), call.scalar.hp)
      const amount = normal.requested + (doubled.requested - normal.requested) * crit
      const tags = !call.expected && crit === 1 ? { tags: ['crit'] } : {}
      return { events: [{ type: 'damage', target: call.target, amount, ...tags }] }
    }
    let randomState = call.randomState
    const trace = call.expected
      ? calculateBinary32Basic(call.scalar, [MIDPOINT_WORD, MIDPOINT_WORD])
      : sampleBinary32Basic(call.scalar, () => {
        const next = nextRandom(randomState)
        randomState = next.state
        return next.value * WORD_RANGE
      })
    const events = [{ type: 'damage', target: call.target, amount: trace.requested }]
    // 中点估计没有消费真实随机流，完全省略 random，不能返回原状态充当未消费。
    return call.expected ? { events } : { events, random: { algorithm: 'mulberry32' as const, state: randomState } }
  },
})
