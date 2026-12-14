// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 受限普通攻击的逐步单精度计算；只接收标量与明确的随机字，不读取战斗或宿主状态。
import { roundAndApplyDamage, type DamageApplication } from './damage-stages'

const INT32_MAX = 0x7fff_ffff
const UINT32_MAX = 0xffff_ffff
const f32 = Math.fround

export interface Binary32ScalarInput {
  readonly atk: number
  readonly def: number
  readonly hp: number
  readonly defDivisor: number
  readonly baseMin: number
  readonly theoreticalMin: number
  readonly max: number
  readonly variance: readonly [number, number]
  readonly cardCoefficient: number
  readonly positionMultiplier?: number
}

export interface Binary32Sample {
  readonly word: number
  readonly word32: number
  readonly unit: number
  readonly draw: number
  readonly factor: number
}

/** 内部数值对照结果；不扩展伤害事件或持久追溯协议。 */
export interface Binary32ScalarTrace extends DamageApplication {
  readonly atk32: number
  readonly def32: number
  readonly defMultiplier: number
  readonly cardCoefficient32: number
  readonly r: number
  readonly width: number
  readonly upper: number
  readonly penalty: number
  readonly raw: number
  readonly base: number
  readonly lower: number
  readonly varied: number
  readonly ordinary: number
  readonly damage: number
  readonly branch: 'ordinary' | 'cap' | 'low-tail'
  readonly samples: readonly Binary32Sample[]
  /** 本标量计算使用的随机字数；中点推演的字由常量提供，不表示消耗了真实随机流。 */
  readonly sampleCount: 1 | 2
}

function requireValue(ok: boolean, message: string): asserts ok {
  if (!ok) throw new Error('binary32-basic：' + message)
}

const int32 = (value: number) =>
  Number.isInteger(value) && value >= 0 && value <= INT32_MAX
const uint32 = (value: number) =>
  Number.isInteger(value) && value >= 0 && value <= UINT32_MAX

/** 校验完整标量域；空目标适配路径也须先完成这些检查。 */
export function validateBinary32ScalarInput(input: Binary32ScalarInput): void {
  requireValue(input !== null && typeof input === 'object', '标量输入须为对象')
  requireValue(int32(input.atk) && int32(input.def), '攻防须为非负 int32 整数')
  requireValue(int32(input.hp), 'HP 须为非负 int32 整数')
  requireValue(Number.isFinite(input.defDivisor) && input.defDivisor >= 0.01 && input.defDivisor <= 1000, '防御除数不在合法范围')
  requireValue(int32(input.baseMin) && input.baseMin >= 1 && f32(input.baseMin) === input.baseMin, '基础下限须为正的精确 binary32 整数')
  requireValue(int32(input.max) && f32(input.max) === input.max && input.max >= input.baseMin, '上限须为不小于基础下限的精确 binary32 int32 整数')
  requireValue(input.theoreticalMin === input.baseMin / 2, '理论下限须严格等于基础下限的一半')
  requireValue(Array.isArray(input.variance) && input.variance.length === 2, '浮动区间须有两个端点')
  const [lo, hi] = input.variance
  requireValue(Number.isFinite(lo) && Number.isFinite(hi) && lo >= 0 && lo <= 1 && hi >= 1 && hi <= 2 && lo + hi === 2 && lo === 2 - hi, '浮动区间须在合法范围内精确关于 1 对称')
  requireValue(Number.isFinite(input.cardCoefficient) && input.cardCoefficient >= 0 && input.cardCoefficient <= 100, '卡型系数不在合法范围')
  if (input.positionMultiplier !== undefined) {
    requireValue(Number.isFinite(input.positionMultiplier) && input.positionMultiplier >= 1 && input.positionMultiplier <= 100, '位置倍率不在合法范围')
  }
}

/** 仅供本插件内部适配使用的惰性取样；每条已声明分支只取一或两个随机字。 */
export function sampleBinary32Basic(
  input: Binary32ScalarInput,
  takeWord: () => number,
  prepared?: { readonly word: number; readonly critical: boolean },
): Binary32ScalarTrace {
  validateBinary32ScalarInput(input)
  requireValue(typeof takeWord === 'function', '取样器须为同步函数')
  const atk32 = f32(input.atk)
  const def32 = f32(input.def)
  // 除法及半宽的减除先按 binary64 执行，最后才转换；不预先量化配置。
  const defMultiplier = f32(1 / input.defDivisor)
  const cardCoefficient32 = f32(input.cardCoefficient)
  const r = f32((input.variance[1] - input.variance[0]) / 2)
  const width = f32(2 * r)
  const upper = f32(1 + r)
  const penalty = f32(def32 * defMultiplier)
  const raw = f32(atk32 - penalty)
  const base = Math.max(input.baseMin, raw)
  const lower = input.baseMin / 2
  const samples: Binary32Sample[] = []
  const sample = (word: number): Binary32Sample => {
    requireValue(uint32(word), '随机字须为 uint32 整数')
    // 高端随机字转换后可成为 2^32；此后不转回整数，归一化值允许等于 1。
    const word32 = f32(word)
    const unit = f32(word32 * 2 ** -32)
    const draw = f32(unit * width)
    const factor = f32(upper - draw)
    const result = { word, word32, unit, draw, factor }
    samples.push(result)
    return result
  }
  const varied = f32(base * sample(prepared?.word ?? takeWord()).factor)
  const cardOrdinary = f32(varied * cardCoefficient32)
  const positionMultiplier32 = input.positionMultiplier === undefined ? 1 : f32(input.positionMultiplier)
  // 贯通位置倍率与卡型系数按顺序各自舍入为单精度，再进入上限与暴击判断。
  const ordinary = positionMultiplier32 > 1 ? f32(cardOrdinary * positionMultiplier32) : cardOrdinary
  let damage = prepared?.critical ? f32(ordinary * 2) : ordinary
  let branch: Binary32ScalarTrace['branch'] = 'ordinary'
  if (damage > input.max) {
    damage = input.max
    branch = 'cap'
  } else if (damage < lower) {
    // 防守与暴击已计入比较值。补抽只按阈值和新浮动计算一次。
    damage = f32(lower * sample(takeWord()).factor)
    branch = 'low-tail'
  }
  const application = roundAndApplyDamage(damage, input.hp)
  return {
    atk32, def32, defMultiplier, cardCoefficient32, r, width, upper,
    penalty, raw, base, lower, varied, ordinary, damage, branch,
    samples, sampleCount: samples.length as 1 | 2, ...application,
  }
}

/** 固定输入版用于独立数值对照；第二字只有低尾分支会使用。 */
export function calculateBinary32Basic(input: Binary32ScalarInput, words: readonly number[]): Binary32ScalarTrace {
  requireValue(Array.isArray(words) && words.length >= 1 && words.length <= 2, '须提供一或两个随机字')
  for (const word of words) requireValue(uint32(word), '随机字须为 uint32 整数')
  let index = 0
  return sampleBinary32Basic(input, () => {
    requireValue(index < words.length, '低尾分支缺少第二随机字')
    return words[index++]!
  })
}
