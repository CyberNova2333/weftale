// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// §28 Phase 4 云存档宿主契约、离线队列、确定性冲突裁决、跨端存档包互通与 TBD 22 孤儿删除传播纯逻辑（Q123）。
import { toBytes } from '../../shared/bytes'
import { sha256, isTaggedHash } from '../../shared/hash'
import { canonicalize } from '../../shared/jcs'
import { blockId, blockLocation, checkSlot, copyProvenance, copySaveRecord, defaultProvenanceSummary, type Provenance, type SaveRecord } from './data'

export const SAVE_BUNDLE_FORMAT = 1 as const
export const SAVE_BUNDLE_KIND = 'weftale-save-bundle' as const
export const CLOUD_META_SCHEMA = 1 as const

export type CloudConflictResolution = 'keep-local' | 'use-remote' | 'keep-both'
export type SyncOpKind = 'upsert' | 'remove' | 'orphan-tombstone'
export type RemoteTombstoneStatus = 'pending-confirm' | 'ignored' | 'applied'

export interface CloudDeviceMeta {
  readonly schema: 1
  readonly deviceId: string
  readonly cursor: string
  readonly lastSyncedAt: number
  readonly lastError: string
  readonly nextSeq: number
  readonly purgeEpoch: number
}

export interface SlotSyncState {
  readonly slot: string
  readonly localRevision: number
  readonly baseRevision: number
  readonly digest: string
  readonly updatedAt: number
  readonly dirty: boolean
  readonly deleted: boolean
}

export interface OrphanPurgeTombstone {
  readonly id: string
  readonly unitId: string
  readonly namespace: string
  readonly blockId: string
  readonly slot: string
  readonly deletedAt: number
  readonly epoch: number
  readonly deviceId: string
  readonly status?: RemoteTombstoneStatus
}

export interface SyncQueueEntry {
  readonly seq: number
  readonly kind: SyncOpKind
  readonly slot: string
  readonly revision: number
  readonly digest: string
  readonly queuedAt: number
  readonly record?: SaveRecord
  readonly tombstone?: OrphanPurgeTombstone
}

export interface RemoteSaveSnapshot {
  readonly slot: string
  readonly revision: number
  readonly digest: string
  readonly updatedAt: number
  readonly deleted: boolean
  readonly record?: SaveRecord
  readonly deviceId?: string
}

export interface CloudConflictRecord {
  readonly slot: string
  readonly detectedAt: number
  readonly baseRevision: number
  readonly local: {
    readonly revision: number
    readonly digest: string
    readonly updatedAt: number
    readonly deleted: boolean
    readonly record?: SaveRecord
  }
  readonly remote: RemoteSaveSnapshot
  readonly orderKey: string
}

export interface SaveCloudTransport {
  pull(since?: { cursor?: string }): Promise<{
    slots: readonly RemoteSaveSnapshot[]
    tombstones?: readonly OrphanPurgeTombstone[]
    cursor?: string
  }>
  push(batch: {
    operations: readonly SyncQueueEntry[]
    tombstones?: readonly OrphanPurgeTombstone[]
    deviceId: string
  }): Promise<{
    accepted: readonly { slot: string; seq: number; revision: number; digest: string }[]
    conflicts?: readonly RemoteSaveSnapshot[]
    cursor?: string
  }>
}

export interface SaveBundle {
  readonly format: 1
  readonly bundle: 'weftale-save-bundle'
  readonly exportedAt: number
  readonly hostKind?: string
  readonly digest: string
  readonly records: readonly SaveRecord[]
  readonly provenances?: readonly Provenance[]
  readonly tombstones?: readonly OrphanPurgeTombstone[]
}

export interface CloudStatusSnapshot {
  readonly connected: boolean
  readonly backendName?: string
  readonly deviceId: string
  readonly lastSyncedAt: number
  readonly cursor: string
  readonly queuedCount: number
  readonly conflictCount: number
  readonly pendingTombstoneCount: number
  readonly lastError?: string
}

