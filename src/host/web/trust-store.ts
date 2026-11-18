// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网页端信任存储：信任页独立源自己的 IndexedDB（设计文稿 §16.10「纯浏览器」行、TBD 16 I1）。
// 只在信任页里使用；外壳与扩展代码在另一个源，读写不到。
import { emptyStore, type TrustStoreData } from '../../trust/logic'
import type { TrustStorage } from '../../shared/trust-types'
import { canonicalize } from '../../shared/jcs'

const DB = 'adv-trust'
const STORE = 'state'
const KEY = 'v1'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export function indexedDbTrustStorage(): TrustStorage {
  return {
    async load() {
      const db = await open()
      try {
        return await new Promise<TrustStoreData>((resolve, reject) => {
          const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY)
          req.onsuccess = () => resolve((req.result as TrustStoreData | undefined) ?? emptyStore())
          req.onerror = () => reject(req.error)
        })
      } finally {
        db.close()
      }
    },
    async save(data, expected) {
      const db = await open()
      try {
        return await new Promise<boolean>((resolve, reject) => {
          const tx = db.transaction(STORE, 'readwrite')
          const state = tx.objectStore(STORE)
          const read = state.get(KEY)
          let saved = false
          read.onsuccess = () => {
            try {
              if (canonicalize(read.result ?? emptyStore()) !== canonicalize(expected)) return
              state.put(data, KEY)
              saved = true
            } catch (error) {
              tx.abort()
              reject(error)
            }
          }
          tx.oncomplete = () => resolve(saved)
          tx.onerror = () => reject(tx.error)
          tx.onabort = () => reject(tx.error ?? new Error('信任存储事务已中止'))
        })
      } finally {
        db.close()
      }
    },
  }
}
