// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Collection 数据（Q114、Q122）：内容、进度、奖励与价格字段均显式声明，不把资源路径当成稳定 ID。
import type { Condition, IrText } from '../../shared/ir'
import { IR_BUDGET, IR_V1_SCHEMA } from '../../shared/ir'
import { validateSchema, type Schema } from '../../shared/json-schema'

export interface ArchiveEntry {
  readonly title: IrText
  readonly description?: IrText
  readonly presentation?: string
  readonly unlocked: string
  readonly when?: Condition
}
export type QuestState = 'pending' | 'completed' | 'claimed'
export interface QuestRewardItem {
  readonly flag: string
  readonly count: number
}
export interface QuestDefinition {
  readonly title: IrText
  readonly description?: IrText
  readonly when: Condition
  readonly state: string
  readonly tracking?: string
  readonly rewards?: readonly QuestRewardItem[]
}
export interface Price {
  readonly flag: string
  readonly count: number
}
export interface ProductData {
  readonly name: IrText
  readonly description?: IrText
  readonly price: readonly Price[]
  readonly grant: string
  readonly stock?: string
}

export type Problem = string | undefined
const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const FLAG = /^[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const only = (value: Record<string, unknown>, keys: readonly string[], label: string): Problem => {
  const key = Object.keys(value).find((key) => !keys.includes(key))
  return key ? `${label} 不认识的字段：${key}` : undefined
}
const text = (value: unknown): Problem => {
  const schema: Schema = { ...IR_V1_SCHEMA, properties: { value: { $ref: '#/$defs/text' } }, required: ['value'], additionalProperties: false }
  return validateSchema(schema, { value })
}
const condition = (value: unknown): Problem => {
  const schema: Schema = { ...IR_V1_SCHEMA, properties: { value: { $ref: '#/$defs/condition' } }, required: ['value'], additionalProperties: false }
  return validateSchema(schema, { value })
}
export function flagProblem(value: unknown, label: string): Problem {
  if (typeof value !== 'string' || !FLAG.test(value)) return `${label} 须为合法旗标名`
  const namespace = value.slice(0, value.indexOf(':'))
  return namespace === 'core' || namespace === 'sui' ? `${label} 不得使用框架保留命名空间：${value}` : undefined
}
function conditionDepth(value: Condition, depth = 0): boolean {
  if (depth > IR_BUDGET.conditionDepth) return false
  if ('all' in value) return value.all.every((entry) => conditionDepth(entry, depth + 1))
  if ('any' in value) return value.any.every((entry) => conditionDepth(entry, depth + 1))
  return 'not' in value ? conditionDepth(value.not, depth + 1) : true
}
function optionalText(value: unknown, label: string): Problem {
  if (value === undefined) return undefined
  const problem = text(value)
  return problem ? `${label}：${problem}` : undefined
}
export function validatePrice(value: unknown, label = '价格'): Problem {
  if (!Array.isArray(value) || value.length === 0) return `${label} 须为非空数组`
  const seen = new Set<string>()
  for (const entry of value) {
    if (!object(entry)) return `${label} 的每一项须为对象`
    const extra = only(entry, ['flag', 'count'], label)
    if (extra) return extra
    const flag = flagProblem(entry.flag, `${label}.flag`)
    if (flag) return flag
    if (seen.has(entry.flag as string)) return `${label} 的货币旗标重复：${entry.flag}`
    seen.add(entry.flag as string)
    if (!Number.isSafeInteger(entry.count) || (entry.count as number) <= 0) return `${label} 的 count 须为正安全整数`
  }
  return undefined
}
export function validateArchiveEntry(value: unknown): Problem {
  if (!object(value)) return '图鉴条目须为对象'
  const extra = only(value, ['title', 'description', 'presentation', 'unlocked', 'when'], '图鉴条目')
  if (extra) return extra
  const title = text(value.title)
  if (title) return `title：${title}`
  const description = optionalText(value.description, 'description')
  if (description) return description
  if (value.presentation !== undefined && (typeof value.presentation !== 'string' || !REF.test(value.presentation))) return 'presentation 须为稳定表现 ID'
  const flag = flagProblem(value.unlocked, 'unlocked')
  if (flag) return flag
  if (value.when !== undefined) {
    const problem = condition(value.when)
    if (problem) return problem
    if (!conditionDepth(value.when as Condition)) return `条件嵌套深度超过 ${IR_BUDGET.conditionDepth}`
  }
  return undefined
}
export function validateQuestRewards(value: unknown, ownFlags: readonly (string | undefined)[] = []): Problem {
  if (!Array.isArray(value) || value.length === 0) return '任务奖励须为非空数组'
  const seen = new Set<string>()
  const own = new Set(ownFlags.filter((flag): flag is string => flag !== undefined))
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return '任务奖励不能为稀疏数组'
    const entry = value[i]
    if (!object(entry)) return '任务奖励的每一项须为对象'
    const extra = only(entry, ['flag', 'count'], '任务奖励')
    if (extra) return extra
    const flag = flagProblem(entry.flag, '任务奖励.flag')
    if (flag) return flag
    if (own.has(entry.flag as string)) return `任务奖励旗标不能与任务状态或追踪旗标冲突：${entry.flag}`
    if (seen.has(entry.flag as string)) return `任务奖励的旗标重复：${entry.flag}`
    seen.add(entry.flag as string)
    if (!Number.isSafeInteger(entry.count) || (entry.count as number) <= 0) return '任务奖励的 count 须为正安全整数'
  }
  return undefined
}
export function validateQuest(value: unknown): Problem {
  if (!object(value)) return '任务条目须为对象'
  const extra = only(value, ['title', 'description', 'when', 'state', 'tracking', 'rewards'], '任务条目')
  if (extra) return extra
  const title = text(value.title)
  if (title) return `title：${title}`
  const description = optionalText(value.description, 'description')
  if (description) return description
  const when = condition(value.when)
  if (when) return when
  if (!conditionDepth(value.when as Condition)) return `条件嵌套深度超过 ${IR_BUDGET.conditionDepth}`
  const stateErr = flagProblem(value.state, 'state')
  if (stateErr) return stateErr
  const trackingErr = value.tracking === undefined ? undefined : flagProblem(value.tracking, 'tracking')
  if (trackingErr) return trackingErr
  return value.rewards === undefined
    ? undefined
    : validateQuestRewards(value.rewards, [value.state as string, value.tracking as string | undefined])
}
export function validateProduct(value: unknown): Problem {
  if (!object(value)) return '商品条目须为对象'
  const extra = only(value, ['name', 'description', 'price', 'grant', 'stock'], '商品条目')
  if (extra) return extra
  const name = text(value.name)
  if (name) return `name：${name}`
  const description = optionalText(value.description, 'description')
  if (description) return description
  const price = validatePrice(value.price)
  if (price) return price
  const grant = flagProblem(value.grant, 'grant')
  if (grant) return grant
  return value.stock === undefined ? undefined : flagProblem(value.stock, 'stock')
}
export function questTrackingProblem(entries: ReadonlyMap<string, unknown>): 'LOADER_MANIFEST_INVALID' | undefined {
  const defs = [...entries.values()] as QuestDefinition[]
  const trackingFlags = new Set(defs.map((entry) => entry.tracking).filter((flag): flag is string => flag !== undefined))
  if (trackingFlags.size > 1) return 'LOADER_MANIFEST_INVALID'
  const protectedFlags = new Set<string>(trackingFlags)
  for (const def of defs) protectedFlags.add(def.state)
  for (const def of defs) {
    if (!def.rewards) continue
    for (const item of def.rewards) {
      if (protectedFlags.has(item.flag)) return 'LOADER_MANIFEST_INVALID'
    }
  }
  return undefined
}
