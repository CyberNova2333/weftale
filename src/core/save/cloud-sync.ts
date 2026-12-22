// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// §28 Phase 4 云同步引擎、确定性冲突裁决与跨端存档包导入纯协调逻辑（Q123／TBD 22）。
import {
  buildRemoteTombstonesForPurge,
  classifySlotSync,
  computeSaveDigest,
  conflictOrderKey,
  copyOrphanTombstone,
  copyRemoteSaveSnapshot,
  decodeSaveBundle,
  encodeSaveBundle,
  pickCopySlot,
  rebuildProvenanceForRecord,
  type CloudConflictRecord,
  type CloudConflictResolution,
  type CloudDeviceMeta,
  type CloudStatusSnapshot,
  type ConflictResolveResult,
  type ImportBundleResult,
  type OrphanPurgeTombstone,
  type RemoteSaveSnapshot,
  type SaveBundle,
  type SaveCloudTransport,
  type SlotSyncState,
  type SyncOutcome,
  type SyncQueueEntry,
} from './cloud'
import {
  blockLocation,
  copySaveRecord,
  type Provenance,
  type SaveBackend,
  type SaveRecord,
} from './data'
import { isCloudSyncedSlot } from './slots'
import type { CloudSlotCommit, SaveCloudStorage, SaveStorage } from './storage'

export interface SyncRuntimeUnit {
  id: string
  version: string
  name?: string
  flagNamespaces?: readonly string[]
  persistence?: 'none' | 'closed' | 'public'
}

export interface SyncHostDeps {
  storage: SaveStorage
  cloudStorage: SaveCloudStorage
  backend(): { name: string; impl: SaveBackend }
  units(): SyncRuntimeUnit[]
  hostKind?(): string | undefined
  cloudSaveEnabled?: boolean
  emitSync(outcome: SyncOutcome): void
  emitConflict(payload: { slot: string; conflict: CloudConflictRecord }): void
}

export interface QueuedSlotMutation {
  readonly meta: CloudDeviceMeta
  readonly slotState: SlotSyncState
  readonly entry: SyncQueueEntry
}

/** 构造单槽本地写入／删除后的最新元数据、槽位同步状态与离线入队项。 */
export function prepareSlotMutation(
  meta: CloudDeviceMeta,
  slot: string,
  prevState: SlotSyncState | undefined,
  record: SaveRecord | undefined,
  digest: string,
  now: number,
  deleted: boolean,
  forceDirty = true,
): QueuedSlotMutation {
  const nextLocalRevision = (prevState?.localRevision ?? 0) + 1
  const slotState: SlotSyncState = {
    slot,
    localRevision: nextLocalRevision,
    baseRevision: prevState?.baseRevision ?? 0,
    digest,
    updatedAt: now,
    dirty: forceDirty,
    deleted,
  }
  const entry: SyncQueueEntry = {
    seq: meta.nextSeq,
    kind: deleted ? 'remove' : 'upsert',
    slot,
    revision: nextLocalRevision,
    digest,
    queuedAt: now,
    ...(deleted || !record ? {} : { record: copySaveRecord(record) }),
  }
  return {
    meta: { ...meta, nextSeq: meta.nextSeq + 1 },
    slotState,
    entry,
  }
}

