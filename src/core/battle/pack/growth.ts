// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Growth 与 Battle 的显式数值交界（Q116）：只读当前养成结果，不写静态单位或长期旗标。
import type { ActiveSkill, ActiveSkillGrowth, EncounterData, UnitData } from './data'
import { validateUnit } from './data'

export interface GrowthLink {
  readonly unit: string
  readonly target: string
  readonly stats: Readonly<Partial<Record<'hp' | 'atk' | 'def', string>>>
  readonly level?: true
}

export interface GrowthReader {
  read(target: string): { readonly level: number; readonly stats: Readonly<Record<string, number>> }
}
/** 只声明 Battle 所需的技能读数，插件间不引用对方实现。 */
export interface GrowthSkillReader {
  read(target: string, skill: string): { readonly target: string; readonly skill: string; readonly level: number; readonly cap: number }
}

export interface GrowthLinkSource {
  ids(): string[]
  get(id: string): GrowthLink | undefined
}

export type GrowthUnitResolver = (encounter: EncounterData) => ReadonlyMap<string, UnitData>

const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const STAT = /^[a-z][a-z0-9-]{0,31}$/
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function validateGrowthLink(value: unknown): string | undefined {
  if (!object(value)) return '养成关联须为对象'
  const extra = Object.keys(value).find((key) => !['unit', 'target', 'stats', 'level'].includes(key))
  if (extra) return `养成关联不认识的字段：${extra}`
  if (typeof value.unit !== 'string' || !REF.test(value.unit)) return 'unit 须为单位条目 ID'
  if (typeof value.target !== 'string' || !REF.test(value.target)) return 'target 须为养成目标 ID'
  if (!object(value.stats) || Object.keys(value.stats).length === 0) return 'stats 须为非空属性映射'
  for (const [field, stat] of Object.entries(value.stats)) {
    if (field !== 'hp' && field !== 'atk' && field !== 'def') return `养成关联不支持的单位字段：${field}`
    if (typeof stat !== 'string' || !STAT.test(stat)) return `养成关联的属性名须为小写本地 ID：${field}`
  }
  if (value.level !== undefined && value.level !== true) return 'level 只接受 true 或省略'
  return undefined
}

export function resolveGrowthUnits(
  encounter: EncounterData,
  links: GrowthLinkSource,
  growth: GrowthReader | undefined,
  unit: (id: string) => UnitData | undefined,
  skills?: GrowthSkillReader,
): ReadonlyMap<string, UnitData> {
  const allies = new Set(encounter.allies.map((entry) => entry.unit))
  const resolved = new Map<string, UnitData>()
  const reads = new Map<string, ReturnType<GrowthReader['read']>>()
  for (const id of links.ids()) {
    const link = links.get(id)
    if (!link) continue
    if (!allies.has(link.unit)) continue
    if (resolved.has(link.unit)) throw new Error(`单位有多个养成关联：${link.unit}`)
    const base = unit(link.unit)
    if (!base) throw new Error(`单位不存在：${link.unit}`)
    if (!growth) throw new Error(`养成服务不可用，不能读取 ${link.target}`)
    let current = reads.get(link.target)
    if (!current) {
      current = structuredClone(growth.read(link.target))
      reads.set(link.target, current)
    }
    const projected = { ...structuredClone(base) }
    for (const [field, stat] of Object.entries(link.stats) as ['hp' | 'atk' | 'def', string][]) {
      if (!Object.hasOwn(current.stats, stat) || typeof current.stats[stat] !== 'number') throw new Error(`养成目标 ${link.target} 缺少数值属性 ${stat}`)
      projected[field] = current.stats[stat]!
    }
    if (link.level === true) projected.level = current.level
    const problem = validateUnit(projected)
    if (problem) throw new Error(`养成关联 ${id} 的单位数值不合格：${problem}`)
    resolved.set(link.unit, projected)
  }
  const skillReads = new Map<string, ReturnType<GrowthSkillReader['read']>>()
  const patches: Array<{ unit: string; projected: UnitData; rows: Array<{ skill: ActiveSkill; row: ActiveSkillGrowth['levels'][string] }> }> = []
  for (const id of allies) {
    const base = resolved.get(id) ?? unit(id)
    if (!base?.skills?.some(skill => skill.growth !== undefined)) continue
    const problem = validateUnit(base)
    if (problem) throw new Error(`技能养成单位不合格：${id}：${problem}`)
    if (!skills || typeof skills.read !== 'function') throw new Error('技能养成服务不可用，不能解析主动技能')
    const projected = structuredClone(base)
    const rows: Array<{ skill: ActiveSkill; row: ActiveSkillGrowth['levels'][string] }> = []
    for (const skill of projected.skills ?? []) {
      const binding = skill.growth
      if (!binding) continue
      const pair = JSON.stringify([binding.target, binding.skill])
      let read = skillReads.get(pair)
      if (!read) {
        read = structuredClone(skills.read(binding.target, binding.skill))
        if (!object(read) || read.target !== binding.target || read.skill !== binding.skill
          || !Number.isSafeInteger(read.cap) || read.cap < 2 || !Number.isSafeInteger(read.level) || read.level < 1 || read.level > read.cap) {
          throw new Error(`技能养成读数不合格：${binding.target} / ${binding.skill}`)
        }
        skillReads.set(pair, read)
      }
      if (Object.keys(binding.levels).length !== read.cap) throw new Error(`主动技能 ${skill.id} 的等级表须完整覆盖 1..${read.cap}`)
      rows.push({ skill, row: binding.levels[String(read.level)]! })
    }
    patches.push({ unit: id, projected, rows })
  }
  // 所有绑定和读数核对完成才组装结果；任何失败都只丢弃本地副本。
  for (const { unit: id, projected, rows } of patches) {
    const selected = new Map(rows.map(({ skill, row }) => [skill.id, row]))
    const result = { ...projected, skills: projected.skills!.map(skill => {
      const row = selected.get(skill.id)
      return row ? { ...skill, cooldown: row.cooldown, effects: structuredClone(row.effects) } : skill
    }) }
    const problem = validateUnit(result)
    if (problem) throw new Error(`技能养成单位数值不合格：${id}：${problem}`)
    resolved.set(id, result)
  }
  return resolved
}
