// guard 判定函数（设计文稿 §15，doc-v1.4.0）。
//
// - 纯函数（G3）：输入 RPM + 待装载对象 + 运行时状态 + 信任快照，输出裁决；不持有、不缓存任何状态。
//   信任快照由装载器在每次判定前经宿主绑定读取一次后传入，guard 不得自行访问信任存储。
// - 三态裁决（G7）：允许／拒绝／待用户裁决；挂起与驱动界面归装载器（G8）。
// - fail-closed（G4）：任何意外、参照缺失一律 GUARD_INDETERMINATE。
// - 启动（装载根结构）与运行（装载四类可变单元）走同一个 judge（§15.2）。

import type { TaggedHash } from '../../../shared/hash'
import { LISTING_LIMIT } from '../../../shared/pack-source'
import { contractCompatible, majorCompatible, parseContract, parseIrRange } from '../../../shared/contract'
import type { BuildChannel, Rpm, RpmSlot } from '../../../shared/rpm'
import { checkPublisherName, relateNames } from '../../../shared/names'
import type { UnitManifest } from '../manifest'
import type { PendingCode, RejectCode } from '../../../shared/codes'
import type { CapDescriptor, ContentFacts, Notice, PendingRequest, SignatureFacts, SigningListView, TrustSnapshot } from '../../../shared/guard-types'
export type { CapDescriptor, ContentFacts, Notice, PendingRequest, SignatureFacts, SigningListView, TrustSnapshot, OfficialPublisher, PublisherRecord, Sensitivity } from '../../../shared/guard-types'

/** 当前框架的剧本 IR 主版本（§12，IR4）。 */
export const IR_CURRENT = 1

/** 预算默认上限（TBD 15，doc-v1.0.0）；单元可声明更小，不可超出。 */
export const DEFAULT_BUDGET = {
  archiveBytes: 1024 * 1024 * 1024,
  fileCount: LISTING_LIMIT,
  fileBytes: 256 * 1024 * 1024,
  ratio: 100,
} as const

/** 必须隔离运行的实现位（§8.9、§10.4、§18 Translate：translate:codec@1 隔离运行）。 */
export const ISOLATED_SLOTS: readonly string[] = ['translate:codec@1']

/** 构成「解码路径」的落点（§19.8 S2，doc-v1.1.0：机制插槽已改名 asset:resolve-decoding）。 */
export const DECODE_PATH_TARGETS: readonly string[] = ['asset:decoder@1', 'asset:variant-producer@1', 'asset:resolve-decoding']

export interface RuntimeState {
  hostCaps: readonly CapDescriptor[]
  /** 实现位 → 已注册的实现名。 */
  takenImplNames: ReadonlyMap<string, ReadonlySet<string>>
  /** 已被某个 Mod 以 @replace 占用的机制插槽。 */
  takenReplace: ReadonlySet<string>
  /** 本数据包要写的条目中已存在者的生效 policy，键为「registry#条目 ID」（附录 D Q43）。 */
  registryPolicies?: ReadonlyMap<string, 'closed' | 'public'>
  takenFlagNamespaces?: ReadonlySet<string>
}

/** 数据包要写入的条目（TBD 7、附录 D Q43）。 */
export interface DataWriteFact {
  registry: string
  id: string
  reservedNs: boolean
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
  /** 数据包 data/ 解析出的写入；其他单元为空。 */
  dataWrites?: readonly DataWriteFact[]
  /** 装载器已核对：本单元是 RPM 登记的内置包，且归档 hash 一致（附录 D Q42）。 */
  builtinPack?: boolean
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

  // —— 安全关键 UI 的保留命名空间（SUI1–SUI3，doc-v1.15.0）：任何单元含 assets/sui/ 下文件即拒绝 ——
  if (content.hasSecureUiAssets) return reject('GUARD_SECURE_UI_OVERRIDE')
  for (const namespace of m.flagNamespaces ?? []) {
    if (namespace === 'core' || namespace === 'sui') return reject('GUARD_POLICY_CLOSED')
    if (!runtime.takenFlagNamespaces) return reject('GUARD_INDETERMINATE')
    if (runtime.takenFlagNamespaces.has(namespace)) return reject('LOADER_MANIFEST_INVALID')
  }

  // —— 分类：写边是区分插件与 Mod 的唯一依据（§1 铁律一）；数据单元在第二问之前即已分流 ——
  const writeTargets = [...m.writes.hooks.map((h) => h.slot), ...m.writes.intercepts, ...m.writes.isolateProvides]
  if (isData) {
    const touched = [...m.registers.map((r) => r.slot), ...writeTargets]
    if (touched.some((t) => DECODE_PATH_TARGETS.includes(t))) return reject('GUARD_DECODE_PATH_FORBIDDEN')
    if (content.hasCode || touched.length > 0 || m.caps.length > 0) return reject('GUARD_CLASSIFICATION_MISMATCH')
    if (m.kind === 'datapack' && content.hasAssets) return reject('GUARD_CLASSIFICATION_MISMATCH')
    if (m.kind === 'resourcepack' && content.hasData) return reject('GUARD_CLASSIFICATION_MISMATCH')
    // —— 数据包落点（TBD 7、附录 D Q43）：只能写 RPM 登记的 registry；保留命名空间与 closed 条目不可写 ——
    for (const w of input.dataWrites ?? []) {
      if (!rpm.registries.some((r) => r.id === w.registry)) return reject('GUARD_SLOT_UNDECLARED')
      if (w.reservedNs) return reject('GUARD_POLICY_CLOSED')
      if (runtime.registryPolicies?.get(`${w.registry}#${w.id}`) === 'closed') return reject('GUARD_POLICY_CLOSED')
    }
  } else {
    if (content.hasData || content.hasAssets) return reject('GUARD_CLASSIFICATION_MISMATCH')
    const computed = writeTargets.length > 0 ? 'mod' : 'plugin'
    if (computed !== m.kind) return reject('GUARD_CLASSIFICATION_MISMATCH')
    // —— 可清理性声明（§20.9、TBD 7，doc-v1.17.0）：代码单元缺失即拒绝（fail-closed） ——
    if (m.persistence === undefined) return reject('GUARD_PERSISTENCE_UNDECLARED')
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
    if (slot.id === 'translate:codec@1' && (m.registers.some((registration) => registration.slot !== slot.id) || writeTargets.length > 0)) {
      return reject('GUARD_ISOLATION_REQUIRED')
    }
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
    // T3 与「只发隔离单元」的能力只给隔离运行单元（TBD 10、附录 D Q52）
    const usable = !!cap && cap.available && ((cap.sensitivity !== 'T3' && cap.isolatedOnly !== true) || input.isolated)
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
  if (content.totalBytes > budget.archiveBytes || content.fileCount > budget.fileCount || content.largestFile > budget.fileBytes
    || (content.largestRatio ?? 0) > budget.ratio) {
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
    // 内置包（附录 D Q42）：归档 hash 与 RPM 登记一致，信任锚同根插件，免 UA 批准；其余判定照常
    const builtin = input.builtinPack === true && isData
    if (!builtin && (!approved || approved.archiveHash !== input.archiveHash)) {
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
