// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Registry 独立持久状态与 CAS 控制器（§15.3 / §16.10，单存储事务管理根水位、安装回执与隔离标记）。

import type {
  InstallReceipt,
  RegistryDigest,
  RegistryHeadDocument,
  RegistryPackageManifestDocument,
  RegistryQuarantinedEntry,
  RegistryRecoveryMarker,
  RegistryRevocationsDocument,
  RegistryRootDocument,
  RegistryStoredRecord,
  RegistryTrustState,
} from '../../shared/registry-types'
import { REGISTRY_ID } from '../../shared/registry-types'
import { canonicalize as hostCanonicalize } from '../../shared/jcs'
import { copyPlainBytes } from './bytes'
import { fail } from './errors'
import { canonicalize, parseStrictJSON } from './json'
import { validateDocument } from './validate'
import {
  acceptCatalogHead,
  acceptRevocationList,
  assertTime,
  type CryptoVerifyOptions,
  verifyManifest,
  verifyRecoveryBaseline,
  verifyReference,
  verifyRoot,
} from './verify'

export const REGISTRY_STATE_LIMITS = Object.freeze({
  maxBytes: 16 * 1024 * 1024,
  maxAttempts: 8,
  maxRoots: 32,
  clockSkewMs: 5 * 60 * 1000,
})

const encoder = new TextEncoder()
const DIGEST = /^sha256:[0-9a-f]{64}$/

export interface RegistryStateStorage {
  load(): Promise<RegistryTrustState | null>
  compareExchange(expected: RegistryTrustState | null, next: RegistryTrustState): Promise<boolean>
}

export interface RegistryRootCandidate {
  readonly root: unknown
  readonly recoveryBaseline?: unknown
}

function freezeJSON<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) freezeJSON(item)
    Object.freeze(value)
  }
  return value
}

export function exactRecord(value: unknown, keys: readonly string[], path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail('STATE_INVALID', '状态字段必须是普通数据对象', path)
  }
  const own = Reflect.ownKeys(value)
  if (own.length !== keys.length || own.some((key) => typeof key !== 'string' || !keys.includes(key))) {
    fail('STATE_INVALID', '状态字段不符合约定', path)
  }
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (!desc || !Object.hasOwn(desc, 'value') || !desc.enumerable) {
      fail('STATE_INVALID', '状态字段不能使用访问器或隐藏属性', `${path}.${key}`)
    }
  }
  return value as Record<string, unknown>
}

function plainObject(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail('STATE_INVALID', '集合字段必须是普通键值对象', path)
  }
  const own = Reflect.ownKeys(value)
  if (own.some((k) => typeof k !== 'string')) fail('STATE_INVALID', '集合字段不允许 Symbol 键', path)
  return value as Record<string, unknown>
}

function safeInteger(value: unknown, minimum: number, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    fail('STATE_INVALID', '需要有界安全整数', path)
  }
  return value
}

function readClock(now: () => number): number {
  const value = now()
  if (!Number.isSafeInteger(value) || value < 0) fail('INVALID_INPUT', '当前时间必须是有效毫秒整数')
  return value
}

function assertClock(state: RegistryTrustState, now: number): void {
  if (now < state.clockHighWater - REGISTRY_STATE_LIMITS.clockSkewMs) {
    fail('CLOCK_ROLLBACK', '本机时间明显早于已记录时间，暂停新的安全状态接受')
  }
}

function documentBudget(kind: string): number {
  return kind === 'root' ? 256 * 1024 : kind === 'catalog-head' ? 32 * 1024 : 8 * 1024 * 1024
}

export function prepareDocument<T = unknown>(input: unknown, kind: string): { readonly document: T; readonly text: string; readonly bytes: number } {
  const maxBytes = documentBudget(kind)
  let doc: unknown
  if (typeof input === 'string') {
    doc = parseStrictJSON(input, { canonical: true, maxBytes })
  } else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    doc = parseStrictJSON(copyPlainBytes(input, maxBytes), { canonical: true, maxBytes })
  } else {
    const text = canonicalize(input, { maxBytes })
    doc = parseStrictJSON(text, { canonical: true, maxBytes })
  }
  validateDocument<T>(doc, { kind })
  const text = canonicalize(doc, { maxBytes })
  return Object.freeze({ document: freezeJSON(doc as T), text, bytes: encoder.encode(text).length })
}

