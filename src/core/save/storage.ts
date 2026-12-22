// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { canonicalize } from '../../shared/jcs'
import { prepareSlotMutation } from './cloud-sync'
import type { InheritedWrite } from './data'
import type { ReadMarkStore } from './progress'
import { blockLocation, checkSlot, copyProvenance, copySaveRecord, type Provenance, type SaveBackend, type SaveRecord } from './data'
import { copyGcConfig, type GcConfig } from './gc'
import { copyAutoSaveConfig, type AutoSaveConfig } from './slots'
import {
  copyCloudConflictRecord,
  copyCloudMeta,
  copyOrphanTombstone,
  copySlotSyncState,
  copySyncQueueEntry,
  createDefaultCloudMeta,
  type CloudConflictRecord,
  type CloudDeviceMeta,
  type OrphanPurgeTombstone,
  type SlotSyncState,
  type SyncQueueEntry,
} from './cloud'

export interface ProvenanceKey {
  unitId: string
  blockId: string
}

export interface CloudSlotCommit {
  readonly slot: string
  readonly backendName: string
  readonly record?: SaveRecord
  readonly provenance?: readonly Provenance[]
  readonly removeSlot?: boolean
  readonly purgeProvenance?: readonly ProvenanceKey[]
}

export interface CloudSyncBatch {
  readonly meta?: CloudDeviceMeta
  readonly slotStates?: readonly SlotSyncState[]
  readonly enqueue?: readonly SyncQueueEntry[]
  readonly dequeueSeqs?: readonly number[]
  readonly upsertConflicts?: readonly CloudConflictRecord[]
  readonly removeConflictSlots?: readonly string[]
  readonly upsertTombstones?: readonly OrphanPurgeTombstone[]
  readonly slotCommits?: readonly CloudSlotCommit[]
}

export interface SaveCloudStorage {
  meta(): Promise<CloudDeviceMeta>
  slotStates(): Promise<SlotSyncState[]>
  queue(): Promise<SyncQueueEntry[]>
  conflicts(): Promise<CloudConflictRecord[]>
  tombstones(): Promise<OrphanPurgeTombstone[]>
  applyBatch(batch: CloudSyncBatch): Promise<void>
}

export interface InheritanceIntent extends InheritedWrite {
  backend: string
  storeId: string
  provenance: Provenance[]
  digest: string
}
export interface InheritanceStorage {
  pending(backend: string, storeId: string): Promise<InheritanceIntent[]>
  begin(intent: InheritanceIntent): Promise<void>
  discard(id: string): Promise<void>
  finish(intent: InheritanceIntent): Promise<boolean>
}

export interface SaveStorage {
  inheritance?: InheritanceStorage
  backend: SaveBackend
  records(): Promise<Provenance[]>
  record(records: Provenance[]): Promise<void>
  replaceRecords(backend: string, slot: string, records: Provenance[]): Promise<void>
  commit(data: SaveRecord, records: Provenance[]): Promise<void>
  remove(slot: string, backendName?: string): Promise<void>
  gcConfig(): Promise<GcConfig>
  saveGcConfig(config: GcConfig): Promise<void>
  autoSaveConfig?(): Promise<AutoSaveConfig>
  saveAutoSaveConfig?(config: AutoSaveConfig): Promise<void>
  removeProvenance(entries: readonly ProvenanceKey[]): Promise<void>
  commitSlotAndPurgeProvenance(data: SaveRecord, purge: readonly ProvenanceKey[]): Promise<void>
  writePublicBlock(record: Provenance, payload: Uint8Array | string): Promise<void>
  readPublicBlock(unitId: string, blockId: string): Promise<Uint8Array | string | undefined>
  removePublicBlocks(entries: readonly ProvenanceKey[]): Promise<void>
  readonly cloud?: SaveCloudStorage
}

/** 库版本 2 增加 progress，版本 3 增加 closed GC，版本 4 增加云同步元数据／离线队列／冲突／墓碑存储（Q123），版本 5 增加自动存档配置（Q125）。 */
const DB_VERSION = 5
const PROGRESS = 'progress'
const GC_CONFIG = 'gcConfig'
const AUTO_SAVE_CONFIG = 'autoSaveConfig'
const PUBLIC_BLOCKS = 'publicBlocks'
const SYNC_META = 'syncMeta'
const SYNC_QUEUE = 'syncQueue'
const SYNC_CONFLICTS = 'syncConflicts'
const REMOTE_TOMBSTONES = 'remoteTombstones'
const GC_CONFIG_KEY = 'default'
const AUTO_SAVE_CONFIG_KEY = 'default'
const SYNC_DEVICE_KEY = 'device'
const SYNC_SLOT_PREFIX = 'slot:'

