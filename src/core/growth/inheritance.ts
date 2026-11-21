// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import type { GrowthGroupKind, GrowthProjection, GrowthRestore } from '../../shared/growth-save'
import type { GrowthLogicDeps } from './logic'

/** 只以原槽和当前定义求值，避免预览改变正在播放的槽位或其缺包保护。 */
export function projectGrowth(deps: GrowthLogicDeps, kind: GrowthGroupKind, ids: readonly string[], source: GrowthRestore): GrowthProjection {
  const result: GrowthProjection = { flags: {}, awakenings: [], skillUps: [] }
  const saved = source.growth
  const exactUnits = new Map(deps.units().map(unit => [unit.id, unit.version]))
  const missingOriginal = (units = source.units) => units.some(unit => exactUnits.get(unit.id) !== unit.version)
  if (kind === 'levels' && missingOriginal(saved ? saved.unresolvedUnits ?? [] : source.units)
    || kind === 'skills' && missingOriginal(saved?.schema === 2 ? saved.unresolvedSkillUnits ?? [] : source.units)) {
    throw new Error('请先装回旧档登记的数据包及版本')
  }
  function get<T>(registry: { get(id: string): T | undefined }, id: string): T {
    const entry = registry.get(id)
    if (!entry) throw new Error(`缺少定义：${id}`)
    return entry
  }
  function number(flag: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
    const value = source.flags[flag]
    if (value === undefined) return min
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`数值超出定义范围：${flag}`)
    result.flags[flag] = value
    return value
  }
  function active(flag: string): boolean {
    const value = source.flags[flag]
    if (value === undefined) return false
    if (typeof value !== 'boolean') throw new Error(`开关值不合法：${flag}`)
    result.flags[flag] = value
    return value
  }
  for (const id of ids) {
    if (kind === 'items') { number(get(deps.items, id).count, 0); continue }
    if (kind === 'equipment') {
      const count = number(get(deps.equipments, id).count, 0)
      let worn = 0
      for (const target of deps.profiles.ids()) {
        const flag = get(deps.profiles, target).equipments?.[id]
        if (flag && active(flag)) worn++
      }
      if (worn > count) throw new Error(`穿戴份数超过持有数：${id}`)
      continue
    }
    if (kind === 'skills') {
      const entry = get(deps.skillUps, id)
      get(deps.profiles, entry.target)
      const old = saved?.schema === 2 ? saved.skillUps.find(item => item.id === id || item.flag === entry.level || item.target === entry.target && item.skill === entry.skill) : undefined
      if (old && (old.id !== id || old.target !== entry.target || old.skill !== entry.skill || old.flag !== entry.level)) throw new Error(`技能绑定已更改：${id}`)
      number(entry.level, 1, entry.cap)
      if (Object.hasOwn(result.flags, entry.level)) result.skillUps.push({ id, target: entry.target, skill: entry.skill, flag: entry.level })
      continue
    }
    const profile = get(deps.profiles, id)
    const level = (flag: string, table: string) => number(flag, 1, Object.keys(get(deps.tables, table).levels).length)
    level(profile.level, profile.table)
    for (const old of saved?.awakenings.filter(item => item.profile === id) ?? []) {
      const entry = get(deps.awakenings, old.id)
      if (entry.profile !== id || entry.flag !== old.flag || entry.tier !== old.tier) throw new Error(`觉醒绑定已更改：${old.id}`)
    }
    const tiers = deps.awakenings.ids().map(key => ({ key, entry: get(deps.awakenings, key) }))
      .filter(({ entry }) => entry.profile === id).sort((a, b) => a.entry.tier - b.entry.tier)
    let tier = 0
    for (const { key, entry } of tiers) {
      if (!active(entry.flag)) continue
      if (entry.tier !== ++tier) throw new Error(`觉醒进度不连续：${id}`)
      level(entry.level, entry.table)
      result.awakenings.push({ id: key, profile: id, tier, flag: entry.flag })
    }
  }
  return result
}
