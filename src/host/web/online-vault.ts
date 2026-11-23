// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网页端独立源凭据保险库存储：只在信任页独立源的 IndexedDB 中读写，主壳源与扩展代码不可访问。

import type { OnlineVaultStore, VaultStoredSession } from '../../trust/online-vault'

const DB = 'adv-online-vault'
const STORE = 'session'
const KEY = 'v1'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export function indexedDbOnlineVaultStore(): OnlineVaultStore {
  return {
    async load() {
      const db = await openDb()
      try {
        return await new Promise<VaultStoredSession | undefined>((resolve, reject) => {
          const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY)
          req.onsuccess = () => resolve(req.result as VaultStoredSession | undefined)
          req.onerror = () => reject(req.error)
        })
      } finally {
        db.close()
      }
    },
    async save(record) {
      const db = await openDb()
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE, 'readwrite')
          tx.objectStore(STORE).put(record, KEY)
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error)
          tx.onabort = () => reject(tx.error ?? new Error('在线保险库写入事务已中止'))
        })
      } finally {
        db.close()
      }
    },
    async clear() {
      const db = await openDb()
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE, 'readwrite')
          tx.objectStore(STORE).delete(KEY)
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error)
          tx.onabort = () => reject(tx.error ?? new Error('在线保险库清理事务已中止'))
        })
      } finally {
        db.close()
      }
    },
  }
}