function documentRecord<T>(proof: { readonly document: T; readonly sha256: RegistryDigest; readonly bytes: number; readonly watermark?: { readonly rootVersion: number; readonly sequence: number; readonly sha256: RegistryDigest }; readonly recoveryOnly?: boolean }, metadata = false): RegistryStoredRecord<T> {
  const rec: Record<string, unknown> = {
    document: proof.document,
    sha256: proof.sha256,
    bytes: proof.bytes,
  }
  if (metadata && proof.watermark) {
    rec.watermark = { ...proof.watermark }
  }
  const docType = (proof.document as { signed?: { type?: string } })?.signed?.type
  if (docType === 'revocation-list') {
    rec.recoveryOnly = proof.recoveryOnly === true
  }
  return freezeJSON(rec as unknown as RegistryStoredRecord<T>)
}

function normalizeStoredRecord<T>(input: unknown, kind: 'root' | 'catalog-head' | 'revocation-list', path: string): { record: RegistryStoredRecord<T>; text: string } {
  const metadata = kind !== 'root'
  const revocation = kind === 'revocation-list'
  const fields = metadata ? ['document', 'sha256', 'bytes', 'watermark'] : ['document', 'sha256', 'bytes']
  if (revocation) fields.push('recoveryOnly')
  const rec = exactRecord(input, fields, path)
  if (typeof rec.sha256 !== 'string' || !DIGEST.test(rec.sha256)) fail('STATE_INVALID', '状态摘要格式错误', path)
  const prepared = prepareDocument<T>(rec.document, kind)
  if (rec.bytes !== prepared.bytes) fail('STATE_INVALID', '状态长度与文稿不符', path)
  const output: Record<string, unknown> = { document: prepared.document, sha256: rec.sha256, bytes: prepared.bytes }
  if (revocation) {
    if (typeof rec.recoveryOnly !== 'boolean') fail('STATE_INVALID', '吊销记录必须明确是否仅为恢复基线', path)
    output.recoveryOnly = rec.recoveryOnly
  }
  if (metadata) {
    const wm = exactRecord(rec.watermark, ['rootVersion', 'sequence', 'sha256'], `${path}.watermark`)
    const body = (prepared.document as { signed: { rootVersion: number; sequence: number } }).signed
    if (wm.rootVersion !== body.rootVersion || wm.sequence !== body.sequence || wm.sha256 !== rec.sha256) {
      fail('STATE_INVALID', '外置水位与完整文稿不符', path)
    }
    output.watermark = { rootVersion: body.rootVersion, sequence: body.sequence, sha256: rec.sha256 }
  }
  return { record: freezeJSON(output as unknown as RegistryStoredRecord<T>), text: canonicalize(output) }
}

function normalizeQuarantineEntry(input: unknown, path: string): RegistryQuarantinedEntry {
  const rec = exactRecord(input, ['packageId', 'environment', 'generation', 'ruleIds', 'reason', 'notice', 'quarantinedAt', 'requiresCleanRestart'], path)
  if (typeof rec.packageId !== 'string' || !rec.packageId) fail('STATE_INVALID', '隔离记录包 ID 无效', `${path}.packageId`)
  if (rec.environment !== 'browser' && rec.environment !== 'desktop') fail('STATE_INVALID', '隔离记录环境无效', `${path}.environment`)
  safeInteger(rec.generation, 0, `${path}.generation`)
  if (!Array.isArray(rec.ruleIds) || !rec.ruleIds.every((r) => typeof r === 'string' && r.length > 0)) {
    fail('STATE_INVALID', '隔离规则列表无效', `${path}.ruleIds`)
  }
  if (typeof rec.reason !== 'string' || typeof rec.notice !== 'string') fail('STATE_INVALID', '隔离说明无效', path)
  safeInteger(rec.quarantinedAt, 0, `${path}.quarantinedAt`)
  if (typeof rec.requiresCleanRestart !== 'boolean') fail('STATE_INVALID', '隔离重启标记无效', `${path}.requiresCleanRestart`)
  return freezeJSON(rec as unknown as RegistryQuarantinedEntry)
}

