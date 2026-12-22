// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { createSkills, type GrowthSkills } from './skills'
import { createEquipments, addEquipment, type GrowthEquipments } from './equipment'
import { projectGrowth } from './inheritance'
import { createGrowthProgress } from './progress'
import type { GrowthSaveService, GrowthSaveUnit } from '../../shared/growth-save'
// Growth 等级与素材服务（Q113 等级；Q117 觉醒）：长期状态只在条目写明的旗标里；任一检查或机制异常都不写旗标、不发通知。
import { deepFreeze } from '../../shared/freeze'
import type { FlagOp, FlagValue } from '../../shared/ir'
import type { Cost, GrowthSkillUp, GrowthEquipment, GrowthAwakening, GrowthItem, GrowthProfile, GrowthTable, StatTable } from './data'
import { maxLevel, validateCost, validateStats } from './data'

export interface GrowthNext { readonly level: number; readonly cost: readonly Cost[] }
/** 等级读取的基底：觉醒阶与下一阶觉醒信息由 state() 组合（Q117）。 */
export interface GrowthBase {
  readonly target: string
  readonly level: number
  readonly cap: number
  readonly stats: StatTable
  readonly next?: GrowthNext
}
export interface GrowthRead extends GrowthBase {
  /** 当前觉醒阶；0 表示未觉醒（Q117）。 */
  readonly tier: number
  /** 下一阶觉醒条目；已达觉醒上限时缺省。 */
  readonly awaken?: { readonly tier: number; readonly table: string; readonly cost: readonly Cost[] }
}
export interface GrowthStats {
  read(target: string): GrowthRead
  enhance(target: string): GrowthRead
  /** 觉醒到下一阶（Q117）：当前阶须满级，消耗核验后一次提交。 */
  awaken(target: string): GrowthRead
}
export interface ItemBalance { readonly item: string; readonly count: number }
export interface GrowthItems {
  list(): ItemBalance[]
  balance(item: string): number
  grant(item: string, count?: number): number
}
export interface Formula {
  calculate(input: { target: string; level: number; table: GrowthTable }): StatTable
}
export interface CapInput { readonly target: string; readonly level: number; readonly table: GrowthTable }
export interface CostInput { readonly target: string; readonly level: number; readonly nextLevel: number; readonly table: GrowthTable }
export interface EnhanceNotice {
  readonly target: string
  readonly previous: number
  readonly level: number
  readonly stats: StatTable
  readonly cost: readonly Cost[]
}
export interface AwakenNotice {
  readonly target: string
  readonly previousTier: number
  readonly tier: number
  /** 新阶生效属性表 ID。 */
  readonly table: string
  readonly cost: readonly Cost[]
}

interface EntrySource<T> { get(id: string): T | undefined }
interface Flags {
  get(name: string): FlagValue | undefined
  apply(op: FlagOp): void
}

export interface GrowthLogicDeps {
  profiles: EntrySource<GrowthProfile> & { ids(): string[] }
  tables: EntrySource<GrowthTable>
  items: EntrySource<GrowthItem> & { ids(): string[] }
  /** 觉醒条目（Q117）。 */
  awakenings: EntrySource<GrowthAwakening> & { ids(): string[]; subscribe?(listener: () => void): () => void }
  units(): readonly GrowthSaveUnit[]
  skillUps: EntrySource<GrowthSkillUp> & { ids(): string[]; subscribe?(listener: () => void): () => void }
  equipments: EntrySource<GrowthEquipment> & { ids(): string[] }
  flags(): Flags | undefined
  /** 当前有已装载所有者的旗标命名空间。 */
  owners(): ReadonlySet<string>
  ownersByEntry?: {
    profile(id: string): string | undefined
    item(id: string): string | undefined
    awakening(id: string): string | undefined
    equipment(id: string): string | undefined
    skillUp(id: string): string | undefined
  }
  assertFlagOwner?(ownerUnitId: string, flag: string): void
  formula(): { readonly name: string; readonly impl: Formula } | undefined
  resolveCap(input: CapInput): unknown
  resolveCost(input: CostInput): unknown
  enhanced(payload: EnhanceNotice): void
  awakened(payload: AwakenNotice): void
}

