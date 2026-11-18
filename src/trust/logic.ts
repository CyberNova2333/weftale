// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任存储的数据与写入规则（设计文稿 §16.4 TF1–TF6、§16.10 TS5、§16.12 UA、TBD 16／17，doc-v1.5.0）。
// 这是信任页（独立源）里的逻辑：信任存储不属于扩展体系，不经任何 Cordis 服务暴露（TS1–TS3）。
// 写入只在用户于信任页内点击后发生；本模块只提供纯函数，由信任页与宿主侧存储调用。

import type { TaggedHash } from '../shared/hash'
import type { DecisionRequest, FileFact, TrustQuery } from '../shared/trust-types'
import type { TrustSnapshot } from '../shared/guard-types'
import type { SignedSigningList } from '../shared/signing-list'

export interface PublisherEntry {
  /** 规范化后的发布者名（TBD 19）。 */
  name: string
  skeleton: string
  fingerprint: TaggedHash
  recordedAt: number
}

export interface ApprovalEntry {
  archiveHash: TaggedHash
  approvedAt: number
  /** 上次批准时的完整文件表（TBD 17），供下次重新批准逐文件比对（UA4）。 */
  files: Record<string, FileFact>
}

export interface ConsentEntry {
  archiveHash: TaggedHash
  caps: string[]
  trustedTargets: string[]
  approvedActions?: string[]
  at: number
}

export interface TrustLogEntry {
  at: number
  action: 'record-publisher' | 'override-publisher' | 'revoke-publisher' | 'approve-unsigned' | 'grant-consent'
  subject: string
  detail: string
}

export interface TrustStoreData {
  format: 1
  publishers: PublisherEntry[]
  approvals: Record<string, ApprovalEntry>
  consents: Record<string, ConsentEntry>
  /** 留痕（TF4：覆盖必须留痕）。 */
  log: TrustLogEntry[]
  /** 根签名覆盖的完整官方清单；序号保留在正文内，不信任外置计数。 */
  signingList?: SignedSigningList
}

export function emptyStore(): TrustStoreData {
  return { format: 1, publishers: [], approvals: {}, consents: {}, log: [] }
}

/** 与待判单元相关的快照：名字相同或同形的发布者、该稳定 ID 的批准与同意（TBD 16：拿不到整库）。 */
export function querySnapshot(store: TrustStoreData, query: TrustQuery): TrustSnapshot {
  const snap: TrustSnapshot = {
    publishers: store.publishers
      .filter((p) => p.name === query.publisher.normalized || p.skeleton === query.publisher.skeleton)
      .map((p) => ({ name: p.name, fingerprint: p.fingerprint, recordedAt: p.recordedAt })),
  }
  const a = store.approvals[query.stableId]
  if (a) snap.approval = { archiveHash: a.archiveHash, approvedAt: a.approvedAt }
  const c = store.consents[query.stableId]
  if (c) snap.consent = {
    archiveHash: c.archiveHash,
    caps: [...c.caps],
    trustedTargets: [...c.trustedTargets],
    ...(c.approvedActions?.length ? { approvedActions: [...c.approvedActions] } : {}),
    at: c.at,
  }
  return snap
}

export interface FileChange {
  path: string
  change: 'added' | 'removed' | 'modified'
  /** 可执行文件（如 .js）与普通文件必须可区分（UA4）。 */
  executable: boolean
}

const EXECUTABLE = /\.(?:m?js|cjs|wasm)$/i