export interface SyncOutcome {
  readonly status: 'synced' | 'offline' | 'conflict' | 'error'
  readonly pushed: number
  readonly pulled: number
  readonly conflicts: number
  readonly orphanTombstonesQueued: number
  readonly remoteTombstonesPending: number
  readonly ignoredClaimedTombstones: number
  readonly syncedAt: number
  readonly error?: string
}

export interface ConflictResolveResult {
  readonly slot: string
  readonly resolution: CloudConflictResolution
  readonly copySlot?: string
  readonly conflictResolved: true
}

export interface ImportBundleResult {
  readonly importedSlots: readonly string[]
  readonly skippedSlots: readonly string[]
  readonly copySlots: readonly string[]
  readonly conflicts: readonly CloudConflictRecord[]
}

export type SyncDecision = 'up-to-date' | 'accept-remote' | 'converged' | 'push-local' | 'conflict' | 'no-remote'

const STABLE_ID = /^[a-z0-9][a-z0-9.-]{2,127}$/
const NAMESPACE_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/
const safeInt = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min

export function newCloudDeviceId(): string {
  return `dev-${crypto.randomUUID()}`
}

export function createDefaultCloudMeta(deviceId = newCloudDeviceId()): CloudDeviceMeta {
  return {
    schema: CLOUD_META_SCHEMA,
    deviceId,
    cursor: '',
    lastSyncedAt: 0,
    lastError: '',
    nextSeq: 1,
    purgeEpoch: 0,
  }
}

export function copyCloudMeta(input: unknown): CloudDeviceMeta {
  if (input === undefined) return createDefaultCloudMeta()
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('云同步设备元数据损坏')
  const raw = input as Record<string, unknown>
  if (raw.schema !== CLOUD_META_SCHEMA
    || typeof raw.deviceId !== 'string' || !raw.deviceId || raw.deviceId.length > 128
    || typeof raw.cursor !== 'string' || raw.cursor.length > 512
    || !safeInt(raw.lastSyncedAt)
    || typeof raw.lastError !== 'string' || raw.lastError.length > 512
    || !safeInt(raw.nextSeq, 1)
    || !safeInt(raw.purgeEpoch)) {
    throw new Error('云同步设备元数据损坏或格式不受支持')
  }
  return {
    schema: CLOUD_META_SCHEMA,
    deviceId: raw.deviceId,
    cursor: raw.cursor,
    lastSyncedAt: raw.lastSyncedAt,
    lastError: raw.lastError,
    nextSeq: raw.nextSeq,
    purgeEpoch: raw.purgeEpoch,
  }
}

export function copySlotSyncState(input: unknown): SlotSyncState {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('槽位同步状态损坏')
  const raw = input as Record<string, unknown>
  checkSlot(raw.slot as string)
  if (!safeInt(raw.localRevision) || !safeInt(raw.baseRevision)
    || typeof raw.digest !== 'string' || (raw.digest !== '' && !isTaggedHash(raw.digest))
    || !safeInt(raw.updatedAt) || typeof raw.dirty !== 'boolean' || typeof raw.deleted !== 'boolean') {
    throw new Error('槽位同步状态损坏或字段非法')
  }
  return {
    slot: raw.slot as string,
    localRevision: raw.localRevision,
    baseRevision: raw.baseRevision,
    digest: raw.digest,
    updatedAt: raw.updatedAt,
    dirty: raw.dirty,
    deleted: raw.deleted,
  }
}