/** 评估传入墓碑（TBD 22）：在场已认领单元立即否定并丢弃，未在场仅登记待确认，绝不静默删档。 */
export function evaluateIncomingTombstones(
  incoming: readonly OrphanPurgeTombstone[],
  existing: readonly OrphanPurgeTombstone[],
  loadedUnitIds: ReadonlySet<string>,
  localDeviceId: string,
): {
  upserts: OrphanPurgeTombstone[]
  ignoredClaimedCount: number
  claimedBySlot: Map<string, Set<string>>
  claimedUnitsBySlot: Map<string, Set<string>>
  pendingBySlot: Map<string, Set<string>>
  pendingUnitsBySlot: Map<string, Set<string>>
} {
  const byId = new Map(existing.map((t) => [t.id, t]))
  const upserts: OrphanPurgeTombstone[] = []
  let ignoredClaimedCount = 0

  for (const raw of incoming) {
    const tomb = copyOrphanTombstone(raw)
    if (tomb.deviceId === localDeviceId) continue
    const prev = byId.get(tomb.id)
    if (prev?.status === 'applied') continue
    if (loadedUnitIds.has(tomb.unitId)) {
      const next: OrphanPurgeTombstone = { ...tomb, status: 'ignored' }
      byId.set(next.id, next)
      if (prev?.status !== 'ignored') {
        ignoredClaimedCount += 1
        upserts.push(next)
      }
      continue
    }
    if (prev?.status === 'ignored') continue
    const next: OrphanPurgeTombstone = { ...tomb, status: 'pending-confirm' }
    byId.set(next.id, next)
    if (!prev) upserts.push(next)
  }

  const claimedBySlot = new Map<string, Set<string>>()
  const claimedUnitsBySlot = new Map<string, Set<string>>()
  const pendingBySlot = new Map<string, Set<string>>()
  const pendingUnitsBySlot = new Map<string, Set<string>>()
  const pushScope = (nsMap: Map<string, Set<string>>, unitMap: Map<string, Set<string>>, tomb: OrphanPurgeTombstone) => {
    const nsSet = nsMap.get(tomb.slot) ?? new Set<string>()
    nsSet.add(tomb.namespace)
    nsMap.set(tomb.slot, nsSet)
    const uSet = unitMap.get(tomb.slot) ?? new Set<string>()
    uSet.add(tomb.unitId)
    unitMap.set(tomb.slot, uSet)
  }
  for (const tomb of byId.values()) {
    if (loadedUnitIds.has(tomb.unitId)) pushScope(claimedBySlot, claimedUnitsBySlot, tomb)
    else if (tomb.status === 'pending-confirm') pushScope(pendingBySlot, pendingUnitsBySlot, tomb)
  }
  return { upserts, ignoredClaimedCount, claimedBySlot, claimedUnitsBySlot, pendingBySlot, pendingUnitsBySlot }
}

/** 保护本端在场单元或尚未二次确认的跨端待删命名空间，防止远端 upsert 在用户确认前静默抹除本端区块。 */
export function preserveProtectedNamespaces(
  remoteRecord: SaveRecord,
  localRecord: SaveRecord | undefined,
  protectedNamespaces: ReadonlySet<string> | undefined,
  protectedUnitIds: ReadonlySet<string> | undefined,
): { record: SaveRecord; restored: boolean } {
  if (!localRecord || !protectedNamespaces?.size) return { record: remoteRecord, restored: false }
  const mergedFlags = { ...remoteRecord.flags }
  let restored = false
  for (const [key, value] of Object.entries(localRecord.flags)) {
    const sep = key.indexOf(':')
    if (sep <= 0) continue
    const ns = key.slice(0, sep)
    if (protectedNamespaces.has(ns) && !Object.hasOwn(mergedFlags, key)) {
      mergedFlags[key] = value
      restored = true
    }
  }
  const mergedUnits = [...remoteRecord.units]
  if (protectedUnitIds?.size) {
    for (const unit of localRecord.units) {
      if (protectedUnitIds.has(unit.id) && !mergedUnits.some((u) => u.id === unit.id)) {
        mergedUnits.push({ ...unit })
        restored = true
      }
    }
  }
  let mergedGrowth = remoteRecord.growth
  if (localRecord.growth && mergedGrowth) {
    const hasProtectedPrefix = (flag: string) => {
      const sep = flag.indexOf(':')
      return sep > 0 && protectedNamespaces.has(flag.slice(0, sep))
    }
    const extraAwakenings = localRecord.growth.awakenings.filter(
      (a) => hasProtectedPrefix(a.flag) && !mergedGrowth!.awakenings.some((b) => b.flag === a.flag),
    )
    if (extraAwakenings.length) {
      mergedGrowth = mergedGrowth.schema === 1
        ? { ...mergedGrowth, awakenings: [...mergedGrowth.awakenings, ...extraAwakenings] }
        : { ...mergedGrowth, awakenings: [...mergedGrowth.awakenings, ...extraAwakenings] }
      restored = true
    }
    if (localRecord.growth.schema === 2 && mergedGrowth.schema === 2) {
      const mergedV2 = mergedGrowth
      const extraSkills = localRecord.growth.skillUps.filter(
        (s) => hasProtectedPrefix(s.flag) && !mergedV2.skillUps.some((b) => b.flag === s.flag),
      )
      if (extraSkills.length) {
        mergedGrowth = { ...mergedV2, skillUps: [...mergedV2.skillUps, ...extraSkills] }
        restored = true
      }
    }
  }
  if (!restored) return { record: remoteRecord, restored: false }
  return {
    record: copySaveRecord({
      ...remoteRecord,
      flags: mergedFlags,
      units: mergedUnits,
      ...(mergedGrowth ? { growth: mergedGrowth } : {}),
    }),
    restored: true,
  }
}