/** 重新批准时的逐文件变化清单（UA2 ④、UA4）。首次批准时 previous 为空。 */
export function diffFiles(previous: Readonly<Record<string, FileFact>> | undefined, next: Readonly<Record<string, FileFact>>): FileChange[] {
  const out: FileChange[] = []
  const prev = previous ?? {}
  for (const [path, f] of Object.entries(next)) {
    const p = prev[path]
    if (!p) out.push({ path, change: 'added', executable: EXECUTABLE.test(path) })
    else if (p.sha256 !== f.sha256) out.push({ path, change: 'modified', executable: EXECUTABLE.test(path) })
  }
  for (const path of Object.keys(prev)) if (!(path in next)) out.push({ path, change: 'removed', executable: EXECUTABLE.test(path) })
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * 用户在信任页里点了「同意／信任新密钥／批准」之后，把这一裁决写进存储。
 * 返回新存储（不修改入参）。只处理请求里出现的待裁决码对应的部分。
 */
export function applyApproval(store: TrustStoreData, req: DecisionRequest, now: number): TrustStoreData {
  const next: TrustStoreData = structuredClone(store)
  const pub = req.request.publisher
  const subject = `${req.unit.id}@${req.unit.version}`
  if ((req.codes.includes('GUARD_PUBLISHER_UNLISTED') || req.codes.includes('GUARD_PUBLISHER_KEY_CONFLICT')) && pub.fingerprint) {
    const existing = next.publishers.findIndex((p) => p.name === pub.normalized)
    const entry: PublisherEntry = { name: pub.normalized, skeleton: req.publisherSkeleton, fingerprint: pub.fingerprint, recordedAt: now }
    if (existing >= 0) {
      const old = next.publishers[existing]!
      next.publishers[existing] = entry
      next.log.push({ at: now, action: 'override-publisher', subject: pub.normalized, detail: `${old.fingerprint} → ${pub.fingerprint}` })
    } else {
      next.publishers.push(entry)
      next.log.push({ at: now, action: 'record-publisher', subject: pub.normalized, detail: pub.fingerprint })
    }
  }
  if (req.codes.includes('GUARD_UNSIGNED_UNAPPROVED')) {
    next.approvals[req.unit.id] = { archiveHash: req.archiveHash, approvedAt: now, files: structuredClone(req.fileTable) }
    next.log.push({ at: now, action: 'approve-unsigned', subject, detail: req.archiveHash })
  }
  if (req.codes.includes('GUARD_CONSENT_REQUIRED') && req.request.consent) {
    const incoming = req.request.consent
    const prev = next.consents[req.unit.id]
    const sameArchive = prev?.archiveHash === req.archiveHash
    const caps = sameArchive ? [...new Set([...prev.caps, ...incoming.caps])] : [...incoming.caps]
    const trustedTargets = sameArchive ? [...new Set([...prev.trustedTargets, ...incoming.trustedTargets])] : [...incoming.trustedTargets]
    const actionNodes = incoming.actions?.map((a) => a.node) ?? []
    const approvedActions = sameArchive
      ? [...new Set([...(prev.approvedActions ?? []), ...actionNodes])]
      : [...new Set(actionNodes)]
    next.consents[req.unit.id] = {
      archiveHash: req.archiveHash,
      caps,
      trustedTargets,
      ...(approvedActions.length ? { approvedActions } : {}),
      at: now,
    }
    const detailItems = [...incoming.caps, ...incoming.trustedTargets, ...actionNodes]
    next.log.push({ at: now, action: 'grant-consent', subject, detail: [...new Set(detailItems)].join(', ') })
  }
  return next
}

/**
 * 撤销入口（TF5）：清除某发布者的已记录密钥。只改信任存储：该发布者的新装载重新走首次裁决，
 * 已装载单元继续运行，不卸载、不撤销作用域（doc-v1.16.0，与 SG3 口径一致）。
 */
export function revokePublisher(store: TrustStoreData, normalizedName: string, now: number): TrustStoreData {
  const next: TrustStoreData = structuredClone(store)
  const before = next.publishers.length
  next.publishers = next.publishers.filter((p) => p.name !== normalizedName)
  if (next.publishers.length !== before) next.log.push({ at: now, action: 'revoke-publisher', subject: normalizedName, detail: '' })
  return next
}
