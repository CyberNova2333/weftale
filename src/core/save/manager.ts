// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import type { FlagValue } from '../../shared/ir'
import { canonicalize } from '../../shared/jcs'
import { copySaveState, type SaveState } from '../../shared/save-state'
import { blockId, blockLocation, checkSlot, copySaveRecord, copyStageSnapshot, defaultProvenanceSummary, type Provenance, type SaveBackend, type SaveCodec, type SaveRecord, type StageSnapshotData } from './data'
import {
  AUTO_SLOTS,
  autoSaveFingerprint,
  copyAutoSaveConfig,
  DEFAULT_AUTO_SAVE_CONFIG,
  isCloudSyncedSlot,
  isFixedAutoSlot,
  isFixedQuickSlot,
  isReservedAutoSlot,
  isReservedInheritanceTarget,
  patchAutoSaveConfig,
  pickLatestQuickSlot,
  pickNextRotatingSlot,
  QUICK_SLOTS,
  type AutoSaveConfig,
  type AutoSaveConfigPatch,
  type AutoSaveTrigger,
} from './slots'
import { planInheritance, type InheritanceCatalog, type InheritancePreview } from './inheritance'
import type { CloudSlotCommit, InheritanceIntent, InheritanceStorage, SaveCloudStorage, SaveStorage } from './storage'
import { createMemoryCloudStorage } from './storage'
import type { GrowthRestore, GrowthSaveService } from '../../shared/growth-save'
import { copyGcConfig, DEFAULT_GC_CONFIG, patchGcConfig, scanOrphanCandidates, stripOrphanFlagsFromSaveRecord, stripOrphanGrowthFromSnapshot, type GcConfig, type GcConfigPatch, type GcPurgeResult, type GcScanResult } from './gc'
import {
  computeSaveDigest,
  type CloudConflictRecord,
  type CloudConflictResolution,
  type CloudStatusSnapshot,
  type ConflictResolveResult,
  type ImportBundleResult,
  type OrphanPurgeTombstone,
  type SaveBundle,
  type SaveCloudTransport,
  type SyncOutcome,
  type SyncQueueEntry,
} from './cloud'
import {
  buildPurgeTombstonesAndQueue,
  getCloudStatus,
  prepareSlotMutation,
  runBundleExport,
  runBundleImport,
  runCloudSync,
  runConflictResolution,
  type SyncHostDeps,
} from './cloud-sync'

export interface SaveUnit {
  id: string
  version: string
  name?: string
  flagNamespaces?: readonly string[]
  persistence?: 'none' | 'closed' | 'public'
}

export interface SlotSummary {
  cycle?: SaveState['cycle']
  slot: string
  savedAt: number
  position: SaveState['position']
  units: SaveRecord['units']
}

export interface OrphanRecord extends Provenance { orphan: boolean }
export interface LoadResult { slot: string; missingUnits: SaveRecord['units'] }

interface BackendEntry { name: string; impl: SaveBackend; storeId?: string }

interface CapturedSnapshot {
  readonly state: SaveState
  readonly units: SaveUnit[]
  readonly stage: StageSnapshotData | undefined
  readonly at: number
}

function storageIdentity(entry: BackendEntry): string | undefined {
  const id = entry.impl.inheritanceId
  return typeof id === 'string' && id.trim() ? entry.storeId ?? id : undefined
}

export interface SaveDependencies {
  registeredBackend?(name: string): BackendEntry | undefined
  resetSessions?(): Promise<void>
  inheritance?: InheritanceCatalog
  storage: SaveStorage
  backend(): BackendEntry
  codec(): SaveCodec
  units(): SaveUnit[]
  vm(): { snapshot(): SaveState | undefined; restore(snapshot: SaveState): void; stop(): Promise<void> }
  /** 舞台（Q56／Q61）：Stage 未装载时为 undefined，存档不带 stage 字段、读档不还原舞台。 */
  stage?(): { snapshot(): unknown; restore(snapshot: StageSnapshotData): Promise<void> } | undefined
  growth?(): GrowthSaveService | undefined
  cloud?(): { name: string; impl: SaveCloudTransport } | undefined
  cloudSaveEnabled?: boolean
  hostKind?(): string | undefined
  resolveField(input: { name: string; value: FlagValue }): FlagValue
  emit(
    event: 'save:on-save' | 'save:on-load' | 'save:on-orphan-detected' | 'save:on-gc-completed' | 'save:on-sync' | 'save:on-conflict',
    payload: SlotSummary | LoadResult | GcPurgeResult | SyncOutcome | { slot: string; conflict: CloudConflictRecord },
  ): void
}

export class SaveManager {
  #pending: Promise<unknown> = Promise.resolve()
  #pendingSync: Promise<unknown> = Promise.resolve()
  #retained: { backendName: string; slot: string; flags: Record<string, FlagValue>; units: SaveRecord['units']; records: Provenance[] } | undefined
  #purgedFlagsFromRetained: Record<string, FlagValue> = {}
  #growthContext: GrowthRestore | undefined
  #growthService: GrowthSaveService | undefined
  #autoConfig: AutoSaveConfig | undefined
  #lastAutoFingerprint: string | undefined
  readonly #cloudStorage: SaveCloudStorage

  constructor(private readonly dependencies: SaveDependencies) {
    this.#cloudStorage = dependencies.storage.cloud ?? createMemoryCloudStorage(dependencies.storage)
  }

