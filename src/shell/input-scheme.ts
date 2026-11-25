// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

// 输入方案选择是本机偏好，不写入剧本存档。只在 IndexedDB 严格事务完成后确认保存，避免移动端进程结束时丢写。
import { isInputSchemeName } from '../shared/input-route'

export interface InputSchemeStorage {
  read(): Promise<unknown>
  write(name: string | undefined): Promise<unknown>
}

export interface InputSchemePreference {
  readonly ready: Promise<void>
  current(): string | undefined
  save(name: string | undefined): Promise<string | undefined>
}

export function inputSchemeStorage(name = 'adv.shell.inputScheme'): InputSchemeStorage {
  const store = 'scheme'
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
        tx.onabort = () => reject(tx.error ?? new Error('输入方案事务已中止'))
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

export function createInputSchemePreference(storage: InputSchemeStorage = inputSchemeStorage()): InputSchemePreference {
  let current: string | undefined
  const ready = storage.read().then((stored) => {
    if (isInputSchemeName(stored) && stored !== 'builtin') current = stored
  }).catch(() => { /* 本机存储不可读时安全回落内置方案。 */ })
  let queue: Promise<unknown> = ready
  return {
    ready,
    current: () => current,
    save(name: string | undefined): Promise<string | undefined> {
      const normalized = name === undefined || name === 'builtin' ? undefined : name
      if (normalized !== undefined && !isInputSchemeName(normalized)) {
        return Promise.resolve(`输入方案名不合法：${String(name)}`)
      }
      const task = queue.then(async (): Promise<string | undefined> => {
        try {
          await storage.write(normalized)
        } catch {
          return '保存输入方案失败，请检查本机存储后重试。当前输入方案仍然有效。'
        }
        current = normalized
        return undefined
      })
      queue = task.then(() => undefined, () => undefined)
      return task
    },
  }
}