interface ValidatedBatch {
  meta?: CloudDeviceMeta
  slotStates: SlotSyncState[]
  enqueue: SyncQueueEntry[]
  dequeueSeqs: number[]
  upsertConflicts: CloudConflictRecord[]
  removeConflictSlots: string[]
  upsertTombstones: OrphanPurgeTombstone[]
  slotCommits: Array<{
    slot: string
    backendName: string
    record?: SaveRecord
    provenance?: Provenance[]
    removeSlot?: boolean
    purgeProvenance?: readonly ProvenanceKey[]
  }>
}

function validateCloudBatch(batch: CloudSyncBatch): ValidatedBatch {
  const slotCommits = (batch.slotCommits ?? []).map((commit) => {
    checkSlot(commit.slot)
    const record = commit.record !== undefined ? copySaveRecord(commit.record) : undefined
    if (record && record.slot !== commit.slot) throw new Error('云同步原子写回与目标槽位不符')
    const provenance = commit.provenance?.map(copyProvenance)
    if (provenance && record && commit.backendName === 'indexeddb') {
      if (provenance.some((p) => {
        const [b, s] = blockLocation(p.blockId)
        return b !== 'indexeddb' || s !== record.slot
      })) throw new Error('归属登记与写入槽位不符')
    }
    return {
      slot: commit.slot,
      backendName: commit.backendName,
      ...(commit.removeSlot !== undefined ? { removeSlot: commit.removeSlot } : {}),
      ...(commit.purgeProvenance !== undefined ? { purgeProvenance: commit.purgeProvenance } : {}),
      ...(record ? { record } : {}),
      ...(provenance ? { provenance } : {}),
    }
  })
  return {
    ...(batch.meta !== undefined ? { meta: copyCloudMeta(batch.meta) } : {}),
    slotStates: (batch.slotStates ?? []).map(copySlotSyncState),
    enqueue: (batch.enqueue ?? []).map(copySyncQueueEntry),
    dequeueSeqs: [...(batch.dequeueSeqs ?? [])],
    upsertConflicts: (batch.upsertConflicts ?? []).map(copyCloudConflictRecord),
    removeConflictSlots: (batch.removeConflictSlots ?? []).map((slot) => { checkSlot(slot); return slot }),
    upsertTombstones: (batch.upsertTombstones ?? []).map(copyOrphanTombstone),
    slotCommits,
  }
}

export function createMemoryCloudStorage(baseStorage?: SaveStorage): SaveCloudStorage {
  let currentMeta = createDefaultCloudMeta()
  const states = new Map<string, SlotSyncState>()
  const entries = new Map<number, SyncQueueEntry>()
  const conflictMap = new Map<string, CloudConflictRecord>()
  const tombstoneMap = new Map<string, OrphanPurgeTombstone>()
  return {
    async meta() { return structuredClone(currentMeta) },
    async slotStates() { return [...states.values()].map(copySlotSyncState) },
    async queue() { return [...entries.values()].sort((a, b) => a.seq - b.seq).map(copySyncQueueEntry) },
    async conflicts() { return [...conflictMap.values()].map(copyCloudConflictRecord) },
    async tombstones() { return [...tombstoneMap.values()].map(copyOrphanTombstone) },
    async applyBatch(batch) {
      const clean = validateCloudBatch(batch)
      for (const commit of clean.slotCommits) {
        if (commit.removeSlot) await baseStorage?.remove(commit.slot, commit.backendName)
        else if (commit.record && commit.backendName === 'indexeddb') {
          if (commit.purgeProvenance?.length) {
            await baseStorage?.commitSlotAndPurgeProvenance(commit.record, commit.purgeProvenance)
          } else if (commit.provenance) {
            await baseStorage?.commit(commit.record, commit.provenance)
          } else {
            await baseStorage?.backend.write(commit.slot, commit.record)
          }
        } else {
          if (commit.provenance) await baseStorage?.replaceRecords(commit.backendName, commit.slot, commit.provenance)
          if (commit.purgeProvenance?.length) await baseStorage?.removeProvenance(commit.purgeProvenance)
        }
      }
      if (clean.meta) currentMeta = clean.meta
      for (const state of clean.slotStates) states.set(state.slot, state)
      for (const seq of clean.dequeueSeqs) entries.delete(seq)
      for (const entry of clean.enqueue) entries.set(entry.seq, entry)
      for (const slot of clean.removeConflictSlots) conflictMap.delete(slot)
      for (const conflict of clean.upsertConflicts) conflictMap.set(conflict.slot, conflict)
      for (const tomb of clean.upsertTombstones) tombstoneMap.set(tomb.id, tomb)
    },
  }
}

