// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Tauri 产物写出（设计文稿附录 D Q48，doc-v1.35.0）：经 host.packs.create／put／commit／abort 路由，
// 前端只持有宿主发出的随机句柄，不传任何本地路径；提交后的产物以普通外部包句柄读取。
import type { PackWriter } from '../../shared/host-types'
import { managedPackWriter } from '../shared/pack-writer'
import { invoke } from './ipc'
import { listHostFiles, readHostFile } from './pack-files'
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
        list: () => listHostFiles(ref.handle),
        read: path => readHostFile(ref.handle, path),
      }
    },
    async abort() { await invoke('host.packs.abort', { handle }) },
  })
}

/** 原生窗口可从已保存的包直接打开 ZIP，使用与目录相同的暂存和清理规则。 */
export async function storeTauriPackZip(bytes: Uint8Array): Promise<string> {
  const handle = await invoke<string>('host.packs.create')
  try {
    await invoke('host.packs.put', { handle, path: 'story.zip', bytes: encode(bytes) })
    const ref = await invoke<HostPackRef>('host.packs.commitZip', { handle })
    return ref.name
  } catch (error) {
    await invoke('host.packs.abort', { handle })
    throw error
  }
}
