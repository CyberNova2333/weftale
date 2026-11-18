// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 内置包的连续遭遇数据与续接（Q111）：只处理已登记的遭遇、稳定单位引用和结构化结果。
import type { Encounter } from '../command'
import type { SequenceContext, SequencePlan } from '../sequence'
import { validateEncounterData, type EncounterData, type EncounterSide } from './data'
import type { PackState } from './state'

export interface SequenceData {
  readonly steps: readonly {
    readonly encounter: string
    readonly allies?: readonly EncounterSide[]
    readonly stage?: string
  }[]
  readonly carry: 'none' | 'unit' | 'pool'
  readonly participation: 'none' | 'downed' | 'used'
}

interface PackContinuation {
  readonly format: 1
  readonly units: readonly { readonly ref: string; readonly hp: number; readonly mp10: number; readonly stacks: number }[]
  readonly used?: { readonly stage: string; readonly refs: readonly string[] }
}

const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const STAGE = /^[a-z0-9][a-z0-9_.-]{0,63}$/
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const only = (value: Record<string, unknown>, keys: readonly string[], label: string) => Object.keys(value).find((key) => !keys.includes(key)) ? `${label} 有不认识的字段` : undefined

/** 解析内置序列数据，只替换明确声明的 allies，其他遭遇字段原样保留。 */
export function resolveSequence(value: unknown, deps: { encounter?(id: string): Encounter | undefined }): SequencePlan {
  if (!object(value)) throw new Error('序列数据须为对象')
  const extra = only(value, ['steps', 'carry', 'participation'], '序列')
  if (extra) throw new Error(extra)
  if (!Array.isArray(value.steps) || value.steps.length === 0) throw new Error('序列 steps 须为非空数组')
  if (value.carry !== 'none' && value.carry !== 'unit' && value.carry !== 'pool') throw new Error('序列 carry 只取 none／unit／pool')
  if (value.participation !== 'none' && value.participation !== 'downed' && value.participation !== 'used') throw new Error('序列 participation 不合法')
  const participation = value.participation
  const steps = value.steps.map((value, index) => {
    if (!object(value)) throw new Error(`序列 steps[${index}] 须为对象`)
    const extra = only(value, ['encounter', 'allies', 'stage'], `序列 steps[${index}]`)
    if (extra) throw new Error(extra)
    if (typeof value.encounter !== 'string' || !REF.test(value.encounter)) throw new Error(`序列 steps[${index}].encounter 须为 <ns>:<名>`)
    if (value.stage !== undefined && (typeof value.stage !== 'string' || !STAGE.test(value.stage))) throw new Error(`序列 steps[${index}].stage 不合法`)
    if (participation === 'used' && value.stage === undefined) throw new Error('限出场序列的每一步都必须有 stage')
    const source = deps.encounter?.(value.encounter)
    if (!source) throw new Error(`序列引用的遭遇不存在：${value.encounter}`)
    if (source.policy !== undefined && source.policy !== 'builtin') throw new Error(`序列 ${value.encounter} 不使用内置规则`)
    const data = { ...source.data, ...(value.allies !== undefined ? { allies: structuredClone(value.allies) } : {}) } as EncounterData
    const problem = validateEncounterData(data)
    if (problem) throw new Error(`序列 steps[${index}] 遭遇不合格：${problem}`)
    return { data, ...(value.stage !== undefined ? { stage: value.stage } : {}) }
  })
  return { steps, carry: value.carry, participation: value.participation }
}

function readPrevious(context: SequenceContext): PackContinuation | undefined {
  if (!context.result) return undefined
  const value = context.result.continuation
  if (!object(value) || value.format !== 1 || !Array.isArray(value.units)) throw new Error('上一步没有可用的内置续接数据')
  for (const unit of value.units) {
    if (!object(unit) || typeof unit.ref !== 'string' || !Number.isInteger(unit.hp) || (unit.hp as number) < 0 || !Number.isInteger(unit.mp10) || (unit.mp10 as number) < 0 || !Number.isInteger(unit.stacks) || (unit.stacks as number) < 0) throw new Error('上一步单位续接数据不合格')
  }
  if (value.used !== undefined) {
    if (!object(value.used) || typeof value.used.stage !== 'string' || !Array.isArray(value.used.refs) || !value.used.refs.every((ref) => typeof ref === 'string')) throw new Error('上一步出场记录不合格')
  }
  return value as unknown as PackContinuation
}

/** 开局时核验参与限制并应用明确的续接模式；其余状态仍按普通开局。 */
export function applySequenceContext(state: PackState, context?: SequenceContext): void {
  if (!context) return
  if (!['none', 'unit', 'pool'].includes(context.carry) || !['none', 'downed', 'used'].includes(context.participation)) throw new Error('序列续接模式不合法')
  if (context.participation === 'used' && context.stage === undefined) throw new Error('限出场步骤必须有 stage')
  const previous = readPrevious(context)
  const previousUsed = previous?.used
  const blocked = context.participation === 'used' && previousUsed && previousUsed.stage === context.stage ? [...previousUsed.refs] : []
  for (const ally of state.units.filter((unit) => unit.side === 'ally')) {
    if (blocked.includes(ally.ref)) throw new Error(`单位在本阶段已经出场：${ally.ref}`)
  }
  state.sequence = {
    carry: context.carry,
    participation: context.participation,
    ...(context.stage !== undefined ? { stage: context.stage } : {}),
    used: blocked,
  }
  const currentRefs = state.units.filter((unit) => unit.side === 'ally').map((unit) => unit.ref)
  if (new Set(currentRefs).size !== currentRefs.length) throw new Error('序列同一场的我方单位引用不得重复')
  if (!previous) return
  const records = new Map(previous.units.map((unit) => [unit.ref, unit]))
  const allies = state.units.filter((unit) => unit.side === 'ally')
  if (context.participation === 'downed') {
    for (const ally of allies) {
      const record = records.get(ally.ref)
      if (record && record.hp <= 0) throw new Error(`单位已倒下，不能在后续遭遇出场：${ally.ref}`)
    }
  }
  if (context.carry === 'unit') {
    for (const ally of allies) {
      const record = records.get(ally.ref)
      if (!record) continue
      ally.hp = Math.min(ally.maxHp, record.hp)
      ally.mp10 = Math.min(ally.mpCap10, record.mp10)
    }
  } else if (context.carry === 'pool') {
    const pool = previous.units.reduce((sum, unit) => sum + unit.mp10, 0)
    const each = Math.floor(pool / allies.length)
    for (const ally of allies) {
      ally.mp10 = Math.min(ally.mpCap10, each)
      const record = records.get(ally.ref)
      ally.stacks = Math.min(state.ruleset.build.maxStacks, record?.stacks ?? 0)
    }
  }
}

/** 结果携带下一步需要的副本；通用层不需要理解这些字段。 */
export function continuationOf(state: PackState): PackContinuation {
  const used = state.sequence?.participation === 'used'
    ? {
        stage: state.sequence.stage!,
        refs: [...new Set([...state.sequence.used, ...state.units.filter((unit) => unit.side === 'ally').map((unit) => unit.ref)])],
      }
    : undefined
  return {
    format: 1,
    units: state.units.filter((unit) => unit.side === 'ally').map((unit) => ({ ref: unit.ref, hp: unit.hp, mp10: unit.mp10, stacks: unit.stacks })),
    ...(used ? { used } : {}),
  }
}