async function writeSlotToBackendAndBuildCommit(
  backend: { name: string; impl: SaveBackend },
  record: SaveRecord | undefined,
  slot: string,
  provenance: Provenance[] | undefined,
  removeSlot: boolean,
): Promise<CloudSlotCommit> {
  if (backend.name !== 'indexeddb') {
    if (removeSlot) await backend.impl.remove(slot)
    else if (record) await backend.impl.write(slot, copySaveRecord(record))
  }
  return {
    slot,
    backendName: backend.name,
    ...(removeSlot ? { removeSlot: true } : record ? { record } : {}),
    ...(provenance ? { provenance } : {}),
  }
}

export function buildPurgeTombstonesAndQueue(
  meta: CloudDeviceMeta,
  slotStates: readonly SlotSyncState[],
  updatedSlots: ReadonlyArray<{ slot: string; record: SaveRecord; digest: string }>,
  purgedClosedTargets: readonly Provenance[],
  existingTombstones: readonly OrphanPurgeTombstone[],
  now: number,
): {
  meta: CloudDeviceMeta
  slotStates: SlotSyncState[]
  enqueue: SyncQueueEntry[]
  upsertTombstones: OrphanPurgeTombstone[]
} {
  let workingMeta = meta
  const stateMap = new Map(slotStates.map((s) => [s.slot, s]))
  const nextStates: SlotSyncState[] = []
  const enqueue: SyncQueueEntry[] = []

  for (const item of updatedSlots) {
    const mutation = prepareSlotMutation(workingMeta, item.slot, stateMap.get(item.slot), item.record, item.digest, now, false)
    workingMeta = mutation.meta
    stateMap.set(item.slot, mutation.slotState)
    nextStates.push(mutation.slotState)
    enqueue.push(mutation.entry)
  }

  const built = buildRemoteTombstonesForPurge(purgedClosedTargets, workingMeta.deviceId, workingMeta.purgeEpoch, now)
  workingMeta = { ...workingMeta, purgeEpoch: built.nextEpoch }
  for (const tomb of built.tombstones) {
    const state = stateMap.get(tomb.slot)
    const rev = state?.localRevision ?? 1
    enqueue.push({
      seq: workingMeta.nextSeq,
      kind: 'orphan-tombstone',
      slot: tomb.slot,
      revision: rev,
      digest: state?.digest ?? '',
      queuedAt: now,
      tombstone: tomb,
    })
    workingMeta = { ...workingMeta, nextSeq: workingMeta.nextSeq + 1 }
  }

  const purgedBlockSet = new Set(purgedClosedTargets.map((t) => t.blockId))
  const purgedScopeSet = new Set(purgedClosedTargets.map((t) => {
    const [, slot, ns] = blockLocation(t.blockId)
    return `${t.unitId}\0${slot}\0${ns}`
  }))
  const upsertTombstones: OrphanPurgeTombstone[] = []
  for (const prev of existingTombstones) {
    if (prev.status === 'applied') continue
    if (purgedBlockSet.has(prev.blockId) || purgedScopeSet.has(`${prev.unitId}\0${prev.slot}\0${prev.namespace}`)) {
      upsertTombstones.push({ ...prev, status: 'applied' })
    }
  }

  return { meta: workingMeta, slotStates: nextStates, enqueue, upsertTombstones }
}

export async function getCloudStatus(
  deps: SyncHostDeps,
  transport: { name: string; impl: SaveCloudTransport } | undefined,
): Promise<CloudStatusSnapshot> {
  const [meta, queue, conflicts, tombstones] = await Promise.all([
    deps.cloudStorage.meta(),
    deps.cloudStorage.queue(),
    deps.cloudStorage.conflicts(),
    deps.cloudStorage.tombstones(),
  ])
  return {
    connected: transport !== undefined,
    ...(transport ? { backendName: transport.name } : {}),
    deviceId: meta.deviceId,
    lastSyncedAt: meta.lastSyncedAt,
    cursor: meta.cursor,
    queuedCount: queue.length,
    conflictCount: conflicts.length,
    pendingTombstoneCount: tombstones.filter((t) => t.status === 'pending-confirm').length,
    ...(meta.lastError ? { lastError: meta.lastError } : {}),
  }
}

