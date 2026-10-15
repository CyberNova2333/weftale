// guard 判定函数（设计文稿 §15，doc-v1.4.0）。
//
// - 纯函数（G3）：输入 RPM + 待装载对象 + 运行时状态 + 信任快照，输出裁决；不持有、不缓存任何状态。
//   信任快照由装载器在每次判定前经宿主绑定读取一次后传入，guard 不得自行访问信任存储。
// - 三态裁决（G7）：允许／拒绝／待用户裁决；挂起与驱动界面归装载器（G8）。
// - fail-closed（G4）：任何意外、参照缺失一律 GUARD_INDETERMINATE。
// - 启动（装载根结构）与运行（装载四类可变单元）走同一个 judge（§15.2）。

import type { TaggedHash } from '../../../shared/hash'
import { contractCompatible, majorCompatible, parseContract, parseIrRange } from '../../../shared/contract'
import type { BuildChannel, Rpm, RpmSlot } from '../../../shared/rpm'
import { checkPublisherName, relateNames } from '../../../shared/names'
import type { UnitManifest } from '../manifest'
import type { PendingCode, RejectCode } from './codes'

/** 当前框架的剧本 IR 主版本（§12，IR4）。 */
export const IR_CURRENT = 1

/** 预算默认上限（TBD 15，doc-v1.0.0）；单元可声明更小，不可超出。 */
export const DEFAULT_BUDGET = {
  archiveBytes: 1024 * 1024 * 1024,
  fileCount: 100_000,
  fileBytes: 256 * 1024 * 1024,
  ratio: 100,
} as const

/** 必须隔离运行的实现位（§8.9、§10.4、§18 Translate：translate:codec@1 隔离运行）。 */
export const ISOLATED_SLOTS: readonly string[] = ['translate:codec@1']

/** 构成「解码路径」的落点（§19.8 S2，doc-v1.1.0：机制插槽已改名 asset:resolve-decoding）。 */
export const DECODE_PATH_TARGETS: readonly string[] = ['asset:decoder@1', 'asset:variant-producer@1', 'asset:resolve-decoding']

export type Sensitivity = 'T1' | 'T2' | 'T3'

/** 宿主上报的能力（TBD 10：维度一敏感度档 + 维度二宿主是否提供）。 */
export interface CapDescriptor {
  name: string
  sensitivity: Sensitivity
  available: boolean
}

export interface SignatureFacts {
  state: 'valid' | 'invalid' | 'unsigned'
  fingerprint?: TaggedHash
}

