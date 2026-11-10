import type { FlagValue } from '../../shared/ir'
import { canonicalize } from '../../shared/jcs'
import { copySaveState, type SaveState } from '../../shared/save-state'
import { blockId, blockLocation, checkSlot, copySaveRecord, copyStageSnapshot, type Provenance, type SaveBackend, type SaveCodec, type SaveRecord, type StageSnapshotData } from './data'
import type { SaveStorage } from './storage'
import type { GrowthRestore, GrowthSaveService } from '../../shared/growth-save'

export interface SaveUnit {
  id: string
  version: string
  flagNamespaces?: readonly string[]
  persistence?: 'none' | 'closed' | 'public'
}

export interface SlotSummary {
  slot: string
  savedAt: number
  position: SaveState['position']
  units: SaveRecord['units']
}

export interface OrphanRecord extends Provenance { orphan: boolean }
export interface LoadResult { slot: string; missingUnits: SaveRecord['units'] }

export interface SaveDependencies {
  storage: SaveStorage
  backend(): { name: string; impl: SaveBackend }
  codec(): SaveCodec
  units(): SaveUnit[]
  vm(): { snapshot(): SaveState | undefined; restore(snapshot: SaveState): void; stop(): Promise<void> }
  /** 舞台（Q56／Q61）：Stage 未装载时为 undefined，存档不带 stage 字段、读档不还原舞台。 */
  stage?(): { snapshot(): unknown; restore(snapshot: StageSnapshotData): Promise<void> } | undefined
  growth?(): GrowthSaveService | undefined
  resolveField(input: { name: string; value: FlagValue }): FlagValue
  emit(event: 'save:on-save' | 'save:on-load', payload: SlotSummary | LoadResult): void
}

export class SaveManager {
  #pending: Promise<unknown> = Promise.resolve()
  #retained: { flags: Record<string, FlagValue>; units: SaveRecord['units']; records: Provenance[] } | undefined
  #growthContext: GrowthRestore | undefined
  #growthService: GrowthSaveService | undefined

