// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Battle 三个机制插槽的输入输出与校验（设计文稿 §18、§27，附录 D Q72、Q93、Q94，doc-v1.84.0）。
// 插槽只报「顺序」「目标」「结算事件」，不直接改写 BattleFrame；这里给规则项与测试共用的整份校验，
// 任一项不合格即抛出，由调用方按 Q93 的原子提交整次拒绝。
import type { BattleAction, BattleFrame } from './runtime'
import { UINT32_MAX } from './runtime'

export interface TurnOrderInput {
  readonly frame: BattleFrame
  /** 本回合可行动单位，非空、无重复。 */
  readonly units: readonly string[]
}

export interface TurnOrderOutput {
  /** 必须是 `units` 的排列：不重、不漏、只含 `units` 里的标识。 */
  readonly order: readonly string[]
  readonly random?: { readonly algorithm: 'mulberry32'; readonly state: number }
}

export interface TargetingInput {
  readonly frame: BattleFrame
  readonly action: BattleAction
  readonly actor: string
  /** 可选目标，可能为空。 */
  readonly candidates: readonly string[]
}

export interface TargetingOutput {
  /** `candidates` 的子集、不重复；允许为空，表示这次行动没有合法目标。 */
  readonly targets: readonly string[]
  readonly random?: { readonly algorithm: 'mulberry32'; readonly state: number }
}

export interface FormulaInput {
  readonly frame: BattleFrame
  readonly action: BattleAction
  readonly actor: string
  /** 已由 targeting 给出的目标。 */
  readonly targets: readonly string[]
}

/** 结算事实：框架不预设 type 枚举，顺序即语义。 */
export interface BattleEvent {
  readonly type: string
  readonly target?: string
  readonly amount?: number
  readonly tags?: readonly string[]
}

export interface FormulaOutput {
  readonly events: readonly BattleEvent[]
  readonly random?: { readonly algorithm: 'mulberry32'; readonly state: number }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const labels = (value: unknown, label: string): string[] => {
  if (!Array.isArray(value)) throw new Error(`${label} 须为数组`)
  const out: string[] = []
  for (const [index, one] of value.entries()) {
    if (typeof one !== 'string' || one.length === 0) throw new Error(`${label}[${index}] 须为非空字符串`)
    out.push(one)
  }
  if (new Set(out).size !== out.length) throw new Error(`${label} 不得重复`)
  return out
}

const uint32 = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > UINT32_MAX) {
    throw new Error(`${label} 须为 0～4294967295 的整数`)
  }
  return value
}

/** 交回的随机状态若存在就校验形状；不存在表示这次没有消耗随机数。 */
function readRandom(output: Record<string, unknown>, label: string): { algorithm: 'mulberry32'; state: number } | undefined {
  const random = output.random
  if (random === undefined) return undefined
  if (!isObject(random)) throw new Error(`${label}.random 须为对象`)
  if (random.algorithm !== 'mulberry32') throw new Error(`${label}.random.algorithm 只取 mulberry32`)
  return { algorithm: 'mulberry32', state: uint32(random.state, `${label}.random.state`) }
}

/** 回合顺序：输出必须是输入的排列，不确定顺序时不能靠空列表蒙混。 */
export function readTurnOrder(input: TurnOrderInput, output: unknown): TurnOrderOutput {
  // 输入的可行动单位非空、无重复（Q94）：否则空列表也会被当成合法排列
  if (labels(input.units, 'TurnOrderInput.units').length === 0) throw new Error('TurnOrderInput.units 须非空')
  if (!isObject(output)) throw new Error('TurnOrderOutput 须为对象')
  const order = labels(output.order, 'TurnOrderOutput.order')
  if (order.length !== input.units.length) {
    throw new Error(`TurnOrderOutput.order 须与可行动单位数相同（${input.units.length}），实际 ${order.length}`)
  }
  const units = new Set(input.units)
  for (const id of order) if (!units.has(id)) throw new Error(`TurnOrderOutput.order 含外来单位：${id}`)
  const random = readRandom(output, 'TurnOrderOutput')
  return Object.freeze(random ? { order: Object.freeze(order), random } : { order: Object.freeze(order) })
}

/** 目标选择：只能是候选的子集，允许为空，不许静默补目标。 */
export function readTargets(input: TargetingInput, output: unknown): TargetingOutput {
  if (!isObject(output)) throw new Error('TargetingOutput 须为对象')
  const targets = labels(output.targets, 'TargetingOutput.targets')
  const candidates = new Set(input.candidates)
  for (const id of targets) if (!candidates.has(id)) throw new Error(`TargetingOutput.targets 含候选之外的目标：${id}`)
  const random = readRandom(output, 'TargetingOutput')
  return Object.freeze(random ? { targets: Object.freeze(targets), random } : { targets: Object.freeze(targets) })
}

/** 单次公式结算事件数组上限（H-12）：防止恶意机制输出海量事件放大扣血循环。 */
export const MAX_FORMULA_EVENTS = 256

/** 结算事件：字段越界、外来目标或重复标记都整次拒绝；顺序保持原样。 */
export function readEvents(input: FormulaInput, output: unknown): FormulaOutput {
  if (!isObject(output)) throw new Error('FormulaOutput 须为对象')
  if (!Array.isArray(output.events)) throw new Error('FormulaOutput.events 须为数组')
  if (output.events.length > MAX_FORMULA_EVENTS) throw new Error(`FormulaOutput.events 数量超过上限：${MAX_FORMULA_EVENTS}`)
  const targets = new Set(input.targets)
  const events = output.events.map((one, index) => {
    const label = `FormulaOutput.events[${index}]`
    if (!isObject(one)) throw new Error(`${label} 须为对象`)
    if (typeof one.type !== 'string' || one.type.length === 0) throw new Error(`${label}.type 须为非空字符串`)
    if (one.target !== undefined) {
      if (typeof one.target !== 'string') throw new Error(`${label}.target 须为字符串`)
      if (!targets.has(one.target)) throw new Error(`${label}.target 不在本次目标里：${one.target}`)
    }
    if (one.amount !== undefined && (typeof one.amount !== 'number' || !Number.isFinite(one.amount))) {
      throw new Error(`${label}.amount 须为有限数`)
    }
    const tags = one.tags === undefined ? undefined : labels(one.tags, `${label}.tags`)
    const event: { type: string; target?: string; amount?: number; tags?: readonly string[] } = { type: one.type }
    if (one.target !== undefined) event.target = one.target as string
    if (one.amount !== undefined) event.amount = one.amount as number
    if (tags) event.tags = Object.freeze(tags)
    return Object.freeze(event)
  })
  const random = readRandom(output, 'FormulaOutput')
  return Object.freeze(random
    ? { events: Object.freeze(events), random }
    : { events: Object.freeze(events) })
}
