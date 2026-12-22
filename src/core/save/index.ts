// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import type { Context } from 'cordis'
import { Registry } from '../../shared/registry'
import { validateInheritance, type InheritanceRule, type InheritancePreview } from './inheritance'
import type { Condition } from '../../shared/ir'
import type { FlagValue } from '../../shared/ir'
import type { ImplSlotDecl } from '../../shared/contract-decl'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import contract from './contract'
import { jsonCodec, type Provenance, type SaveBackend, type SaveCodec, type StageSnapshotData } from './data'
import { SaveManager, type LoadResult, type OrphanRecord, type SaveDependencies, type SaveUnit, type SlotSummary } from './manager'
import type { GcCandidate, GcConfig, GcConfigPatch, GcPurgeResult, GcReason, GcScanResult } from './gc'
import { indexedDbReadMarks, indexedDbSaveStorage } from './storage'
import { ProgressStats } from './progress'
import { notify } from '../../shared/notify'
import type { GrowthSaveService } from '../../shared/growth-save'
import {
  isCloudSyncedSlot,
  type AutoSaveConfig,
  type AutoSaveConfigPatch,
  type AutoSaveTrigger,
} from './slots'
import type {
  CloudConflictRecord,
  CloudConflictResolution,
  CloudStatusSnapshot,
  ConflictResolveResult,
  ImportBundleResult,
  OrphanPurgeTombstone,
  RemoteSaveSnapshot,
  SaveBundle,
  SaveCloudTransport,
  SyncOutcome,
  SyncQueueEntry,
} from './cloud'

export { contract }
export type { SaveRecord, SaveBackend, SaveCodec, Provenance, ProvenanceV1, AnyProvenance } from './data'
export type { SlotSummary, LoadResult, OrphanRecord, SaveUnit } from './manager'
export type { GcConfig, GcConfigPatch, GcCandidate, GcReason, GcScanResult, GcPurgeResult } from './gc'
export type {
  CloudConflictRecord,
  CloudConflictResolution,
  CloudStatusSnapshot,
  ConflictResolveResult,
  ImportBundleResult,
  OrphanPurgeTombstone,
  RemoteSaveSnapshot,
  SaveBundle,
  SaveCloudTransport,
  SyncOutcome,
  SyncQueueEntry,
} from './cloud'
export { encodeSaveBundle, decodeSaveBundle } from './cloud'
export {
  AUTO_SLOT_COUNT,
  AUTO_SLOTS,
  DEFAULT_AUTO_SAVE_CONFIG,
  FIXED_AUTO_SLOT_RE,
  FIXED_QUICK_SLOT_RE,
  MANUAL_SLOT_COUNT,
  MANUAL_SLOTS,
  QUICK_SLOT_COUNT,
  QUICK_SLOTS,
  autoSaveFingerprint,
  copyAutoSaveConfig,
  isAutoSlot,
  isCloudSyncedSlot,
  isFixedAutoSlot,
  isFixedQuickSlot,
  isQuickSlot,
  isReservedAutoSlot,
  isReservedInheritanceTarget,
  patchAutoSaveConfig,
  pickLatestQuickSlot,
  pickNextRotatingSlot,
  slotDisplayLabel,
  slotKind,
} from './slots'
export type { AutoSaveConfig, AutoSaveConfigPatch, AutoSaveTrigger, SlotKind } from './slots'

export interface SaveSlotsService {
  previewInheritance(slot: string): Promise<InheritancePreview[]>
  inherit(slot: string, target: string, rule: string, token: string): Promise<SlotSummary>
  list(): Promise<SlotSummary[]>
  save(slot: string): Promise<SlotSummary>
  load(slot: string): Promise<LoadResult>
  remove(slot: string): Promise<void>
}

export interface SaveOrphansService { list(): Promise<OrphanRecord[]> }