export function copyOrphanTombstone(input: unknown): OrphanPurgeTombstone {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('孤儿清理同步墓碑损坏')
  const raw = input as Record<string, unknown>
  checkSlot(raw.slot as string)
  if (typeof raw.id !== 'string' || !raw.id || raw.id.length > 160
    || typeof raw.unitId !== 'string' || !STABLE_ID.test(raw.unitId)
    || typeof raw.namespace !== 'string' || !NAMESPACE_RE.test(raw.namespace)
    || typeof raw.blockId !== 'string'
    || !safeInt(raw.deletedAt) || !safeInt(raw.epoch, 1)
    || typeof raw.deviceId !== 'string' || !raw.deviceId || raw.deviceId.length > 128) {
    throw new Error('孤儿清理同步墓碑字段非法')
  }
  const [, blockSlot, blockNs] = blockLocation(raw.blockId)
  if (blockSlot !== raw.slot || blockNs !== raw.namespace) throw new Error('孤儿清理同步墓碑与数据块定位不符')
  if (raw.status !== undefined && raw.status !== 'pending-confirm' && raw.status !== 'ignored' && raw.status !== 'applied') {
    throw new Error('孤儿清理同步墓碑状态非法')
  }
  return {
    id: raw.id,
    unitId: raw.unitId,
    namespace: raw.namespace,
    blockId: raw.blockId,
    slot: raw.slot as string,
    deletedAt: raw.deletedAt,
    epoch: raw.epoch,
    deviceId: raw.deviceId,
    ...(raw.status !== undefined ? { status: raw.status } : {}),
  }
}

export function copySyncQueueEntry(input: unknown): SyncQueueEntry {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('离线同步队列条目损坏')
  const raw = input as Record<string, unknown>
  checkSlot(raw.slot as string)
  if (!safeInt(raw.seq, 1)
    || (raw.kind !== 'upsert' && raw.kind !== 'remove' && raw.kind !== 'orphan-tombstone')
    || !safeInt(raw.revision)
    || typeof raw.digest !== 'string' || (raw.digest !== '' && !isTaggedHash(raw.digest))
    || !safeInt(raw.queuedAt)) {
    throw new Error('离线同步队列条目字段非法')
  }
  const record = raw.record !== undefined ? copySaveRecord(raw.record) : undefined
  if (record && record.slot !== raw.slot) throw new Error('离线同步队列存档记录与槽位不符')
  const tombstone = raw.tombstone !== undefined ? copyOrphanTombstone(raw.tombstone) : undefined
  if (raw.kind === 'upsert' && !record) throw new Error('upsert 队列项缺少存档正文')
  if (raw.kind === 'orphan-tombstone' && !tombstone) throw new Error('tombstone 队列项缺少墓碑正文')
  return {
    seq: raw.seq,
    kind: raw.kind,
    slot: raw.slot as string,
    revision: raw.revision,
    digest: raw.digest,
    queuedAt: raw.queuedAt,
    ...(record ? { record } : {}),
    ...(tombstone ? { tombstone } : {}),
  }
}

export function copyRemoteSaveSnapshot(input: unknown): RemoteSaveSnapshot {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('远端存档快照损坏')
  const raw = input as Record<string, unknown>
  checkSlot(raw.slot as string)
  if (!safeInt(raw.revision, 1) || !safeInt(raw.updatedAt) || typeof raw.deleted !== 'boolean') {
    throw new Error('远端存档快照元数据非法')
  }
  const record = raw.record !== undefined ? copySaveRecord(raw.record) : undefined
  if (!raw.deleted && !record) throw new Error('未删除的远端存档快照缺少正文')
  if (record && record.slot !== raw.slot) throw new Error('远端存档快照正文与槽位不符')
  if (typeof raw.digest !== 'string' || (raw.digest !== '' && !isTaggedHash(raw.digest))) {
    throw new Error('远端存档快照摘要非法')
  }
  return {
    slot: raw.slot as string,
    revision: raw.revision,
    digest: raw.digest,
    updatedAt: raw.updatedAt,
    deleted: raw.deleted,
    ...(record ? { record } : {}),
    ...(typeof raw.deviceId === 'string' && raw.deviceId ? { deviceId: raw.deviceId } : {}),
  }
}

