// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Explore 根插件（设计文稿 §18 Explore，附录 D Q112）。
// 道具 registry 与库存服务同名，只提供一次；显式外观保留装载器的分层写入与调用方授权。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type CallerCtx, type WriteAuthorizer } from '../../shared/slots'
import { Registry, type EntryPolicy, type LayerEntry } from '../../shared/registry'
import { notify } from '../../shared/notify'
import { validateItem, validateMap, validatePresentation, type ItemData, type MapData, type PresentationData } from './data'
import { createExploreLogic, defaultHotspot, findPath, type ExploreItems, type HotspotNotice, type ItemNotice, type Pathfinder } from './logic'
import { exploreScreen } from './screen'
import { exploreCommandSet } from './command'

export { contract }
export type { ExploreAction, HotspotArea, HotspotData, ItemData, MapData, MapNodeData, PresentationData } from './data'
export type { ExploreItems, HotspotResolution, ItemCount, ItemNotice, MapActivation, MapLogic, MapSnapshot, Pathfinder, TriggerResolution } from './logic'
export { findPath } from './logic'

declare module 'cordis' {
  interface Events {
    'explore:on-hotspot-enter'(payload: HotspotNotice): void
    'explore:on-item-use'(payload: ItemNotice): void
  }
}

const TRACKER = Symbol.for('cordis.tracker')
class ItemService {
  declare ctx: CallerCtx
  readonly [TRACKER] = { property: 'ctx' }
  constructor(private readonly registry: Registry<ItemData>, private readonly inventory: ExploreItems) {}
  get name(): string { return this.registry.name }
  get(id: string): ItemData | undefined { return this.registry.get(id) }
  ids(): string[] { return this.registry.ids() }
  policyOf(id: string): EntryPolicy | undefined { return this.registry.policyOf(id) }
  subscribe(listener: (changed: readonly string[]) => void): () => void { return this.registry.subscribe(listener) }
  mountLayer(unitId: string, entries: readonly LayerEntry[]): void {
    const self = ((this as unknown as Record<symbol, unknown>)[Symbol.for('cordis.original')] as ItemService | undefined) ?? this
    const caller = self.registry.ctx
    try {
      self.registry.ctx = this.ctx
      self.registry.mountLayer(unitId, entries)
    } finally {
      self.registry.ctx = caller
    }
  }
  removeLayer(unitId: string): void {
    const self = ((this as unknown as Record<symbol, unknown>)[Symbol.for('cordis.original')] as ItemService | undefined) ?? this
    const caller = self.registry.ctx
    try {
      self.registry.ctx = this.ctx
      self.registry.removeLayer(unitId)
    } finally {
      self.registry.ctx = caller
    }
  }
  list = (): ReturnType<ExploreItems['list']> => this.inventory.list()
  grant = (item: string, count?: number): number => this.inventory.grant(item, count)
  use = (item: string): ReturnType<ExploreItems['use']> => this.inventory.use(item)
  reset = (): void => this.inventory.reset()
}

export const name = 'explore'
export const inject = ['kernel:loader']

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  let mapOwners: ReadonlyMap<string, string> = new Map()
  let itemOwners: ReadonlyMap<string, string> = new Map()
  const maps = new Registry<MapData>(contract.registries[0]!, auth, { validate: validateMap, owners: (m) => { mapOwners = m } })
  const presentations = new Registry<PresentationData>(contract.registries[1]!, auth, { validate: validatePresentation })
  const items = new Registry<ItemData>(contract.registries[2]!, auth, { validate: validateItem, owners: (m) => { itemOwners = m } })
  const hotspot = new MechanismSlot<Parameters<typeof defaultHotspot>[0], ReturnType<typeof defaultHotspot>>(contract.mechanismSlots[0]!, auth)
  const trigger = new MechanismSlot<{ item: string; remaining: number; action: import('./data').ExploreAction }, { action: import('./data').ExploreAction }>(contract.mechanismSlots[1]!, auth)
  const pathfinder = new ImplSlot<Pathfinder>(contract.implSlots[0]!, auth)
  pathfinder.registerBuiltin('builtin', Object.freeze({ find: findPath }))
  const flags = () => ctx.get('state:flags') as { get(name: string): import('../../shared/ir').FlagValue | undefined; apply(op: import('../../shared/ir').FlagOp): void } | undefined
  const loaderUnits = () => (ctx.get('kernel:loader') as { units(): Array<{ id: string; flagNamespaces?: readonly string[] }> }).units()
  const services = createExploreLogic({
    maps, presentations, items, flags,
    mapOwner: (id) => mapOwners.get(id),
    itemOwner: (id) => itemOwners.get(id),
    assertFlagOwner: (ownerUnitId, flag) => {
      const sep = flag.indexOf(':')
      if (sep <= 0) throw new Error(`旗标名不合法：${flag}`)
      const ns = flag.slice(0, sep)
      const owner = loaderUnits().find((u) => u.id === ownerUnitId)
      if (!owner?.flagNamespaces?.includes(ns)) {
        throw new Error(`数据条目所属单元 ${ownerUnitId} 未声明旗标命名空间：${ns}`)
      }
    },
    resolveHotspot: (input) => hotspot.run(input, (value) => defaultHotspot(value, flags)),
    resolveTrigger: (input) => trigger.run(input, (value) => ({ action: structuredClone(value.action) })),
    pathfinder: () => pathfinder.current()?.impl,
    hotspotEntered: (payload) => notify(ctx, 'explore:on-hotspot-enter', payload),
    itemUsed: (payload) => notify(ctx, 'explore:on-item-use', payload),
  })
  ctx.provide('map:logic', services.map)
  ctx.provide('explore:items', new ItemService(items, services.items))
  ctx.provide('explore:maps', maps)
  ctx.provide('explore:presentations', presentations)
  ctx.provide('explore:resolve-hotspot', hotspot)
  ctx.provide('explore:resolve-trigger', trigger)
  ctx.provide('explore:pathfinder@1', pathfinder)
  ctx.inject(['ui:screen@1', 'stage:scenes'], (sub) => {
    const slot = sub.get('ui:screen@1') as { register(name: string, entry: unknown): () => void }
    slot.register('core:explore', exploreScreen({
      logic: services.map, maps, presentations, inventory: services.items, definitions: items,
      scenes: () => ctx.get('stage:scenes') as never,
      icon: async (vpath) => {
        const acquire = ctx.get('asset:acquire') as ((path: string, opts: { as: 'bytes' }) => Promise<{ value: unknown }>) | undefined
        if (!acquire) return undefined
        const handle = await acquire(vpath, { as: 'bytes' })
        try {
          const url = URL.createObjectURL(new Blob([handle.value as ArrayBuffer]))
          return { url, dispose: () => URL.revokeObjectURL(url) }
        } finally {
          (ctx.get('asset:release') as ((handle: unknown) => void) | undefined)?.(handle)
        }
      },
      text: () => {
        const runtime = ctx.get('i18n:runtime') as { resolve(value: import('../../shared/ir').IrText): Promise<readonly import('../../shared/ir').TextRun[]> } | undefined
        return runtime ? (value) => runtime.resolve(value) : undefined
      },
      warn: (message) => console.warn(`[explore] ${message}`),
    }))
  })
  ctx.inject(['script:command-set@1', 'ui:navigator'], (sub) => {
    const slot = sub.get('script:command-set@1') as { register(name: string, entry: unknown): () => void }
    slot.register('explore', exploreCommandSet({ logic: services.map, navigator: () => sub.get('ui:navigator') as never }))
  })
  ctx.effect(() => () => {
    services.map.close()
    services.items.reset()
  })
}
