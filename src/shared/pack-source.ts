// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 目录形态的包来源（设计文稿 TBD 17、附录 D Q48）：装载器读包与宿主写出产物共用同一形状。
import type { FileSourceInfo, SourceInfo } from './source-info.ts'
import type { RandomAccess } from './zip.ts'

/**
 * 目录形态输入的文件数上限（设计文稿附录 D Q77，与 TBD 15 单元包预算的文件数相同）：各处枚举到
 * LISTING_LIMIT + 1 个文件即停，多列出的那一个让下游明确报超限——单元包以 GUARD_BUDGET_EXCEEDED 拒绝，
 * 翻译作业报「输入目录的文件数超出上限」——不得悄悄截断后继续。
 */
export const LISTING_LIMIT = 100_000
/** 单元包的单文件与总量上限（TBD 15），与 Tauri limits.rs 的 FILE_BYTES／PACK_BYTES 相同；产物写出按此累计。 */
export const PACK_FILE_BYTES = 256 * 1024 * 1024
/** 单个资源解码后的预算，工作区在解码 PNG 前也按像素检查。 */
export const DECODED_ASSET_BYTES = 512 * 1024 * 1024
export const PACK_BYTES = 1024 * 1024 * 1024
/** 包内路径至多 256 段（TBD 7 修订，附录 D Q80），与 Tauri limits.rs 的 PATH_SEGMENTS 相同。 */
export const PACK_PATH_SEGMENTS = 256
/** 目录形态列举时目录另行计数的上限（附录 D Q79）。 */
export const DIRECTORY_LIMIT = 100_000

/**
 * Tauri 宿主列举目录形态的包时，目录另行计数，同样到第 100,001 个即停并以这句报错（附录 D Q79；
 * 与 src-tauri/src/limits.rs 的 DIRECTORY_LIMIT 逐字相同）。宿主来源据此改抛 {@link ListingLimitError}。
 */
export const DIRECTORY_LIMIT_MESSAGE = `目录数超出上限（${DIRECTORY_LIMIT.toLocaleString('en-US')}）`

/** 来源在列举阶段就判定超限（附录 D Q79）：单元包按 GUARD_BUDGET_EXCEEDED 拒绝，翻译作业明确报超限。 */
export class ListingLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ListingLimitError'
  }
}

export interface PackFile extends FileSourceInfo {
  path: string
  size: number
  /** ZIP 条目的压缩后大小（只由 ZIP 读取器给出）：清单核验后按单元声明的解压比复核（TBD 15，复核审计报告 P2-05）。 */
  compressedSize?: number
}

/** 目录树形态的来源，由宿主实现（网页：用户授权的目录或 OPFS 产物；Tauri：本地路径）。 */
export interface DirectorySource {
  list(): Promise<readonly PackFile[]>
  read(path: string): Promise<Uint8Array>
}

/** ZIP 随机读取来源；可选查询的是外部归档文件的信息。 */
export interface ZipSource extends RandomAccess {
  sourceInfo?(): Promise<SourceInfo | undefined>
}

export interface PackSourceRef {
  form: string
  source: unknown
}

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