export function normalizeRegistryState(input: unknown): Readonly<{ state: RegistryTrustState; canonical: string }> {
  const obj = exactRecord(
    input,
    ['format', 'registry', 'revision', 'securityEpoch', 'clockHighWater', 'root', 'catalog', 'revocations', 'lastRecovery', 'manifests', 'receipts', 'previousReceipts', 'quarantined'],
    '$',
  )
  if (obj.format !== 1 || obj.registry !== REGISTRY_ID) fail('STATE_INVALID', '不是本 Registry 的状态')
  const revision = safeInteger(obj.revision, 1, '$.revision')
  const securityEpoch = safeInteger(obj.securityEpoch, 1, '$.securityEpoch')
  const clockHighWater = safeInteger(obj.clockHighWater, 0, '$.clockHighWater')
  const root = normalizeStoredRecord<RegistryRootDocument>(obj.root, 'root', '$.root')
  const catalog = obj.catalog === null ? null : normalizeStoredRecord<RegistryHeadDocument>(obj.catalog, 'catalog-head', '$.catalog')
  const revocations = obj.revocations === null ? null : normalizeStoredRecord<RegistryRevocationsDocument>(obj.revocations, 'revocation-list', '$.revocations')
  const rootVer = root.record.document.signed.version

  for (const [item, floor] of [
    [catalog, root.record.document.signed.minCatalogSequence],
    [revocations, root.record.document.signed.minRevocationSequence],
  ] as const) {
    if (item && item.record.watermark!.rootVersion > rootVer) fail('STATE_INVALID', '在线文稿来自尚未接受的未来根')
    if (item && item.record.watermark!.rootVersion === rootVer && item.record.watermark!.sequence < floor) {
      fail('STATE_INVALID', '当前根的已接受文稿不能低于该根下限')
    }
  }

  let lastRecovery: RegistryRecoveryMarker | null = null
  if (obj.lastRecovery !== null) {
    const lr = exactRecord(obj.lastRecovery, ['rootVersion', 'rootSha256', 'baselineSha256'], '$.lastRecovery')
    const lrVer = safeInteger(lr.rootVersion, 1, '$.lastRecovery.rootVersion')
    if (lrVer > rootVer || typeof lr.rootSha256 !== 'string' || typeof lr.baselineSha256 !== 'string' ||
        !DIGEST.test(lr.rootSha256) || !DIGEST.test(lr.baselineSha256)) {
      fail('STATE_INVALID', '恢复标记无效')
    }
    if (!revocations || revocations.record.watermark!.rootVersion < lrVer ||
        (catalog && catalog.record.watermark!.rootVersion < lrVer)) {
      fail('STATE_INVALID', '恢复后不能重现旧根下的在线状态')
    }
    if (rootVer === lrVer && (!root.record.document.signed.recoveryRevocations ||
        lr.rootSha256 !== root.record.sha256 ||
        lr.baselineSha256 !== root.record.document.signed.recoveryRevocations.sha256)) {
      fail('STATE_INVALID', '恢复标记与当前恢复根不一致')
    }
    lastRecovery = { rootVersion: lrVer, rootSha256: lr.rootSha256 as RegistryDigest, baselineSha256: lr.baselineSha256 as RegistryDigest }
  }

  if (root.record.document.signed.recoveryRevocations &&
      (!lastRecovery || lastRecovery.rootVersion !== rootVer || lastRecovery.rootSha256 !== root.record.sha256 ||
       lastRecovery.baselineSha256 !== root.record.document.signed.recoveryRevocations.sha256)) {
    fail('STATE_INVALID', '当前恢复根缺少完整的原子恢复标记')
  }
  if (root.record.document.signed.recoveryRevocations && revocations &&
      revocations.record.watermark!.sequence === root.record.document.signed.minRevocationSequence &&
      revocations.record.sha256 !== lastRecovery!.baselineSha256) {
    fail('STATE_INVALID', '恢复初始序号必须保留根固定的完整基线')
  }
  if (revocations?.record.recoveryOnly &&
      (!lastRecovery || lastRecovery.rootVersion !== revocations.record.watermark!.rootVersion ||
       lastRecovery.baselineSha256 !== revocations.record.sha256)) {
    fail('STATE_INVALID', '仅恢复吊销记录必须绑定已提交的恢复标记')
  }

  const manifestsRaw = plainObject(obj.manifests, '$.manifests')
  const manifests: Record<RegistryDigest, RegistryPackageManifestDocument> = {}
  for (const [k, v] of Object.entries(manifestsRaw)) {
    if (!DIGEST.test(k)) fail('STATE_INVALID', '缓存清单键值须为 SHA-256 摘要', '$.manifests')
    manifests[k as RegistryDigest] = prepareDocument<RegistryPackageManifestDocument>(v, 'manifest').document
  }

  const receiptsRaw = plainObject(obj.receipts, '$.receipts')
  const receipts: Record<string, InstallReceipt> = {}
  for (const [k, v] of Object.entries(receiptsRaw)) {
    const validated = validateDocument<InstallReceipt>(v, { kind: 'install-receipt' })
    if (validated.packageId !== k) fail('STATE_INVALID', '回执键与 packageId 不一致', `$.receipts.${k}`)
    receipts[k] = validated
  }

  const previousReceiptsRaw = plainObject(obj.previousReceipts, '$.previousReceipts')
  const previousReceipts: Record<string, InstallReceipt> = {}
  for (const [k, v] of Object.entries(previousReceiptsRaw)) {
    const validated = validateDocument<InstallReceipt>(v, { kind: 'install-receipt' })
    if (validated.packageId !== k) fail('STATE_INVALID', '回滚回执键与 packageId 不一致', `$.previousReceipts.${k}`)
    previousReceipts[k] = validated
  }

  const quarantinedRaw = plainObject(obj.quarantined, '$.quarantined')
  const quarantined: Record<string, RegistryQuarantinedEntry> = {}
  for (const [k, v] of Object.entries(quarantinedRaw)) {
    const q = normalizeQuarantineEntry(v, `$.quarantined.${k}`)
    if (q.packageId !== k) fail('STATE_INVALID', '隔离键与 packageId 不一致', `$.quarantined.${k}`)
    quarantined[k] = q
  }

  const state = freezeJSON<RegistryTrustState>({
    format: 1,
    registry: REGISTRY_ID,
    revision,
    securityEpoch,
    clockHighWater,
    root: root.record,
    catalog: catalog?.record ?? null,
    revocations: revocations?.record ?? null,
    lastRecovery,
    manifests,
    receipts,
    previousReceipts,
    quarantined,
  })
  const canonical = hostCanonicalize(state)
  if (encoder.encode(canonical).length > REGISTRY_STATE_LIMITS.maxBytes) fail('STATE_LIMIT', '完整 Registry 状态超过 16 MiB')
  return Object.freeze({ state, canonical })
}

