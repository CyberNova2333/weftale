// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Collection 根插件（Q114）：三个公共 registry、图鉴／任务／商店服务、机制插槽与默认实现位。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import { Registry } from '../../shared/registry'
import { evaluateCondition } from '../../shared/conditions'
import { notify } from '../../shared/notify'
import { validateArchiveEntry, validateProduct, validateQuest, questTrackingProblem, type ArchiveEntry, type ProductData, type QuestDefinition, type Price } from './data'
import { builtinLayout, builtinTracker, createCollectionLogic, type GalleryLayout, type QuestTracker, type PurchaseResult, type QuestView } from './logic'
import { galleryScreen, questsScreen, shopScreen } from './screen'

export { contract }
export type { ArchiveEntry, Price, ProductData, QuestDefinition, QuestRewardItem, QuestState } from './data'
export type { ArchiveView, GalleryLayout, ProductView, PurchaseResult, QuestTracker, QuestView } from './logic'
export { builtinLayout, builtinTracker } from './logic'

export interface ArchiveGallery {
  list(): import('./logic').ArchiveView[]
  unlock(id: string): { id: string; unlocked: true; changed: boolean }
}
export interface QuestRegistry {
  list(): QuestView[]
  read(id: string): QuestView
  complete(id: string): QuestView
  claim(id: string): QuestView
  track(id: string): QuestView
}
export interface VendorShop {
  list(): import('./logic').ProductView[]
  read(id: string): import('./logic').ProductView
  purchase(id: string): PurchaseResult
}

declare module 'cordis' {
  interface Events {
    'quest:on-complete'(payload: { readonly quest: string }): void
    'vendor:on-purchase'(payload: PurchaseResult): void
  }
}

export const name = 'collection'
export const inject = ['kernel:loader']

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  let entryOwners: ReadonlyMap<string, string> = new Map()
  let questOwners: ReadonlyMap<string, string> = new Map()
  let productOwners: ReadonlyMap<string, string> = new Map()
  const entries = new Registry<ArchiveEntry>(contract.registries[0]!, auth, { validate: validateArchiveEntry, owners: (m) => { entryOwners = m } })
  const quests = new Registry<QuestDefinition>(contract.registries[1]!, auth, { validate: validateQuest, crossCheck: questTrackingProblem, owners: (m) => { questOwners = m } })
  const products = new Registry<ProductData>(contract.registries[2]!, auth, { validate: validateProduct, owners: (m) => { productOwners = m } })
  const completion = new MechanismSlot<{ quest: string; state: import('./data').QuestState; when: QuestDefinition['when'] }, { eligible: boolean }>(contract.mechanismSlots[0]!, auth)
  const price = new MechanismSlot<{ product: string; price: readonly Price[] }, { price: readonly Price[] }>(contract.mechanismSlots[1]!, auth)
  const layouts = new ImplSlot<GalleryLayout>(contract.implSlots[0]!, auth)
  const trackers = new ImplSlot<QuestTracker>(contract.implSlots[1]!, auth)
  layouts.registerBuiltin('builtin', builtinLayout)
  trackers.registerBuiltin('builtin', builtinTracker)
  const flags = () => ctx.get('state:flags') as { get(name: string): import('../../shared/ir').FlagValue | undefined; apply(op: import('../../shared/ir').FlagOp): void } | undefined
  const loaderUnits = () => (ctx.get('kernel:loader') as { units(): Array<{ id: string; flagNamespaces?: readonly string[] }> }).units()
  const services = createCollectionLogic({
    entries, quests, products, flags,
    owners: () => new Set(loaderUnits().flatMap((unit) => unit.flagNamespaces ?? [])),
    entryOwner: (id) => entryOwners.get(id),
    questOwner: (id) => questOwners.get(id),
    productOwner: (id) => productOwners.get(id),
    unitOwnsNamespace: (unitId, ns) => loaderUnits().find((u) => u.id === unitId)?.flagNamespaces?.includes(ns) === true,
    resolveCompletion: (input) => completion.run(input, (value) => ({ eligible: evaluateCondition(value.when, flags()!) })),
    resolvePrice: (input) => price.run(input, (value) => ({ price: structuredClone(value.price) })),
    completed: (quest) => notify(ctx, 'quest:on-complete', { quest }),
    purchased: (payload) => notify(ctx, 'vendor:on-purchase', payload),
    tracker: () => trackers.current()?.impl,
  })
  ctx.provide('archive:gallery', services.gallery)
  ctx.provide('quest:registry', services.quests)
  ctx.provide('vendor:shop', services.shop)
  ctx.provide('archive:entries', entries)
  ctx.provide('quest:definitions', quests)
  ctx.provide('vendor:items', products)
  ctx.provide('quest:resolve-completion', completion)
  ctx.provide('vendor:resolve-price', price)
  ctx.provide('gallery:layout@1', layouts)
  ctx.provide('quest:tracker@1', trackers)
  ctx.inject(['ui:screen@1', 'explore:presentations'], (sub) => {
    const slot = sub.get('ui:screen@1') as { register(name: string, entry: unknown): () => void }
    const shared = {
      layouts: () => layouts.current()?.impl,
      presentations: sub.get('explore:presentations') as { get(id: string): { icon?: string } | undefined },
      icon: async (vpath: string) => {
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
      flags: () => ctx.get('state:flags') as { subscribe(listener: (name: string) => void): () => void } | undefined,
      text: () => {
        const runtime = ctx.get('i18n:runtime') as { resolve(value: import('../../shared/ir').IrText): Promise<readonly import('../../shared/ir').TextRun[]> } | undefined
        return runtime ? (value: import('../../shared/ir').IrText) => runtime.resolve(value) : undefined
      },
      warn: (message: string) => console.warn(`[collection] ${message}`),
    }
    slot.register('core:gallery', galleryScreen(shared, services.gallery))
    slot.register('core:quests', questsScreen(shared, services.quests))
    slot.register('core:shop', shopScreen(shared, services.shop))
  })
}