function snapshotConflict(state: SlotSyncState, record: SaveRecord | undefined, remote: RemoteSaveSnapshot, now: number): CloudConflictRecord {
  const local = {
    revision: state.localRevision,
    digest: state.digest,
    updatedAt: state.updatedAt,
    deleted: state.deleted,
    ...(!state.deleted && record ? { record } : {}),
  }
  return { slot: state.slot, detectedAt: now, baseRevision: state.baseRevision, local, remote, orderKey: conflictOrderKey(local, remote) }
}

async function applyCloudPull(deps: SyncHostDeps, pulled: Awaited<ReturnType<SaveCloudTransport['pull']>>, now: number) {
  const [meta, states, queue, existingConflicts, existingTombstones] = await Promise.all([
    deps.cloudStorage.meta(),
    deps.cloudStorage.slotStates(),
    deps.cloudStorage.queue(),
    deps.cloudStorage.conflicts(),
    deps.cloudStorage.tombstones(),
  ])
  const loadedUnits = deps.units()
  const loadedIds = new Set(loadedUnits.map((u) => u.id))
  const tombEval = evaluateIncomingTombstones(pulled.tombstones ?? [], existingTombstones, loadedIds, meta.deviceId)

  const backend = deps.backend()
  const existingProv = await deps.storage.records()
  const stateMap = new Map(states.map((s) => [s.slot, s]))
  const conflictMap = new Map(existingConflicts.map((c) => [c.slot, c]))
  const newConflicts: CloudConflictRecord[] = []
  const dequeueSeqs: number[] = []
  const enqueueExtra: SyncQueueEntry[] = []
  const nextStates = new Map<string, SlotSyncState>()
  const slotCommits: CloudSlotCommit[] = []
  let workingMeta = meta
  let pulledCount = 0

  for (const existingSlot of await backend.impl.list()) {
    if (!isCloudSyncedSlot(existingSlot) || stateMap.has(existingSlot)) continue
    const existingRec = await backend.impl.read(existingSlot)
    if (!existingRec) continue
    const existingDigest = await computeSaveDigest(existingRec)
    const mut = prepareSlotMutation(workingMeta, existingSlot, undefined, existingRec, existingDigest, now, false)
    workingMeta = mut.meta
    stateMap.set(existingSlot, mut.slotState)
    nextStates.set(existingSlot, mut.slotState)
    enqueueExtra.push(mut.entry)
  }

  for (const rawSnap of pulled.slots) {
    const remote = copyRemoteSaveSnapshot(rawSnap)
    if (!isCloudSyncedSlot(remote.slot)) continue
    if (conflictMap.has(remote.slot)) continue
    const localState = stateMap.get(remote.slot)
    const localRecord = await backend.impl.read(remote.slot)

    const decision = classifySlotSync(localState, remote)
    if (decision === 'converged' && localState) {
      nextStates.set(remote.slot, { ...localState, baseRevision: remote.revision, dirty: false })
      for (const entry of [...queue, ...enqueueExtra]) if (entry.slot === remote.slot && entry.kind !== 'orphan-tombstone' && entry.revision <= localState.localRevision) dequeueSeqs.push(entry.seq)
      continue
    }
    if (decision === 'accept-remote') {
      if (remote.deleted) {
        slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, undefined, remote.slot, [], true))
        nextStates.set(remote.slot, {
          slot: remote.slot,
          localRevision: remote.revision,
          baseRevision: remote.revision,
          digest: '',
          updatedAt: remote.updatedAt,
          dirty: false,
          deleted: true,
        })
      } else if (remote.record) {
        const claimPreserved = preserveProtectedNamespaces(
          remote.record,
          localRecord,
          tombEval.claimedBySlot.get(remote.slot),
          tombEval.claimedUnitsBySlot.get(remote.slot),
        )
        const pendingPreserved = preserveProtectedNamespaces(
          claimPreserved.record,
          localRecord,
          tombEval.pendingBySlot.get(remote.slot),
          tombEval.pendingUnitsBySlot.get(remote.slot),
        )
        const effectiveRecord = pendingPreserved.record
        const effectiveDigest = await computeSaveDigest(effectiveRecord)
        const provenance = rebuildProvenanceForRecord(effectiveRecord, backend.name, loadedUnits, existingProv, [], now)
        slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, effectiveRecord, remote.slot, provenance, false))
        if (claimPreserved.restored) {
          const nextRev = Math.max(remote.revision, localState?.localRevision ?? 0) + 1
          const dirtyState: SlotSyncState = {
            slot: remote.slot,
            localRevision: nextRev,
            baseRevision: remote.revision,
            digest: effectiveDigest,
            updatedAt: now,
            dirty: true,
            deleted: false,
          }
          nextStates.set(remote.slot, dirtyState)
          enqueueExtra.push({
            seq: workingMeta.nextSeq,
            kind: 'upsert',
            slot: remote.slot,
            revision: nextRev,
            digest: effectiveDigest,
            queuedAt: now,
            record: effectiveRecord,
          })
          workingMeta = { ...workingMeta, nextSeq: workingMeta.nextSeq + 1 }
        } else {
          nextStates.set(remote.slot, {
            slot: remote.slot,
            localRevision: Math.max(remote.revision, localState?.localRevision ?? 0),
            baseRevision: remote.revision,
            digest: effectiveDigest,
            updatedAt: effectiveRecord.savedAt,
            dirty: false,
            deleted: false,
          })
        }
      }
      pulledCount += 1
      continue
    }
    if (decision === 'conflict' && localState) {
      const conflict = snapshotConflict(localState, localRecord, remote, now)
      conflictMap.set(remote.slot, conflict)
      newConflicts.push(conflict)
    }
  }


  const dequeued = new Set(dequeueSeqs)
  const operations = [...queue, ...enqueueExtra]
    .filter((e) => !dequeued.has(e.seq) && (e.kind === 'orphan-tombstone' || !conflictMap.has(e.slot)))
    .sort((a, b) => a.seq - b.seq)
  await deps.cloudStorage.applyBatch({
    meta: { ...workingMeta, cursor: pulled.cursor ?? workingMeta.cursor },
    slotStates: [...nextStates.values()],
    enqueue: enqueueExtra.filter((e) => !dequeued.has(e.seq)),
    dequeueSeqs,
    upsertConflicts: newConflicts,
    upsertTombstones: tombEval.upserts,
    slotCommits,
  })
  for (const conflict of newConflicts) deps.emitConflict({ slot: conflict.slot, conflict: structuredClone(conflict) })
  return { deviceId: meta.deviceId, operations, pulledCount, ignoredClaimedTombstones: tombEval.ignoredClaimedCount }
}

