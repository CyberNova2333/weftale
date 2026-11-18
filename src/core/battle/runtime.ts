// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Battle 的运行载荷与状态机（设计文稿 §18、§27，附录 D Q71、Q93，doc-v1.83.0）：纯函数，不依赖 Cordis 与 DOM。
// 这里只裁决字段校验、随机状态、原子提交、终局与结算；通知与插槽由根插件负责。
import { deepFreeze } from '../../shared/freeze'
import type { RulePipeline } from '../../shared/rule-pipeline'
import type { RewardGrant } from './rewards'

/** 玩法状态：可结构化克隆的非数组对象，读取时复制、不暴露内部状态。 */
export type BattleData = Readonly<Record<string, unknown>>
export type BattleResult = BattleData & { readonly reward?: RewardGrant }

export interface BattleSpec {
  readonly seed: number
  readonly data: BattleData
  readonly reward?: string
}

export type BattleAction =
  | { readonly kind: 'immediate'; readonly action: BattleData }
  | { readonly kind: 'turn'; readonly actions: readonly BattleData[] }

export interface BattleFrame {
  readonly data: BattleData
  readonly random: { readonly algorithm: 'mulberry32'; readonly state: number }
  readonly result?: BattleResult
}

export type BattleSnapshot =
  | { readonly status: 'idle' }
  | { readonly status: 'active' | 'ended' | 'settled'; readonly frame: BattleFrame }

/** 显式种子与随机状态的取值范围（Q93：不静默截断）。 */
export const UINT32_MAX = 0xffff_ffff

export interface BattleRuntime {
  readonly frame: BattleFrame
  readonly settled: boolean
  readonly result?: BattleResult
  readonly reward?: string
}

const uint32 = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > UINT32_MAX) {
    throw new Error(`${label} 须为 0～4294967295 的整数`)
  }
  return value
}

const object = (value: unknown, label: string): Readonly<Record<string, unknown>> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} 必须是对象`)
  return value as Readonly<Record<string, unknown>>
}

const copy = (value: unknown, label: string): BattleData => {
  object(value, label)
  try {
    return deepFreeze(structuredClone(value)) as BattleData
  } catch (error) {
    throw new Error(`${label} 必须是可结构化克隆的对象：${String(error)}`)
  }
}

const REWARD = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
/** 读 `start` 的入参：种子取显式值，随机状态从它起步（Q71「不从时间或 Math.random 隐式取种子」）。 */
export function readSpec(spec: unknown): BattleRuntime {
  const s = object(spec, 'BattleSpec')
  const seed = uint32(s.seed, 'BattleSpec.seed')
  if (s.reward !== undefined && (typeof s.reward !== 'string' || !REWARD.test(s.reward))) throw new Error('BattleSpec.reward 须为 <ns>:<名>')
  const data = copy(s.data, 'BattleSpec.data')
  const frame: BattleFrame = deepFreeze({ data, random: { algorithm: 'mulberry32', state: seed } })
  return { frame, settled: false, ...(s.reward === undefined ? {} : { reward: s.reward }) }
}

/** 读一次行动：即时操作一条，整回合选择为非空有序数组，元素都须是对象。 */
export function readAction(action: unknown): BattleAction {
  const a = object(action, 'BattleAction')
  if (a.kind === 'immediate') {
    return deepFreeze({ kind: 'immediate', action: copy(a.action, 'BattleAction.action') })
  }
  if (a.kind === 'turn') {
    if (!Array.isArray(a.actions) || a.actions.length === 0) throw new Error('BattleAction.actions 须为非空有序数组')
    const actions = a.actions.map((one, index) => copy(one, `BattleAction.actions[${index}]`))
    return deepFreeze({ kind: 'turn', actions })
  }
  throw new Error('BattleAction.kind 只取 immediate 或 turn')
}

/** 读规则返回的状态：校验整个返回值，任何一项不合格都不提交（Q93 原子提交）。 */
export function readFrame(value: unknown, label: string): BattleFrame {
  const f = object(value, label)
  const data = copy(f.data, `${label}.data`)
  const random = object(f.random, `${label}.random`)
  if (random.algorithm !== 'mulberry32') throw new Error(`${label}.random.algorithm 只取 mulberry32`)
  const state = uint32(random.state, `${label}.random.state`)
  const frame: { data: BattleData; random: { algorithm: 'mulberry32'; state: number }; result?: BattleResult } = {
    data,
    random: { algorithm: 'mulberry32', state },
  }
  if (f.result !== undefined) frame.result = copy(f.result, `${label}.result`)
  return deepFreeze(frame)
}

export const statusOf = (runtime: BattleRuntime): 'active' | 'ended' | 'settled' =>
  runtime.settled ? 'settled' : runtime.frame.result !== undefined ? 'ended' : 'active'

/**
 * 提交一次行动：管线抛错或返回值不合法时原样抛出，调用方的 runtime 不变（状态、随机状态、结果都不动）。
 * 成功时返回新的 runtime 与本次提交的行动封装（广播用）。
 */
export function dispatch(
  runtime: BattleRuntime,
  action: unknown,
  pipeline: RulePipeline<BattleFrame, BattleAction, BattleData>,
): { runtime: BattleRuntime; action: BattleAction } {
  const status = statusOf(runtime)
  if (status !== 'active') throw new Error(status === 'settled' ? 'Battle 已结算，不可提交行动' : 'Battle 已到终局，不可提交行动')
  const input = readAction(action)
  const output = pipeline.run({ state: runtime.frame, action: input })
  const frame = readFrame(output.state, '规则返回的状态')
  return { runtime: { ...runtime, frame, settled: false }, action: input }
}

/** 结算：只有规则已给出结果才能结算；首次结算返回 first=true，重复结算返回同值副本且 first=false。 */
export function settle(runtime: BattleRuntime): { runtime: BattleRuntime; result: BattleResult; first: boolean } {
  const status = statusOf(runtime)
  if (status === 'active') throw new Error('Battle 尚未进入终局，不可结算')
  if (status === 'settled') return { runtime, result: copy(runtime.result, 'BattleResult'), first: false }
  return {
    runtime: { ...runtime, frame: runtime.frame, settled: true, result: runtime.frame.result },
    result: copy(runtime.frame.result, 'BattleResult'),
    first: true,
  }
}

/** 快照：每次返回独立的深冻结副本，消费端改不到内部状态。 */
export function snapshot(runtime: BattleRuntime | undefined): BattleSnapshot {
  if (!runtime) return deepFreeze({ status: 'idle' })
  return deepFreeze({ status: statusOf(runtime), frame: structuredClone(runtime.frame) })
}
