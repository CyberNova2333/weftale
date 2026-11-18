// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 目录形态外部包的文件表（设计文稿附录 D Q27、Q79）：经 host.packs.files 路由，前端只传宿主发出的句柄。
import { DIRECTORY_LIMIT_MESSAGE, ListingLimitError, type PackFile } from '../../shared/pack-source'
import { invoke } from './ipc'
import { fromBase64 } from '../../shared/bytes'

/** 每块至多 64 MiB，与宿主 host.packs.read／range 的单次上限相同（设计文稿附录 D Q81）。 */
export const READ_CHUNK = 64 * 1024 * 1024

/** 目录形态外部包里的一个文件：按块读取再拼回；读取期间文件大小变化即报错。 */
export async function readHostFile(handle: string, path: string): Promise<Uint8Array> {
  const chunk = (offset: number) => invoke<{ size: number; bytes: string }>('host.packs.read', { handle, path, offset, length: READ_CHUNK })
  const first = await chunk(0)
  const out = new Uint8Array(first.size)
  let offset = 0
  for (let part = first; ; part = await chunk(offset)) {
    const bytes = fromBase64(part.bytes)
    if (part.size !== first.size || offset + bytes.length > out.length) throw new Error('文件在读取期间发生变化')
    out.set(bytes, offset)
    offset += bytes.length
    if (offset === out.length) return out
    if (bytes.length === 0) throw new Error('文件在读取期间发生变化')
  }
}

/** 宿主报目录数超限（Q79）即改抛 ListingLimitError，由装载器与翻译作业按超限处理；其他报错原样抛出。 */
export async function listHostFiles(handle: string): Promise<PackFile[]> {
  try {
    return await invoke<PackFile[]>('host.packs.files', { handle })
  } catch (error) {
    // 宿主协议桥把路由报错原样作为字符串抛出
    const text = typeof error === 'string' ? error : error instanceof Error ? error.message : undefined
    if (text === DIRECTORY_LIMIT_MESSAGE) throw new ListingLimitError(text)
    throw error
  }
}