async function applyCloudPush(
  deps: SyncHostDeps,
  operations: readonly SyncQueueEntry[],
  pushed: Awaited<ReturnType<SaveCloudTransport['push']>>,
  now: number,
): Promise<number> {
  const [meta, states, queue, conflicts] = await Promise.all([
    deps.cloudStorage.meta(), deps.cloudStorage.slotStates(), deps.cloudStorage.queue(), deps.cloudStorage.conflicts(),
  ])
  const sent = new Map(operations.map((op) => [op.seq, op]))
  const pending = new Set(queue.map((op) => op.seq))
  const stateMap = new Map(states.map((state) => [state.slot, state]))
  const updated = new Map<string, SlotSyncState>()
  const dequeueSeqs: number[] = []
  for (const ack of pushed.accepted) {
    const op = sent.get(ack.seq)
    if (!op || op.slot !== ack.slot || op.digest !== ack.digest || !pending.delete(ack.seq)) continue
    dequeueSeqs.push(ack.seq)
    const state = updated.get(op.slot) ?? stateMap.get(op.slot)
    if (!state || op.kind === 'orphan-tombstone') continue
    // 网络往返期间玩家可能再次存档。推进已确认的云端基线，只清除本次推送修订的 dirty 标记。
    const latest = state.localRevision === op.revision && state.digest === op.digest
    updated.set(op.slot, { ...state, baseRevision: Math.max(state.baseRevision, ack.revision), dirty: latest ? false : state.dirty })
  }
  const frozen = new Set(conflicts.map((conflict) => conflict.slot))
  const newConflicts: CloudConflictRecord[] = []
  for (const snapshot of pushed.conflicts ?? []) {
    const remote = copyRemoteSaveSnapshot(snapshot)
    const state = updated.get(remote.slot) ?? stateMap.get(remote.slot)
    if (!state || frozen.has(remote.slot)) continue
    const record = await deps.backend().impl.read(remote.slot)
    newConflicts.push(snapshotConflict(state, record, remote, now))
    frozen.add(remote.slot)
  }
  await deps.cloudStorage.applyBatch({
    meta: { ...meta, cursor: pushed.cursor ?? meta.cursor },
    slotStates: [...updated.values()],
    dequeueSeqs,
    upsertConflicts: newConflicts,
  })
  for (const conflict of newConflicts) deps.emitConflict({ slot: conflict.slot, conflict: structuredClone(conflict) })
  return dequeueSeqs.length
}