export interface ContentFacts {
  hasCode: boolean
  hasData: boolean
  hasAssets: boolean
  totalBytes: number
  fileCount: number
  largestFile: number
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

export interface RuntimeState {
  hostCaps: readonly CapDescriptor[]
  /** 实现位 → 已注册的实现名。 */
  takenImplNames: ReadonlyMap<string, ReadonlySet<string>>
  /** 已被某个 Mod 以 @replace 占用的机制插槽。 */
  takenReplace: ReadonlySet<string>
}

export interface UnitInput {
  target: 'unit'
  rpm: Rpm
  channel: BuildChannel
  manifest: UnitManifest
  content: ContentFacts
  signature: SignatureFacts
  archiveHash: TaggedHash
  /** 装载器是否会把它放进隔离 realm 运行。 */
  isolated: boolean
  runtime: RuntimeState
  signingList: SigningListView
  trust: TrustSnapshot
}

export interface RootInput {
  target: 'root'
  rpm: Rpm
  id: string
  contract: string
  /** boot 实际读到的入口模块字节的 SHA-256。 */
  actualEntryHash: TaggedHash | undefined
}

export type GuardInput = UnitInput | RootInput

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

export type Verdict =
  | { decision: 'allow'; classification?: UnitManifest['kind']; grantedCaps: string[]; notices: Notice[] }
  | { decision: 'reject'; code: RejectCode }
  | { decision: 'pending'; codes: PendingCode[]; request: PendingRequest; grantedCaps: string[]; notices: Notice[] }

export function judge(input: GuardInput): Verdict {
  try {
    return input.target === 'root' ? judgeRoot(input) : judgeUnit(input)
  } catch {
    return reject('GUARD_INDETERMINATE')
  }
}

function reject(code: RejectCode): Verdict {
  return { decision: 'reject', code }
}

function judgeRoot(input: RootInput): Verdict {
  const entry = input.rpm.rootPlugins.find((p) => p.id === input.id)
  if (!entry || !input.actualEntryHash) return reject('GUARD_INDETERMINATE')
  if (entry.contract !== input.contract) return reject('GUARD_ROOT_ENTRY_MISMATCH')
  if (entry.entryHash !== input.actualEntryHash) return reject('GUARD_ROOT_ENTRY_MISMATCH')
  return { decision: 'allow', grantedCaps: [], notices: [] }
}

function judgeUnit(input: UnitInput): Verdict {
  const { rpm, manifest: m, content, runtime } = input
  if (rpm.buildChannel !== input.channel) return reject('GUARD_INDETERMINATE')
  const isData = m.kind === 'datapack' || m.kind === 'resourcepack'
  const notices: Notice[] = []

  // —— 分类：写边是区分插件与 Mod 的唯一依据（§1 铁律一）；数据单元在第二问之前即已分流 ——
  const writeTargets = [...m.writes.hooks.map((h) => h.slot), ...m.writes.intercepts, ...m.writes.isolateProvides]
  if (isData) {
    const touched = [...m.registers.map((r) => r.slot), ...writeTargets]
    if (touched.some((t) => DECODE_PATH_TARGETS.includes(t))) return reject('GUARD_DECODE_PATH_FORBIDDEN')
    if (content.hasCode || touched.length > 0 || m.caps.length > 0) return reject('GUARD_CLASSIFICATION_MISMATCH')
    if (m.kind === 'datapack' && content.hasAssets) return reject('GUARD_CLASSIFICATION_MISMATCH')
    if (m.kind === 'resourcepack' && content.hasData) return reject('GUARD_CLASSIFICATION_MISMATCH')
  } else {
    if (content.hasData || content.hasAssets) return reject('GUARD_CLASSIFICATION_MISMATCH')
    const computed = writeTargets.length > 0 ? 'mod' : 'plugin'
    if (computed !== m.kind) return reject('GUARD_CLASSIFICATION_MISMATCH')
  }

  // —— 契约兼容（§14.7 V1／V2）与 IR 版本（IR4、V4） ——
  const rootContracts = rpm.rootPlugins.map((p) => p.contract)
  if (isData) {
    const ir = parseIrRange(m.ir ?? '')
    if (ir === undefined || !majorCompatible(ir, IR_CURRENT)) return reject('GUARD_IR_UNSUPPORTED')
  }
  if (!m.targets.every((t) => contractCompatible(t, rootContracts))) return reject('GUARD_CONTRACT_INCOMPATIBLE')

  // —— 落点（L9）与 policy 准入（§5） ——
  const slotOf = (id: string, kind: RpmSlot['kind']) => rpm.slots.find((s) => s.id === id && s.kind === kind)
  const trustedTargets: string[] = []
  for (const r of m.registers) {
    const slot = slotOf(r.slot, 'registry')
    if (!slot) return reject('GUARD_SLOT_UNDECLARED')
    if (slot.policy === 'closed') return reject('GUARD_POLICY_CLOSED')
    if (slot.policy === 'trusted') trustedTargets.push(slot.id)
    if (runtime.takenImplNames.get(slot.id)?.has(r.name)) return reject('GUARD_SLOT_NAME_TAKEN')
    if (ISOLATED_SLOTS.includes(slot.id) && !input.isolated) return reject('GUARD_ISOLATION_REQUIRED')
  }
  const hookedOwners = new Set<string>()
  const replaceSlots = new Set<string>()
  for (const h of m.writes.hooks) {
    const slot = slotOf(h.slot, 'mechanism')
    if (!slot) return reject('GUARD_SLOT_UNDECLARED')
    if (slot.policy === 'closed') return reject('GUARD_POLICY_CLOSED')
    if (slot.policy === 'trusted') trustedTargets.push(slot.id)
    if (h.phase === 'replace') {
      if (runtime.takenReplace.has(slot.id) || replaceSlots.has(slot.id)) return reject('GUARD_SLOT_REPLACE_TAKEN')
      replaceSlots.add(slot.id)
    }
    hookedOwners.add(slot.owner)
  }
  for (const name of [...m.writes.intercepts, ...m.writes.isolateProvides]) {
    const service = rpm.services.find((s) => s.id === name)
    if (!service) return reject('GUARD_SLOT_UNDECLARED')
    if (service.policy === 'closed') return reject('GUARD_POLICY_CLOSED')
    if (service.policy === 'trusted') trustedTargets.push(service.id)
    hookedOwners.add(service.owner)
  }
  // Mod 必须绑定其改写对象所属大插件的契约版本（L6、§8「不匹配时拒绝加载」）
  for (const owner of hookedOwners) {
    if (!m.targets.some((t) => parseContract(t)?.id === owner)) return reject('GUARD_CONTRACT_INCOMPATIBLE')
  }

  // —— capability 门禁（TBD 10） ——
  const grantedCaps: string[] = []
  const consentCaps: string[] = []
  for (const req of m.caps) {
    const cap = runtime.hostCaps.find((c) => c.name === req.name)
    const usable = !!cap && cap.available && (cap.sensitivity !== 'T3' || input.isolated)
    if (!usable) {
      if (req.optional) {
        notices.push({ kind: 'cap-degraded', cap: req.name })
        continue
      }
      return reject('GUARD_CAP_UNAVAILABLE')
    }
    grantedCaps.push(req.name)
    if (cap.sensitivity === 'T2') consentCaps.push(req.name)
  }

  // —— 预算（TBD 15） ——
  const budget = { ...DEFAULT_BUDGET, ...m.budget }
  for (const k of Object.keys(DEFAULT_BUDGET) as Array<keyof typeof DEFAULT_BUDGET>) {
    if (budget[k] > DEFAULT_BUDGET[k]) return reject('GUARD_BUDGET_EXCEEDED')
  }
  if (content.totalBytes > budget.archiveBytes || content.fileCount > budget.fileCount || content.largestFile > budget.fileBytes) {
    return reject('GUARD_BUDGET_EXCEEDED')
  }

  // —— 发布者名（§16.7、TBD 19） ——
  const name = checkPublisherName(m.publisher)
  if (!name.ok) return reject(name.code)
  const listed = input.signingList.publishers
  for (const other of [...listed.map((p) => p.name), ...input.trust.publishers.map((p) => p.name)]) {
    const o = checkPublisherName(other)
    if (o.ok && relateNames(name, o) === 'confusable') return reject('GUARD_NAME_CONFUSABLE')
  }

  // —— 签名四态（§16.2） ——
  const sig = input.signature
  const pending: PendingCode[] = []
  const request: PendingRequest = { publisher: { name: m.publisher, normalized: name.normalized, ascii: name.ascii, listed: false } }
  let inList = false
  if (sig.state === 'invalid') return reject('GUARD_SIGNATURE_INVALID')
  if (sig.state === 'unsigned') {
    if (!isData && input.channel === 'release') return reject('GUARD_UNSIGNED_IN_RELEASE')
    notices.push({ kind: 'unsigned-name-unverified' })
    const approved = input.trust.approval
    if (!approved || approved.archiveHash !== input.archiveHash) {
      pending.push('GUARD_UNSIGNED_UNAPPROVED')
      request.approval = { archiveHash: input.archiveHash, ...(approved ? { previousArchiveHash: approved.archiveHash } : {}) }
    }
  } else {
    const fp = sig.fingerprint
    if (!fp) return reject('GUARD_INDETERMINATE')
    if (input.signingList.revoked.includes(fp)) return reject('GUARD_PUBLISHER_REVOKED')
    request.publisher.fingerprint = fp
    const sameName = (n: string) => {
      const c = checkPublisherName(n)
      return c.ok && relateNames(name, c) === 'same'
    }
    const official = listed.find((p) => sameName(p.name))
    const recorded = input.trust.publishers.find((p) => sameName(p.name))
    if (official && official.fingerprint === fp) {
      inList = true
      request.publisher.listed = true
      if (input.signingList.expired) notices.push({ kind: 'signing-list-expired' })
    } else if (official) {
      // 声称官方清单里的名字却用了另一把密钥：同名异钥，名单内一方标注「名单内」（§16.5）
      pending.push('GUARD_PUBLISHER_KEY_CONFLICT')
      request.conflict = { fingerprint: official.fingerprint, listed: true }
    } else if (recorded && recorded.fingerprint !== fp) {
      pending.push('GUARD_PUBLISHER_KEY_CONFLICT')
      request.conflict = { fingerprint: recorded.fingerprint, recordedAt: recorded.recordedAt, listed: false }
    } else if (!recorded) {
      pending.push('GUARD_PUBLISHER_UNLISTED')
    }
  }

  // —— 按单元的同意（TBD 10、§5 trusted、TS5；清单内发布者免同意） ——
  if (!inList && (consentCaps.length > 0 || trustedTargets.length > 0)) {
    const c = input.trust.consent
    const covered = !!c && c.archiveHash === input.archiveHash
      && consentCaps.every((x) => c.caps.includes(x)) && trustedTargets.every((x) => c.trustedTargets.includes(x))
    if (!covered) {
      pending.push('GUARD_CONSENT_REQUIRED')
      request.consent = { caps: consentCaps, trustedTargets }
    }
  }

  if (pending.length > 0) return { decision: 'pending', codes: pending, request, grantedCaps, notices }
  return { decision: 'allow', classification: m.kind, grantedCaps, notices }
}