export interface SaveCloudService {
  status(): Promise<CloudStatusSnapshot>
  conflicts(): Promise<CloudConflictRecord[]>
  queue(): Promise<SyncQueueEntry[]>
  pendingTombstones(): Promise<OrphanPurgeTombstone[]>
  exportBundle(options?: { slots?: readonly string[] }): Promise<{ json: string; bundle: SaveBundle }>
  importBundle(jsonText: string, options?: { onCollision?: 'copy' | 'overwrite' | 'conflict' }, now?: number): Promise<ImportBundleResult>
  syncNow(now?: number): Promise<SyncOutcome>
  resolveConflict(slot: string, resolution: CloudConflictResolution, now?: number): Promise<ConflictResolveResult>
}

export interface SaveCloudControl extends SaveCloudService {
  dismissTombstone(tombstoneId: string): Promise<void>
}

/** 只通过根控制初始化参数交给内置外壳的孤儿 GC 封闭控制面（§20.8 GC4／GC5／§20.10，不进入 ctx）。 */
export interface SaveGcControl {
  config(): Promise<GcConfig>
  setConfig(patch: GcConfigPatch): Promise<GcConfig>
  resetConfig(): Promise<GcConfig>
  scan(now?: number): Promise<GcScanResult>
  skipBatch(batchDigest: string, now?: number): Promise<GcConfig>
  purge(blockIds: readonly string[], confirmation: { confirmed: boolean }, now?: number): Promise<GcPurgeResult>
  writePublicBlock(unitId: string, scope: string, name: string, payload: Uint8Array | string, summary?: string): Promise<Provenance>
  readPublicBlock(unitId: string, scope: string, name: string): Promise<Uint8Array | string | undefined>
}

/** 只通过根控制初始化参数交给内置外壳的自动与快速存档封闭控制面（Q125，不进入 ctx）。 */
export interface SaveAutoQuickControl {
  config(): Promise<AutoSaveConfig>
  setConfig(patch: AutoSaveConfigPatch): Promise<AutoSaveConfig>
  resetConfig(): Promise<AutoSaveConfig>
  quickSave(): Promise<SlotSummary>
  quickLoad(): Promise<LoadResult>
  latestQuick(): Promise<SlotSummary | undefined>
  triggerAutoSave(reason: AutoSaveTrigger): Promise<SlotSummary | undefined>
}

export interface SavePluginConfig {
  hostKind?: string
  /** 构建期 Distribution Profile 控制：为 false 时不暴露 save:cloud 与 save:cloud@1，且不向同步队列堆积离线任务（M-2）。 */
  cloudSaveEnabled?: boolean
  onGcControl?(control: SaveGcControl): void
  onCloudControl?(control: SaveCloudControl): void
  onAutoQuickControl?(control: SaveAutoQuickControl): void
}

/** progress:stats（附录 D Q65）：已读集合。 */
export interface ProgressStatsService {
  isRead(key: string): boolean
  markRead(key: string): void
}

declare module 'cordis' {
  interface Events {
    'save:on-save'(payload: SlotSummary): void
    'save:on-load'(payload: LoadResult): void
    'save:on-orphan-detected'(payload: { records: OrphanRecord[] }): void
    'save:on-gc-completed'(payload: GcPurgeResult): void
    'save:on-sync'(payload: SyncOutcome): void
    'save:on-conflict'(payload: { slot: string; conflict: CloudConflictRecord }): void
  }
}

/** Stage 的四个服务形状（只经 Cordis 取得，L2、L3）；Stage 排在 Save 之后装载，故调用时再取。 */
interface StageServices {
  bg: { set(asset: string | null, opts: { ms: number }): Promise<void> }
  cast: { apply(cmd: { id: string; action: 'show' | 'hide'; asset?: string; position?: StageSnapshotData['cast'][number]['position']; y?: number; scale?: number; layer?: number; params?: Record<string, unknown>; ms: number }): Promise<void> }
  camera: { apply(cmd: { action: 'zoom'; params: { scale: number; x: number; y: number }; ms: number }): Promise<void> }
  compose: { snapshot(): StageSnapshotData }
}

