// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网页端独立信任源 Registry 存储（adv-registry-v1 IndexedDB）：与外壳源及个人 trust-store 物理隔离。

import { canonicalize } from '../../shared/jcs'
import type { RegistryDigest, RegistryTrustState } from '../../shared/registry-types'

const DB = 'adv-registry-v1'
const STATE_STORE = 'state'
const BLOBS_STORE = 'blobs'
const STATE_KEY = 'v1'

export interface TrustRegistryStorage {
  load(): Promise<RegistryTrustState | null>
  compareExchange(expected: RegistryTrustState | null, next: RegistryTrustState): Promise<boolean>
  hasBlob(sha256: RegistryDigest): Promise<boolean>
  putBlob(sha256: RegistryDigest, bytes: Uint8Array): Promise<void>
  readBlob(sha256: RegistryDigest): Promise<Uint8Array | null>
  gcBlobs(keepSha256s: readonly RegistryDigest[]): Promise<{ readonly removed: number; readonly kept: number }>
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STATE_STORE)) db.createObjectStore(STATE_STORE)
      if (!db.objectStoreNames.contains(BLOBS_STORE)) db.createObjectStore(BLOBS_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export function indexedDbRegistryStorage(): TrustRegistryStorage {
  return {
    async load() {
      const db = await openDb()
      try {
        return await new Promise<RegistryTrustState | null>((resolve, reject) => {
          const req = db.transaction(STATE_STORE, 'readonly').objectStore(STATE_STORE).get(STATE_KEY)
          req.onsuccess = () => resolve((req.result as RegistryTrustState | undefined) ?? null)
          req.onerror = () => reject(req.error)
        })
      } finally {
        db.close()
      }
    },

    async compareExchange(expected, next) {
      const db = await openDb()
      try {
        return await new Promise<boolean>((resolve, reject) => {
          const tx = db.transaction(STATE_STORE, 'readwrite')
          const store = tx.objectStore(STATE_STORE)
          const read = store.get(STATE_KEY)
          let saved = false
          read.onsuccess = () => {
            try {
              const current = (read.result as RegistryTrustState | undefined) ?? null
              const same = expected === null ? current === null : (current !== null && canonicalize(current) === canonicalize(expected))
              if (!same) return
              store.put(structuredClone(next), STATE_KEY)
              saved = true
            } catch (error) {
              tx.abort()
              reject(error)
            }
          }
          tx.oncomplete = () => resolve(saved)
          tx.onerror = () => reject(tx.error)
          tx.onabort = () => reject(tx.error ?? new Error('Registry 状态事务已中止'))
        })
      } finally {
        db.close()
      }
    },

    async hasBlob(sha256) {
      const db = await openDb()
      try {
        return await new Promise<boolean>((resolve, reject) => {
          const req = db.transaction(BLOBS_STORE, 'readonly').objectStore(BLOBS_STORE).count(sha256)
          req.onsuccess = () => resolve(req.result > 0)
          req.onerror = () => reject(req.error)
        })
      } finally {
        db.close()
      }
    },

    async putBlob(sha256, bytes) {
      const copy = new Uint8Array(bytes)
      const db = await openDb()
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(BLOBS_STORE, 'readwrite')
          tx.objectStore(BLOBS_STORE).put(copy, sha256)
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error)
          tx.onabort = () => reject(tx.error ?? new Error('Registry 归档写入事务已中止'))
        })
      } finally {
        db.close()
      }
    },

    async readBlob(sha256) {
      const db = await openDb()
      try {
        return await new Promise<Uint8Array | null>((resolve, reject) => {
          const req = db.transaction(BLOBS_STORE, 'readonly').objectStore(BLOBS_STORE).get(sha256)
          req.onsuccess = () => {
            const val = req.result
            resolve(val instanceof Uint8Array ? new Uint8Array(val) : null)
          }
          req.onerror = () => reject(req.error)
        })
      } finally {
        db.close()
      }
    },

    async gcBlobs(keepSha256s) {
      const keep = new Set<string>(keepSha256s)
      const db = await openDb()
      try {
        return await new Promise<{ readonly removed: number; readonly kept: number }>((resolve, reject) => {
          const tx = db.transaction(BLOBS_STORE, 'readwrite')
          const store = tx.objectStore(BLOBS_STORE)
          const keysReq = store.getAllKeys()
          let removed = 0
          let kept = 0
          keysReq.onsuccess = () => {
            for (const key of keysReq.result) {
              const s = String(key)
              if (keep.has(s)) kept++
              else {
                store.delete(key)
                removed++
              }
            }
          }
          tx.oncomplete = () => resolve({ removed, kept })
          tx.onerror = () => reject(tx.error)
          tx.onabort = () => reject(tx.error ?? new Error('Registry 归档清理事务已中止'))
        })
      } finally {
        db.close()
      }
    },
  }
}