function openDatabase(databaseName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of [
        'slots',
        'provenance',
        PROGRESS,
        GC_CONFIG,
        AUTO_SAVE_CONFIG,
        PUBLIC_BLOCKS,
        SYNC_META,
        SYNC_QUEUE,
        SYNC_CONFLICTS,
        REMOTE_TOMBSTONES,
      ]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name)
      }
    }
    let blocked = false
    request.onblocked = () => { blocked = true; reject(new Error('存档数据库升级被其他窗口占用')) }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })
}


export function indexedDbReadMarks(databaseName = 'adv-save'): ReadMarkStore {
  // 没有 IndexedDB 的环境（如 Node 单元测试）只记在内存里
  if (typeof indexedDB === 'undefined') return { load: async () => [], add: async () => {} }
  const run = async <T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> => {
    const db = await openDatabase(databaseName)
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction([PROGRESS], mode)
        let result: T
        tx.oncomplete = () => resolve(result)
        tx.onabort = () => reject(tx.error ?? new Error('已读记录事务已中止'))
        tx.onerror = () => reject(tx.error ?? new Error('已读记录事务失败'))
        operation(tx.objectStore(PROGRESS), (value) => { result = value })
      })
    } finally {
      db.close()
    }
  }
  return {
    load: () => run<string[]>('readonly', (store, done) => {
      const request = store.getAllKeys()
      request.onsuccess = () => done(request.result.filter((k): k is string => typeof k === 'string'))
    }),
    add: (keys) => run<void>('readwrite', (store) => { for (const key of keys) store.put(1, key) }),
  }
}