export async function verifyStateIntegrity(state: RegistryTrustState, crypto: CryptoVerifyOptions): Promise<RegistryTrustState> {
  for (const record of [state.root, state.catalog, state.revocations]) {
    if (record) {
      await verifyReference(encoder.encode(canonicalize(record.document)), {
        sha256: record.sha256,
        bytes: record.bytes,
      }, crypto)
    }
  }
  return state
}

function nextState(previous: RegistryTrustState, patch: Partial<RegistryTrustState>, now: number, bumpSecurityEpoch = false): RegistryTrustState {
  if (previous.revision === Number.MAX_SAFE_INTEGER || previous.securityEpoch === Number.MAX_SAFE_INTEGER) {
    fail('STATE_REVISION_EXHAUSTED', '状态版本已达安全整数上限')
  }
  return normalizeRegistryState({
    ...previous,
    ...patch,
    revision: previous.revision + 1,
    securityEpoch: bumpSecurityEpoch ? previous.securityEpoch + 1 : previous.securityEpoch,
    clockHighWater: Math.max(previous.clockHighWater, now),
  }).state
}

function pruneUnreferencedManifests(
  manifests: Readonly<Record<RegistryDigest, RegistryPackageManifestDocument>>,
  receipts: Readonly<Record<string, InstallReceipt>>,
  previousReceipts: Readonly<Record<string, InstallReceipt>>,
): Record<RegistryDigest, RegistryPackageManifestDocument> {
  const keep = new Set<string>()
  for (const group of [receipts, previousReceipts]) {
    for (const r of Object.values(group)) {
      for (const node of r.graph) keep.add(node.manifest.sha256)
    }
  }
  const out: Record<RegistryDigest, RegistryPackageManifestDocument> = {}
  for (const [k, v] of Object.entries(manifests)) {
    if (keep.has(k)) out[k as RegistryDigest] = v
  }
  return out
}

