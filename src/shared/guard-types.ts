// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// guard 的输入输出词汇（设计文稿 §15、§16、TBD 10／16）：Kernel、Platform、信任页与外壳共用的纯类型。
import type { TaggedHash } from './hash'
import type { SignatureAlgorithm } from './signature-profile'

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
  algorithm?: SignatureAlgorithm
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
/** 该稳定 ID 的按单元同意记录（TS5，doc-v1.3.0；扩展运行期按动作批准集合）。 */
  consent?: {
    archiveHash: TaggedHash
    caps: readonly string[]
    trustedTargets: readonly string[]
    approvedActions?: readonly string[]
    at: number
  }
}

export type Notice =
  | { kind: 'cap-degraded'; cap: string }
  | { kind: 'signing-list-expired' }
  | { kind: 'unsigned-name-unverified' }

export type ServiceAccessMode = 'read' | 'write' | 'admin'
export type ServiceMethodPolicy = 'closed' | 'public' | 'trusted' | 'ask-on-use'
export type MechanismPhase = 'before' | 'after' | 'replace'
export type ServiceWriteEdge = 'intercept' | 'isolate-provide'
export type PermissionEffect = 'allow' | 'deny' | 'escalate'

export type ActionKind =
  | 'mechanism.hook.before'
  | 'mechanism.hook.after'
  | 'mechanism.hook.replace'
  | 'impl.register'
  | 'impl.select'
  | 'registry.create'
  | 'registry.override'
  | 'service.intercept'
  | 'service.isolate-provide'
  | 'service.invoke.read'
  | 'service.invoke.write'
  | 'service.invoke.admin'
  | 'event.emit'
  | 'pack.claim'

export interface PermissionCondition {
  readonly signedOnly?: boolean
  readonly officialOnly?: boolean
  readonly isolatedOnly?: boolean
  readonly asyncOnly?: boolean
  readonly namespaces?: readonly string[]
}

export interface PermissionNode {
  readonly node: string
  readonly effect: PermissionEffect
  readonly condition?: PermissionCondition
}

export interface PermissionSubject {
  readonly unitId: string
  readonly kind: 'datapack' | 'resourcepack' | 'plugin' | 'mod' | 'codec'
  readonly tier: 'community' | 'creator'
  readonly signed: boolean
  readonly verifiedBy?: 'official' | 'personal'
  readonly trustLevel: 'unsigned' | 'community-signed' | 'personal-trusted' | 'official'
  readonly isolated: boolean
}

export interface PermissionActionRequest {
  readonly kind: ActionKind
  readonly target: string
  readonly method?: string
  readonly phase?: MechanismPhase
  readonly mode?: ServiceAccessMode
  readonly namespace?: string
  readonly async?: boolean
  readonly isOverride?: boolean
}

export interface ConsentActionDetail {
  readonly node: string
  readonly kind: ActionKind
  readonly target: string
  readonly method?: string
  readonly phase?: MechanismPhase
  readonly mode?: ServiceAccessMode
}

export interface ServiceMethodPolicyRule {
  readonly policy: ServiceMethodPolicy
  readonly mode: ServiceAccessMode
  readonly async?: boolean
}

export interface UnitPolicyGrant {
  readonly unitId: string
  readonly trustLevel: PermissionSubject['trustLevel']
  readonly isolated: boolean
  readonly tree: readonly PermissionNode[]
  readonly allowedWriteTargets: readonly string[]
  readonly trustedTargets: readonly string[]
  readonly trustedActionNodes: readonly string[]
  readonly targetActions: Readonly<Record<string, readonly ActionKind[]>>
  readonly serviceMethods: Readonly<Record<string, Readonly<Record<string, ServiceMethodPolicyRule>>>>
  readonly approvedActions: readonly string[]
  readonly deniedActions: readonly string[]
}

export interface PendingRequest {
  publisher: { name: string; normalized: string; ascii: boolean; fingerprint?: TaggedHash; listed: boolean }
  /** 同名异钥时的既有记录（含是否来自官方清单）。 */
  conflict?: { fingerprint: TaggedHash; recordedAt?: number; listed: boolean }
  /** 需要同意的 T2 能力与 trusted 写入目标（可选附带动作细粒度详情与运行期标记）。 */
  consent?: {
    caps: string[]
    trustedTargets: string[]
    actions?: readonly ConsentActionDetail[]
    runtime?: boolean
  }
  /** 未签名单元的批准：旧批准的归档 hash（无则为首次）。 */
  approval?: { previousArchiveHash?: TaggedHash; archiveHash: TaggedHash }
}

