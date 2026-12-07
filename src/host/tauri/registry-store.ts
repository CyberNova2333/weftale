// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Tauri 信任页内 Registry 原生代理：全部转发至 Callers::TrustFrame 静态路由 host.registry.*。

import { fromBase64 } from '../../shared/bytes'
import type { RegistryDigest, RegistryTrustState } from '../../shared/registry-types'
import type { TrustRegistryStorage } from '../web/registry-store'
import { invoke } from './ipc'

export interface TauriRegistryHostAdapter {
  readonly storage: TrustRegistryStorage
  fetchMeta(path: string): Promise<{ readonly status: number; readonly text: string }>
  downloadBlob(params: { readonly id: string; readonly sha256: RegistryDigest; readonly expectedBytes: number }): Promise<{ readonly sha256: RegistryDigest; readonly bytes: number; readonly cached: boolean }>
  takeLaunchIntent(): Promise<string | null>
}

interface BlobChunkReply {
  readonly sha256: RegistryDigest
  readonly size: number
  readonly offset: number
  readonly bytes: string
  readonly eof: boolean
}

export function tauriRegistryHost(): TauriRegistryHostAdapter {
  const storage: TrustRegistryStorage = {
    load: () => invoke<RegistryTrustState | null>('host.registry.state.load', {}),
    compareExchange: (expected, next) => invoke<boolean>('host.registry.state.cas', { expected, next }),
    async hasBlob(sha256) {
      try {
        await invoke<BlobChunkReply>('host.registry.blob.read', { sha256, offset: 0, length: 0 })
        return true
      } catch {
        return false
      }
    },
    async putBlob() {
      throw new Error('Tauri 宿主下归档须由原生白名单下载路由写入，不接受直接写盘')
    },
    async readBlob(sha256) {
      let offset = 0
      const chunks: Uint8Array[] = []
      let totalSize = 0
      try {
        for (;;) {
          const reply = await invoke<BlobChunkReply>('host.registry.blob.read', { sha256, offset })
          totalSize = reply.size
          const chunk = fromBase64(reply.bytes)
          chunks.push(chunk)
          offset += chunk.byteLength
          if (reply.eof) break
          if (chunk.byteLength === 0) throw new Error('原生归档读取出现零长度停滞')
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        if (
          msg.includes('缓存归档不存在') ||
          msg.includes('尚未初始化') ||
          msg.includes('No such file') ||
          msg.includes('找不到') ||
          msg.includes('not found')
        ) {
          return null
        }
        throw error
      }
      const out = new Uint8Array(totalSize)
      let cursor = 0
      for (const c of chunks) {
        out.set(c, cursor)
        cursor += c.byteLength
      }
      return out
    },
    gcBlobs: (keepSha256s) => invoke<{ readonly removed: number; readonly kept: number }>('host.registry.blob.gc', { keepSha256s }),
  }

  return {
    storage,
    fetchMeta: (path) => invoke<{ readonly status: number; readonly text: string }>('host.registry.meta.fetch', { path }),
    downloadBlob: (params) => invoke('host.registry.blob.download', params),
    takeLaunchIntent: () => invoke<string | null>('host.registry.launch.take', {}),
  }
}
