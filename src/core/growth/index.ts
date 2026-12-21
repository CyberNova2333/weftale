// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import type { GrowthSkills } from './skills'
export type { GrowthSkills, SkillRead } from './skills'
import type { GrowthEquipments } from './equipment'
export type { GrowthEquipments } from './equipment'
// Growth 根插件（设计文稿 §18 Growth，附录 D Q113、Q117）。
// 素材 registry 与库存服务同名，只提供一次；显式外观保留装载器的分层写入与调用方授权（与 Explore 的道具同法）。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type CallerCtx, type WriteAuthorizer } from '../../shared/slots'
import { Registry, type EntryPolicy, type LayerEntry } from '../../shared/registry'
import { notify } from '../../shared/notify'
import { validateSkillUp, type GrowthSkillUp, validateEquipment, type GrowthEquipment, validateAwakening, validateItem, validateProfile, validateTable, type Cost, type GrowthAwakening, type GrowthItem, type GrowthProfile, type GrowthTable } from './data'
import { createGrowthLogic, defaultCap, defaultCost, tableFormula, type AwakenNotice, type CapInput, type CostInput, type EnhanceNotice, type Formula, type GrowthItems } from './logic'
import { growthScreen, type GrowthScreenDeps } from './screen'
import type { IrText, TextRun } from '../../shared/ir'

export { contract }
export type { Cost, GrowthAwakening, GrowthItem, GrowthLevel, GrowthProfile, GrowthTable, StatTable } from './data'
export type { AwakenNotice, CapInput, CostInput, EnhanceNotice, Formula, GrowthItems, GrowthNext, GrowthRead, GrowthStats, ItemBalance } from './logic'

declare module 'cordis' {
  interface Events {
    'growth:on-enhance'(payload: EnhanceNotice): void
    'growth:on-awaken'(payload: AwakenNotice): void
  }
}

const TRACKER = Symbol.for('cordis.tracker')
class RegistryFacade<T> {
  declare ctx: CallerCtx
  readonly [TRACKER] = { property: 'ctx' }
  constructor(private readonly registry: Registry<T>) {}
  get name(): string { return this.registry.name }
  get(id: string): T | undefined { return this.registry.get(id) }
  ids(): string[] { return this.registry.ids() }
  policyOf(id: string): EntryPolicy | undefined { return this.registry.policyOf(id) }
  subscribe(listener: (changed: readonly string[]) => void): () => void { return this.registry.subscribe(listener) }
  mountLayer(unitId: string, entries: readonly LayerEntry[]): void {
    const self = ((this as unknown as Record<symbol, unknown>)[Symbol.for('cordis.original')] as RegistryFacade<T> | undefined) ?? this
    const caller = self.registry.ctx
    try {
      self.registry.ctx = this.ctx
      self.registry.mountLayer(unitId, entries)
    } finally {
      self.registry.ctx = caller
    }
  }
  removeLayer(unitId: string): void {
    const self = ((this as unknown as Record<symbol, unknown>)[Symbol.for('cordis.original')] as RegistryFacade<T> | undefined) ?? this
    const caller = self.registry.ctx
    try {
      self.registry.ctx = this.ctx
      self.registry.removeLayer(unitId)
    } finally {
      self.registry.ctx = caller
    }
  }
}
class ItemService extends RegistryFacade<GrowthItem> {
  constructor(registry: Registry<GrowthItem>, private readonly inventory: GrowthItems) { super(registry) }
  list = (): ReturnType<GrowthItems['list']> => this.inventory.list()
  balance = (item: string): number => this.inventory.balance(item)
  grant = (item: string, count?: number): number => this.inventory.grant(item, count)
}

