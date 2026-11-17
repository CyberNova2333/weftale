import type { ReadMarkStore } from './progress'
import { blockLocation, checkSlot, copyProvenance, copySaveRecord, type Provenance, type SaveBackend, type SaveRecord } from './data'
import { copyGcConfig, type GcConfig } from './gc'

export interface ProvenanceKey {
  unitId: string
  blockId: string
}

export interface SaveStorage {
  backend: SaveBackend
  records(): Promise<Provenance[]>
  record(records: Provenance[]): Promise<void>
  replaceRecords(backend: string, slot: string, records: Provenance[]): Promise<void>
  commit(data: SaveRecord, records: Provenance[]): Promise<void>
  remove(slot: string, backendName?: string): Promise<void>
  gcConfig(): Promise<GcConfig>
  saveGcConfig(config: GcConfig): Promise<void>
  removeProvenance(entries: readonly ProvenanceKey[]): Promise<void>
  commitSlotAndPurgeProvenance(data: SaveRecord, purge: readonly ProvenanceKey[]): Promise<void>
  writePublicBlock(record: Provenance, payload: Uint8Array | string): Promise<void>
  readPublicBlock(unitId: string, blockId: string): Promise<Uint8Array | string | undefined>
  removePublicBlocks(entries: readonly ProvenanceKey[]): Promise<void>
}

/** 库版本 2 增加 progress，版本 3 增加 closed GC 配置与可清理 public 数据块区（Q121）。 */
const DB_VERSION = 3
const PROGRESS = 'progress'
const GC_CONFIG = 'gcConfig'
const PUBLIC_BLOCKS = 'publicBlocks'
const GC_CONFIG_KEY = 'default'

function openDatabase(databaseName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of ['slots', 'provenance', PROGRESS, GC_CONFIG, PUBLIC_BLOCKS]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name)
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

export function indexedDbSaveStorage(databaseName = 'adv-save'): SaveStorage {
  const slots = 'slots'
  const provenance = 'provenance'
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

  const storage: SaveStorage = {
    backend,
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