export async function runCloudSync(
  deps: SyncHostDeps,
  transport: { name: string; impl: SaveCloudTransport } | undefined,
  serial: <T>(operation: () => Promise<T>) => Promise<T>,
  now = Date.now(),
): Promise<SyncOutcome> {
  let pushed = 0
  let pulled = 0
  let ignoredClaimedTombstones = 0
  let failure: string | undefined
  if (transport) {
    try {
      const { cursor } = await serial(() => deps.cloudStorage.meta())
      const changes = await transport.impl.pull(cursor ? { cursor } : undefined)
      const batch = await serial(() => applyCloudPull(deps, changes, now))
      pulled = batch.pulledCount
      ignoredClaimedTombstones = batch.ignoredClaimedTombstones
      if (batch.operations.length) {
        const tombstones = batch.operations.flatMap((op) => op.kind === 'orphan-tombstone' && op.tombstone ? [op.tombstone] : [])
        const result = await transport.impl.push({
          operations: batch.operations, deviceId: batch.deviceId, ...(tombstones.length ? { tombstones } : {}),
        })
        pushed = await serial(() => applyCloudPush(deps, batch.operations, result, now))
      }
    } catch (error: unknown) {
      failure = error instanceof Error ? error.message : String(error)
    }
  }

  return serial(async () => {
    if (transport) {
      const meta = await deps.cloudStorage.meta()
      const patch = failure === undefined ? { lastSyncedAt: now, lastError: '' } : { lastError: failure.slice(0, 512) }
      await deps.cloudStorage.applyBatch({ meta: { ...meta, ...patch } })
    }
    const [queue, conflicts, tombstones] = await Promise.all([
      deps.cloudStorage.queue(), deps.cloudStorage.conflicts(), deps.cloudStorage.tombstones(),
    ])
    const outcome: SyncOutcome = {
      status: !transport ? 'offline' : failure !== undefined ? 'error' : conflicts.length ? 'conflict' : 'synced',
      pushed, pulled, ignoredClaimedTombstones,
      conflicts: conflicts.length,
      orphanTombstonesQueued: queue.filter((op) => op.kind === 'orphan-tombstone').length,
      remoteTombstonesPending: tombstones.filter((t) => t.status === 'pending-confirm').length,
      syncedAt: now,
      ...(failure !== undefined ? { error: failure } : {}),
    }
    deps.emitSync(outcome)
    return outcome
  })
}

