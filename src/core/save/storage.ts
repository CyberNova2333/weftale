import { blockLocation, checkSlot, copyProvenance, copySaveRecord, type Provenance, type SaveBackend, type SaveRecord } from './data'

export interface SaveStorage {
  backend: SaveBackend
  records(): Promise<Provenance[]>
  record(records: Provenance[]): Promise<void>
  replaceRecords(backend: string, slot: string, records: Provenance[]): Promise<void>
  commit(data: SaveRecord, records: Provenance[]): Promise<void>
  remove(slot: string, backendName?: string): Promise<void>
}

export function indexedDbSaveStorage(databaseName = 'mr-save'): SaveStorage {
  const slots = 'slots'
  const provenance = 'provenance'
  const open = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(slots)
      request.result.createObjectStore(provenance)
    }
    let blocked = false
    request.onblocked = () => { blocked = true; reject(new Error('存档数据库升级被其他窗口占用')) }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })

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
  }
  return storage
}