class EquipmentService extends RegistryFacade<GrowthEquipment> {
  constructor(registry: Registry<GrowthEquipment>, private readonly service: GrowthEquipments) { super(registry) }
  list = () => this.service.list()
  balance = (item: string) => this.service.balance(item)
  grant = (item: string, count?: number) => this.service.grant(item, count)
  equipped = (target: string) => this.service.equipped(target)
  equip = (target: string, item: string) => this.service.equip(target, item)
  unequip = (target: string, item: string) => this.service.unequip(target, item)
}
class SkillService extends RegistryFacade<GrowthSkillUp> {
  constructor(registry: Registry<GrowthSkillUp>, private readonly service: GrowthSkills) { super(registry) }
  list = (target: string) => this.service.list(target)
  read = (target: string, skill: string) => this.service.read(target, skill)
  enhance = (target: string, skill: string) => this.service.enhance(target, skill)
}
export const name = 'growth'
export const inject = ['kernel:loader']

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  let profileOwners: ReadonlyMap<string, string> = new Map()
  let itemOwners: ReadonlyMap<string, string> = new Map()
  let awakeningOwners: ReadonlyMap<string, string> = new Map()
  let equipmentOwners: ReadonlyMap<string, string> = new Map()
  let skillUpOwners: ReadonlyMap<string, string> = new Map()
  const profiles = new Registry<GrowthProfile>(contract.registries[0]!, auth, { validate: validateProfile, owners: (m) => { profileOwners = m } })
  const tables = new Registry<GrowthTable>(contract.registries[1]!, auth, { validate: validateTable })
  const items = new Registry<GrowthItem>(contract.registries[2]!, auth, { validate: validateItem, owners: (m) => { itemOwners = m } })
  const awakenings = new Registry<GrowthAwakening>(contract.registries[3]!, auth, {
    validate: validateAwakening,
    crossCheck(entries) {
      const seen = new Set<string>()
      for (const value of entries.values()) {
        const entry = value as GrowthAwakening
        const key = `${entry.profile}#${entry.tier}`
        if (seen.has(key)) return 'LOADER_MANIFEST_INVALID'
        seen.add(key)
      }
      return undefined
    },
    owners: (m) => { awakeningOwners = m },
  })
  const equipments = new Registry<GrowthEquipment>(contract.registries[4]!, auth, { validate: validateEquipment, owners: (m) => { equipmentOwners = m } })
  const skillUps = new Registry<GrowthSkillUp>(contract.registries[5]!, auth, {
    validate: validateSkillUp,
    crossCheck(entries) {
      const seen = new Set<string>()
      for (const value of entries.values()) {
        const entry = value as GrowthSkillUp
        const key = `${entry.target}#${entry.skill}`
        if (seen.has(key)) return 'LOADER_MANIFEST_INVALID'
        seen.add(key)
      }
      return undefined
    },
    owners: (m) => { skillUpOwners = m },
  })
  const cost = new MechanismSlot<CostInput, { cost: readonly Cost[] }>(contract.mechanismSlots[0]!, auth)
  const cap = new MechanismSlot<CapInput, { cap: number }>(contract.mechanismSlots[1]!, auth)
  const formula = new ImplSlot<Formula>(contract.implSlots[0]!, auth)
  formula.registerBuiltin('table', tableFormula)
  const loaderUnits = () => (ctx.get('kernel:loader') as { units(): Array<{ id: string; version: string; flagNamespaces?: readonly string[] }> }).units()
  const services = createGrowthLogic({
    units: loaderUnits,
    profiles, tables, items, equipments, skillUps,
    awakenings,
    flags: () => ctx.get('state:flags') as ReturnType<Parameters<typeof createGrowthLogic>[0]['flags']>,
    owners: () => new Set(loaderUnits().flatMap((unit) => unit.flagNamespaces ?? [])),
    ownersByEntry: {
      profile: (id) => profileOwners.get(id),
      item: (id) => itemOwners.get(id),
      awakening: (id) => awakeningOwners.get(id),
      equipment: (id) => equipmentOwners.get(id),
      skillUp: (id) => skillUpOwners.get(id),
    },
    assertFlagOwner: (ownerUnitId, flag) => {
      const sep = flag.indexOf(':')
      if (sep <= 0) throw new Error(`旗标名不合法：${flag}`)
      const ns = flag.slice(0, sep)
      const owner = loaderUnits().find((u) => u.id === ownerUnitId)
      if (!owner?.flagNamespaces?.includes(ns)) {
        throw new Error(`数据条目所属单元 ${ownerUnitId} 未声明旗标命名空间：${ns}`)
      }
    },
    formula: () => formula.current(),
    resolveCap: (input) => cap.run(input, defaultCap),
    resolveCost: (input) => cost.run(input, defaultCost),
    enhanced: (payload) => notify(ctx, 'growth:on-enhance', payload),
    awakened: (payload) => notify(ctx, 'growth:on-awaken', payload),
  })
  ctx.provide('growth:equipments', new EquipmentService(equipments, services.equipments))
  ctx.provide('growth:skill-ups', new SkillService(skillUps, services.skills))
  ctx.provide('growth:stats', services.stats)
  ctx.provide('growth:save', services.save)
  ctx.effect(() => services.dispose)
  ctx.provide('growth:items', new ItemService(items, services.items))
  ctx.provide('growth:profiles', profiles)
  ctx.provide('growth:tables', tables)
  ctx.provide('growth:awakenings', awakenings)
  ctx.provide('growth:resolve-cost', cost)
  ctx.provide('growth:resolve-cap', cap)
  ctx.provide('growth:formula@1', formula)
  ctx.inject(['ui:screen@1'], (sub) => {
    const slot = sub.get('ui:screen@1') as { register(name: string, entry: unknown): () => void }
    slot.register('core:growth', growthScreen({
      stats: services.stats, items: services.items, definitions: items,
      skills: services.skills, equipments: services.equipments, equipmentOptions: (target) => Object.keys(profiles.get(target)?.equipments ?? {}),
      flags: () => ctx.get('state:flags') as ReturnType<GrowthScreenDeps['flags']>,
      text: () => {
        const runtime = ctx.get('i18n:runtime') as { resolve(value: IrText): Promise<readonly TextRun[]> } | undefined
        return runtime ? (value) => runtime.resolve(value) : undefined
      },
      warn: (message) => console.warn(`[growth] ${message}`),
    }))
  })
}