export function indexedDbSaveStorage(
  databaseName = 'adv-save',
  options?: { cloudSaveEnabled?: boolean },
): SaveStorage {
  const slots = 'slots'
  const provenance = 'provenance'
  const cloudSaveEnabled = options?.cloudSaveEnabled !== false
  let memoryAutoSaveConfig = copyAutoSaveConfig(undefined)
  const open = () => openDatabase(databaseName)

  async function transaction<Result>(stores: string[], mode: IDBTransactionMode, operation: (tx: IDBTransaction, setResult: (value: Result) => void) => void): Promise<Result> {
    const database = await open()
    try {
      return await new Promise<Result>((resolve, reject) => {
        const tx = database.transaction(stores, mode)
        let result: Result
        tx.oncomplete = () => resolve(result)
        tx.onabort = () => reject(tx.error ?? new Error('存档事务已中止'))
        tx.onerror = () => reject(tx.error ?? new Error('存档事务失败'))
        try {
          operation(tx, (value) => { result = value })
        } catch (error) {
          tx.abort()
          reject(error)
        }
      })
    } finally {
      database.close()
    }
  }

  const removeRecords = (tx: IDBTransaction, slot: string, replacement: Provenance[] = [], backendName = 'indexeddb') => {
    const store = tx.objectStore(provenance)
    const request = store.openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        for (const record of replacement) store.put(record, [record.unitId, record.blockId])
        return
      }
      try {
        const record = copyProvenance(cursor.value)
        const [backend, savedSlot] = blockLocation(record.blockId)
        if (backend === backendName && savedSlot === slot) cursor.delete()
        cursor.continue()
      } catch {
        tx.abort()
      }
    }
  }

  const backend: SaveBackend = {
    async list() {
      const keys = await transaction<IDBValidKey[]>([slots], 'readonly', (tx, done) => {
        const request = tx.objectStore(slots).getAllKeys()
        request.onsuccess = () => done(request.result)
      })
      for (const key of keys) checkSlot(key as string)
      return keys as string[]
    },
    async read(slot) {
      checkSlot(slot)
      const data = await transaction<unknown>([slots], 'readonly', (tx, done) => {
        const request = tx.objectStore(slots).get(slot)
        request.onsuccess = () => done(request.result)
      })
      if (data === undefined) return undefined
      const record = copySaveRecord(data)
      if (record.slot !== slot) throw new Error('存档槽位与读取目标不符')
      return record
    },
    async write(slot, data) {
      checkSlot(slot)
      const record = copySaveRecord(data)
      if (record.slot !== slot) throw new Error('存档槽位与写入目标不符')
      await transaction<void>([slots], 'readwrite', (tx) => { tx.objectStore(slots).put(record, slot) })
    },
    async remove(slot) { await storage.remove(slot) },
  }

  const cloud: SaveCloudStorage = {
    async meta() {
      return transaction<CloudDeviceMeta>([SYNC_META], 'readwrite', (tx, done) => {
        const store = tx.objectStore(SYNC_META)
        const request = store.get(SYNC_DEVICE_KEY)
        request.onsuccess = () => {
          if (request.result === undefined) {
            const fresh = createDefaultCloudMeta()
            store.put(fresh, SYNC_DEVICE_KEY)
            done(fresh)
          } else {
            done(copyCloudMeta(request.result))
          }
        }
      })
    },
    async slotStates() {
      const list = await transaction<SlotSyncState[]>([SYNC_META], 'readonly', (tx, done) => {
        const found: SlotSyncState[] = []
        const request = tx.objectStore(SYNC_META).openCursor()
        request.onsuccess = () => {
          const cursor = request.result
          if (!cursor) { done(found); return }
          if (typeof cursor.key === 'string' && cursor.key.startsWith(SYNC_SLOT_PREFIX)) {
            found.push(copySlotSyncState(cursor.value))
          }
          cursor.continue()
        }
      })
      return list
    },
    async queue() {
      const rows = await transaction<unknown[]>([SYNC_QUEUE], 'readonly', (tx, done) => {
        const request = tx.objectStore(SYNC_QUEUE).getAll()
        request.onsuccess = () => done(request.result)
      })
      return rows.map(copySyncQueueEntry).sort((a, b) => a.seq - b.seq)
    },
    async conflicts() {
      const rows = await transaction<unknown[]>([SYNC_CONFLICTS], 'readonly', (tx, done) => {
        const request = tx.objectStore(SYNC_CONFLICTS).getAll()
        request.onsuccess = () => done(request.result)
      })
      return rows.map(copyCloudConflictRecord)
    },
    async tombstones() {
      const rows = await transaction<unknown[]>([REMOTE_TOMBSTONES], 'readonly', (tx, done) => {
        const request = tx.objectStore(REMOTE_TOMBSTONES).getAll()
        request.onsuccess = () => done(request.result)
      })
      return rows.map(copyOrphanTombstone)
    },
    async applyBatch(batch) {
      const clean = validateCloudBatch(batch)
      const stores = [slots, provenance, SYNC_META, SYNC_QUEUE, SYNC_CONFLICTS, REMOTE_TOMBSTONES]
      await transaction<void>(stores, 'readwrite', (tx) => {
        const syncMetaStore = tx.objectStore(SYNC_META)
        if (clean.meta) {
          const next = clean.meta
          const request = syncMetaStore.get(SYNC_DEVICE_KEY)
          request.onsuccess = () => {
            try {
              const previous = request.result && copyCloudMeta(request.result)
              // 另一窗口已分配的序号即使已获回执也不能再次使用。
              if (previous && clean.enqueue.some(entry => entry.seq < previous.nextSeq)) { tx.abort(); return }
              syncMetaStore.put({ ...next, nextSeq: Math.max(previous?.nextSeq ?? 1, next.nextSeq) }, SYNC_DEVICE_KEY)
            } catch { tx.abort() }
          }
        }
        for (const state of clean.slotStates) syncMetaStore.put(state, `${SYNC_SLOT_PREFIX}${state.slot}`)

        const queueStore = tx.objectStore(SYNC_QUEUE)
        for (const seq of clean.dequeueSeqs) queueStore.delete(seq)
        for (const entry of clean.enqueue) queueStore.add(entry, entry.seq)

        const conflictStore = tx.objectStore(SYNC_CONFLICTS)
        for (const slot of clean.removeConflictSlots) conflictStore.delete(slot)
        for (const conflict of clean.upsertConflicts) conflictStore.put(conflict, conflict.slot)

        const tombStore = tx.objectStore(REMOTE_TOMBSTONES)
        for (const tomb of clean.upsertTombstones) tombStore.put(tomb, tomb.id)

        if (clean.slotCommits.length > 0) {
          const provStore = tx.objectStore(provenance)
          const allReq = provStore.getAll()
          allReq.onsuccess = () => {
            try {
              const allProv = (allReq.result as unknown[]).map(copyProvenance)
              for (const commit of clean.slotCommits) {
                if (commit.removeSlot && commit.backendName === 'indexeddb') tx.objectStore(slots).delete(commit.slot)
                if (commit.record && commit.backendName === 'indexeddb') tx.objectStore(slots).put(commit.record, commit.slot)
                if (commit.provenance !== undefined || commit.removeSlot) {
                  for (const existing of allProv) {
                    const [b, s] = blockLocation(existing.blockId)
                    if (b === commit.backendName && s === commit.slot) provStore.delete([existing.unitId, existing.blockId])
                  }
                  for (const next of commit.provenance ?? []) provStore.put(next, [next.unitId, next.blockId])
                }
                for (const entry of commit.purgeProvenance ?? []) provStore.delete([entry.unitId, entry.blockId])
              }
            } catch {
              tx.abort()
            }
          }
        }
      })
    },
  }

  const storage: SaveStorage = {
    backend,
    inheritance: {
      async pending(backend, storeId) {
        const rows = await transaction<InheritanceIntent[]>([SYNC_META], 'readonly', (tx, done) => {
          const req = tx.objectStore(SYNC_META).getAll(IDBKeyRange.bound('inherit:', 'inherit:~'))
          req.onsuccess = () => done(req.result)
        })
        return rows.filter(row => row.backend === backend && row.storeId === storeId)
      },
      async begin(intent) {
        await transaction<void>([SYNC_META], 'readwrite', tx => { tx.objectStore(SYNC_META).add(intent, `inherit:${intent.id}`) })
      },
      async discard(id) {
        await transaction<void>([SYNC_META], 'readwrite', tx => { tx.objectStore(SYNC_META).delete(`inherit:${id}`) })
      },
      async finish(intent) {
        const { target, source, digest } = intent
        const builtin = intent.backend === 'indexeddb'
        const stores = [slots, provenance, SYNC_META, SYNC_QUEUE, SYNC_CONFLICTS]
        return transaction<boolean>(stores, 'readwrite', (tx, done) => {
          const metadata = tx.objectStore(SYNC_META)
          const slotStore = tx.objectStore(slots)
          const meta = metadata.get(SYNC_DEVICE_KEY)
          const state = metadata.get(`${SYNC_SLOT_PREFIX}${target.slot}`)
          const journalKey = `inherit:${intent.id}`
          const journal = builtin ? undefined : metadata.get(journalKey)
          const original = builtin ? slotStore.get(source.slot) : undefined
          const occupied = builtin ? slotStore.getKey(target.slot) : undefined
          // 同一事务里按请求顺序读取；最后一个请求完成时，上述读数均已就绪。
          const conflict = tx.objectStore(SYNC_CONFLICTS).getKey(target.slot)
          conflict.onsuccess = () => {
            try {
              if (journal && !journal.result) { done(false); return }
              if (builtin && (occupied?.result !== undefined || !original?.result ||
                canonicalize(copySaveRecord(original.result)) !== canonicalize(source))) { done(false); return }
              if (builtin && conflict.result !== undefined) { done(false); return }
              const current = meta.result ? copyCloudMeta(meta.result) : createDefaultCloudMeta()
              const prior = state.result && copySlotSyncState(state.result)
              if (journal && prior && !prior.deleted && prior.digest === digest) {
                removeRecords(tx, target.slot, intent.provenance, intent.backend)
                metadata.delete(journalKey)
                done(false)
                return
              }
              if (builtin) slotStore.add(target, target.slot)
              removeRecords(tx, target.slot, intent.provenance, intent.backend)
              if (cloudSaveEnabled) {
                const mutation = prepareSlotMutation(current, target.slot, prior, target, digest, target.savedAt, false)
                metadata.put(mutation.meta, SYNC_DEVICE_KEY)
                metadata.put(mutation.slotState, `${SYNC_SLOT_PREFIX}${target.slot}`)
                tx.objectStore(SYNC_QUEUE).add(mutation.entry, mutation.entry.seq)
              }
              if (journal) metadata.delete(journalKey)
              done(true)
            } catch { tx.abort() }
          }
        })
      },
    },
    cloud,
    async records() {
      const records = await transaction<unknown[]>([provenance], 'readonly', (tx, done) => {
        const request = tx.objectStore(provenance).getAll()
        request.onsuccess = () => done(request.result)
      })
      return records.map(copyProvenance)
    },
    async record(records) {
      const copied = records.map(copyProvenance)
      await transaction<void>([provenance], 'readwrite', (tx) => {
        const store = tx.objectStore(provenance)
        for (const record of copied) store.put(record, [record.unitId, record.blockId])
      })
    },
    async replaceRecords(backend, slot, records) {
      const copied = records.map(copyProvenance)
      await transaction<void>([provenance], 'readwrite', (tx) => removeRecords(tx, slot, copied, backend))
    },
    async commit(data, records) {
      const copied = copySaveRecord(data)
      const metadata = records.map(copyProvenance)
      if (metadata.some((record) => {
        const [backend, slot] = blockLocation(record.blockId)
        return backend !== 'indexeddb' || slot !== copied.slot
      })) throw new Error('归属登记与写入槽位不符')
      await transaction<void>([slots, provenance], 'readwrite', (tx) => {
        tx.objectStore(slots).put(copied, copied.slot)
        removeRecords(tx, copied.slot, metadata)
      })
    },
    async remove(slot, backendName = 'indexeddb') {
      checkSlot(slot)
      await transaction<void>([slots, provenance], 'readwrite', (tx) => {
        if (backendName === 'indexeddb') tx.objectStore(slots).delete(slot)
        removeRecords(tx, slot, [], backendName)
      })
    },
    async gcConfig() {
      const raw = await transaction<unknown>([GC_CONFIG], 'readonly', (tx, done) => {
        const request = tx.objectStore(GC_CONFIG).get(GC_CONFIG_KEY)
        request.onsuccess = () => done(request.result)
      })
      return copyGcConfig(raw)
    },
    async saveGcConfig(config) {
      const validated = copyGcConfig(config)
      await transaction<void>([GC_CONFIG], 'readwrite', (tx) => {
        tx.objectStore(GC_CONFIG).put(validated, GC_CONFIG_KEY)
      })
    },
    async autoSaveConfig() {
      if (typeof indexedDB === 'undefined') return copyAutoSaveConfig(memoryAutoSaveConfig)
      const raw = await transaction<unknown>([AUTO_SAVE_CONFIG], 'readonly', (tx, done) => {
        const request = tx.objectStore(AUTO_SAVE_CONFIG).get(AUTO_SAVE_CONFIG_KEY)
        request.onsuccess = () => done(request.result)
      })
      return copyAutoSaveConfig(raw)
    },
    async saveAutoSaveConfig(config) {
      const validated = copyAutoSaveConfig(config)
      if (typeof indexedDB === 'undefined') {
        memoryAutoSaveConfig = validated
        return
      }
      await transaction<void>([AUTO_SAVE_CONFIG], 'readwrite', (tx) => {
        tx.objectStore(AUTO_SAVE_CONFIG).put(validated, AUTO_SAVE_CONFIG_KEY)
      })
    },
    async removeProvenance(entries) {
      if (!entries.length) return
      await transaction<void>([provenance], 'readwrite', (tx) => {
        const store = tx.objectStore(provenance)
        for (const entry of entries) store.delete([entry.unitId, entry.blockId])
      })
    },
    async commitSlotAndPurgeProvenance(data, purge) {
      const copied = copySaveRecord(data)
      await transaction<void>([slots, provenance], 'readwrite', (tx) => {
        tx.objectStore(slots).put(copied, copied.slot)
        const prov = tx.objectStore(provenance)
        for (const entry of purge) prov.delete([entry.unitId, entry.blockId])
      })
    },
    async writePublicBlock(record, payload) {
      const copied = copyProvenance(record)
      await transaction<void>([provenance, PUBLIC_BLOCKS], 'readwrite', (tx) => {
        tx.objectStore(provenance).put(copied, [copied.unitId, copied.blockId])
        tx.objectStore(PUBLIC_BLOCKS).put(payload instanceof Uint8Array ? payload.slice() : payload, [copied.unitId, copied.blockId])
      })
    },
    async readPublicBlock(unitId, blockId) {
      return transaction<Uint8Array | string | undefined>([PUBLIC_BLOCKS], 'readonly', (tx, done) => {
        const request = tx.objectStore(PUBLIC_BLOCKS).get([unitId, blockId])
        request.onsuccess = () => done(request.result as Uint8Array | string | undefined)
      })
    },
    async removePublicBlocks(entries) {
      if (!entries.length) return
      await transaction<void>([provenance, PUBLIC_BLOCKS], 'readwrite', (tx) => {
        const prov = tx.objectStore(provenance)
        const blocks = tx.objectStore(PUBLIC_BLOCKS)
        for (const entry of entries) {
          prov.delete([entry.unitId, entry.blockId])
          blocks.delete([entry.unitId, entry.blockId])
        }
      })
    },
  }
  return storage
}