export function copyCloudConflictRecord(input: unknown): CloudConflictRecord {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('云存档冲突记录损坏')
  const raw = input as Record<string, unknown>
  checkSlot(raw.slot as string)
  const local = raw.local as Record<string, unknown> | undefined
  if (!safeInt(raw.detectedAt) || !safeInt(raw.baseRevision) || !local || typeof local !== 'object'
    || !safeInt(local.revision) || typeof local.digest !== 'string'
    || !safeInt(local.updatedAt) || typeof local.deleted !== 'boolean'
    || typeof raw.orderKey !== 'string' || !raw.orderKey) {
    throw new Error('云存档冲突记录字段非法')
  }
  const localRecord = local.record !== undefined ? copySaveRecord(local.record) : undefined
  const remote = copyRemoteSaveSnapshot(raw.remote)
  if (remote.slot !== raw.slot) throw new Error('云存档冲突记录与远端槽位不符')
  return {
    slot: raw.slot as string,
    detectedAt: raw.detectedAt,
    baseRevision: raw.baseRevision,
    local: {
      revision: local.revision,
      digest: local.digest,
      updatedAt: local.updatedAt,
      deleted: local.deleted,
      ...(localRecord ? { record: localRecord } : {}),
    },
    remote,
    orderKey: raw.orderKey,
  }
}

export async function computeSaveDigest(record: SaveRecord): Promise<string> {
  return sha256(toBytes(canonicalize(copySaveRecord(record))))
}

/**
 * 确定性冲突排序键（Phase 4 出口条件）：按「时间降序 → 规范摘要升序 → 修订号降序」稳定比较两侧候选，
 * 作为非破坏性冲突冻结时的确定性顺序说明；实际写回绝不静默丢弃另一侧数据。
 */
export function conflictOrderKey(
  local: { updatedAt: number; digest: string; revision: number },
  remote: { updatedAt: number; digest: string; revision: number },
): string {
  const cmp = (remote.updatedAt - local.updatedAt)
    || (local.digest < remote.digest ? -1 : local.digest > remote.digest ? 1 : 0)
    || (remote.revision - local.revision)
  return cmp >= 0 ? 'remote-newer-or-tied' : 'local-newer'
}

export function classifySlotSync(
  localState: SlotSyncState | undefined,
  remote: RemoteSaveSnapshot | undefined,
): SyncDecision {
  if (!remote) return localState?.dirty ? 'push-local' : 'no-remote'
  if (!localState) return remote.deleted ? 'up-to-date' : 'accept-remote'
  if (!localState.dirty) {
    if (remote.revision <= localState.baseRevision) return 'up-to-date'
    if (localState.deleted === remote.deleted && localState.digest === remote.digest) return 'converged'
    return 'accept-remote'
  }
  if (remote.revision <= localState.baseRevision) return 'push-local'
  if (localState.deleted === remote.deleted && localState.digest === remote.digest) return 'converged'
  return 'conflict'
}

export function pickCopySlot(existingSlots: ReadonlySet<string>, baseSlot: string): string {
  for (let n = 1; n < 10_000; n++) {
    const candidate = `${baseSlot}-sync-${n}`
    if (!existingSlots.has(candidate)) return candidate
  }
  throw new Error(`无法为槽位 ${baseSlot} 分配新的冲突副本编号`)
}

/**
 * 生成可验证的跨端存档包 JSON（Web ↔ Tauri 无损互通，含 JCS + SHA-256 校验）。
 */
export async function encodeSaveBundle(
  records: readonly SaveRecord[],
  options: {
    exportedAt?: number
    hostKind?: string
    provenances?: readonly Provenance[]
    tombstones?: readonly OrphanPurgeTombstone[]
  } = {},
): Promise<{ json: string; bundle: SaveBundle }> {
  const exportedAt = options.exportedAt ?? Date.now()
  if (!safeInt(exportedAt)) throw new Error('导出时间戳非法')
  const normalizedRecords = records.map((r) => copySaveRecord(r)).sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0))
  const seenSlots = new Set<string>()
  for (const rec of normalizedRecords) {
    if (seenSlots.has(rec.slot)) throw new Error(`存档包包含重复槽位：${rec.slot}`)
    seenSlots.add(rec.slot)
  }
  const normalizedProv = options.provenances?.map((p) => ({
    ...copyProvenance(p),
    summary: defaultProvenanceSummary(p.blockId),
    cleanable: 'closed' as const,
  }))
  const normalizedTombs = options.tombstones?.map(copyOrphanTombstone)
  const payload = {
    format: SAVE_BUNDLE_FORMAT,
    bundle: SAVE_BUNDLE_KIND,
    exportedAt,
    ...(options.hostKind ? { hostKind: options.hostKind } : {}),
    records: normalizedRecords,
    ...(normalizedProv?.length ? { provenances: normalizedProv } : {}),
    ...(normalizedTombs?.length ? { tombstones: normalizedTombs } : {}),
  }
  const digest = await sha256(toBytes(canonicalize(payload)))
  const bundle: SaveBundle = { ...payload, digest }
  return { json: JSON.stringify(bundle, null, 2), bundle }
}