  constructor(private readonly dependencies: SaveDependencies) {}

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
    return this.#serial(async () => {
      const { impl } = this.dependencies.backend()
      const summaries: SlotSummary[] = []
      for (const slot of await impl.list()) {
        const data = await impl.read(slot)
        if (data !== undefined) summaries.push(this.#summary(this.#read(slot, data)))
      }
      return summaries.sort((left, right) => right.savedAt - left.savedAt || (left.slot < right.slot ? -1 : left.slot > right.slot ? 1 : 0))
    })
  }

  save(slot: string): Promise<SlotSummary> {
    checkSlot(slot)
    return this.#serial(async () => {
      const deps = this.dependencies
      const backend = deps.backend()
      const snapshot = deps.vm().snapshot()
      if (!snapshot) throw new Error('尚未开始播放，不能保存进度')
      const state = copySaveState(snapshot)
      const units = deps.units()
      const currentOwners = new Map(units.flatMap((unit) => (unit.flagNamespaces ?? []).map((namespace) => [namespace, unit] as const)))
      const at = Date.now()
      const keepUnits = new Map(units.map((unit) => [unit.id, { id: unit.id, version: unit.version }]))
      for (const [name, original] of Object.entries(state.flags)) {
        const namespace = name.slice(0, name.indexOf(':'))
        const owner = currentOwners.get(namespace)
        if (namespace !== 'core' && namespace !== 'sui' && !owner) {
          if (!this.#retained || !Object.hasOwn(this.#retained.flags, name) || this.#retained.flags[name] !== original) {
            throw new Error(`旗标命名空间没有已装载的所有者：${namespace}`)
          }
          for (const unit of this.#retained.units) if (!keepUnits.has(unit.id)) keepUnits.set(unit.id, { ...unit })
        } else {
          state.flags[name] = deps.resolveField({ name, value: original })
        }
      }
      const stage = deps.stage?.()
      const growth = this.syncGrowth()
      if (!growth && this.#growthContext?.growth) throw new Error('养成依赖服务不可用，不能丢弃保护记录后保存')
      const record = copySaveRecord({ format: 1, slot, savedAt: at, ...state, units: [...keepUnits.values()],
        ...(growth ? { growth: growth.snapshot(structuredClone(state.flags)) } : {}), ...(stage ? { stage: copyStageSnapshot(stage.snapshot()) } : {}) })
      const codec = deps.codec()
      const encoded = codec.encode(copySaveRecord(record))
      const roundTrip = copySaveRecord(codec.decode(encoded))
      if (canonicalize(roundTrip) !== canonicalize(record)) throw new Error('存档编解码器未保留完整状态')
      const metadata = await this.#provenance(backend.name, record, units)
      if (backend.name === 'indexeddb') await deps.storage.commit(record, metadata)
      else {
        await deps.storage.record(metadata)
        await backend.impl.write(slot, copySaveRecord(record))
        await deps.storage.replaceRecords(backend.name, slot, metadata)
      }
      this.#growthContext = { growth: record.growth, flags: structuredClone(record.flags), units: structuredClone(record.units) }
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
        metadata.push({ schema: 1, unitId: owner.id, version: owner.version, blockId: id,
          bytes: new TextEncoder().encode(JSON.stringify(Object.fromEntries(entries))).byteLength,
          firstWrittenAt: old?.firstWrittenAt ?? at, lastClaimedAt: Math.max(at, old?.lastClaimedAt ?? at), cleanable: 'closed' })
      } else {
        if (entries.some(([name, value]) => !this.#retained || !Object.hasOwn(this.#retained.flags, name) || this.#retained.flags[name] !== value)) {
          throw new Error(`旗标命名空间没有已装载的所有者：${namespace}`)
        }
        const old = this.#retained?.records.find((entry) => blockLocation(entry.blockId)[2] === namespace)
        if (old) metadata.push({ ...old, blockId: id, cleanable: 'closed' })
      }
    }
    return metadata
  }

  load(slot: string): Promise<LoadResult> {
    checkSlot(slot)
    return this.#serial(async () => {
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
      const claims = metadata.filter((entry) => loaded.has(entry.unitId)).map((entry) => ({
        ...entry, version: loaded.get(entry.unitId)!.version, lastClaimedAt: Math.max(at, entry.lastClaimedAt), cleanable: 'closed' as const,
      }))
      await deps.storage.record(claims)
      const vm = deps.vm()
      await vm.stop()
      const context: GrowthRestore = { growth: record.growth, flags: structuredClone(record.flags), units: structuredClone(record.units) }
      growth?.restore(context)
      vm.restore(copySaveState(record))
      this.#growthContext = structuredClone(context)
      // 依快照还原舞台（Q61：依次调用 stage:bg.set、stage:cast.apply、stage:camera.apply，ms 一律 0）；还原失败不影响读档本身
      const stage = record.stage ? deps.stage?.() : undefined
      if (stage && record.stage) await stage.restore(copyStageSnapshot(record.stage)).catch((error) => console.warn('[save] 舞台还原失败', error))
      this.#retained = { flags: { ...record.flags }, units: record.units, records: metadata }
      const result = { slot, missingUnits }
      deps.emit('save:on-load', structuredClone(result))
      return result
    })
  }

  remove(slot: string): Promise<void> {
    checkSlot(slot)
    return this.#serial(async () => {
      const deps = this.dependencies
      const backend = deps.backend()
      if (backend.name !== 'indexeddb') await backend.impl.remove(slot)
      await deps.storage.remove(slot, backend.name)
    })
  }

  orphans(): Promise<OrphanRecord[]> {
    return this.#serial(async () => {
      const records = await this.dependencies.storage.records()
      const loaded = new Set(this.dependencies.units().map((unit) => unit.id))
      return records.map((record) => ({ ...record, orphan: !loaded.has(record.unitId) }))
    })
  }

  #read(slot: string, data: unknown): SaveRecord {
    const record = copySaveRecord(data)
    if (record.slot !== slot) throw new Error('存档槽位与读取目标不符')
    return record
  }

  #summary(record: SaveRecord): SlotSummary {
    return { slot: record.slot, savedAt: record.savedAt, position: { ...record.position }, units: record.units.map((unit) => ({ ...unit })) }
  }
}
