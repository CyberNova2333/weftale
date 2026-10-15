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