/** 解析并逐字段核验跨端存档包 JSON；格式或 SHA-256 摘要不符即 fail-closed 拒绝。 */
export async function decodeSaveBundle(text: string): Promise<SaveBundle> {
  const raw: unknown = JSON.parse(text)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('存档包须为 JSON 对象')
  const obj = raw as Record<string, unknown>
  if (obj.format !== SAVE_BUNDLE_FORMAT || obj.bundle !== SAVE_BUNDLE_KIND || !safeInt(obj.exportedAt)
    || typeof obj.digest !== 'string' || !isTaggedHash(obj.digest)
    || !Array.isArray(obj.records)) {
    throw new Error('存档包格式不受支持或头部字段损坏')
  }
  const records = obj.records.map((entry) => copySaveRecord(entry))
  const seenSlots = new Set<string>()
  for (const rec of records) {
    if (seenSlots.has(rec.slot)) throw new Error(`存档包包含重复槽位：${rec.slot}`)
    seenSlots.add(rec.slot)
  }
  const provenances = obj.provenances !== undefined
    ? (Array.isArray(obj.provenances) ? obj.provenances.map((p) => copyProvenance(p)) : (() => { throw new Error('存档包归属列表损坏') })())
    : undefined
  const tombstones = obj.tombstones !== undefined
    ? (Array.isArray(obj.tombstones) ? obj.tombstones.map((t) => copyOrphanTombstone(t)) : (() => { throw new Error('存档包墓碑列表损坏') })())
    : undefined
  if (obj.hostKind !== undefined && typeof obj.hostKind !== 'string') throw new Error('存档包来源字段非法')
  const checkPayload = {
    format: SAVE_BUNDLE_FORMAT,
    bundle: SAVE_BUNDLE_KIND,
    exportedAt: obj.exportedAt,
    ...(obj.hostKind !== undefined ? { hostKind: obj.hostKind } : {}),
    records,
    ...(provenances !== undefined ? { provenances } : {}),
    ...(tombstones !== undefined ? { tombstones } : {}),
  }
  const expected = await sha256(toBytes(canonicalize(checkPayload)))
  if (obj.digest !== expected) throw new Error('存档包摘要校验失败，数据可能已损坏或被篡改')
  return {
    ...checkPayload,
    digest: obj.digest,
  }
}

/**
 * 为外部拉取或跨端导入的 SaveRecord 重建本端 closed 归属记录：
 * 已装载单元强制使用本端受审清单的 name 与版本策略（§20.7）；未装载单元采用保守 fallback 并固定中性摘要。
 */