/** 舞台快照的保存与还原（Q61；立绘以快照里的 params 挂载，Q68）：先撤下在场的立绘，再依快照依次设背景、上立绘、摆镜头，ms 一律 0。 */
function stageServices(ctx: Context): ReturnType<NonNullable<SaveDependencies['stage']>> {
  const s = {
    bg: ctx.get('stage:bg'), cast: ctx.get('stage:cast'), camera: ctx.get('stage:camera'), compose: ctx.get('stage:compose'),
  } as Partial<StageServices>
  if (!s.bg || !s.cast || !s.camera || !s.compose) return undefined
  const { bg, cast, camera, compose } = s as StageServices
  return {
    snapshot: () => compose.snapshot(),
    async restore(snapshot) {
      await bg.set(snapshot.bg, { ms: 0 })
      for (const c of compose.snapshot().cast) await cast.apply({ id: c.id, action: 'hide', ms: 0 })
      for (const c of snapshot.cast) await cast.apply({ id: c.id, action: 'show', asset: c.asset, position: c.position, ...(c.y !== undefined ? { y: c.y } : {}), ...(c.scale !== undefined ? { scale: c.scale } : {}), layer: c.layer, ...(c.params !== undefined ? { params: c.params } : {}), ms: 0 })
      await camera.apply({ action: 'zoom', params: { scale: snapshot.camera.zoom, x: snapshot.camera.x, y: snapshot.camera.y }, ms: 0 })
    },
  }
}

const implDecl = (name: string): ImplSlotDecl => {
  const declaration = contract.implSlots.find((slot) => slot.name === name)
  if (!declaration) throw new Error(`契约未登记实现位：${name}`)
  return declaration
}

export const name = 'save'
export const inject = ['kernel:loader', 'script:vm']

