// guard 的输入输出词汇（设计文稿 §15、§16、TBD 10／16）：Kernel、Platform、信任页与外壳共用的纯类型。
import type { TaggedHash } from './hash'

export type Sensitivity = 'T1' | 'T2' | 'T3'

/** 宿主上报的能力（TBD 10：维度一敏感度档 + 维度二宿主是否提供）。 */
export interface CapDescriptor {
  name: string
  sensitivity: Sensitivity
  available: boolean
  /** 只发给隔离运行单元（附录 D Q52：Phase 1 的 caps:fs-read 只由框架代隔离 codec 读取本次输入）。 */
  isolatedOnly?: true
}

export interface SignatureFacts {
  state: 'valid' | 'invalid' | 'unsigned'
  fingerprint?: TaggedHash
}

export interface ContentFacts {
  hasCode: boolean
  hasData: boolean
  hasAssets: boolean
  /** 含保留命名空间 assets/sui/ 下的文件（SUI1–SUI3，doc-v1.15.0）。 */
  hasSecureUiAssets: boolean
  totalBytes: number
  fileCount: number
  largestFile: number
  /** 条目的最大解压比（只有 ZIP 形态有；缺省为 0）：按单元声明的 budget.ratio 复核（TBD 15，复核审计报告 P2-05）。 */
  largestRatio?: number
}

export interface OfficialPublisher {
  name: string
  fingerprint: TaggedHash
}

export interface SigningListView {
  publishers: readonly OfficialPublisher[]
  revoked: readonly TaggedHash[]
  expired: boolean
}

export interface PublisherRecord {
  name: string
  fingerprint: TaggedHash
  recordedAt: number
}

/** 与待判单元相关的信任快照（TBD 16、G3）：拿不到整库。 */
export interface TrustSnapshot {
  /** 名字相同或同形（skeleton 相同）的已记录发布者。 */
  publishers: readonly PublisherRecord[]
  /** 该稳定 ID 的未签名批准记录（TS5）。 */
  approval?: { archiveHash: TaggedHash; approvedAt: number }
  /** 该稳定 ID 的按单元同意记录（TS5，doc-v1.3.0）。 */
  consent?: { archiveHash: TaggedHash; caps: readonly string[]; trustedTargets: readonly string[]; at: number }
}

export type Notice =
  | { kind: 'cap-degraded'; cap: string }
  | { kind: 'signing-list-expired' }
  | { kind: 'unsigned-name-unverified' }

export interface PendingRequest {
  publisher: { name: string; normalized: string; ascii: boolean; fingerprint?: TaggedHash; listed: boolean }
  /** 同名异钥时的既有记录（含是否来自官方清单）。 */
  conflict?: { fingerprint: TaggedHash; recordedAt?: number; listed: boolean }
  /** 需要同意的 T2 能力与 trusted 写入目标。 */
  consent?: { caps: string[]; trustedTargets: string[] }
  /** 未签名单元的批准：旧批准的归档 hash（无则为首次）。 */
  approval?: { previousArchiveHash?: TaggedHash; archiveHash: TaggedHash }
}