/** 内置公式 table：只读当前等级那一行的属性，不插值、不用随机数。 */
export const tableFormula: Formula = Object.freeze({
  calculate({ level, table }: { level: number; table: GrowthTable }): StatTable {
    const row = table.levels[String(level)]
    if (!row) throw new Error(`属性表没有第 ${level} 级`)
    return structuredClone(row.stats)
  },
})

export const defaultCap = (input: CapInput): { cap: number } => ({ cap: maxLevel(input.table) })

export function defaultCost(input: CostInput): { cost: readonly Cost[] } {
  const cost = input.table.levels[String(input.nextLevel)]?.cost
  if (!cost || cost.length === 0) throw new Error(`属性表没有第 ${input.nextLevel} 级的消耗`)
  return { cost: structuredClone(cost) }
}

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const namespaceOf = (flag: string) => flag.slice(0, flag.indexOf(':'))

interface State {
  readonly profile: GrowthProfile
  readonly table: GrowthTable
  readonly tableId: string
  readonly tier: number
  readonly tierEntryId?: string
  readonly levelFlag: string
  readonly read: GrowthRead
}

/** 当前阶：从 1 起连续已觉醒（flag 为 true）的最高阶。 */
const currentTier = (service: Flags, byTier: Map<number, GrowthAwakening>): number => {
  let tier = 0
  for (;;) {
    const entry = byTier.get(tier + 1)
    if (!entry) break
    const value = service.get(entry.flag)
    if (value === undefined || value === false) break
    if (value !== true) throw new Error(`觉醒旗标 ${entry.flag} 的值须为布尔：${String(value)}`)
    tier += 1
  }
  return tier
}

const effective = (profile: GrowthProfile, byTier: Map<number, GrowthAwakening>, tier: number): { table: string; levelFlag: string } =>
  tier === 0
    ? { table: profile.table, levelFlag: profile.level }
    : { table: byTier.get(tier)!.table, levelFlag: byTier.get(tier)!.level }

/** 觉醒写入的旗标不得触碰任何仍在使用的等级旗标（Q117：一次提交内的旗标互不复用）。 */
const awakenClash = (names: readonly string[], levelFlags: readonly string[]): void => {
  if (new Set(names).size !== names.length) throw new Error('一次觉醒涉及的消耗旗标与觉醒旗标须互不相同')
  for (const name of names) for (const flag of levelFlags) if (name === flag) throw new Error(`觉醒写入旗标 ${name} 不得与等级旗标复用`)
}