function parseRootCandidates(inputs: readonly RegistryRootCandidate[]) {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > REGISTRY_STATE_LIMITS.maxRoots) {
    fail('INVALID_INPUT', '根链必须包含 1 至 32 个连续候选')
  }
  let bytes = 0
  const copies: Array<{ readonly root: RegistryRootDocument; readonly baseline?: RegistryRevocationsDocument }> = []
  for (let i = 0; i < inputs.length; i++) {
    const item = inputs[i]!
    const hasBaseline = item.recoveryBaseline !== undefined
    const root = prepareDocument<RegistryRootDocument>(item.root, 'root')
    const baseline = hasBaseline ? prepareDocument<RegistryRevocationsDocument>(item.recoveryBaseline, 'revocation-list') : undefined
    bytes += root.bytes + (baseline?.bytes ?? 0)
    if (bytes > REGISTRY_STATE_LIMITS.maxBytes) fail('STATE_LIMIT', '单次根链准备超过 16 MiB')
    copies.push(Object.freeze({ root: root.document, ...(baseline ? { baseline: baseline.document } : {}) }))
  }
  return Object.freeze(copies)
}

export interface RegistryTrustControllerOptions {
  readonly anchor: RegistryRootDocument | unknown
  readonly storage: RegistryStateStorage
  readonly crypto?: CryptoVerifyOptions
  readonly retiredApprovals?: readonly unknown[]
  readonly now?: () => number
}

