// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任存储的宿主绑定（设计文稿 §16.10 TS1–TS5、TBD 16、G3）。
// 这份绑定**不注册进 ctx**：由 boot 直接交给装载器，是全框架唯一允许绕过内核通道的东西（L1 例外）。
// 装载器只能读与待判单元相关的个人信任快照；TOFU 记录、覆盖、撤销、批准、同意由用户在
// 信任页内点击触发（TBD 16）。官方清单另有根签名授权的更新入口，不能用它改写个人批准。

import type { TaggedHash } from './hash'
import type { PendingCode } from './codes'
import type { PendingRequest, Sensitivity, SigningListView, TrustSnapshot } from './guard-types'
import type { TrustStoreData } from '../trust/logic'
import type { FileSourceInfo, SourceInfo } from './source-info'

export interface TrustQuery {
  publisher: { normalized: string; skeleton: string }
  stableId: string
}

export interface FileFact extends FileSourceInfo {
  sha256: TaggedHash
  size: number
}

/** 单元申请的一项能力与其展示所需事实（TBD 10 两个维度；doc-v1.18.0 Q41）。宿主未上报的能力 `sensitivity` 缺省。 */
export interface CapabilityFact {
  name: string
  optional: boolean
  sensitivity?: Sensitivity
  available: boolean
}

/** 交给信任页渲染的裁决请求；信任页据此展示（§8.10 知情权）并在用户点击后自行写入信任存储。 */
export interface DecisionRequest {
  codes: PendingCode[]
  unit: { id: string; version: string; name: string; kind: string; signed: boolean }
  request: PendingRequest
  /** 单元清单声明的全部能力，供信任页分列 T1／T2 与降级项（不参与判定）。 */
  capabilities: CapabilityFact[]
  /** 未签名单元批准所需：归档 hash 与完整文件表，逐文件来源信息未知时缺省（UA2–UA4）。 */
  archiveHash: TaggedHash
  fileTable: Readonly<Record<string, FileFact>>
  /** 外部归档文件的来源信息，不代表归档内部条目的所有者或修改时间。 */
  sourceInfo?: SourceInfo
  /** 发布者名的 skeleton，供信任页记录 TOFU 时一并保存，以便日后按同形查询。 */
  publisherSkeleton: string
}

/** 信任存储的持久化，由各宿主实现（网页：信任页源的 IndexedDB；Tauri：Rust 侧文件）。只在信任页内使用。 */
export interface TrustStorage {
  load(): Promise<TrustStoreData>
  /** 旧快照仍匹配才原子保存；false 表示并发冲突，调用方必须重读重判。 */
  save(data: TrustStoreData, expected: TrustStoreData): Promise<boolean>
}

export interface TrustBinding {
  /** 已验签的官方名单视图；不含个人信任库。 */
  signingList(): Promise<SigningListView>
  /** 仅交给内置外壳；true 表示接受，false 表示序号不大于当前清单。 */
  updateSigningList(input: unknown): Promise<boolean>
  /** 读取与待判单元相关的信任快照（名字相同或同形的发布者记录、该稳定 ID 的批准与同意记录）。 */
  snapshot(query: TrustQuery): Promise<TrustSnapshot>
  /** 请信任页向用户展示裁决界面；用户在信任页内点击后由信任页写入存储，再把结果告诉装载器。 */
  decide(request: DecisionRequest): Promise<'approved' | 'declined'>
}
