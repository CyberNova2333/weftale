// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 装备份额与加算：库存不因穿戴扣减，穿戴只写目标声明的布尔旗标。
import type { FlagOp, FlagValue } from '../../shared/ir'
import type { GrowthEquipment, GrowthProfile, StatTable } from './data'
import { validateStats } from './data'

export interface EquipmentBalance { readonly item: string; readonly count: number }
export interface GrowthEquipments {
  list(): EquipmentBalance[]
  balance(item: string): number
  grant(item: string, count?: number): number
  equipped(target: string): string[]
  equip(target: string, item: string): string[]
  unequip(target: string, item: string): string[]
}
interface Source<T> { ids(): string[]; get(id: string): T | undefined }
export interface EquipmentDeps {
  profiles: Source<GrowthProfile>
  definitions: Source<GrowthEquipment>
  flags(): { get(name: string): FlagValue | undefined; apply(op: FlagOp): void }
  owned(names: readonly string[]): void
  checkOwners?(checks: ReadonlyArray<{ readonly kind: 'profile' | 'equipment'; readonly id: string; readonly flag: string }>): void
  /** 用候选穿戴列表求属性；在修改旗标前验证合成结果。 */
  preview(target: string, equipped: readonly string[]): void
}
export function createEquipments(deps: EquipmentDeps): GrowthEquipments {
  const definition = (item: string) => {
    const entry = deps.definitions.get(item)
    if (!entry) throw new Error(`装备不存在：${item}`)
    return entry
  }
  const profile = (target: string) => {
    const entry = deps.profiles.get(target)
    if (!entry) throw new Error(`养成目标不存在：${target}`)
    return entry
  }
  const worn = (flag: string) => {
    const value = deps.flags().get(flag)
    if (value !== undefined && typeof value !== 'boolean') throw new Error(`穿戴旗标须为布尔：${flag}`)
    return value === true
  }
  const equipped = (target: string) => Object.entries(profile(target).equipments ?? {}).filter(([, flag]) => worn(flag)).map(([id]) => { definition(id); return id })
  const balance = (item: string) => {
    const flag = definition(item).count
    const value = deps.flags().get(flag) ?? 0
    if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`装备数量须为非负安全整数：${flag}`)
    return value as number
  }
  const write = (target: string, item: string, value: boolean) => {
    const flag = profile(target).equipments?.[item]
    if (!flag) throw new Error(`目标未声明装备：${target} / ${item}`)
    definition(item)
    const current = equipped(target)
    if (worn(flag) === value) throw new Error(value ? '同一目标不可重复穿戴' : '该装备尚未穿戴')
    let uses = 0
    for (const id of deps.profiles.ids()) {
      const p = profile(id)
      if (p.level === flag) throw new Error('穿戴与等级旗标不得复用')
      for (const [equipment, other] of Object.entries(p.equipments ?? {})) {
        if (other === flag && (id !== target || equipment !== item)) throw new Error('穿戴旗标不得复用')
        if (equipment === item && worn(other)) uses++
      }
    }
    for (const id of deps.definitions.ids()) if (definition(id).count === flag) throw new Error('穿戴与数量旗标不得复用')
    if (value && balance(item) < uses + 1) throw new Error('持有份数不足')
    const after = value ? [...current, item] : current.filter(id => id !== item)
    deps.owned([flag, definition(item).count])
    deps.checkOwners?.([{ kind: 'profile', id: target, flag }])
    deps.preview(target, after)
    deps.flags().apply({ flag, op: 'set', value })
    return after
  }
  return Object.freeze({
    balance, equipped,
    list: () => deps.definitions.ids().map(item => ({ item, count: balance(item) })).filter(entry => entry.count > 0),
    grant(item: string, count = 1) {
      if (!Number.isSafeInteger(count) || count <= 0) throw new Error('装备授予数量须为正安全整数')
      const total = balance(item) + count
      if (!Number.isSafeInteger(total)) throw new Error('装备数量超出可精确表示的范围')
      const flag = definition(item).count
      deps.owned([flag])
      deps.checkOwners?.([{ kind: 'equipment', id: item, flag }])
      deps.flags().apply({ flag, op: 'set', value: total })
      return total
    },
    equip: (target: string, item: string) => write(target, item, true),
    unequip: (target: string, item: string) => write(target, item, false),
  })
}

export function addEquipment(base: StatTable, ids: readonly string[], definitions: { get(id: string): GrowthEquipment | undefined }): StatTable {
  const result = { ...base }
  for (const id of ids) {
    const entry = definitions.get(id)
    if (!entry) throw new Error(`装备不存在：${id}`)
    for (const [name, amount] of Object.entries(entry.stats)) result[name] = (result[name] ?? 0) + amount
  }
  const problem = validateStats(result, '装备合成属性')
  if (problem) throw new Error(problem)
  return result
}
