// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

// 宿主后端选择是本机偏好，不写入剧本存档。只在 IndexedDB 严格事务完成后确认保存，避免移动端进程结束时丢写。
// undefined 表示跟随自动（能力档位匹配 ＞ 内置），'builtin' 表示显式锁定内置宿主，其余合法实现名表示显式指定第三方宿主后端。
import { isHostBackendName } from '../shared/host-types'

export interface HostBackendStorage {
  read(): Promise<unknown>
  write(name: string | undefined): Promise<unknown>
}

export interface HostBackendPreference {
  readonly ready: Promise<void>
  current(): string | undefined
  save(name: string | undefined): Promise<string | undefined>
}

export function hostBackendStorage(name = 'adv.shell.hostBackend'): HostBackendStorage {
  const store = 'backend'
  async function access(write: boolean, value?: string): Promise<unknown> {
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
        const request = write
          ? (value === undefined ? objectStore.delete('selected') : objectStore.put(value, 'selected'))
          : objectStore.get('selected')
        tx.oncomplete = () => resolve(request.result)
        tx.onabort = () => reject(tx.error ?? new Error('宿主后端偏好事务已中止'))
      })
    } finally {
      db.close()
    }
  }
  return {
    read: () => access(false),
    write: (value: string | undefined) => access(true, value),
  }
}

export function createHostBackendPreference(storage: HostBackendStorage = hostBackendStorage()): HostBackendPreference {
  let current: string | undefined
  const ready = storage.read().then((stored) => {
    if (isHostBackendName(stored)) current = stored
  }).catch(() => { /* 本机存储不可读时安全回落跟随自动。 */ })
  let queue: Promise<unknown> = ready
  return {
    ready,
    current: () => current,
    save(name: string | undefined): Promise<string | undefined> {
      if (name !== undefined && !isHostBackendName(name)) {
        return Promise.resolve(`宿主后端名不合法：${String(name)}`)
      }
      const task = queue.then(async (): Promise<string | undefined> => {
        try {
          await storage.write(name)
        } catch {
          return '保存宿主后端选择失败，请检查本机存储后重试。当前宿主后端选择仍然有效。'
        }
        current = name
        return undefined
      })
      queue = task.then(() => undefined, () => undefined)
      return task
    },
  }
}
