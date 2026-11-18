// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// Growth 数据与校验（Q113 等级；Q117 觉醒）：属性表按等级逐级给出，等级与素材数量只认条目里写明的旗标。
import type { IrText } from '../../shared/ir'
import { IR_V1_SCHEMA } from '../../shared/ir'
import { validateSchema, type Schema } from '../../shared/json-schema'

export type StatTable = Readonly<Record<string, number>>
export interface Cost { readonly item: string; readonly count: number }
export interface GrowthLevel {
  readonly stats: StatTable
  /** 到达这一级所需的消耗；一级没有。 */
  readonly cost?: readonly Cost[]
}
export interface GrowthTable { readonly levels: Readonly<Record<string, GrowthLevel>> }
export interface GrowthProfile {
  readonly equipments?: Readonly<Record<string, string>>
  /** growth:tables 的条目 ID。 */
  readonly table: string
  /** 当前等级的旗标名。 */
  readonly level: string
  /** growth:formula@1 的实现名；缺省取当前生效实现。 */
  readonly formula?: string
}
export interface GrowthItem {
  readonly name: IrText
  readonly description?: IrText
  /** 库存数量的旗标名。 */
  readonly count: string
}
export interface GrowthEquipment extends GrowthItem { readonly stats: StatTable }
export interface GrowthAwakening {
  /** growth:profiles 条目 ID。 */
  readonly profile: string
  /** 觉醒阶；正整数，从 1 起。 */
  readonly tier: number
  /** 本阶生效属性表（growth:tables 条目 ID）。 */
  readonly table: string
  /** 本阶独立等级旗标；未写时读作 1。 */
  readonly level: string
  /** 本阶已觉醒布尔旗标。 */
  readonly flag: string
  /** 觉醒消耗；非空。 */
  readonly cost: readonly Cost[]
}