export function createGrowthLogic(deps: GrowthLogicDeps): { stats: GrowthStats; items: GrowthItems; equipments: GrowthEquipments; skills: GrowthSkills; save: GrowthSaveService; dispose(): void } {
  const flags = (): Flags => {
    const service = deps.flags()
    if (!service) throw new Error('旗标服务不可用，不能读写养成进度')
    return service
  }
  const definition = (item: string): GrowthItem => {
    const found = deps.items.get(item)
    if (!found) throw new Error(`素材不存在：${item}`)
    return found
  }
  const levelOf = (service: Flags, flagName: string): number => {
    const value = service.get(flagName)
    if (value === undefined) return 1
    if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error(`等级旗标 ${flagName} 的值须为正整数：${String(value)}`)
    return value as number
  }
  const countOf = (service: Flags, item: GrowthItem): number => {
    const value = service.get(item.count)
    if (value === undefined) return 0
    if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`数量旗标 ${item.count} 的值须为非负整数：${String(value)}`)
    return value as number
  }
  const owned = (names: readonly string[]) => {
    const roles = new Map<string, Set<string>>()
    const role = (flag: string, kind: string) => { const set = roles.get(flag) ?? new Set<string>(); set.add(kind); roles.set(flag, set) }
    for (const id of deps.profiles.ids()) {
      const p = deps.profiles.get(id)!
      role(p.level, `level:${id}:0`)
      for (const [item, flag] of Object.entries(p.equipments ?? {})) role(flag, `equipment:${id}:${item}`)
    }
    for (const id of deps.awakenings.ids()) {
      const entry = deps.awakenings.get(id)!
      role(entry.level, `level:${entry.profile}:${entry.tier}`)
      role(entry.flag, `awaken:${entry.profile}:${entry.tier}`)
    }
    for (const id of deps.skillUps.ids()) { const entry = deps.skillUps.get(id)!; role(entry.level, `skill:${entry.target}:${entry.skill}`) }
    for (const id of deps.items.ids()) role(deps.items.get(id)!.count, `inventory:${id}`)
    for (const id of deps.equipments.ids()) role(deps.equipments.get(id)!.count, `equipment-count:${id}`)
    for (const name of names) if ((roles.get(name)?.size ?? 0) > 1) throw new Error(`旗标不得复用：${name}`)
    const owners = deps.owners()
    for (const name of names) if (!owners.has(namespaceOf(name))) throw new Error(`旗标命名空间没有已装载的所有者：${namespaceOf(name)}`)
  }
  const checkEntryOwners = (checks: ReadonlyArray<{ readonly owner: string | undefined; readonly flag: string }>) => {
    if (!deps.assertFlagOwner) return
    for (const c of checks) {
      if (c.owner !== undefined) deps.assertFlagOwner(c.owner, c.flag)
    }
  }
  /** 同一目标的觉醒条目按阶归位；重复阶即拒绝（Q117）。 */
  const progress = createGrowthProgress({ entries: deps.awakenings, skills: deps.skillUps, flag: name => flags().get(name), units: deps.units })
  const awakeningEntries = (target: string): { byTier: Map<number, GrowthAwakening>; idByTier: Map<number, string> } => {
    progress.check(target)
    const byTier = new Map<number, GrowthAwakening>()
    const idByTier = new Map<number, string>()
    for (const id of deps.awakenings.ids()) {
      const entry = deps.awakenings.get(id)
      if (!entry) continue
      if (entry.profile !== target) continue
      if (byTier.has(entry.tier)) throw new Error(`觉醒条目 ${id} 的阶 ${entry.tier} 与其他条目重复`)
      byTier.set(entry.tier, entry)
      idByTier.set(entry.tier, id)
    }
    return { byTier, idByTier }
  }

  /** 在给定等级上求上限、属性与下一级消耗；只读，不写任何东西。单次操作共用同一份冻结属性表副本避免 6 次重复深拷贝（H-18）。 */
  const at = (target: string, profile: GrowthProfile, table: GrowthTable, tableId: string, level: number, worn?: readonly string[], frozenTable?: GrowthTable): GrowthBase => {
    if (!Object.hasOwn(table.levels, String(level))) throw new Error(`当前等级 ${level} 在属性表 ${tableId} 中没有数据`)
    const tableView = frozenTable ?? deepFreeze(structuredClone(table))
    const capOut = deps.resolveCap({ target, level, table: tableView })
    if (!object(capOut) || !Number.isSafeInteger(capOut.cap) || (capOut.cap as number) < 1) throw new Error('上限机制输出的 cap 须为正整数')
    const cap = capOut.cap as number
    if (cap < level) throw new Error(`等级上限 ${cap} 小于当前等级 ${level}：${target}`)
    const formula = deps.formula()
    if (!formula) throw new Error('没有可用的养成公式实现')
    if (profile.formula !== undefined && profile.formula !== formula.name) throw new Error(`养成目标 ${target} 指定公式 ${profile.formula}，当前生效的是 ${formula.name}`)
    const base = formula.impl.calculate({ target, level, table: tableView })
    const statsProblem = validateStats(base, '公式输出')
    if (statsProblem) throw new Error(statsProblem)
    const stats = addEquipment(base, worn ?? equipments.equipped(target), deps.equipments)
    let next: GrowthNext | undefined
    if (level < cap) {
      const costOut = deps.resolveCost({ target, level, nextLevel: level + 1, table: tableView })
      const cost = object(costOut) ? costOut.cost : undefined
      const costProblem = validateCost(cost, '消耗机制输出')
      if (costProblem) throw new Error(costProblem)
      next = { level: level + 1, cost: structuredClone(cost as readonly Cost[]) }
    }
    return { target, level, cap, stats: structuredClone(stats), ...(next ? { next } : {}) }
  }
  const state = (target: string, worn?: readonly string[]): State & { readonly frozenTable: GrowthTable } => {
    const profile = deps.profiles.get(target)
    if (!profile) throw new Error(`养成目标不存在：${target}`)
    const { byTier, idByTier } = awakeningEntries(target)
    const tier = currentTier(flags(), byTier)
    const eff = effective(profile, byTier, tier)
    const table = deps.tables.get(eff.table)
    if (!table) throw new Error(`属性表不存在：${eff.table}`)
    const frozenTable = deepFreeze(structuredClone(table))
    const read = at(target, profile, table, eff.table, levelOf(flags(), eff.levelFlag), worn, frozenTable)
    const nextEntry = byTier.get(tier + 1)
    const awaken = nextEntry
      ? { tier: nextEntry.tier, table: nextEntry.table, cost: structuredClone(nextEntry.cost) as readonly Cost[] }
      : undefined
    return {
      profile,
      table,
      frozenTable,
      tableId: eff.table,
      tier,
      ...(tier > 0 ? { tierEntryId: idByTier.get(tier) } : {}),
      levelFlag: eff.levelFlag,
      read: { ...read, tier, ...(awaken ? { awaken } : {}) },
    }
  }

  const equipments = createEquipments({ profiles: deps.profiles, definitions: deps.equipments, flags, owned,
    checkOwners: (checks) => {
      if (!deps.ownersByEntry) return
      checkEntryOwners(checks.map((c) => ({
        owner: c.kind === 'profile' ? deps.ownersByEntry!.profile(c.id) : deps.ownersByEntry!.equipment(c.id),
        flag: c.flag,
      })))
    },
    preview: (target, worn) => { state(target, worn) } })
  const stats: GrowthStats = Object.freeze({
    read: (target: string) => structuredClone(state(target).read),
    enhance(target: string) {
      const service = flags()
      const { profile, table, frozenTable, tableId, tier, tierEntryId, levelFlag, read: before } = state(target)
      if (!before.next) throw new Error(`已达等级上限：${target}`)
      const { level, cost } = before.next
      const writes: FlagOp[] = []
      for (const { item, count } of cost) {
        const entry = definition(item)
        const have = countOf(service, entry)
        if (have < count) throw new Error(`素材不足：${item} 需要 ${count}，持有 ${have}`)
        writes.push({ flag: entry.count, op: 'set', value: have - count })
      }
      writes.push({ flag: levelFlag, op: 'set', value: level })
      const names = writes.map((op) => op.flag)
      if (new Set(names).size !== names.length) throw new Error('一次强化涉及的等级旗标与素材数量旗标须互不相同')
      owned(names)
      if (deps.ownersByEntry) {
        const levelOwner = tier === 0
          ? deps.ownersByEntry.profile(target)
          : (tierEntryId !== undefined ? deps.ownersByEntry.awakening(tierEntryId) : undefined)
        checkEntryOwners([
          { owner: levelOwner, flag: levelFlag },
          ...cost.map(({ item }) => ({ owner: deps.ownersByEntry!.item(item), flag: definition(item).count })),
        ])
      }
      // 新等级的上限、属性与再下一级先算好：机制或公式出错时一项也不写
      const after = { ...before, ...at(target, profile, table, tableId, level, undefined, frozenTable) }
      for (const op of writes) service.apply(op)
      deps.enhanced({ target, previous: before.level, level, stats: structuredClone(after.stats), cost: structuredClone(cost) })
      return structuredClone(after)
    },
    awaken(target: string) {
      const service = flags()
      const { profile, tier, read: current } = state(target)
      // 前置（Q117 裁定五）：当前阶满级才能觉醒
      if (current.level < current.cap) throw new Error(`当前阶未满级：等级 ${current.level} / ${current.cap}`)
      const { byTier, idByTier } = awakeningEntries(target)
      const next = byTier.get(tier + 1)
      const nextEntryId = idByTier.get(tier + 1)
      if (!next) throw new Error('已达觉醒上限')
      const nextTable = deps.tables.get(next.table)
      if (!nextTable) throw new Error(`属性表不存在：${next.table}`)
      const writes: FlagOp[] = []
      for (const { item, count } of next.cost) {
        const entry = definition(item)
        const have = countOf(service, entry)
        if (have < count) throw new Error(`素材不足：${item} 需要 ${count}，持有 ${have}`)
        writes.push({ flag: entry.count, op: 'set', value: have - count })
      }
      writes.push({ flag: next.flag, op: 'set', value: true })
      awakenClash(writes.map((op) => op.flag), [profile.level, ...[...byTier.values()].map((entry) => entry.level)])
      owned(writes.map((op) => op.flag))
      if (deps.ownersByEntry && nextEntryId !== undefined) {
        const awakenOwner = deps.ownersByEntry.awakening(nextEntryId)
        checkEntryOwners([
          { owner: awakenOwner, flag: next.flag },
          { owner: awakenOwner, flag: next.level },
          ...next.cost.map(({ item }) => ({ owner: deps.ownersByEntry!.item(item), flag: definition(item).count })),
        ])
      }
      // 新阶第 1 级的属性先算好：机制或公式在新阶表出错时一项也不写
      const newLevel = levelOf(service, next.level)
      const computed = at(target, profile, nextTable, next.table, newLevel)
      const following = byTier.get(next.tier + 1)
      const after: GrowthRead = { ...computed, tier: next.tier,
        ...(following ? { awaken: { tier: following.tier, table: following.table, cost: structuredClone(following.cost) } } : {}) }
      if (service.get(next.flag) === true) throw new Error('该阶已觉醒')
      for (const op of writes) service.apply(op)
      deps.awakened({
        target,
        previousTier: tier,
        tier: next.tier,
        table: next.table,
        cost: structuredClone(next.cost) as readonly Cost[],
      })
      return structuredClone(after)
    },
  })

  const items: GrowthItems = Object.freeze({
    list() {
      const service = flags()
      const out: ItemBalance[] = []
      for (const item of deps.items.ids()) {
        const entry = deps.items.get(item)
        if (!entry) continue
        const count = countOf(service, entry)
        if (count > 0) out.push({ item, count })
      }
      return out
    },
    balance: (item: string) => countOf(flags(), definition(item)),
    grant(item: string, count = 1) {
      if (!Number.isSafeInteger(count) || count <= 0) throw new Error('素材授予数量须为正整数')
      const entry = definition(item)
      const service = flags()
      const total = countOf(service, entry) + count
      if (!Number.isSafeInteger(total)) throw new Error('素材数量超出可精确表示的范围')
      owned([entry.count])
      if (deps.ownersByEntry) checkEntryOwners([{ owner: deps.ownersByEntry.item(item), flag: entry.count }])
      service.apply({ flag: entry.count, op: 'set', value: total })
      return total
    },
  })
  const skills = createSkills({ definitions: deps.skillUps, flags,
    checkProgress: progress.checkSkill,
    checkTarget(target) { if (!deps.profiles.get(target)) throw new Error(`养成目标不存在：${target}`) },
    prepare(cost, level, value, skillUpId) {
      const service = flags()
      const writes: FlagOp[] = cost.map(({ item, count }) => {
        const entry = definition(item)
        const have = countOf(service, entry)
        if (have < count) throw new Error(`素材不足：${item}`)
        return { flag: entry.count, op: 'set', value: have - count }
      })
      writes.push({ flag: level, op: 'set', value })
      const names = writes.map(op => op.flag)
      if (new Set(names).size !== names.length) throw new Error('技能等级与消耗旗标不得复用')
      owned(names)
      if (deps.ownersByEntry) {
        checkEntryOwners([
          ...(skillUpId !== undefined ? [{ owner: deps.ownersByEntry.skillUp(skillUpId), flag: level }] : []),
          ...cost.map(({ item }) => ({ owner: deps.ownersByEntry!.item(item), flag: definition(item).count })),
        ])
      }
      return writes
    },
  })
  return { stats, items, equipments, skills, save: { ...progress.save, project: (kind, entries, source) => projectGrowth(deps, kind, entries, source) }, dispose: progress.dispose }
}