  #cloudEnabled(): boolean {
    return this.dependencies.cloudSaveEnabled !== false
  }

  #syncHostDeps(): SyncHostDeps {
    return {
      storage: this.dependencies.storage,
      cloudStorage: this.#cloudStorage,
      backend: () => this.dependencies.backend(),
      units: () => this.dependencies.units(),
      hostKind: () => this.dependencies.hostKind?.(),
      cloudSaveEnabled: this.#cloudEnabled(),
      emitSync: (outcome) => this.dependencies.emit('save:on-sync', structuredClone(outcome)),
      emitConflict: (payload) => this.dependencies.emit('save:on-conflict', structuredClone(payload)),
    }
  }

  /** Growth 在 Save 之后装载，或重新挂载时，接回当前存档的诊断上下文。 */
  syncGrowth(): GrowthSaveService | undefined {
    const service = this.dependencies.growth?.()
    if (service && service !== this.#growthService && this.#growthContext) service.restore(structuredClone(this.#growthContext))
    this.#growthService = service
    return service
  }

  /** 撤下前保留当前旗标的依赖关系，不把旧槽位记录当作最新运行状态。 */
  retainGrowth(): void {
    const flags = this.dependencies.vm().snapshot()?.flags
    if (this.#growthService && flags) this.#growthContext = { growth: this.#growthService.snapshot(flags), flags: structuredClone(flags),
      units: this.dependencies.units().map(({ id, version }) => ({ id, version })) }
    this.#growthService = undefined
  }

  #serial<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = this.#pending.then(operation)
    this.#pending = result.catch(() => undefined)
    return result
  }

  list(): Promise<SlotSummary[]> {
    return this.#serial(() => this.#listUnserialized())
  }

  async #listUnserialized(): Promise<SlotSummary[]> {
    const { impl } = this.dependencies.backend()
    const summaries: SlotSummary[] = []
    for (const slot of await impl.list()) {
      const data = await impl.read(slot)
      if (data !== undefined) summaries.push(this.#summary(this.#read(slot, data)))
    }
    return summaries.sort((left, right) => right.savedAt - left.savedAt || (left.slot < right.slot ? -1 : left.slot > right.slot ? 1 : 0))
  }

  #captureSnapshotNow(): CapturedSnapshot | undefined {
    const deps = this.dependencies
    const snapshot = deps.vm().snapshot()
    if (!snapshot) return undefined
    const state = copySaveState(snapshot)
    const units = deps.units().map((unit) => ({
      ...unit,
      ...(unit.flagNamespaces ? { flagNamespaces: [...unit.flagNamespaces] } : {}),
    }))
    const stageSvc = deps.stage?.()
    const stage = stageSvc ? copyStageSnapshot(stageSvc.snapshot()) : undefined
    return { state, units, stage, at: Date.now() }
  }

  async #commitSnapshot(slot: string, captured: CapturedSnapshot, options: { syncToCloud: boolean }): Promise<SlotSummary> {
    const deps = this.dependencies
    const backend = deps.backend()
    const state = copySaveState(captured.state)
    const units = captured.units
    const at = captured.at
    const currentOwners = new Map(units.flatMap((unit) => (unit.flagNamespaces ?? []).map((namespace) => [namespace, unit] as const)))
    const keepUnits = new Map(units.map((unit) => [unit.id, { id: unit.id, version: unit.version }]))
    for (const [name, original] of Object.entries(state.flags)) {
      const namespace = name.slice(0, name.indexOf(':'))
      const owner = currentOwners.get(namespace)
      if (namespace !== 'core' && namespace !== 'sui' && !owner) {
        if (this.#retained && Object.hasOwn(this.#retained.flags, name) && this.#retained.flags[name] === original) {
          for (const unit of this.#retained.units) if (!keepUnits.has(unit.id)) keepUnits.set(unit.id, { ...unit })
        } else if (Object.hasOwn(this.#purgedFlagsFromRetained, name) && this.#purgedFlagsFromRetained[name] === original) {
          // 读档后若同一会话执行了孤儿块清理，VM 内仍残存的已清理命名空间旗标不再写盘也不阻断保存
          delete state.flags[name]
        } else {
          throw new Error(`旗标命名空间没有已装载的所有者：${namespace}`)
        }
      } else {
        state.flags[name] = deps.resolveField({ name, value: original })
      }
    }
    const growth = this.syncGrowth()
    if (!growth && this.#growthContext?.growth) throw new Error('养成依赖服务不可用，不能丢弃保护记录后保存')
    const record = copySaveRecord({
      format: 1,
      slot,
      savedAt: at,
      ...state,
      units: [...keepUnits.values()],
      ...(growth ? { growth: growth.snapshot(structuredClone(state.flags)) } : {}),
      ...(captured.stage ? { stage: copyStageSnapshot(captured.stage) } : {}),
    })
    this.#checkCodec(record)
    const metadata = await this.#provenance(backend.name, record, units)
    if (options.syncToCloud) {
      const digest = await computeSaveDigest(record)
      const [meta, slotStates] = await Promise.all([this.#cloudStorage.meta(), this.#cloudStorage.slotStates()])
      const mut = prepareSlotMutation(meta, slot, slotStates.find((s) => s.slot === slot), record, digest, at, false)
      if (backend.name === 'indexeddb') {
        await this.#cloudStorage.applyBatch({
          meta: mut.meta,
          slotStates: [mut.slotState],
          enqueue: [mut.entry],
          slotCommits: [{ slot, backendName: 'indexeddb', record, provenance: metadata }],
        })
      } else {
        await deps.storage.record(metadata)
        await backend.impl.write(slot, copySaveRecord(record))
        await this.#cloudStorage.applyBatch({
          meta: mut.meta,
          slotStates: [mut.slotState],
          enqueue: [mut.entry],
          slotCommits: [{ slot, backendName: backend.name, provenance: metadata }],
        })
      }
    } else if (backend.name === 'indexeddb') {
      await deps.storage.commit(record, metadata)
    } else {
      await deps.storage.record(metadata)
      await backend.impl.write(slot, copySaveRecord(record))
    }
    this.#growthContext = { growth: record.growth, flags: structuredClone(record.flags), units: structuredClone(record.units) }
    const summary = this.#summary(record)
    deps.emit('save:on-save', structuredClone(summary))
    return summary
  }

  save(slot: string): Promise<SlotSummary> {
    checkSlot(slot)
    if (isReservedAutoSlot(slot)) return Promise.reject(new Error('自动存档槽由框架自动维护，不能手动写入或覆盖'))
    let captured: CapturedSnapshot | undefined
    try {
      captured = this.#captureSnapshotNow()
    } catch (error) {
      return Promise.reject(error)
    }
    if (!captured) return Promise.reject(new Error('尚未开始播放，不能保存进度'))
    return this.#serial(() => this.#commitSnapshot(slot, captured, { syncToCloud: this.#cloudEnabled() && isCloudSyncedSlot(slot) }))
  }

  async #inheritancePlans(slot: string, ruleId?: string) {
    const deps = this.dependencies
    const backend = deps.backend()
    const catalog = deps.inheritance
    const raw = await backend.impl.read(slot)
    if (!raw) throw new Error(`存档槽位不存在：${slot}`)
    const source = this.#read(slot, raw)
    const units = deps.units()
    const records = await deps.storage.records()
    const plans = []
    for (const id of ruleId === undefined ? catalog?.ids() ?? [] : [ruleId]) {
      const rule = catalog?.get(id)
      if (!catalog || !rule?.fromGraphs.includes(source.position.graph)) continue
      const plan = await planInheritance(id, rule, catalog, source, units, records, backend.name, deps.growth?.(), storageIdentity(backend))
      if (backend.name !== 'indexeddb' && (!backend.impl.createInherited || !storageIdentity(backend))) {
        plan.preview.blocked.push('当前存档插件未适配安全创建新槽。可导出存档包，切回内置存档，导入后再继承。')
      }
      plans.push(plan)
    }
    return { plans, source, backend, units }
  }

  previewInheritance(slot: string): Promise<InheritancePreview[]> {
    checkSlot(slot)
    return this.#serial(async () => (await this.#inheritancePlans(slot)).plans.map(plan => plan.preview))
  }

  #sameStorage(backend: SaveBackend, intent: InheritanceIntent): boolean {
    const live = this.dependencies.registeredBackend ? this.dependencies.registeredBackend(intent.backend) : this.dependencies.backend()
    return live?.name === intent.backend && live.impl === backend && storageIdentity(live) === intent.storeId
  }

  async #finishExternal(store: InheritanceStorage, backend: SaveBackend, intent: InheritanceIntent) {
    if (!this.#sameStorage(backend, intent)) throw new Error('请恢复原存档插件和存储空间后继续')
    const outcome = await backend.createInherited!({ id: intent.id, source: copySaveRecord(intent.source), target: copySaveRecord(intent.target) })
    if (!this.#sameStorage(backend, intent)) throw new Error('存档空间已切换，恢复记录已保留')
    if (outcome === 'occupied' || outcome === 'source-changed') {
      await store.discard(intent.id)
      return outcome
    }
    if (outcome !== 'created') throw new Error('存档插件未返回明确的创建结果，已保留恢复记录')
    const current = await backend.read(intent.target.slot)
    if (!current || canonicalize(copySaveRecord(current)) !== canonicalize(intent.target)) {
      // 玩家已在插件中另存或删除了新槽，迟到的恢复不得把旧快照推回云端。
      await store.discard(intent.id)
      return 'superseded'
    }
    return await store.finish(intent) ? 'created' : 'finished'
  }

  recoverInheritance(registeredName?: string): Promise<void> {
    return this.#serial(async () => {
      const entry = registeredName ? this.dependencies.registeredBackend?.(registeredName) : this.dependencies.backend()
      if (!entry) return
      const { name, impl } = entry
      const store = this.dependencies.storage.inheritance
      if (!store || !impl.createInherited || !storageIdentity(entry) || name === 'indexeddb') return
      for (const intent of await store.pending(name, storageIdentity(entry)!)) {
        const result = await this.#finishExternal(store, impl, intent)
        if (result === 'created') this.dependencies.emit('save:on-save', this.#summary(intent.target))
      }
    })
  }

  inherit(slot: string, target: string, rule: string, token: string): Promise<SlotSummary> {
    checkSlot(slot)
    checkSlot(target)
    if (isReservedInheritanceTarget(target)) {
      return Promise.reject(new Error('新周目目标槽不能选择自动存档或快速存档槽，请选择手动空槽位'))
    }
    if (target === slot) return Promise.reject(new Error('新周目须选择另一个空槽位'))
    return this.#serial(async () => {
      const deps = this.dependencies
      const store = deps.storage.inheritance
      if (!store) throw new Error('存档服务缺少安全创建新槽的能力')
      const { plans, source, backend, units } = await this.#inheritancePlans(slot, rule)
      const plan = plans[0]
      if (!plan || plan.preview.token !== token) throw new Error('原档或继承规则已变化，请重新预览')
      if (!plan.position || plan.preview.blocked.length) throw new Error(plan.preview.blocked.join('；'))
      if (await backend.impl.read(target) || (await this.#cloudStorage.conflicts()).some(c => c.slot === target)) throw new Error('目标槽已被占用或存在云冲突，请另选空槽')
      const { flags, awakenings, skillUps } = plan.projection
      const record = copySaveRecord({ format: 1, slot: target, savedAt: Date.now(), position: plan.position,
        cycle: plan.preview.cycle, flags, visited: [], rng: crypto.getRandomValues(new Uint32Array(1))[0],
        units: units.map(({ id, version }) => ({ id, version })),
        stage: { bg: null, cast: [], camera: { zoom: 1, x: 0.5, y: 0.5 } },
        ...(awakenings.length || skillUps.length ? { growth: { schema: 2, awakenings, skillUps } } : {}) })
      this.#checkCodec(record)
      const intent: InheritanceIntent = { id: crypto.randomUUID(), source, target: record, backend: backend.name,
        storeId: storageIdentity(backend) ?? '', digest: await computeSaveDigest(record),
        provenance: await this.#provenance(backend.name, record, units) }
      const active = deps.backend()
      if (active.name !== backend.name || active.impl !== backend.impl || (storageIdentity(active) ?? '') !== intent.storeId) throw new Error('存档后端已切换，请重新预览')
      if (backend.name === 'indexeddb') {
        if (!await store.finish(intent)) throw new Error('原档已变化或目标槽已被占用，请重新预览')
      } else {
        await store.begin(intent)
        const result = await this.#finishExternal(store, backend.impl, intent).catch(error => {
          throw new Error(`尚未确认新槽的同步登记。恢复记录已保留，重新装载原插件或执行同步后请查看目标槽。详情：${error instanceof Error ? error.message : String(error)}`, { cause: error })
        })
        if (result === 'superseded') throw new Error('新槽已再次变更，请刷新存档列表')
        if (result === 'occupied' || result === 'source-changed') throw new Error('原档已变化或目标槽已被占用，请重新预览')
      }
      const summary = this.#summary(record)
      deps.emit('save:on-save', structuredClone(summary))
      return summary
    })
  }

  writeBuiltin(slot: string, data: SaveRecord): Promise<void> {
    checkSlot(slot)
    const record = this.#read(slot, data)
    return this.#serial(async () => {
      const metadata = await this.#provenance('indexeddb', record, this.dependencies.units())
      await this.dependencies.storage.commit(record, metadata)
    })
  }

  async #provenance(backend: string, record: SaveRecord, units: SaveUnit[]): Promise<Provenance[]> {
    const previous = await this.dependencies.storage.records()
    const owners = new Map(units.flatMap((unit) => (unit.flagNamespaces ?? []).map((namespace) => [namespace, unit] as const)))
    const groups = new Map<string, Array<[string, FlagValue]>>()
    for (const [name, value] of Object.entries(record.flags)) {
      const namespace = name.slice(0, name.indexOf(':'))
      const entries = groups.get(namespace) ?? []
      entries.push([name, value])
      groups.set(namespace, entries)
    }
    const metadata: Provenance[] = []
    const at = Date.now()
    for (const [namespace, entries] of groups) {
      if (namespace === 'core' || namespace === 'sui') continue
      const id = blockId(backend, record.slot, namespace)
      const owner = owners.get(namespace)
      if (owner) {
        const old = previous.find((entry) => entry.unitId === owner.id && entry.blockId === id)
        if (owner.persistence && owner.persistence !== 'closed') console.warn(`单元 ${owner.id} 的 persistence=${owner.persistence} 与用户进度不符，按 closed 保存`)
        metadata.push({
          schema: 2,
          unitId: owner.id,
          unitName: owner.name?.trim() || owner.id,
          version: owner.version,
          blockId: id,
          summary: defaultProvenanceSummary(id),
          bytes: new TextEncoder().encode(JSON.stringify(Object.fromEntries(entries))).byteLength,
          firstWrittenAt: old?.firstWrittenAt ?? at,
          lastClaimedAt: Math.max(at, old?.lastClaimedAt ?? at),
          cleanable: 'closed',
        })
      } else {
        if (entries.some(([name, value]) => !this.#retained || !Object.hasOwn(this.#retained.flags, name) || this.#retained.flags[name] !== value)) {
          throw new Error(`旗标命名空间没有已装载的所有者：${namespace}`)
        }
        const old = this.#retained?.records.find((entry) => blockLocation(entry.blockId)[2] === namespace)
        if (old) metadata.push({ ...old, schema: 2, unitName: old.unitName || old.unitId, summary: defaultProvenanceSummary(id), blockId: id, cleanable: 'closed' })
      }
    }
    return metadata
  }

  load(slot: string): Promise<LoadResult> {
    checkSlot(slot)
    return this.#serial(() => this.#loadUnserialized(slot))
  }

  async #loadUnserialized(slot: string): Promise<LoadResult> {
    const deps = this.dependencies
    const backend = deps.backend()
    const data = await backend.impl.read(slot)
    if (data === undefined) throw new Error(`存档槽位不存在：${slot}`)
    const record = this.#read(slot, data)
    const growth = this.syncGrowth()
    if (record.growth && !growth) throw new Error('养成依赖服务不可用，不能安全恢复该存档')
    const units = deps.units()
    const loaded = new Map(units.map((unit) => [unit.id, unit]))
    const missingUnits = record.units.filter((unit) => !loaded.has(unit.id)).map((unit) => ({ ...unit }))
    const metadata = (await deps.storage.records()).filter((entry) => {
      const [name, savedSlot] = blockLocation(entry.blockId)
      return name === backend.name && savedSlot === slot
    })
    const at = Date.now()
    const claims = metadata.filter((entry) => loaded.has(entry.unitId)).map((entry) => {
      const unit = loaded.get(entry.unitId)!
      return {
        ...entry,
        schema: 2 as const,
        unitName: unit.name?.trim() || entry.unitName || entry.unitId,
        version: unit.version,
        lastClaimedAt: Math.max(at, entry.lastClaimedAt),
        cleanable: 'closed' as const,
      }
    })
    await deps.storage.record(claims)
    const vm = deps.vm()
    await vm.stop()
    await deps.resetSessions?.()
    const context: GrowthRestore = { growth: record.growth, flags: structuredClone(record.flags), units: structuredClone(record.units) }
    growth?.restore(context)
    vm.restore(copySaveState(record))
    this.#growthContext = structuredClone(context)
    // 依快照还原舞台（Q61：依次调用 stage:bg.set、stage:cast.apply、stage:camera.apply，ms 一律 0）；还原失败不影响读档本身
    const stage = record.stage ? deps.stage?.() : undefined
    if (stage && record.stage) await stage.restore(copyStageSnapshot(record.stage)).catch((error) => console.warn('[save] 舞台还原失败', error))
    this.#retained = { backendName: backend.name, slot, flags: { ...record.flags }, units: record.units, records: metadata }
    this.#purgedFlagsFromRetained = {}
    this.#lastAutoFingerprint = autoSaveFingerprint(record)
    const result = { slot, missingUnits }
    deps.emit('save:on-load', structuredClone(result))
    return result
  }

  remove(slot: string): Promise<void> {
    checkSlot(slot)
    return this.#serial(async () => {
      const deps = this.dependencies
      const backend = deps.backend()
      if (!this.#cloudEnabled() || !isCloudSyncedSlot(slot)) {
        if (backend.name !== 'indexeddb') await backend.impl.remove(slot)
        await deps.storage.remove(slot, backend.name)
        return
      }
      const at = Date.now()
      const [meta, slotStates] = await Promise.all([this.#cloudStorage.meta(), this.#cloudStorage.slotStates()])
      const mut = prepareSlotMutation(meta, slot, slotStates.find((s) => s.slot === slot), undefined, '', at, true)
      if (backend.name !== 'indexeddb') await backend.impl.remove(slot)
      await this.#cloudStorage.applyBatch({
        meta: mut.meta,
        slotStates: [mut.slotState],
        enqueue: [mut.entry],
        slotCommits: [{ slot, backendName: backend.name, removeSlot: true }],
      })
    })
  }

  orphans(): Promise<OrphanRecord[]> {
    return this.#serial(async () => {
      const records = await this.dependencies.storage.records()
      const loaded = new Set(this.dependencies.units().map((unit) => unit.id))
      return records.map((record) => ({ ...record, orphan: !loaded.has(record.unitId) }))
    })
  }

  gcConfig(): Promise<GcConfig> {
    return this.#serial(() => this.dependencies.storage.gcConfig())
  }

  setGcConfig(patch: GcConfigPatch): Promise<GcConfig> {
    return this.#serial(async () => {
      const current = await this.dependencies.storage.gcConfig()
      const next = patchGcConfig(current, patch)
      await this.dependencies.storage.saveGcConfig(next)
      return next
    })
  }

  resetGcConfig(): Promise<GcConfig> {
    return this.#serial(async () => {
      const next = copyGcConfig(DEFAULT_GC_CONFIG)
      await this.dependencies.storage.saveGcConfig(next)
      return next
    })
  }

  scanGc(now = Date.now()): Promise<GcScanResult> {
    return this.#serial(async () => {
      const records = await this.dependencies.storage.records()
      const loaded = new Set(this.dependencies.units().map((unit) => unit.id))
      const withStatus = records.map((record) => ({ ...record, orphan: !loaded.has(record.unitId) }))
      const [config, tombstones] = await Promise.all([this.dependencies.storage.gcConfig(), this.#cloudStorage.tombstones()])
      return scanOrphanCandidates(withStatus, config, now, tombstones.filter((t) => t.status === 'pending-confirm'))
    })
  }

  skipGcBatch(batchDigest: string, now = Date.now()): Promise<GcConfig> {
    return this.#serial(async () => {
      const current = await this.dependencies.storage.gcConfig()
      const next = copyGcConfig({ ...current, lastNotifiedAt: now, skippedBatchDigest: batchDigest })
      await this.dependencies.storage.saveGcConfig(next)
      return next
    })
  }

  writePublicBlock(unitId: string, scope: string, name: string, payload: Uint8Array | string, summary?: string): Promise<Provenance> {
    return this.#serial(async () => {
      const unit = this.dependencies.units().find((u) => u.id === unitId)
      if (!unit) throw new Error(`单元未装载，不能写入可清理块：${unitId}`)
      const id = blockId('public', scope, name)
      const previous = await this.dependencies.storage.records()
      const old = previous.find((entry) => entry.unitId === unit.id && entry.blockId === id)
      const at = Date.now()
      // §20.9 运行期一致性核对：声明不为 public 时告警并按 closed 保存归属
      if (unit.persistence !== 'public') console.warn(`单元 ${unit.id} 的 persistence=${unit.persistence ?? '未声明'} 与可清理位置不符，按 closed 登记`)
      const bytes = payload instanceof Uint8Array ? payload.byteLength : new TextEncoder().encode(payload).byteLength
      const entry: Provenance = {
        schema: 2,
        unitId: unit.id,
        unitName: unit.name?.trim() || unit.id,
        version: unit.version,
        blockId: id,
        summary: summary?.trim() || defaultProvenanceSummary(id),
        bytes,
        firstWrittenAt: old?.firstWrittenAt ?? at,
        lastClaimedAt: Math.max(at, old?.lastClaimedAt ?? at),
        cleanable: unit.persistence === 'public' ? 'public' : 'closed',
      }
      if (entry.cleanable === 'public') await this.dependencies.storage.writePublicBlock(entry, payload)
      else await this.dependencies.storage.writePublicBlock(entry, payload)
      return entry
    })
  }

  readPublicBlock(unitId: string, scope: string, name: string): Promise<Uint8Array | string | undefined> {
    return this.#serial(async () => {
      const unit = this.dependencies.units().find((u) => u.id === unitId)
      const id = blockId('public', scope, name)
      const payload = await this.dependencies.storage.readPublicBlock(unitId, id)
      if (payload === undefined) return undefined
      if (unit) {
        const previous = await this.dependencies.storage.records()
        const old = previous.find((entry) => entry.unitId === unit.id && entry.blockId === id)
        if (old) {
          const at = Date.now()
          await this.dependencies.storage.record([{
            ...old,
            schema: 2,
            unitName: unit.name?.trim() || old.unitName || unit.id,
            version: unit.version,
            lastClaimedAt: Math.max(at, old.lastClaimedAt),
          }])
        }
      }
      return payload
    })
  }

  purgeOrphans(blockIds: readonly string[], confirmation: { confirmed: boolean }, now = Date.now()): Promise<GcPurgeResult> {
    return this.#serial(async () => {
      if (confirmation?.confirmed !== true) throw new Error('孤儿数据清理需要明确二次确认')
      const uniqueIds = [...new Set(blockIds)]
      if (uniqueIds.length === 0) return { purgedBlocks: 0, freedBytes: 0, blockIds: [], cleanedAt: now }
      // GC6：归属登记损坏或不可读时，直接中止，绝不猜测或清理
      const records = await this.dependencies.storage.records()
      const loaded = new Set(this.dependencies.units().map((unit) => unit.id))
      const byBlock = new Map(records.map((record) => [record.blockId, record]))
      const targets: Provenance[] = []
      for (const id of uniqueIds) {
        const found = byBlock.get(id)
        if (!found) throw new Error('不能清理未登记归属的数据块')
        if (loaded.has(found.unitId)) throw new Error(`单元 ${found.unitId} 仍在场或已认领，禁止清理`)
        targets.push(found)
      }

      const publicTargets: Provenance[] = []
      const slotGroups = new Map<string, { backendName: string; slot: string; items: Provenance[] }>()
      for (const target of targets) {
        const [scope, slot] = blockLocation(target.blockId)
        if (scope === 'public') {
          publicTargets.push(target)
        } else {
          const key = `${scope}\0${slot}`
          const group = slotGroups.get(key) ?? { backendName: scope, slot, items: [] }
          group.items.push(target)
          slotGroups.set(key, group)
        }
      }

      const publicBackups = await Promise.all(
        publicTargets.map(async (item) => ({
          item,
          payload: await this.dependencies.storage.readPublicBlock(item.unitId, item.blockId),
        })),
      )

      const purgedSet = new Set(targets.map((item) => item.blockId))
      const purgedClosedTargets: Provenance[] = []
      const updatedSlots: Array<{ slot: string; record: SaveRecord; digest: string }> = []
      interface StagedSlotGroup {
        group: { backendName: string; slot: string; items: Provenance[] }
        slotBackend: SaveBackend
        existingSlot: SaveRecord | undefined
        purgeKeys: Array<{ unitId: string; blockId: string }>
        purgedNamespaces: Set<string>
        fullyRemovedUnits: Set<string>
        updatedSlot: SaveRecord | undefined
      }
      const stagedGroups: StagedSlotGroup[] = []

      for (const group of slotGroups.values()) {
        const activeBackend = this.dependencies.backend()
        const slotBackend = group.backendName === 'indexeddb'
          ? this.dependencies.storage.backend
          : (activeBackend.name === group.backendName ? activeBackend.impl : undefined)
        if (!slotBackend) throw new Error(`未挂接存档后端 ${group.backendName}，不能安全清理其孤儿进度块`)

        const existingSlot = await slotBackend.read(group.slot)
        const purgeKeys = group.items.map((item) => ({ unitId: item.unitId, blockId: item.blockId }))
        purgedClosedTargets.push(...group.items)
        if (!existingSlot) {
          stagedGroups.push({
            group,
            slotBackend,
            existingSlot: undefined,
            purgeKeys,
            purgedNamespaces: new Set(),
            fullyRemovedUnits: new Set(),
            updatedSlot: undefined,
          })
          continue
        }
        const purgedNamespaces = new Set(group.items.map((item) => blockLocation(item.blockId)[2]))
        const survivingUnitsInSlot = new Set(
          records
            .filter((record) => !purgedSet.has(record.blockId))
            .filter((record) => {
              const [scope, savedSlot] = blockLocation(record.blockId)
              return scope === group.backendName && savedSlot === group.slot
            })
            .map((record) => record.unitId),
        )
        const fullyRemovedUnits = new Set(
          group.items
            .map((item) => item.unitId)
            .filter((id) => !survivingUnitsInSlot.has(id)),
        )
        const updatedSlot = stripOrphanFlagsFromSaveRecord(existingSlot, purgedNamespaces, fullyRemovedUnits)
        updatedSlots.push({ slot: group.slot, record: updatedSlot, digest: await computeSaveDigest(updatedSlot) })
        stagedGroups.push({
          group,
          slotBackend,
          existingSlot,
          purgeKeys,
          purgedNamespaces,
          fullyRemovedUnits,
          updatedSlot,
        })
      }

      const cloudUpdatedSlots = updatedSlots.filter((item) => isCloudSyncedSlot(item.slot))
      const cloudPurgedTargets = purgedClosedTargets.filter((item) => isCloudSyncedSlot(blockLocation(item.blockId)[1]))
      let tombBatch: ReturnType<typeof buildPurgeTombstonesAndQueue> | undefined
      const slotCommits: CloudSlotCommit[] = []
      if (purgedClosedTargets.length > 0) {
        if (this.#cloudEnabled() && cloudPurgedTargets.length > 0) {
          const [meta, slotStates, existingTombs] = await Promise.all([
            this.#cloudStorage.meta(),
            this.#cloudStorage.slotStates(),
            this.#cloudStorage.tombstones(),
          ])
          tombBatch = buildPurgeTombstonesAndQueue(meta, slotStates, cloudUpdatedSlots, cloudPurgedTargets, existingTombs, now)
        }
        for (const staged of stagedGroups) {
          slotCommits.push({
            slot: staged.group.slot,
            backendName: staged.group.backendName,
            ...(staged.group.backendName === 'indexeddb' && staged.updatedSlot ? { record: staged.updatedSlot } : {}),
            purgeProvenance: staged.purgeKeys,
          })
        }
      }

      const writtenExternal: Array<{ slotBackend: SaveBackend; slot: string; original: SaveRecord }> = []
      let removedPublic = false
      try {
        for (const staged of stagedGroups) {
          if (staged.group.backendName !== 'indexeddb' && staged.updatedSlot && staged.existingSlot) {
            await staged.slotBackend.write(staged.group.slot, staged.updatedSlot)
            writtenExternal.push({ slotBackend: staged.slotBackend, slot: staged.group.slot, original: staged.existingSlot })
          }
        }
        if (publicTargets.length) {
          await this.dependencies.storage.removePublicBlocks(publicTargets.map((item) => ({ unitId: item.unitId, blockId: item.blockId })))
          removedPublic = true
        }
        // TBD 22／Q123／Q125：public 块仅本端销毁绝不跨端传播；closed 孤儿块仅同步槽（手动与快速）生成云端更新与墓碑，auto-* 仅本机写回
        if (tombBatch || slotCommits.length > 0) {
          await this.#cloudStorage.applyBatch({ ...(tombBatch ?? {}), slotCommits })
        }
      } catch (error) {
        for (let i = writtenExternal.length - 1; i >= 0; i--) {
          const entry = writtenExternal[i]!
          await entry.slotBackend.write(entry.slot, entry.original).catch(() => undefined)
        }
        if (removedPublic) {
          for (const backup of publicBackups) {
            if (backup.payload !== undefined) {
              await this.dependencies.storage.writePublicBlock(backup.item, backup.payload).catch(() => undefined)
            } else {
              await this.dependencies.storage.record([backup.item]).catch(() => undefined)
            }
          }
        }
        throw error
      }

      // 盘面与云端批均落定后，再同步更新当前在途读档保留上下文，避免跨槽误匹配或失败污染
      if (this.#retained) {
        for (const staged of stagedGroups) {
          if (!staged.updatedSlot) continue
          const sameSlot = this.#retained.backendName === staged.group.backendName && this.#retained.slot === staged.group.slot
          if (!sameSlot) continue
          for (const key of Object.keys(this.#retained.flags)) {
            const sep = key.indexOf(':')
            if (staged.purgedNamespaces.has(sep >= 0 ? key.slice(0, sep) : '')) {
              this.#purgedFlagsFromRetained[key] = this.#retained.flags[key]!
              delete this.#retained.flags[key]
            }
          }
          this.#retained.units = this.#retained.units.filter((u) => !staged.fullyRemovedUnits.has(u.id))
          this.#retained.records = this.#retained.records.filter((r) => !purgedSet.has(r.blockId))
          if (this.#growthContext) {
            const liveGrowth = this.syncGrowth()
            const liveFlags = this.dependencies.vm().snapshot()?.flags
            if (liveFlags) {
              const nextFlags: Record<string, FlagValue> = {}
              for (const [key, value] of Object.entries(liveFlags)) {
                const sep = key.indexOf(':')
                const namespace = sep >= 0 ? key.slice(0, sep) : ''
                if (staged.purgedNamespaces.has(namespace)) continue
                if (Object.hasOwn(this.#purgedFlagsFromRetained, key) && this.#purgedFlagsFromRetained[key] === value) continue
                nextFlags[key] = structuredClone(value)
              }
              this.#growthContext.flags = nextFlags
            } else {
              for (const key of Object.keys(this.#growthContext.flags)) {
                const sep = key.indexOf(':')
                if (staged.purgedNamespaces.has(sep >= 0 ? key.slice(0, sep) : '')) {
                  delete this.#growthContext.flags[key]
                }
              }
            }
            this.#growthContext.units = this.#growthContext.units.filter((u) => !staged.fullyRemovedUnits.has(u.id))
            const baseGrowth = this.#growthContext.growth?.schema === 2 && liveGrowth
              ? liveGrowth.snapshot(structuredClone(this.#growthContext.flags))
              : this.#growthContext.growth
            this.#growthContext.growth = stripOrphanGrowthFromSnapshot(baseGrowth, staged.purgedNamespaces, staged.fullyRemovedUnits)
            liveGrowth?.restore(structuredClone(this.#growthContext))
          }
        }
      }

      const remaining = (await this.dependencies.storage.records()).map((record) => ({ ...record, orphan: !loaded.has(record.unitId) }))
      const [currentConfig, pendingTombs] = await Promise.all([this.dependencies.storage.gcConfig(), this.#cloudStorage.tombstones()])
      const postScan = await scanOrphanCandidates(remaining, currentConfig, now, pendingTombs.filter((t) => t.status === 'pending-confirm'))
      await this.dependencies.storage.saveGcConfig(copyGcConfig({
        ...currentConfig,
        lastNotifiedAt: now,
        skippedBatchDigest: postScan.batchDigest,
      }))

      const freedBytes = targets.reduce((sum, item) => sum + item.bytes, 0)
      const result: GcPurgeResult = {
        purgedBlocks: targets.length,
        freedBytes,
        blockIds: targets.map((item) => item.blockId),
        cleanedAt: now,
      }
      this.dependencies.emit('save:on-gc-completed', structuredClone(result))
      return result
    })
  }

  cloudStatus(): Promise<CloudStatusSnapshot> {
    return this.#serial(() => getCloudStatus(this.#syncHostDeps(), this.dependencies.cloud?.()))
  }

  cloudConflicts(): Promise<CloudConflictRecord[]> {
    return this.#serial(() => this.#cloudStorage.conflicts())
  }

  cloudQueue(): Promise<SyncQueueEntry[]> {
    return this.#serial(() => this.#cloudStorage.queue())
  }

  pendingRemoteTombstones(): Promise<OrphanPurgeTombstone[]> {
    return this.#serial(async () => (await this.#cloudStorage.tombstones()).filter((t) => t.status === 'pending-confirm'))
  }

  dismissRemoteTombstone(tombstoneId: string): Promise<void> {
    return this.#serial(async () => {
      const tombs = await this.#cloudStorage.tombstones()
      const found = tombs.find((t) => t.id === tombstoneId)
      if (!found || found.status === 'applied') return
      await this.#cloudStorage.applyBatch({ upsertTombstones: [{ ...found, status: 'ignored' }] })
    })
  }

  syncNow(now = Date.now()): Promise<SyncOutcome> {
    // 各轮同步依次使用游标。只有本地读写占用存档队列，网络请求可以与游玩并行。
    const result = this.#pendingSync.then(() => this.recoverInheritance()).then(() => runCloudSync(
      this.#syncHostDeps(), this.dependencies.cloud?.(), (operation) => this.#serial(operation), now,
    ))
    this.#pendingSync = result.catch(() => undefined)
    return result
  }

  resolveConflict(slot: string, resolution: CloudConflictResolution, now = Date.now()): Promise<ConflictResolveResult> {
    checkSlot(slot)
    return this.#serial(() => runConflictResolution(this.#syncHostDeps(), slot, resolution, now))
  }

  exportBundle(options?: { slots?: readonly string[] }): Promise<{ json: string; bundle: SaveBundle }> {
    return this.#serial(() => runBundleExport(this.#syncHostDeps(), options))
  }

  importBundle(text: string, options?: { onCollision?: 'copy' | 'overwrite' | 'conflict' }, now = Date.now()): Promise<ImportBundleResult> {
    return this.#serial(() => runBundleImport(this.#syncHostDeps(), text, options, now))
  }

  async #readAutoSaveConfig(): Promise<AutoSaveConfig> {
    if (this.dependencies.storage.autoSaveConfig) {
      const cfg = copyAutoSaveConfig(await this.dependencies.storage.autoSaveConfig())
      this.#autoConfig = cfg
      return cfg
    }
    const cfg = copyAutoSaveConfig(this.#autoConfig)
    this.#autoConfig = cfg
    return cfg
  }

  async #writeAutoSaveConfig(next: AutoSaveConfig): Promise<AutoSaveConfig> {
    const validated = copyAutoSaveConfig(next)
    if (this.dependencies.storage.saveAutoSaveConfig) {
      await this.dependencies.storage.saveAutoSaveConfig(validated)
    }
    this.#autoConfig = validated
    return validated
  }

  autoSaveConfig(): Promise<AutoSaveConfig> {
    return this.#serial(() => this.#readAutoSaveConfig())
  }

  setAutoSaveConfig(patch: AutoSaveConfigPatch): Promise<AutoSaveConfig> {
    return this.#serial(async () => {
      const current = await this.#readAutoSaveConfig()
      const next = patchAutoSaveConfig(current, patch)
      return this.#writeAutoSaveConfig(next)
    })
  }

  resetAutoSaveConfig(): Promise<AutoSaveConfig> {
    return this.#serial(() => this.#writeAutoSaveConfig(copyAutoSaveConfig(DEFAULT_AUTO_SAVE_CONFIG)))
  }

  latestQuick(): Promise<SlotSummary | undefined> {
    return this.#serial(async () => pickLatestQuickSlot(await this.#listUnserialized()))
  }

  quickSave(): Promise<SlotSummary> {
    let captured: CapturedSnapshot | undefined
    try {
      captured = this.#captureSnapshotNow()
    } catch (error) {
      return Promise.reject(error)
    }
    if (!captured) return Promise.reject(new Error('尚未开始播放，不能保存进度'))
    return this.#serial(async () => {
      const existingQuick = (await this.#listUnserialized()).filter((item) => isFixedQuickSlot(item.slot))
      const target = pickNextRotatingSlot(QUICK_SLOTS, existingQuick)
      return this.#commitSnapshot(target, captured, { syncToCloud: this.#cloudEnabled() })
    })
  }

  quickLoad(): Promise<LoadResult> {
    return this.#serial(async () => {
      const latest = pickLatestQuickSlot(await this.#listUnserialized())
      if (!latest) throw new Error('尚未创建快速存档')
      return this.#loadUnserialized(latest.slot)
    })
  }

  triggerAutoSave(reason: AutoSaveTrigger): Promise<SlotSummary | undefined> {
    if (this.#autoConfig) {
      if (!this.#autoConfig.enabled) return Promise.resolve(undefined)
      if (reason === 'scene-enter' && !this.#autoConfig.onSceneEnter) return Promise.resolve(undefined)
      if (reason === 'before-choice' && !this.#autoConfig.onBeforeChoice) return Promise.resolve(undefined)
    }
    let captured: CapturedSnapshot | undefined
    try {
      captured = this.#captureSnapshotNow()
    } catch (error) {
      return Promise.reject(error)
    }
    if (!captured) return Promise.resolve(undefined)
    const fp = autoSaveFingerprint(captured.state)
    if (fp === this.#lastAutoFingerprint) return Promise.resolve(undefined)
    this.#lastAutoFingerprint = fp
    return this.#serial(async () => {
      try {
        const cfg = await this.#readAutoSaveConfig()
        const active = cfg.enabled && (reason === 'scene-enter' ? cfg.onSceneEnter : cfg.onBeforeChoice)
        if (!active) {
          if (this.#lastAutoFingerprint === fp) this.#lastAutoFingerprint = undefined
          return undefined
        }
        const existingAuto = (await this.#listUnserialized()).filter((item) => isFixedAutoSlot(item.slot))
        const target = pickNextRotatingSlot(AUTO_SLOTS, existingAuto)
        return await this.#commitSnapshot(target, captured, { syncToCloud: false })
      } catch (error) {
        if (this.#lastAutoFingerprint === fp) this.#lastAutoFingerprint = undefined
        throw error
      }
    })
  }

  #checkCodec(record: SaveRecord): void {
    const codec = this.dependencies.codec()
    const encoded = codec.encode(copySaveRecord(record))
    const roundTrip = copySaveRecord(codec.decode(encoded))
    if (canonicalize(roundTrip) !== canonicalize(record)) throw new Error('存档编解码器未保留完整状态')
  }

  #read(slot: string, data: unknown): SaveRecord {
    const record = copySaveRecord(data)
    if (record.slot !== slot) throw new Error('存档槽位与读取目标不符')
    return record
  }

  #summary(record: SaveRecord): SlotSummary {
    return { ...(record.cycle && { cycle: { ...record.cycle } }), slot: record.slot, savedAt: record.savedAt, position: { ...record.position }, units: record.units.map((unit) => ({ ...unit })) }
  }
}
