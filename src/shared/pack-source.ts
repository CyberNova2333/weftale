// 目录形态的包来源（设计文稿 TBD 17、附录 D Q48）：装载器读包与宿主写出产物共用同一形状。
import type { FileSourceInfo, SourceInfo } from './source-info'
import type { RandomAccess } from './zip'

/**
 * 目录形态输入的文件数上限（设计文稿附录 D Q77，与 TBD 15 单元包预算的文件数相同）：各处枚举到
 * LISTING_LIMIT + 1 个文件即停，多列出的那一个让下游明确报超限——单元包以 GUARD_BUDGET_EXCEEDED 拒绝，
 * 翻译作业报「输入目录的文件数超出上限」——不得悄悄截断后继续。
 */
export const LISTING_LIMIT = 100_000

export interface PackFile extends FileSourceInfo {
  path: string
  size: number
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
