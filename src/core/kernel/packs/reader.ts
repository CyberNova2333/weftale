// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 包读取契约（设计文稿 §17.1 PK1：目录树、归档、内嵌三形态走同一套读取契约，上层不感知形态差异）。
// 这是实现位 kernel:pack-reader@1 的条目形状：每种形态一个条目，按形态分派（cardinality: multi）。

import { DEFAULT_BUDGET } from '../guard/judge'
import { isSafeRelativePath } from '../../../shared/paths'
import { readZipDirectory, readZipEntry, type RandomAccess } from '../../../shared/zip'
import { copyFileSourceInfo, copySourceInfo, type SourceInfo } from '../../../shared/source-info'
import { ListingLimitError, type DirectorySource, type PackFile, type ZipSource } from '../../../shared/pack-source'
export type { DirectorySource, PackFile, ZipSource } from '../../../shared/pack-source'

export interface PackReader {
  readonly form: string
  files(): Promise<readonly PackFile[]>
  read(path: string): Promise<Uint8Array>
  /** 外部归档来源（TBD 17）；内部文件来源只放在 files() 的各条目中。 */
  sourceInfo?(): Promise<SourceInfo | undefined>
}

/** kernel:pack-reader@1 的条目。 */
export interface PackReaderEntry {
  form: string
  open(source: unknown): Promise<PackReader>
}

export class PackError extends Error {
  constructor(readonly code: 'LOADER_MANIFEST_INVALID' | 'GUARD_BUDGET_EXCEEDED' | 'GUARD_SIGNATURE_INVALID', message: string) {
    super(message)
    this.name = 'PackError'
  }
}


/** 内嵌形态的来源：随产物发布的文件表。 */
export interface BuiltinSource {
  files: Readonly<Record<string, Uint8Array>>
}

function checkListing(files: readonly PackFile[]): void {
  if (files.length > DEFAULT_BUDGET.fileCount) throw new PackError('GUARD_BUDGET_EXCEEDED', '文件数超出上限')
  let sum = 0
  const seen = new Set<string>()
  for (const f of files) {
    if (!isSafeRelativePath(f.path)) throw new PackError('LOADER_MANIFEST_INVALID', `路径不合法：${f.path}`)
    if (seen.has(f.path)) throw new PackError('LOADER_MANIFEST_INVALID', `路径重复：${f.path}`)
    seen.add(f.path)
    if (f.size > DEFAULT_BUDGET.fileBytes) throw new PackError('GUARD_BUDGET_EXCEEDED', '单个文件超出上限')
    sum += f.size
  }
  if (sum > DEFAULT_BUDGET.archiveBytes) throw new PackError('GUARD_BUDGET_EXCEEDED', '总量超出上限')
}

export const zipForm: PackReaderEntry = {
  form: 'zip',
  async open(source) {
    const src = source as ZipSource
    const entries = await readZipDirectory(src, DEFAULT_BUDGET)
    const byPath = new Map(entries.map((e) => [e.path, e]))
    // 读清单之前只能按全局上限读目录；带上压缩后大小，清单核验后再按单元声明的解压比复核（P2-05）
    const files = entries.map((e) => ({ path: e.path, size: e.size, compressedSize: e.compressedSize }))
    const reader: PackReader = {
      form: 'zip',
      files: async () => files,
      async read(path) {
        const e = byPath.get(path)
        if (!e) throw new PackError('LOADER_MANIFEST_INVALID', `包内没有该文件：${path}`)
        return readZipEntry(src, e)
      },
    }
    if (src.sourceInfo) reader.sourceInfo = async () => {
      const info = await src.sourceInfo!()
      return info === undefined ? undefined : copySourceInfo(info)
    }
    return reader
  },
}

export const directoryForm: PackReaderEntry = {
  form: 'directory',
  async open(source) {
    const src = source as DirectorySource
    let listed: readonly PackFile[]
    try {
      listed = await src.list()
    } catch (error) {
      // 来源在列举阶段就判定超限（附录 D Q79，如宿主的目录数上限）：按超出预算拒绝
      if (error instanceof ListingLimitError) throw new PackError('GUARD_BUDGET_EXCEEDED', error.message)
      throw error
    }
    const files = listed.map(file => ({ path: file.path, size: file.size, ...copyFileSourceInfo(file) }))
    checkListing(files)
    const known = new Set(files.map((f) => f.path))
    const reader: PackReader = {
      form: 'directory',
      files: async () => files.map(file => ({ path: file.path, size: file.size, ...copyFileSourceInfo(file) })),
      async read(path) {
        if (!known.has(path)) throw new PackError('LOADER_MANIFEST_INVALID', `包内没有该文件：${path}`)
        return src.read(path)
      },
    }
    return reader
  },
}

export const builtinForm: PackReaderEntry = {
  form: 'builtin',
  async open(source) {
    const src = source as BuiltinSource
    const files = Object.entries(src.files).map(([path, bytes]) => ({ path, size: bytes.length }))
    checkListing(files)
    return {
      form: 'builtin',
      files: async () => files,
      async read(path) {
        const b = src.files[path]
        if (!b) throw new PackError('LOADER_MANIFEST_INVALID', `包内没有该文件：${path}`)
        return b
      },
    }
  },
}

/** 分发包里某个子单元目录的视图（§9：分发包内各部分分别判定）。 */
export function subReader(parent: PackReader, prefix: string): PackReader {
  const base = prefix.endsWith('/') ? prefix : prefix + '/'
  const reader: PackReader = {
    form: parent.form,
    async files() {
      return (await parent.files())
        .filter((f) => f.path.startsWith(base))
        .map((f) => ({
          path: f.path.slice(base.length),
          size: f.size,
          ...(typeof f.compressedSize === 'number' ? { compressedSize: f.compressedSize } : {}),
          ...copyFileSourceInfo(f),
        }))
    },
    read: (path) => parent.read(base + path),
  }
  if (parent.sourceInfo) reader.sourceInfo = async () => {
    const info = await parent.sourceInfo!()
    return info === undefined ? undefined : copySourceInfo(info)
  }
  return reader
}