export function createRegistryTrust(options: RegistryTrustControllerOptions) {
  const anchor = prepareDocument<RegistryRootDocument>(options.anchor, 'root')
  const storage = options.storage
  if (!storage || typeof storage.load !== 'function' || typeof storage.compareExchange !== 'function') {
    fail('INVALID_INPUT', '需要真实比较后保存的 Registry 存储')
  }
  const nowFn = options.now ?? Date.now
  const cryptoOpts: CryptoVerifyOptions = Object.freeze({
    ...(options.crypto?.subtle !== undefined ? { subtle: options.crypto.subtle } : {}),
    ...(options.crypto?.fallback !== undefined ? { fallback: options.crypto.fallback } : {}),
  })

  async function readState(): Promise<RegistryTrustState> {
    for (let attempt = 0; attempt < REGISTRY_STATE_LIMITS.maxAttempts; attempt++) {
      const raw = await storage.load()
      if (raw !== null) {
        const state = normalizeRegistryState(raw).state
        const version = state.root.document.signed.version
        if (version < anchor.document.signed.version ||
            (version === anchor.document.signed.version && prepareDocument(state.root.document, 'root').text !== anchor.text)) {
          fail('STATE_ANCHOR_MISMATCH', '持久状态与配置的可信锚冲突；不能自动重置')
        }
        return verifyStateIntegrity(state, cryptoOpts)
      }
      if (anchor.document.signed.recoveryRevocations) {
        fail('RECOVERY_REQUIRED', '首次启动的恢复根必须同时取得并原子接受基线')
      }
      const started = readClock(nowFn)
      const proof = await verifyRoot(anchor.document, {
        ...cryptoOpts,
        trustedRoot: anchor.document,
        now: started,
        allowExpiredIntermediate: true,
      })
      const observed = readClock(nowFn)
      if (observed < started - REGISTRY_STATE_LIMITS.clockSkewMs) fail('CLOCK_ROLLBACK', '初始化期间本机时间明显回拨')
      assertTime(proof.document.signed, observed, Number.POSITIVE_INFINITY, true)
      const initial = normalizeRegistryState({
        format: 1,
        registry: REGISTRY_ID,
        revision: 1,
        securityEpoch: 1,
        clockHighWater: Math.max(started, observed),
        root: documentRecord(proof),
        catalog: null,
        revocations: null,
        lastRecovery: null,
        manifests: {},
        receipts: {},
        previousReceipts: {},
        quarantined: {},
      }).state
      if (await storage.compareExchange(null, initial)) return initial
    }
    fail('STATE_CONFLICT', '初始化竞争超过重试预算，请重新读取')
  }

  async function observe(): Promise<{ readonly state: RegistryTrustState; readonly time: number }> {
    for (let attempt = 0; attempt < REGISTRY_STATE_LIMITS.maxAttempts; attempt++) {
      const state = await readState()
      const time = readClock(nowFn)
      if (time < state.clockHighWater - REGISTRY_STATE_LIMITS.clockSkewMs || time <= state.clockHighWater) {
        return { state, time }
      }
      const next = nextState(state, {}, time, false)
      if (await storage.compareExchange(state, next)) {
        const completedAt = readClock(nowFn)
        if (completedAt > next.clockHighWater + REGISTRY_STATE_LIMITS.clockSkewMs) continue
        return { state: next, time: completedAt }
      }
    }
    fail('STATE_CONFLICT', '安全时间观察竞争超过重试预算，请重试')
  }

  async function mutate(
    preparePatch: (previous: RegistryTrustState, started: number) => Promise<{
      readonly patch: Partial<RegistryTrustState>
      readonly bumpSecurityEpoch?: boolean
      readonly check: (at: number) => void
    }>,
  ): Promise<RegistryTrustState> {
    for (let attempt = 0; attempt < REGISTRY_STATE_LIMITS.maxAttempts; attempt++) {
      const previous = await readState()
      const started = readClock(nowFn)
      assertClock(previous, started)
      const candidate = await preparePatch(previous, started)
      const committedAt = readClock(nowFn)
      assertClock(previous, committedAt)
      if (committedAt < started - REGISTRY_STATE_LIMITS.clockSkewMs) fail('CLOCK_ROLLBACK', '验证期间本机时间明显回拨')
      candidate.check(committedAt)
      const next = nextState(previous, candidate.patch, Math.max(started, committedAt), candidate.bumpSecurityEpoch === true)
      if (await storage.compareExchange(previous, next)) {
        const completedAt = readClock(nowFn)
        assertClock(next, completedAt)
        if (completedAt > next.clockHighWater + REGISTRY_STATE_LIMITS.clockSkewMs) {
          const observed = await observe()
          assertClock(observed.state, observed.time)
          candidate.check(observed.time)
          return observed.state
        }
        candidate.check(completedAt)
        return next
      }
    }
    fail('STATE_CONFLICT', '安全状态竞争超过重试预算，请重新取得当前状态')
  }

  return Object.freeze({
    async snapshot(): Promise<RegistryTrustState> {
      const { state, time } = await observe()
      assertClock(state, time)
      return state
    },

    async status() {
      const { state, time } = await observe()
      const reasons: string[] = []
      if (time < state.clockHighWater - REGISTRY_STATE_LIMITS.clockSkewMs) reasons.push('CLOCK_ROLLBACK')
      const root = state.root.document.signed
      const checkTime = (body: { readonly issuedAt: string; readonly expiresAt: string }, label: string, lifetime: number) => {
        try {
          assertTime(body, time, lifetime)
        } catch (error) {
          const code = error && typeof error === 'object' && 'code' in error ? (error as { code: string }).code : ''
          reasons.push(label + (code === 'METADATA_EXPIRED' ? '_EXPIRED' : '_TIME_INVALID'))
        }
      }
      checkTime(root, 'ROOT', Number.POSITIVE_INFINITY)
      for (const [record, label, lifetime, floor] of [
        [state.catalog, 'CATALOG', 24 * 60 * 60 * 1000, root.minCatalogSequence],
        [state.revocations, 'REVOCATIONS', 6 * 60 * 60 * 1000, root.minRevocationSequence],
      ] as const) {
        if (!record) { reasons.push(`${label}_MISSING`); continue }
        const body = record.document.signed
        if (body.rootVersion !== root.version) reasons.push(`${label}_ROOT_MISMATCH`)
        if (body.sequence < floor) reasons.push(`${label}_BELOW_FLOOR`)
        checkTime(body, label, lifetime)
      }
      if (state.revocations?.recoveryOnly) reasons.push('REVOCATIONS_RECOVERY_ONLY')
      if (state.catalog?.document.signed.rootVersion === root.version && state.revocations &&
          state.revocations.document.signed.sequence < state.catalog.document.signed.minRevocationSequence) {
        reasons.push('REVOCATIONS_BELOW_CATALOG_FLOOR')
      }
      return freezeJSON({
        metadataReady: reasons.length === 0,
        reasons,
        revision: state.revision,
        securityEpoch: state.securityEpoch,
        rootVersion: root.version,
        observedAt: time,
        clockHighWater: state.clockHighWater,
      })
    },

    async acceptCatalog(input: unknown): Promise<RegistryTrustState> {
      const candidate = prepareDocument<RegistryHeadDocument>(input, 'catalog-head').document
      return mutate(async (previous, time) => {
        const root = previous.root.document
        const proof = await acceptCatalogHead(candidate, {
          ...cryptoOpts,
          trustedRoot: root,
          now: time,
          previous: previous.catalog?.document,
        })
        return {
          patch: { catalog: documentRecord(proof, true) },
          check: (at) => {
            assertTime(root.signed, at)
            assertTime(proof.document.signed, at, 24 * 60 * 60 * 1000)
          },
        }
      })
    },

    async acceptRevocations(input: unknown): Promise<RegistryTrustState> {
      const candidate = prepareDocument<RegistryRevocationsDocument>(input, 'revocation-list').document
      return mutate(async (previous, time) => {
        const root = previous.root.document
        const catalog = previous.catalog?.document.signed
        const proof = await acceptRevocationList(candidate, {
          ...cryptoOpts,
          trustedRoot: root,
          now: time,
          previous: previous.revocations?.document,
          minSequence: catalog?.rootVersion === root.signed.version ? catalog.minRevocationSequence : 0,
        })
        const changedRules = (previous.revocations?.document.signed.entries.length ?? 0) !== proof.document.signed.entries.length
        return {
          patch: { revocations: documentRecord(proof, true) },
          bumpSecurityEpoch: changedRules,
          check: (at) => {
            assertTime(root.signed, at)
            assertTime(proof.document.signed, at, 6 * 60 * 60 * 1000)
          },
        }
      })
    },

    async acceptRoots(inputs: readonly RegistryRootCandidate[]): Promise<RegistryTrustState> {
      const candidates = parseRootCandidates(inputs)
      return mutate(async (previous, time) => {
        let nextRoot = previous.root
        let nextCatalog = previous.catalog
        let nextRevocations = previous.revocations
        let nextRecovery = previous.lastRecovery
        for (let i = 0; i < candidates.length; i++) {
          const candidate = candidates[i]!
          const proof = await verifyRoot(candidate.root, {
            ...cryptoOpts,
            trustedRoot: nextRoot.document,
            now: time,
            allowExpiredIntermediate: i < candidates.length - 1,
          })
          if (proof.recoveryRequired) {
            if (!candidate.baseline) fail('RECOVERY_REQUIRED', '恢复根必须随附精确基线才能提交')
            const baseline = await verifyRecoveryBaseline(candidate.baseline, {
              ...cryptoOpts,
              trustedRoot: proof.document,
              now: time,
            })
            nextCatalog = null
            nextRevocations = documentRecord(baseline, true)
            nextRecovery = {
              rootVersion: proof.document.signed.version,
              rootSha256: proof.sha256,
              baselineSha256: baseline.sha256,
            }
          } else if (candidate.baseline) {
            if (proof.transition !== 'anchor' || !proof.document.signed.recoveryRevocations) {
              fail('RECOVERY_INVALID', '没有对应根恢复授权的多余基线')
            }
            await verifyRecoveryBaseline(candidate.baseline, {
              ...cryptoOpts,
              trustedRoot: proof.document,
              now: time,
            })
          }
          nextRoot = documentRecord(proof)
        }
        return {
          patch: { root: nextRoot, catalog: nextCatalog, revocations: nextRevocations, lastRecovery: nextRecovery },
          bumpSecurityEpoch: true,
          check: (at) => assertTime(nextRoot.document.signed, at),
        }
      })
    },

    async commitInstall(params: {
      readonly expectedEpoch: number
      readonly receipt: InstallReceipt
      readonly previousReceipt: InstallReceipt | null
      readonly manifests: Readonly<Record<RegistryDigest, RegistryPackageManifestDocument>>
      readonly retiredApprovals?: readonly unknown[]
      readonly clearedQuarantineIds?: readonly string[]
    }): Promise<RegistryTrustState> {
      const validatedReceipt = validateDocument<InstallReceipt>(params.receipt, { kind: 'install-receipt' })
      return mutate(async (previous, time) => {
        if (previous.securityEpoch !== params.expectedEpoch) {
          fail('PERMISSION_DENIED', '安装事务期间安全代次已变化，请重新确认安装')
        }
        const verifiedManifests: Record<RegistryDigest, RegistryPackageManifestDocument> = { ...previous.manifests }
        for (const [sha, doc] of Object.entries(params.manifests)) {
          const checked = await verifyManifest(doc, {
            ...cryptoOpts,
            trustedRoot: previous.root.document,
            retiredApprovals: params.retiredApprovals ?? options.retiredApprovals,
            now: time,
          })
          if (checked.sha256 !== sha) fail('HASH_MISMATCH', '待提交回执携带的清单摘要不匹配')
          verifiedManifests[checked.sha256] = checked.document
        }
        const nextReceipts: Record<string, InstallReceipt> = {
          ...previous.receipts,
          [validatedReceipt.packageId]: validatedReceipt,
        }
        const nextPrevious: Record<string, InstallReceipt> = { ...previous.previousReceipts }
        if (params.previousReceipt) {
          nextPrevious[validatedReceipt.packageId] = validateDocument<InstallReceipt>(params.previousReceipt, { kind: 'install-receipt' })
        }
        const nextQuarantined: Record<string, RegistryQuarantinedEntry> = { ...previous.quarantined }
        for (const id of params.clearedQuarantineIds ?? []) delete nextQuarantined[id]
        delete nextQuarantined[validatedReceipt.packageId]

        const prunedManifests = pruneUnreferencedManifests(verifiedManifests, nextReceipts, nextPrevious)
        return {
          patch: {
            receipts: nextReceipts,
            previousReceipts: nextPrevious,
            quarantined: nextQuarantined,
            manifests: prunedManifests,
          },
          bumpSecurityEpoch: true,
          check: () => {},
        }
      })
    },

    async quarantinePackages(entries: readonly RegistryQuarantinedEntry[]): Promise<RegistryTrustState> {
      if (entries.length === 0) return readState()
      return mutate(async (previous) => {
        const nextReceipts = { ...previous.receipts }
        const nextPrevious = { ...previous.previousReceipts }
        const nextQuarantined = { ...previous.quarantined }
        for (const entry of entries) {
          const clean = normalizeQuarantineEntry(entry, '$.quarantined[]')
          nextQuarantined[clean.packageId] = clean
          delete nextReceipts[clean.packageId]
          delete nextPrevious[clean.packageId]
        }
        return {
          patch: {
            receipts: nextReceipts,
            previousReceipts: nextPrevious,
            quarantined: nextQuarantined,
            manifests: pruneUnreferencedManifests(previous.manifests, nextReceipts, nextPrevious),
          },
          bumpSecurityEpoch: true,
          check: () => {},
        }
      })
    },

    async commitUninstall(params: {
      readonly ids: readonly string[]
      readonly expectedEpoch: number
    }): Promise<RegistryTrustState> {
      return mutate(async (previous) => {
        if (previous.securityEpoch !== params.expectedEpoch) {
          fail('PERMISSION_DENIED', '卸载事务期间安全代次已变化，请重新确认卸载')
        }
        const nextReceipts = { ...previous.receipts }
        const nextPrevious = { ...previous.previousReceipts }
        const nextQuarantined = { ...previous.quarantined }
        for (const id of params.ids) {
          delete nextReceipts[id]
          delete nextPrevious[id]
          delete nextQuarantined[id]
        }
        return {
          patch: {
            receipts: nextReceipts,
            previousReceipts: nextPrevious,
            quarantined: nextQuarantined,
            manifests: pruneUnreferencedManifests(previous.manifests, nextReceipts, nextPrevious),
          },
          bumpSecurityEpoch: true,
          check: () => {},
        }
      })
    },
  })
}