export function apply(ctx: Context, config?: SavePluginConfig): void {
  const loader = () => ctx.get('kernel:loader') as WriteAuthorizer & { units(): SaveUnit[] }
  const storage = indexedDbSaveStorage()
  const rules = new Registry<InheritanceRule>(contract.registries[0]!, loader, { validate: validateInheritance })
  ctx.provide('save:inheritance', rules)
  const backendOwners = new Map<string, string>()
  function recoverBackend(name: string) {
    if (backends.get(name)?.createInherited && !disposed) {
      void manager.recoverInheritance(name).then(() => { if (backends.current()?.name === name) scheduleSync() })
        .catch(error => console.warn('新周目同步登记待恢复', error))
    }
  }
  const backends: ImplSlot<SaveBackend> = new ImplSlot(implDecl('save:backend@1'), loader, registration => {
    if (registration) {
      if (registration.owner) backendOwners.set(registration.name, registration.owner)
      else backendOwners.delete(registration.name)
      return
    }
    const name = backends.current()?.name
    if (name && name !== 'indexeddb') recoverBackend(name)
  })
  // 装载器确认整个插件装载成功以后，才把待恢复的请求交还给该插件。
  ctx.on('kernel:on-unit-loaded', unit => {
    for (const [name, owner] of backendOwners) if (unit.id === owner) recoverBackend(name)
  })
  function backendEntry(name?: string) {
    const current = name ? { name, impl: backends.get(name) } : backends.current()
    if (!current?.impl) return undefined
    const id = current.impl.inheritanceId
    const identity = typeof id === 'string' && id.trim() ? id : undefined
    return { name: current.name, impl: current.impl,
      storeId: identity && JSON.stringify([backendOwners.get(current.name) ?? null, identity]) }
  }
  const codecs = new ImplSlot<SaveCodec>(implDecl('save:codec-impl@1'), loader)
  const stores = new ImplSlot<SaveOrphansService>(implDecl('save:orphan-store@1'), loader)
  const clouds = new ImplSlot<SaveCloudTransport>(implDecl('save:cloud@1'), loader)
  const resolveField = new MechanismSlot<{ name: string; value: FlagValue }, FlagValue>(contract.mechanismSlots[0], loader)
  codecs.registerBuiltin('json', jsonCodec)
  const codec = (): SaveCodec => {
    const current = codecs.current()
    if (!current) throw new Error('没有可用的存档编解码器')
    return current.impl
  }
  const cloudTransport = () => clouds.current((ctx.get('platform:host') as { tier?: string } | undefined)?.tier)
  const manager = new SaveManager({
    storage,
    async resetSessions() {
      await (ctx.get('battle:host') as { stop(): Promise<void> } | undefined)?.stop()
      const map = ctx.get('map:logic') as { close(): void } | undefined
      const inventory = ctx.get('explore:items') as { reset(): void } | undefined
      map?.close()
      inventory?.reset()
    },
    inheritance: {
      ids: () => rules.ids(),
      get: id => rules.get(id),
      start(id) {
        type Chapter = { entry: string; after?: string; before?: string; requires?: Condition }
        const chapters = ctx.get('script:chapters') as Registry<Chapter>
        const chapter = chapters.get(id)
        if (!chapter) return undefined
        let anchor = chapter.after ?? chapter.before
        while (anchor) {
          const parent = chapters.get(anchor)
          if (!parent) return undefined
          anchor = parent.after ?? parent.before
        }
        const graph = (ctx.get('script:graphs') as Registry<{ entry: string }>).get(chapter.entry)
        if (!graph) return undefined
        return { position: { graph: chapter.entry, node: graph.entry, pc: 0, chapter: id },
          ...(chapter.requires && { requires: chapter.requires }) }
      },
    },
    registeredBackend: name => backendEntry(name),
    backend: () => {
      const current = backendEntry()
      if (!current) throw new Error('没有可用的存档后端')
      return current
    },
    codec,
    units: () => loader().units(),
    vm: () => ctx.get('script:vm') as ReturnType<SaveDependencies['vm']>,
    stage: () => stageServices(ctx),
    growth: () => ctx.get('growth:save') as GrowthSaveService | undefined,
    cloud: cloudTransport,
    cloudSaveEnabled: config?.cloudSaveEnabled !== false,
    hostKind: () => config?.hostKind,
    resolveField: (input) => resolveField.run(input, (field) => field.value),
    emit: (event, payload) => {
      if (event === 'save:on-save') notify(ctx, event, payload as SlotSummary)
      else if (event === 'save:on-load') notify(ctx, event, payload as LoadResult)
      else if (event === 'save:on-sync') notify(ctx, event, payload as SyncOutcome)
      else if (event === 'save:on-conflict') notify(ctx, event, payload as { slot: string; conflict: CloudConflictRecord })
      else if (event === 'save:on-gc-completed') notify(ctx, event, payload as GcPurgeResult)
    },
  })
  ctx.inject(['growth:save'], (sub) => {
    manager.syncGrowth()
    sub.effect(() => () => manager.retainGrowth())
  })
  backends.registerBuiltin('indexeddb', Object.freeze({
    ...storage.backend,
    write: (slot: string, data: Parameters<SaveBackend['write']>[1]) => manager.writeBuiltin(slot, data),
  }))
  const orphans: SaveOrphansService = { list: () => manager.orphans() }
  stores.registerBuiltin('indexeddb', Object.freeze(orphans))
  const cloudSaveEnabled = config?.cloudSaveEnabled !== false
  ctx.provide('save:backend@1', backends)
  ctx.provide('save:codec-impl@1', codecs)
  ctx.provide('save:orphan-store@1', stores)
  if (cloudSaveEnabled) ctx.provide('save:cloud@1', clouds)
  ctx.provide('save:resolve-field', resolveField)
  ctx.provide('save:codec', { encode: (data) => codec().encode(data), decode: (text) => codec().decode(text) } satisfies SaveCodec)
  ctx.provide('save:orphans', orphans)
  const cloudService: SaveCloudService = {
    status: () => manager.cloudStatus(),
    conflicts: () => manager.cloudConflicts(),
    queue: () => manager.cloudQueue(),
    pendingTombstones: () => manager.pendingRemoteTombstones(),
    exportBundle: (options) => manager.exportBundle(options),
    importBundle: (jsonText, options, now) => manager.importBundle(jsonText, options, now),
    syncNow: (now) => manager.syncNow(now),
    resolveConflict: (slot, resolution, now) => manager.resolveConflict(slot, resolution, now),
  }
  if (cloudSaveEnabled) ctx.provide('save:cloud', cloudService)
  const progress = new ProgressStats(indexedDbReadMarks(), (message) => console.warn(`[save] ${message}`))
  ctx.provide('progress:stats', Object.freeze({ isRead: (key: string) => progress.isRead(key), markRead: (key: string) => progress.markRead(key) }) satisfies ProgressStatsService)
  // 本地事务提交后再尝试推送。合并同一轮的请求，离线或传输失败时保留队列。
  let scheduled: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let requested = false
  function scheduleSync(): void {
    if (!cloudSaveEnabled || disposed || !cloudTransport() || globalThis.navigator?.onLine === false) return
    requested = true
    if (scheduled !== undefined) return
    scheduled = setTimeout(async () => {
      try {
        while (requested && !disposed && cloudTransport() && globalThis.navigator?.onLine !== false) {
          requested = false
          await manager.syncNow()
        }
      } catch (error: unknown) {
        console.warn('云存档同步失败，已保留离线队列', error)
      } finally {
        scheduled = undefined
      }
    }, 0)
  }
  ctx.effect(() => {
    if (cloudSaveEnabled) globalThis.addEventListener?.('online', scheduleSync)
    return () => {
      disposed = true
      clearTimeout(scheduled)
      if (cloudSaveEnabled) globalThis.removeEventListener?.('online', scheduleSync)
    }
  })
  ctx.provide('save:slots', {
    list: () => manager.list(),
    previewInheritance: slot => manager.previewInheritance(slot),
    async inherit(slot, target, rule, token) {
      const summary = await manager.inherit(slot, target, rule, token)
      scheduleSync()
      return summary
    },
    load: (slot) => manager.load(slot),
    async save(slot) {
      const summary = await manager.save(slot)
      if (isCloudSyncedSlot(slot)) scheduleSync()
      return summary
    },
    async remove(slot) {
      await manager.remove(slot)
      if (isCloudSyncedSlot(slot)) scheduleSync()
    },
  } satisfies SaveSlotsService)
  if (typeof indexedDB !== 'undefined') {
    void manager.autoSaveConfig().catch((error: unknown) => console.warn('[save] 自动存档配置读取失败', error))
  }
  const runAutoSave = (reason: AutoSaveTrigger) => {
    if (disposed) return
    if (typeof indexedDB === 'undefined' && backends.current()?.name === 'indexeddb') return
    void manager.triggerAutoSave(reason).catch((error: unknown) => {
      console.warn('[save] 自动存档失败，继续播放', error)
    })
  }
  ctx.on('script:on-scene-enter', () => { runAutoSave('scene-enter') })
  ctx.on('script:on-command', (payload) => {
    if ((payload as { op?: string } | undefined)?.op === 'core:choice') runAutoSave('before-choice')
  })
  ctx.on('kernel:on-unit-unloaded', (unit) => {
    void manager.orphans().then((records) => {
      const affected = records.filter((record) => record.unitId === unit.id && record.orphan)
      if (affected.length) notify(ctx, 'save:on-orphan-detected', { records: affected })
    }).catch((error: unknown) => console.error('归属登记读取失败，保留原数据', error))
  })
  config?.onGcControl?.({
    config: () => manager.gcConfig(),
    setConfig: (patch) => manager.setGcConfig(patch),
    resetConfig: () => manager.resetGcConfig(),
    scan: (now) => manager.scanGc(now),
    skipBatch: (digest, now) => manager.skipGcBatch(digest, now),
    purge: (blockIds, confirmation, now) => manager.purgeOrphans(blockIds, confirmation, now),
    writePublicBlock: (unitId, scope, name, payload, summary) => manager.writePublicBlock(unitId, scope, name, payload, summary),
    readPublicBlock: (unitId, scope, name) => manager.readPublicBlock(unitId, scope, name),
  })
  config?.onCloudControl?.({
    ...cloudService,
    dismissTombstone: (tombstoneId) => manager.dismissRemoteTombstone(tombstoneId),
  })
  config?.onAutoQuickControl?.({
    config: () => manager.autoSaveConfig(),
    setConfig: (patch) => manager.setAutoSaveConfig(patch),
    resetConfig: () => manager.resetAutoSaveConfig(),
    async quickSave() {
      const summary = await manager.quickSave()
      scheduleSync()
      return summary
    },
    quickLoad: () => manager.quickLoad(),
    latestQuick: () => manager.latestQuick(),
    triggerAutoSave: (reason) => manager.triggerAutoSave(reason),
  })
}
