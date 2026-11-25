// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 线路与传输适配器本机偏好（非敏感配置；绝不保存任何会话令牌、密码或证件号）。
// 与 host-backend.ts 相同：采用 IndexedDB 严格事务持久化，读不到时安全回落默认离线＋内置传输。

import { isNetTransportName } from '../core/online/transport-slot'

export interface OnlinePreferenceData {
  readonly customBaseUrl?: string
  readonly customLabel?: string
  readonly routeId?: string
  readonly transport?: string
  readonly gachaRng?: string
  readonly paymentProvider?: string
}

export interface OnlinePreferenceStorage {
  read(): Promise<unknown>
  write(data: OnlinePreferenceData): Promise<unknown>
}

export interface OnlinePreference {
  readonly ready: Promise<void>
  current(): OnlinePreferenceData
  save(patch: Partial<OnlinePreferenceData>): Promise<string | undefined>
}

function normalizePref(raw: unknown): OnlinePreferenceData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const obj = raw as Record<string, unknown>
  const out: {
    customBaseUrl?: string
    customLabel?: string
    routeId?: string
    transport?: string
    gachaRng?: string
    paymentProvider?: string
  } = {}
  if (typeof obj.customBaseUrl === 'string' && obj.customBaseUrl.trim()) {
    out.customBaseUrl = obj.customBaseUrl.trim().slice(0, 512)
  }
  if (typeof obj.customLabel === 'string' && obj.customLabel.trim()) {
    out.customLabel = obj.customLabel.trim().slice(0, 128)
  }
  if (typeof obj.routeId === 'string' && obj.routeId.trim()) {
    out.routeId = obj.routeId.trim().slice(0, 64)
  }
  if (isNetTransportName(obj.transport) && obj.transport !== 'builtin') {
    out.transport = obj.transport
  }
  if (isNetTransportName(obj.gachaRng) && obj.gachaRng !== 'builtin') {
    out.gachaRng = obj.gachaRng
  }
  if (isNetTransportName(obj.paymentProvider) && obj.paymentProvider !== 'builtin') {
    out.paymentProvider = obj.paymentProvider
  }
  return Object.freeze(out)
}

export function onlinePreferenceStorage(name = 'adv.shell.online'): OnlinePreferenceStorage {
  const store = 'pref'
  async function access(write: boolean, value?: OnlinePreferenceData): Promise<unknown> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => request.result.createObjectStore(store)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const tx = write ? db.transaction(store, 'readwrite', { durability: 'strict' }) : db.transaction(store)
        const objectStore = tx.objectStore(store)
        const request = write ? objectStore.put(value ?? {}, 'v1') : objectStore.get('v1')
        tx.oncomplete = () => resolve(request.result)
        tx.onabort = () => reject(tx.error ?? new Error('在线线路偏好事务已中止'))
      })
    } finally {
      db.close()
    }
  }
  return {
    read: () => access(false),
    write: (value) => access(true, value),
  }
}

export function createOnlinePreference(storage: OnlinePreferenceStorage = onlinePreferenceStorage()): OnlinePreference {
  let current: OnlinePreferenceData = Object.freeze({})
  const ready = storage.read().then((stored) => {
    current = normalizePref(stored)
  }).catch(() => { /* 本机存储不可读时安全回落离线默认。 */ })
  let queue: Promise<unknown> = ready
  return {
    ready,
    current: () => current,
    save(patch) {
      const task = queue.then(async (): Promise<string | undefined> => {
        const merged = normalizePref({ ...current, ...patch })
        try {
          await storage.write(merged)
        } catch {
          return '保存在线线路偏好失败，请检查本机存储后重试。'
        }
        current = merged
        return undefined
      })
      queue = task.then(() => undefined, () => undefined)
      return task
    },
  }
}
