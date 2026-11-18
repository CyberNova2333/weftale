// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 拖入的翻译输入（附录 D Q53）：两端都由 WebView 按浏览器 File 对象读取，全程不出现本地路径、不经宿主路由。
// 只用于翻译输入；导入扩展单元仍走选择器（以便信任页显示来源信息）。
import { directorySource, zipSource } from '../shared/file-source'
import { DIRECTORY_LIMIT, DIRECTORY_LIMIT_MESSAGE, LISTING_LIMIT, ListingLimitError, type DirectorySource, type ZipSource } from '../shared/pack-source'

export type PickedInput =
  | { label: string; kind: 'directory'; source: DirectorySource }
  | { label: string; kind: 'zip'; source: ZipSource }

/** 单个目录一次至多读入的条目数：文件与目录两项上限之和再多一项，再多也只会超限（复核审计报告 P2-48）。 */
const ENTRIES_PER_DIRECTORY = LISTING_LIMIT + DIRECTORY_LIMIT + 1

function readAll(reader: FileSystemDirectoryReader, enough: () => boolean): Promise<FileSystemEntry[]> {
  const out: FileSystemEntry[] = []
  return new Promise((resolve, reject) => {
    const next = () => reader.readEntries((batch) => {
      if (batch.length === 0 || enough()) return resolve(out)
      out.push(...batch)
      if (out.length >= ENTRIES_PER_DIRECTORY) return resolve(out)
      next()
    }, reject)
    next()
  })
}

/**
 * 逐层展开拖入的目录（显式栈，不递归）：文件数到 LISTING_LIMIT + 1 即停（附录 D Q77）；
 * 目录另行计数，超过 100,000 个即明确报超限（Q79，复核审计报告 P2-48），不把海量空目录走完。
 */
async function walk(root: FileSystemDirectoryEntry): Promise<Array<{ path: string; file: File }>> {
  const out: Array<{ path: string; file: File }> = []
  const enough = () => out.length > LISTING_LIMIT
  const dirs: Array<[FileSystemDirectoryEntry, string]> = [[root, '']]
  let directories = 0
  while (dirs.length > 0 && !enough()) {
    const [dir, prefix] = dirs.pop()!
    for (const entry of await readAll(dir.createReader(), enough)) {
      if (enough()) break
      const path = prefix + entry.name
      if (entry.isDirectory) {
        if (++directories > DIRECTORY_LIMIT) throw new ListingLimitError(DIRECTORY_LIMIT_MESSAGE)
        dirs.push([entry as FileSystemDirectoryEntry, `${path}/`])
      } else out.push({ path, file: await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)) })
    }
  }
  return out
}

/** 把一次拖放转成翻译输入：只接受一个目录或一个 .zip 文件。 */
export async function readDropped(data: DataTransfer): Promise<PickedInput> {
  const items = [...data.items].filter((item) => item.kind === 'file')
  if (items.length !== 1) throw new Error('一次只能拖入一个目录或一个 ZIP 文件')
  const item = items[0]!
  const entry = item.webkitGetAsEntry?.()
  if (entry?.isDirectory) return { label: entry.name, kind: 'directory', source: directorySource(await walk(entry as FileSystemDirectoryEntry)) }
  const file = item.getAsFile()
  if (!file || !/\.zip$/i.test(file.name)) throw new Error('只能拖入目录或 .zip 文件')
  return { label: file.name, kind: 'zip', source: zipSource(file) }
}