export type Problem = string | undefined
const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const STAT = /^[a-z][a-z0-9-]{0,31}$/
const LEVEL_KEY = /^[1-9][0-9]*$/
const IMPL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
const FLAG = /^[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/
const RESERVED_FLAG_NAMESPACES = ['core', 'sui']
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const only = (value: Record<string, unknown>, keys: readonly string[], label: string): Problem => {
  const key = Object.keys(value).find((key) => !keys.includes(key))
  return key ? `${label} 不认识的字段：${key}` : undefined
}
const text = (value: unknown): Problem => {
  const schema: Schema = { ...IR_V1_SCHEMA, properties: { value: { $ref: '#/$defs/text' } }, required: ['value'], additionalProperties: false }
  return validateSchema(schema, { value })
}

/** 旗标名沿用剧本旗标的命名规则，且不得落在框架保留命名空间（core、sui）。 */
export function flagProblem(name: unknown, label: string): Problem {
  if (typeof name !== 'string' || !FLAG.test(name)) return `${label} 须为合法旗标名（<命名空间>:<名>）`
  return RESERVED_FLAG_NAMESPACES.includes(name.slice(0, name.indexOf(':'))) ? `${label} 不得使用框架保留命名空间：${name}` : undefined
}

export function validateStats(value: unknown, label = '属性表'): Problem {
  if (!object(value)) return `${label} 须为对象`
  for (const [name, stat] of Object.entries(value)) {
    if (!STAT.test(name)) return `${label} 的属性名须为小写本地 ID：${name}`
    if (typeof stat !== 'number' || !Number.isFinite(stat)) return `${label} 的属性 ${name} 须为有限数值`
  }
  return undefined
}

/** 一组消耗：非空、素材 ID 不重复、数量为正安全整数。 */
export function validateCost(value: unknown, label = '消耗'): Problem {
  if (!Array.isArray(value) || value.length === 0) return `${label} 须为非空数组`
  const seen = new Set<string>()
  for (const entry of value) {
    if (!object(entry)) return `${label} 的每一项须为对象`
    const extra = only(entry, ['item', 'count'], label)
    if (extra) return extra
    if (typeof entry.item !== 'string' || !REF.test(entry.item)) return `${label} 的 item 须为素材条目 ID（<ns>:<名>）`
    if (seen.has(entry.item)) return `${label} 的素材重复：${entry.item}`
    seen.add(entry.item)
    if (!Number.isSafeInteger(entry.count) || (entry.count as number) <= 0) return `${label} 的 count 须为正安全整数：${entry.item}`
  }
  return undefined
}

export function validateProfile(value: unknown): Problem {
  if (!object(value)) return '养成目标须为对象'
  const extra = only(value, ['table', 'level', 'formula', 'equipments'], '养成目标')
  if (extra) return extra
  if (typeof value.table !== 'string' || !REF.test(value.table)) return 'table 须为属性表条目 ID（<ns>:<名>）'
  if (value.equipments !== undefined) {
    if (!object(value.equipments)) return 'equipments 须为对象'
    for (const [item, flag] of Object.entries(value.equipments)) {
      if (!REF.test(item)) return '装备须为条目 ID'
      const problem = flagProblem(flag, '穿戴旗标')
      if (problem) return problem
    }
  }
  const level = flagProblem(value.level, 'level')
  if (level) return level
  if (value.formula !== undefined && (typeof value.formula !== 'string' || !IMPL_NAME.test(value.formula))) return 'formula 须为实现名'
  return undefined
}

export function validateTable(value: unknown): Problem {
  if (!object(value)) return '属性表须为对象'
  const extra = only(value, ['levels'], '属性表')
  if (extra) return extra
  if (!object(value.levels)) return 'levels 须为对象'
  const keys = Object.keys(value.levels)
  if (keys.length === 0) return 'levels 至少需要一级'
  for (const key of keys) if (!LEVEL_KEY.test(key) || !Number.isSafeInteger(Number(key))) return `等级键须为不带前导零的正整数：${key}`
  for (let level = 1; level <= keys.length; level++) if (!Object.hasOwn(value.levels, String(level))) return `等级须从 1 起连续，缺少第 ${level} 级`
  for (const key of keys) {
    const raw = value.levels[key]
    if (!object(raw)) return `第 ${key} 级须为对象`
    const extraLevel = only(raw, ['stats', 'cost'], `第 ${key} 级`)
    if (extraLevel) return extraLevel
    const stats = validateStats(raw.stats, `第 ${key} 级的 stats`)
    if (stats) return stats
    if (key === '1') {
      if (raw.cost !== undefined) return '第 1 级不提供 cost'
    } else {
      if (raw.cost === undefined) return `第 ${key} 级缺少 cost（不把漏填当作免费强化）`
      const cost = validateCost(raw.cost, `第 ${key} 级的 cost`)
      if (cost) return cost
    }
  }
  return undefined
}

export function validateItem(value: unknown): Problem {
  if (!object(value)) return '素材须为对象'
  const extra = only(value, ['name', 'description', 'count'], '素材')
  if (extra) return extra
  const name = text(value.name)
  if (name) return `name：${name}`
  if (value.description !== undefined) {
    const description = text(value.description)
    if (description) return `description：${description}`
  }
  return flagProblem(value.count, 'count')
}

/** 觉醒条目（Q117）：阶为正整数，等级与已觉醒旗标不得复用同一字段。 */
export function validateAwakening(value: unknown): Problem {
  if (!object(value)) return '觉醒条目须为对象'
  const extra = only(value, ['profile', 'tier', 'table', 'level', 'flag', 'cost'], '觉醒条目')
  if (extra) return extra
  if (typeof value.profile !== 'string' || !REF.test(value.profile)) return 'profile 须为养成目标条目 ID（<ns>:<名>）'
  if (typeof value.tier !== 'number' || !Number.isSafeInteger(value.tier) || (value.tier as number) < 1) return 'tier 须为正整数'
  if (typeof value.table !== 'string' || !REF.test(value.table)) return 'table 须为属性表条目 ID（<ns>:<名>）'
  const level = flagProblem(value.level, 'level')
  if (level) return level
  const flag = flagProblem(value.flag, 'flag')
  if (flag) return flag
  if (value.level === value.flag) return 'level 与 flag 不得使用同一旗标'
  return validateCost(value.cost, 'cost')
}

/** 表中最大等级键；validateTable 已保证从 1 起连续。 */
export function maxLevel(table: GrowthTable): number {
  return Object.keys(table.levels).length
}

export function validateEquipment(value: unknown): Problem {
  if (!object(value)) return '装备须为对象'
  const extra = only(value, ['name', 'description', 'stats', 'count'], '装备')
  if (extra) return extra
  const { stats, ...item } = value
  return validateItem(item) ?? validateStats(stats)
}

export interface GrowthSkillUp {
  readonly target: string
  readonly skill: string
  readonly level: string
  readonly cap: number
  readonly costs: Readonly<Record<string, readonly Cost[]>>
}
export function validateSkillUp(value: unknown): Problem {
  if (!object(value)) return '技能强化条目须为对象'
  const extra = only(value, ['target', 'skill', 'level', 'cap', 'costs'], '技能强化条目')
  if (extra) return extra
  if (typeof value.target !== 'string' || !REF.test(value.target)) return 'target 须为养成目标 ID'
  if (typeof value.skill !== 'string' || !REF.test(value.skill)) return 'skill 须为技能稳定 ID'
  const flag = flagProblem(value.level, 'level')
  if (flag) return flag
  if (!Number.isSafeInteger(value.cap) || (value.cap as number) < 2) return 'cap 须为至少 2 的安全整数'
  if (!object(value.costs)) return 'costs 须为对象'
  const keys = Object.keys(value.costs)
  if (keys.length !== (value.cap as number) - 1) return 'costs 须覆盖 1 到 cap−1 的每一级'
  for (let level = 1; level < (value.cap as number); level++) {
    const problem = validateCost(value.costs[String(level)], `第 ${level} 级消耗`)
    if (problem) return problem
  }
  return undefined
}