export async function runConflictResolution(
  deps: SyncHostDeps,
  slot: string,
  resolution: CloudConflictResolution,
  now = Date.now(),
): Promise<ConflictResolveResult> {
  if (resolution !== 'keep-local' && resolution !== 'use-remote' && resolution !== 'keep-both') {
    throw new Error('未知的存档冲突裁决方式')
  }
  const [meta, states, queue, conflicts, existingProv] = await Promise.all([
    deps.cloudStorage.meta(),
    deps.cloudStorage.slotStates(),
    deps.cloudStorage.queue(),
    deps.cloudStorage.conflicts(),
    deps.storage.records(),
  ])
  const conflict = conflicts.find((c) => c.slot === slot)
  if (!conflict) throw new Error(`槽位 ${slot} 没有待处理的云存档冲突`)

  const backend = deps.backend()
  const loadedUnits = deps.units()
  const stateMap = new Map(states.map((s) => [s.slot, s]))
  const slotCommits: CloudSlotCommit[] = []
  const enqueue: SyncQueueEntry[] = []
  const dequeueSeqs = queue.filter((q) => q.slot === slot && q.kind !== 'orphan-tombstone').map((q) => q.seq)
  const slotStates: SlotSyncState[] = []
  let workingMeta = meta
  let copySlot: string | undefined

  if (resolution === 'use-remote') {
    if (conflict.remote.deleted) {
      slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, undefined, slot, [], true))
      slotStates.push({ slot, localRevision: conflict.remote.revision, baseRevision: conflict.remote.revision, digest: '', updatedAt: conflict.remote.updatedAt, dirty: false, deleted: true })
    } else if (conflict.remote.record) {
      const provenance = rebuildProvenanceForRecord(conflict.remote.record, backend.name, loadedUnits, existingProv, [], now)
      slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, conflict.remote.record, slot, provenance, false))
      slotStates.push({ slot, localRevision: conflict.remote.revision, baseRevision: conflict.remote.revision, digest: conflict.remote.digest, updatedAt: conflict.remote.updatedAt, dirty: false, deleted: false })
    }
  } else {
    // 玩家可在冲突待处理期间继续保存或删槽，保留本地时以裁决当下的实际槽位为准。
    const localRecord = await backend.impl.read(slot)
    const localDigest = localRecord ? await computeSaveDigest(localRecord) : ''
    const localRevision = Math.max(stateMap.get(slot)?.localRevision ?? conflict.local.revision, conflict.remote.revision)
    const base = { slot, localRevision, baseRevision: conflict.remote.revision, digest: localDigest, updatedAt: now, dirty: true, deleted: !localRecord }
    const mut = prepareSlotMutation(workingMeta, slot, base, localRecord, localDigest, now, !localRecord)
    workingMeta = mut.meta
    slotStates.push(mut.slotState)
    enqueue.push(mut.entry)

    if (resolution === 'keep-both' && !conflict.remote.deleted && conflict.remote.record) {
      const existingSet = new Set([...(await backend.impl.list()), ...stateMap.keys()])
      copySlot = pickCopySlot(existingSet, slot)
      const remoteCopyRecord = copySaveRecord({ ...conflict.remote.record, slot: copySlot })
      const copyDigest = await computeSaveDigest(remoteCopyRecord)
      const copyProv = rebuildProvenanceForRecord(remoteCopyRecord, backend.name, loadedUnits, existingProv, [], now)
      slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, remoteCopyRecord, copySlot, copyProv, false))
      const copyMut = prepareSlotMutation(workingMeta, copySlot, undefined, remoteCopyRecord, copyDigest, now, false)
      workingMeta = copyMut.meta
      slotStates.push(copyMut.slotState)
      enqueue.push(copyMut.entry)
    }
  }

  await deps.cloudStorage.applyBatch({
    meta: workingMeta,
    slotStates,
    enqueue,
    dequeueSeqs,
    removeConflictSlots: [slot],
    slotCommits,
  })
  return { slot, resolution, ...(copySlot ? { copySlot } : {}), conflictResolved: true }
}

export async function runBundleExport(
  deps: SyncHostDeps,
  options?: { slots?: readonly string[] },
): Promise<{ json: string; bundle: SaveBundle }> {
  const backend = deps.backend()
  const filter = options?.slots ? new Set(options.slots) : undefined
  const records: SaveRecord[] = []
  for (const slot of await backend.impl.list()) {
    if (filter ? !filter.has(slot) : !isCloudSyncedSlot(slot)) continue
    const raw = await backend.impl.read(slot)
    if (raw) records.push(copySaveRecord(raw))
  }
  const allProv = await deps.storage.records()
  const exportedSlotSet = new Set(records.map((r) => r.slot))
  const provenances = allProv.filter((p) => {
    const [scope, slot] = blockLocation(p.blockId)
    return scope !== 'public' && exportedSlotSet.has(slot)
  })
  const queue = await deps.cloudStorage.queue()
  const tombstones = queue
    .filter((q) => q.kind === 'orphan-tombstone' && q.tombstone && (filter ? filter.has(q.slot) : isCloudSyncedSlot(q.slot)))
    .map((q) => q.tombstone!)
  return encodeSaveBundle(records, {
    ...(deps.hostKind?.() ? { hostKind: deps.hostKind() } : {}),
    provenances,
    ...(tombstones.length ? { tombstones } : {}),
  })
}

