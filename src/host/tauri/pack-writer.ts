// Tauri 产物写出（设计文稿附录 D Q48，doc-v1.35.0）：经 host.packs.create／put／commit／abort 路由，
// 前端只持有宿主发出的随机句柄，不传任何本地路径；提交后的产物以普通外部包句柄读取。
import type { PackWriter } from '../../shared/host-types'
import type { PackFile } from '../../shared/pack-source'
import { fromBase64 } from '../../shared/bytes'
import { managedPackWriter } from '../shared/pack-writer'
import { invoke } from './ipc'
import type { HostPackRef } from './pack-source'

function encode(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576))))
  }
  return parts.join('')
}

export async function createTauriPack(): Promise<PackWriter> {
  const handle = await invoke<string>('host.packs.create')
  return managedPackWriter({
    async put(path, bytes) { await invoke('host.packs.put', { handle, path, bytes: encode(bytes) }) },
    async commit() {
      const ref = await invoke<HostPackRef>('host.packs.commit', { handle })
      return {
        list: () => invoke<PackFile[]>('host.packs.files', { handle: ref.handle }),
        read: async path => fromBase64(await invoke<string>('host.packs.read', { handle: ref.handle, path })),
      }
    },
    async abort() { await invoke('host.packs.abort', { handle }) },
  })
}