export function rebuildProvenanceForRecord(
  record: SaveRecord,
  backendName: string,
  loadedUnits: ReadonlyArray<{ id: string; version: string; name?: string; flagNamespaces?: readonly string[]; persistence?: 'none' | 'closed' | 'public' }>,
  existingRecords: readonly Provenance[],
  hintedProvenances: readonly Provenance[] = [],
  now = Date.now(),
): Provenance[] {
  const loadedByNs = new Map<string, typeof loadedUnits[number]>()
  for (const unit of loadedUnits) {
    for (const ns of unit.flagNamespaces ?? []) loadedByNs.set(ns, unit)
  }
  const namespaces = new Set<string>()
  for (const key of Object.keys(record.flags)) {
    const sep = key.indexOf(':')
    if (sep <= 0) continue
    const ns = key.slice(0, sep)
    if (ns !== 'core' && ns !== 'sui') namespaces.add(ns)
  }
  const missingRecordUnits = record.units.filter((u) => !loadedUnits.some((l) => l.id === u.id))
  const out: Provenance[] = []
  for (const ns of [...namespaces].sort()) {
    const id = blockId(backendName, record.slot, ns)
    const entries = Object.fromEntries(Object.entries(record.flags).filter(([k]) => k.startsWith(`${ns}:`)))
    const bytes = toBytes(JSON.stringify(entries)).byteLength
    const loadedOwner = loadedByNs.get(ns)
    if (loadedOwner) {
      const old = existingRecords.find((r) => r.unitId === loadedOwner.id && r.blockId === id)
      out.push({
        schema: 2,
        unitId: loadedOwner.id,
        unitName: loadedOwner.name?.trim() || loadedOwner.id,
        version: loadedOwner.version,
        blockId: id,
        summary: defaultProvenanceSummary(id),
        bytes,
        firstWrittenAt: old?.firstWrittenAt ?? record.savedAt,
        lastClaimedAt: Math.max(now, old?.lastClaimedAt ?? record.savedAt, record.savedAt),
        cleanable: 'closed',
      })
      continue
    }
    const existing = existingRecords.find((r) => blockLocation(r.blockId)[2] === ns && blockLocation(r.blockId)[1] === record.slot && blockLocation(r.blockId)[0] === backendName)
      ?? existingRecords.find((r) => blockLocation(r.blockId)[2] === ns)
    const hinted = hintedProvenances.find((r) => blockLocation(r.blockId)[2] === ns && blockLocation(r.blockId)[1] === record.slot)
      ?? hintedProvenances.find((r) => blockLocation(r.blockId)[2] === ns)
    const prefixHits = missingRecordUnits.filter((u) => u.id === ns || u.id.startsWith(`${ns}.`))
    const safeNs = ns.toLowerCase().replace(/[^a-z0-9.-]/g, '-').replace(/^-+/, '') || 'ns'
    const matchedUnit = existing
      ? { id: existing.unitId, version: existing.version, unitName: existing.unitName }
      : hinted
        ? { id: hinted.unitId, version: hinted.version, unitName: hinted.unitName }
        : missingRecordUnits.length === 1
          ? { id: missingRecordUnits[0]!.id, version: missingRecordUnits[0]!.version, unitName: missingRecordUnits[0]!.id }
          : prefixHits.length === 1
            ? { id: prefixHits[0]!.id, version: prefixHits[0]!.version, unitName: prefixHits[0]!.id }
            : {
                // 多未装载单元且无历史线索时绝不丢弃归属，以保守 closed 未归属记录纳入 GC 审计视野（H-11）
                id: `unattributed.${safeNs}`.slice(0, 128),
                version: '0.0.0',
                unitName: `未归属数据（${ns}）`.slice(0, 128),
              }
    out.push({
      schema: 2,
      unitId: matchedUnit.id,
      unitName: matchedUnit.unitName?.trim() || matchedUnit.id,
      version: matchedUnit.version,
      blockId: id,
      summary: defaultProvenanceSummary(id),
      bytes,
      firstWrittenAt: existing?.firstWrittenAt ?? hinted?.firstWrittenAt ?? record.savedAt,
      lastClaimedAt: existing?.lastClaimedAt ?? hinted?.lastClaimedAt ?? record.savedAt,
      cleanable: 'closed',
    })
  }
  return out
}

export function buildRemoteTombstonesForPurge(
  purgedClosedTargets: readonly Provenance[],
  deviceId: string,
  startEpoch: number,
  deletedAt: number,
): { tombstones: OrphanPurgeTombstone[]; nextEpoch: number } {
  let epoch = startEpoch
  const tombstones: OrphanPurgeTombstone[] = []
  for (const target of purgedClosedTargets) {
    const [scope, slot, namespace] = blockLocation(target.blockId)
    if (scope === 'public') continue
    epoch += 1
    tombstones.push({
      id: `tomb-${deviceId}-${epoch}-${target.unitId}-${namespace}`,
      unitId: target.unitId,
      namespace,
      blockId: target.blockId,
      slot,
      deletedAt,
      epoch,
      deviceId,
      status: 'pending-confirm',
    })
  }
  return { tombstones, nextEpoch: epoch }
}
