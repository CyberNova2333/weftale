// 用户选择后交给装载器的 File 适配；不自行弹出选择器，不推测文件所有者。
import type { DirectorySource, ZipSource } from '../../core/kernel/packs/reader'
import { isSafeRelativePath } from '../../shared/paths'

/** path 必须由选择入口传入包内相对路径，保留子目录，不从文件名猜测目录结构。 */
export function directorySource(input: Iterable<{ path: string; file: File }>): DirectorySource {
  const files = new Map<string, File>()
  for (const { path, file } of input) {
    if (!isSafeRelativePath(path) || files.has(path)) throw new Error(`目录文件路径不合法或重复：${path}`)
    files.set(path, file)
  }
  return {
    list: async () => [...files].map(([path, file]) => ({ path, size: file.size, modifiedAt: file.lastModified })),
    async read(path) {
      const file = files.get(path)
      if (!file) throw new Error(`目录中没有该文件：${path}`)
      return new Uint8Array(await file.arrayBuffer())
    },
  }
}

export function zipSource(file: File): ZipSource {
  return {
    size: file.size,
    read: async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
    sourceInfo: async () => ({ archive: { modifiedAt: file.lastModified } }),
  }
}
