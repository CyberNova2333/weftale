// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Growth 与 Save 交换的纯数据契约；仅记录旗标的解释关系，不复制养成数值。
import type { FlagValue } from './ir'

export interface GrowthDependency { id: string; profile: string; tier: number; flag: string }
export interface GrowthSkillDependency { id: string; target: string; skill: string; flag: string }
export interface GrowthSaveUnit { id: string; version: string }
export interface GrowthSaveSnapshotV1 {
  schema: 1
  awakenings: GrowthDependency[]
  unresolvedUnits?: GrowthSaveUnit[]
}
export interface GrowthSaveSnapshotV2 {
  schema: 2
  awakenings: GrowthDependency[]
  skillUps: GrowthSkillDependency[]
  unresolvedUnits?: GrowthSaveUnit[]
  unresolvedSkillUnits?: GrowthSaveUnit[]
}
export type GrowthSaveSnapshot = GrowthSaveSnapshotV1 | GrowthSaveSnapshotV2
export interface GrowthRestore {
  growth?: GrowthSaveSnapshot
  flags: Record<string, FlagValue>
  units: GrowthSaveUnit[]
}
export type GrowthGroupKind = 'levels' | 'skills' | 'equipment' | 'items'
export interface GrowthProjection {
  flags: Record<string, FlagValue>
  awakenings: GrowthDependency[]
  skillUps: GrowthSkillDependency[]
}

/** closed：仅供框架通过 Cordis 保存与恢复诊断上下文。 */
export interface GrowthSaveService {
  project?(kind: GrowthGroupKind, entries: readonly string[], source: GrowthRestore): GrowthProjection
  snapshot(flags: Record<string, FlagValue>): GrowthSaveSnapshot
  restore(input: GrowthRestore): void
}

const ref = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const flag = /^(?!core:|sui:)[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/
const unitId = /^[a-z0-9][a-z0-9.-]{2,127}$/
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const only = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every(key => keys.includes(key))

export function copyGrowthUnits(input: unknown): GrowthSaveUnit[] {
  if (!Array.isArray(input)) throw new Error('养成依赖的单元清单须为数组')
  const seen = new Set<string>()
  return Array.from(input, item => {
    if (!object(item) || !only(item, ['id', 'version']) || typeof item.id !== 'string' || !unitId.test(item.id)
      || typeof item.version !== 'string' || !version.test(item.version) || seen.has(item.id)) throw new Error('养成依赖的单元身份或版本不合法')
    seen.add(item.id)
    return { id: item.id, version: item.version }
  })
}

export function copyGrowthSnapshot(input: unknown): GrowthSaveSnapshot {
  if (!object(input) || (input.schema !== 1 && input.schema !== 2)
    || !only(input, input.schema === 1 ? ['schema', 'awakenings', 'unresolvedUnits'] : ['schema', 'awakenings', 'skillUps', 'unresolvedUnits', 'unresolvedSkillUnits'])
    || !Array.isArray(input.awakenings) || (input.schema === 2 && !Array.isArray(input.skillUps))) {
    throw new Error('存档养成依赖损坏或版本不支持')
  }
  const ids = new Set<string>(), tiers = new Set<string>(), flags = new Set<string>()
  const awakenings = Array.from(input.awakenings, item => {
    if (!object(item) || !only(item, ['id', 'profile', 'tier', 'flag']) || typeof item.id !== 'string' || !ref.test(item.id)
      || typeof item.profile !== 'string' || !ref.test(item.profile) || !Number.isSafeInteger(item.tier) || (item.tier as number) < 1
      || typeof item.flag !== 'string' || !flag.test(item.flag)) throw new Error('存档觉醒依赖条目不合法')
    const tierKey = `${item.profile}#${item.tier}`
    if (ids.has(item.id) || tiers.has(tierKey) || flags.has(item.flag)) throw new Error('存档觉醒依赖身份、阶数或旗标重复')
    ids.add(item.id); tiers.add(tierKey); flags.add(item.flag)
    return { id: item.id, profile: item.profile, tier: item.tier as number, flag: item.flag }
  })
  const unresolvedUnits = input.unresolvedUnits === undefined ? undefined : copyGrowthUnits(input.unresolvedUnits)
  const common = { awakenings, ...(unresolvedUnits?.length ? { unresolvedUnits } : {}) }
  if (input.schema === 1) return { schema: 1, ...common }
  const skillIds = new Set<string>(), pairs = new Set<string>()
  const skillUps = Array.from(input.skillUps as unknown[], item => {
    if (!object(item) || !only(item, ['id', 'target', 'skill', 'flag']) || typeof item.id !== 'string' || !ref.test(item.id)
      || typeof item.target !== 'string' || !ref.test(item.target) || typeof item.skill !== 'string' || !ref.test(item.skill)
      || typeof item.flag !== 'string' || !flag.test(item.flag)) throw new Error('存档技能依赖条目不合法')
    const pair = JSON.stringify([item.target, item.skill])
    if (skillIds.has(item.id) || pairs.has(pair) || flags.has(item.flag)) throw new Error('存档技能依赖身份、技能或旗标重复')
    skillIds.add(item.id); pairs.add(pair); flags.add(item.flag)
    return { id: item.id, target: item.target, skill: item.skill, flag: item.flag }
  })
  const unresolvedSkillUnits = input.unresolvedSkillUnits === undefined ? undefined : copyGrowthUnits(input.unresolvedSkillUnits)
  return { schema: 2, ...common, skillUps, ...(unresolvedSkillUnits?.length ? { unresolvedSkillUnits } : {}) }
}
