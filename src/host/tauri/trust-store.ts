// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// Tauri 端信任存储（设计文稿 TBD 16 I2）：由 Rust 持有，只有信任页源的路由可读写。只在信任页里使用。
import { emptyStore, type TrustStoreData } from '../../trust/logic'
import type { TrustStorage } from '../../shared/trust-types'
import { invoke } from './ipc'

export function tauriTrustStorage(): TrustStorage {
  return {
    async load() {
      return (await invoke<TrustStoreData | null>('host.trust.load')) ?? emptyStore()
    },
    async save(data, expected) {
      return invoke<boolean>('host.trust.save', { data, expected })
    },
  }
}