export async function runBundleImport(
  deps: SyncHostDeps,
  text: string,
  options?: { onCollision?: 'copy' | 'overwrite' | 'conflict' },
  now = Date.now(),
): Promise<ImportBundleResult> {
  const bundle = await decodeSaveBundle(text)
  const mode = options?.onCollision ?? 'copy'
  const backend = deps.backend()
  const loadedUnits = deps.units()
  const loadedIds = new Set(loadedUnits.map((u) => u.id))
  const [meta, states, existingProv, existingTombs] = await Promise.all([
    deps.cloudStorage.meta(),
    deps.cloudStorage.slotStates(),
    deps.storage.records(),
    deps.cloudStorage.tombstones(),
  ])
  // 同一批次的原槽名也要预留，避免副本先占用包内下一条记录的目标。
  const existingSlots = new Set([...(await backend.impl.list()), ...states.map((s) => s.slot), ...bundle.records.map((r) => r.slot)])
  const stateMap = new Map(states.map((s) => [s.slot, s]))

  let workingMeta = meta
  const slotStates: SlotSyncState[] = []
  const enqueue: SyncQueueEntry[] = []
  const upsertConflicts: CloudConflictRecord[] = []
  const slotCommits: CloudSlotCommit[] = []
  const importedSlots: string[] = []
  const skippedSlots: string[] = []
  const copySlots: string[] = []

  const syncEnabled = deps.cloudSaveEnabled !== false
  for (const rec of bundle.records) {
    const incomingDigest = await computeSaveDigest(rec)
    const existingLocal = await backend.impl.read(rec.slot)
    if (!existingLocal || mode === 'overwrite') {
      const prov = rebuildProvenanceForRecord(rec, backend.name, loadedUnits, existingProv, bundle.provenances ?? [], now)
      slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, rec, rec.slot, prov, false))
      if (syncEnabled && isCloudSyncedSlot(rec.slot)) {
        const mut = prepareSlotMutation(workingMeta, rec.slot, stateMap.get(rec.slot), rec, incomingDigest, now, false)
        workingMeta = mut.meta
        stateMap.set(rec.slot, mut.slotState)
        slotStates.push(mut.slotState)
        enqueue.push(mut.entry)
      }
      existingSlots.add(rec.slot)
      importedSlots.push(rec.slot)
      continue
    }

    const localDigest = await computeSaveDigest(existingLocal)
    if (localDigest === incomingDigest) {
      skippedSlots.push(rec.slot)
      continue
    }

    if (mode === 'conflict' && syncEnabled && isCloudSyncedSlot(rec.slot)) {
      const localRev = stateMap.get(rec.slot)?.localRevision ?? 1
      const remoteSnap: RemoteSaveSnapshot = { slot: rec.slot, revision: localRev + 1, digest: incomingDigest, updatedAt: rec.savedAt, deleted: false, record: rec, deviceId: 'bundle-import' }
      const conflict: CloudConflictRecord = {
        slot: rec.slot,
        detectedAt: now,
        baseRevision: stateMap.get(rec.slot)?.baseRevision ?? 0,
        local: { revision: localRev, digest: localDigest, updatedAt: existingLocal.savedAt, deleted: false, record: existingLocal },
        remote: remoteSnap,
        orderKey: conflictOrderKey({ updatedAt: existingLocal.savedAt, digest: localDigest, revision: localRev }, remoteSnap),
      }
      upsertConflicts.push(conflict)
      continue
    }

    const copySlot = pickCopySlot(existingSlots, rec.slot)
    const copied = copySaveRecord({ ...rec, slot: copySlot })
    const copyDigest = await computeSaveDigest(copied)
    const prov = rebuildProvenanceForRecord(copied, backend.name, loadedUnits, existingProv, bundle.provenances ?? [], now)
    slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, copied, copySlot, prov, false))
    if (syncEnabled && isCloudSyncedSlot(copySlot)) {
      const mut = prepareSlotMutation(workingMeta, copySlot, undefined, copied, copyDigest, now, false)
      workingMeta = mut.meta
      slotStates.push(mut.slotState)
      enqueue.push(mut.entry)
    }
    existingSlots.add(copySlot)
    copySlots.push(copySlot)
  }

  const tombEval = evaluateIncomingTombstones(bundle.tombstones ?? [], existingTombs, loadedIds, meta.deviceId)
  await deps.cloudStorage.applyBatch({
    meta: workingMeta,
    slotStates,
    enqueue,
    upsertConflicts,
    upsertTombstones: tombEval.upserts,
    slotCommits,
  })
  for (const conflict of upsertConflicts) deps.emitConflict({ slot: conflict.slot, conflict: structuredClone(conflict) })

  return { importedSlots, skippedSlots, copySlots, conflicts: upsertConflicts }
}
