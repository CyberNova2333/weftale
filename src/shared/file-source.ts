// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 浏览器 File 对象的来源适配（网页的文件选择框，以及两端拖入的目录或 ZIP，附录 D Q53）。
// 只用 Web 标准接口，与宿主无关；不自行弹出选择器，不推测文件所有者。
import type { DirectorySource, ZipSource } from './pack-source'
import { isSafeRelativePath } from './paths'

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
