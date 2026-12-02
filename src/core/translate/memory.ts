// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 在线产物与普通目录共用读取契约；封存后只交付副本，撤销后清空原始文件表。
import { LISTING_LIMIT, PACK_BYTES, PACK_FILE_BYTES, type DirectorySource } from '../../shared/pack-source'
import { isPortablePath } from '../../shared/paths'

export class MemoryBudgetError extends Error {
  constructor(readonly used: number, readonly limit: number) {
    super(`在线会话保留的产物超过输出预算：${used} / ${limit} 字节`)
    this.name = 'MemoryBudgetError'
  }
}

function measure(files: Readonly<Record<string, Uint8Array>>): number {
  const entries = Object.entries(files)
  if (entries.length > LISTING_LIMIT) throw new Error('产物文件数超过单包上限')
  const paths = new Set<string>()
  let total = 0
  for (const [path, bytes] of entries) {
    const key = path.toLowerCase()
    if (!isPortablePath(path) || paths.has(key)) throw new Error('产物含不合法或重名的路径')
    paths.add(key)
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > PACK_FILE_BYTES) throw new Error('产物文件超过单文件上限或不是字节数组')
    total += bytes.byteLength
    if (!Number.isSafeInteger(total) || total > PACK_BYTES) throw new Error('产物超过单包字节上限')
  }
  return total
}

class MemoryDirectory implements DirectorySource {
  readonly #files = new Map<string, Uint8Array>()
  #closed = false

  constructor(files: Readonly<Record<string, Uint8Array>>) {
    for (const [path, bytes] of Object.entries(files)) this.#files.set(path, bytes.slice())
    Object.freeze(this)
  }

  async list() {
    this.#check()
    return [...this.#files].map(([path, bytes]) => ({ path, size: bytes.byteLength }))
  }

  async read(path: string) {
    this.#check()
    const bytes = this.#files.get(path)
    if (!bytes) throw new Error(`内存产物中没有文件：${path}`)
    return bytes.slice()
  }

  release(): void {
    this.#closed = true
    this.#files.clear()
  }

  #check(): void {
    if (this.#closed) throw new Error('在线会话已结束，产物来源已释放')
  }
}

/** 内置条目本身不持有全局文件表；在线作业另用独立持有器计量和撤销。 */
export const memoryEmitter = Object.freeze({
  async emit(files: Record<string, Uint8Array>): Promise<MemoryDirectory> {
    measure(files)
    return new MemoryDirectory(files)
  },
})

export function createMemoryOutput(outputBytes: () => number) {
  const sources = new Set<MemoryDirectory>()
  let retainedBytes = 0
  let closed = false
  return {
    get retainedBytes() { return retainedBytes },
    async emit(files: Record<string, Uint8Array>): Promise<DirectorySource> {
      if (closed) throw new DOMException('在线会话已结束', 'AbortError')
      const bytes = measure(files)
      const next = retainedBytes + bytes
      if (!Number.isSafeInteger(next) || next > outputBytes()) throw new MemoryBudgetError(next, outputBytes())
      // 在复制前保留预算；并发写出也不能同时占用同一份剩余额度。
      retainedBytes = next
      try {
        const source = await memoryEmitter.emit(files)
        if (closed) {
          source.release()
          throw new DOMException('在线会话已结束', 'AbortError')
        }
        sources.add(source)
        return source
      } catch (error) {
        if (!closed) retainedBytes -= bytes
        throw error
      }
    },
    release(): void {
      if (closed) return
      closed = true
      for (const source of sources) source.release()
      sources.clear()
      retainedBytes = 0
    },
  }
}
