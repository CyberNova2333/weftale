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

export async function runCloudSync(
  deps: SyncHostDeps,
  transport: { name: string; impl: SaveCloudTransport } | undefined,
  now = Date.now(),
): Promise<SyncOutcome> {
  const [meta, states, queue, existingConflicts, existingTombstones] = await Promise.all([
    deps.cloudStorage.meta(),
    deps.cloudStorage.slotStates(),
    deps.cloudStorage.queue(),
    deps.cloudStorage.conflicts(),
    deps.cloudStorage.tombstones(),
  ])
  const countPendingTombs = (list: readonly OrphanPurgeTombstone[]) => list.filter((t) => t.status === 'pending-confirm').length

  if (!transport) {
    const offline: SyncOutcome = {
      status: 'offline',
      pushed: 0,
      pulled: 0,
      conflicts: existingConflicts.length,
      orphanTombstonesQueued: queue.filter((q) => q.kind === 'orphan-tombstone').length,
      remoteTombstonesPending: countPendingTombs(existingTombstones),
      ignoredClaimedTombstones: 0,
      syncedAt: now,
    }
    deps.emitSync(offline)
    return offline
  }

  try {
    const pulled = await transport.impl.pull(meta.cursor ? { cursor: meta.cursor } : undefined)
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
      if (stateMap.has(existingSlot)) continue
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
      if (conflictMap.has(remote.slot)) continue
      const localState = stateMap.get(remote.slot)
      const localRecord = await backend.impl.read(remote.slot)

      const decision = classifySlotSync(localState, remote)
      if (decision === 'converged' && localState) {
        nextStates.set(remote.slot, { ...localState, baseRevision: remote.revision, dirty: false })
        for (const entry of queue) if (entry.slot === remote.slot && entry.kind !== 'orphan-tombstone' && entry.revision <= localState.localRevision) dequeueSeqs.push(entry.seq)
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
        const conflict: CloudConflictRecord = {
          slot: remote.slot,
          detectedAt: now,
          baseRevision: localState.baseRevision,
          local: {
            revision: localState.localRevision,
            digest: localState.digest,
            updatedAt: localState.updatedAt,
            deleted: localState.deleted,
            ...(!localState.deleted && localRecord ? { record: localRecord } : {}),
          },
          remote,
          orderKey: conflictOrderKey({ updatedAt: localState.updatedAt, digest: localState.digest, revision: localState.localRevision }, remote),
        }
        conflictMap.set(remote.slot, conflict)
        newConflicts.push(conflict)
      }
    }

    const combinedQueue = [...queue.filter((e) => !dequeueSeqs.includes(e.seq)), ...enqueueExtra].sort((a, b) => a.seq - b.seq)
    const pushOps = combinedQueue.filter((e) => e.kind === 'orphan-tombstone' || !conflictMap.has(e.slot))
    const tombPush = pushOps.filter((e) => e.kind === 'orphan-tombstone' && e.tombstone).map((e) => e.tombstone!)

    let pushedCount = 0
    let pushCursor: string | undefined = pulled.cursor
    if (pushOps.length > 0) {
      const pushed = await transport.impl.push({ operations: pushOps, ...(tombPush.length ? { tombstones: tombPush } : {}), deviceId: workingMeta.deviceId })
      if (pushed.cursor !== undefined) pushCursor = pushed.cursor
      for (const acc of pushed.accepted) {
        pushedCount += 1
        if (acc.seq > 0) dequeueSeqs.push(acc.seq)
        const curState = nextStates.get(acc.slot) ?? stateMap.get(acc.slot)
        if (curState && curState.digest === acc.digest) {
          nextStates.set(acc.slot, { ...curState, baseRevision: Math.max(curState.baseRevision, acc.revision), dirty: false })
        }
      }
      for (const rawConf of pushed.conflicts ?? []) {
        const remote = copyRemoteSaveSnapshot(rawConf)
        if (conflictMap.has(remote.slot)) continue
        const curState = nextStates.get(remote.slot) ?? stateMap.get(remote.slot)
        if (!curState) continue
        const localRecord = await backend.impl.read(remote.slot)
        const conflict: CloudConflictRecord = {
          slot: remote.slot,
          detectedAt: now,
          baseRevision: curState.baseRevision,
          local: {
            revision: curState.localRevision,
            digest: curState.digest,
            updatedAt: curState.updatedAt,
            deleted: curState.deleted,
            ...(!curState.deleted && localRecord ? { record: localRecord } : {}),
          },
          remote,
          orderKey: conflictOrderKey({ updatedAt: curState.updatedAt, digest: curState.digest, revision: curState.localRevision }, remote),
        }
        conflictMap.set(remote.slot, conflict)
        newConflicts.push(conflict)
      }
    }

    const finalMeta: CloudDeviceMeta = {
      ...workingMeta,
      cursor: pushCursor ?? workingMeta.cursor,
      lastSyncedAt: now,
      lastError: '',
    }
    const retainedQueue = combinedQueue.filter((e) => !dequeueSeqs.includes(e.seq))
    await deps.cloudStorage.applyBatch({
      meta: finalMeta,
      slotStates: [...nextStates.values()],
      enqueue: enqueueExtra.filter((e) => !dequeueSeqs.includes(e.seq)),
      dequeueSeqs,
      upsertConflicts: newConflicts,
      upsertTombstones: tombEval.upserts,
      slotCommits,
    })

    for (const conflict of newConflicts) deps.emitConflict({ slot: conflict.slot, conflict: structuredClone(conflict) })

    const finalTombs = new Map(existingTombstones.map((t) => [t.id, t]))
    for (const t of tombEval.upserts) finalTombs.set(t.id, t)
    const outcome: SyncOutcome = {
      status: conflictMap.size > 0 ? 'conflict' : 'synced',
      pushed: pushedCount,
      pulled: pulledCount,
      conflicts: conflictMap.size,
      orphanTombstonesQueued: retainedQueue.filter((e) => e.kind === 'orphan-tombstone').length,
      remoteTombstonesPending: countPendingTombs([...finalTombs.values()]),
      ignoredClaimedTombstones: tombEval.ignoredClaimedCount,
      syncedAt: now,
    }
    deps.emitSync(outcome)
    return outcome
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    await deps.cloudStorage.applyBatch({ meta: { ...meta, lastError: message.slice(0, 512) } }).catch(() => undefined)
    const errOutcome: SyncOutcome = {
      status: 'error',
      pushed: 0,
      pulled: 0,
      conflicts: existingConflicts.length,
      orphanTombstonesQueued: queue.filter((q) => q.kind === 'orphan-tombstone').length,
      remoteTombstonesPending: countPendingTombs(existingTombstones),
      ignoredClaimedTombstones: 0,
      syncedAt: now,
      error: message,
    }
    deps.emitSync(errOutcome)
    return errOutcome
  }
}

export async function runConflictResolution(
  deps: SyncHostDeps,
  slot: string,
  resolution: CloudConflictResolution,
  now = Date.now(),
): Promise<ConflictResolveResult> {
  const [meta, states, queue, conflicts, existingProv] = await Promise.all([
    deps.cloudStorage.meta(),
    deps.cloudStorage.slotStates(),
    deps.cloudStorage.queue(),
    deps.cloudStorage.conflicts(),
    deps.cloudStorage.slotStates().then(() => deps.storage.records()),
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

  if (resolution === 'keep-local') {
    const rev = Math.max(conflict.local.revision, conflict.remote.revision) + 1
    const mut = prepareSlotMutation(
      workingMeta,
      slot,
      { slot, localRevision: rev - 1, baseRevision: conflict.remote.revision, digest: conflict.local.digest, updatedAt: now, dirty: true, deleted: conflict.local.deleted },
      conflict.local.record,
      conflict.local.digest,
      now,
      conflict.local.deleted,
    )
    workingMeta = mut.meta
    slotStates.push(mut.slotState)
    enqueue.push(mut.entry)
  } else if (resolution === 'use-remote') {
    if (conflict.remote.deleted) {
      slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, undefined, slot, [], true))
      slotStates.push({ slot, localRevision: conflict.remote.revision, baseRevision: conflict.remote.revision, digest: '', updatedAt: conflict.remote.updatedAt, dirty: false, deleted: true })
    } else if (conflict.remote.record) {
      const provenance = rebuildProvenanceForRecord(conflict.remote.record, backend.name, loadedUnits, existingProv, [], now)
      slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, conflict.remote.record, slot, provenance, false))
      slotStates.push({ slot, localRevision: conflict.remote.revision, baseRevision: conflict.remote.revision, digest: conflict.remote.digest, updatedAt: conflict.remote.updatedAt, dirty: false, deleted: false })
    }
  } else {
    const existingSet = new Set([...(await backend.impl.list()), ...stateMap.keys()])
    const rev = Math.max(conflict.local.revision, conflict.remote.revision) + 1
    const keepLocalMut = prepareSlotMutation(
      workingMeta,
      slot,
      { slot, localRevision: rev - 1, baseRevision: conflict.remote.revision, digest: conflict.local.digest, updatedAt: now, dirty: true, deleted: conflict.local.deleted },
      conflict.local.record,
      conflict.local.digest,
      now,
      conflict.local.deleted,
    )
    workingMeta = keepLocalMut.meta
    slotStates.push(keepLocalMut.slotState)
    enqueue.push(keepLocalMut.entry)

    if (!conflict.remote.deleted && conflict.remote.record) {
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
    if (filter && !filter.has(slot)) continue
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
    .filter((q) => q.kind === 'orphan-tombstone' && q.tombstone && (!filter || filter.has(q.slot)))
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
  const existingSlots = new Set([...(await backend.impl.list()), ...states.map((s) => s.slot)])
  const stateMap = new Map(states.map((s) => [s.slot, s]))

  let workingMeta = meta
  const slotStates: SlotSyncState[] = []
  const enqueue: SyncQueueEntry[] = []
  const upsertConflicts: CloudConflictRecord[] = []
  const slotCommits: CloudSlotCommit[] = []
  const importedSlots: string[] = []
  const skippedSlots: string[] = []
  const copySlots: string[] = []

  for (const rec of bundle.records) {
    const incomingDigest = await computeSaveDigest(rec)
    const existingLocal = await backend.impl.read(rec.slot)
    if (!existingLocal || mode === 'overwrite') {
      const prov = rebuildProvenanceForRecord(rec, backend.name, loadedUnits, existingProv, bundle.provenances ?? [], now)
      slotCommits.push(await writeSlotToBackendAndBuildCommit(backend, rec, rec.slot, prov, false))
      const mut = prepareSlotMutation(workingMeta, rec.slot, stateMap.get(rec.slot), rec, incomingDigest, now, false)
      workingMeta = mut.meta
      stateMap.set(rec.slot, mut.slotState)
      slotStates.push(mut.slotState)
      enqueue.push(mut.entry)
      existingSlots.add(rec.slot)
      importedSlots.push(rec.slot)
      continue
    }

    const localDigest = await computeSaveDigest(existingLocal)
    if (localDigest === incomingDigest) {
      skippedSlots.push(rec.slot)
      continue
    }

    if (mode === 'conflict') {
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
    const mut = prepareSlotMutation(workingMeta, copySlot, undefined, copied, copyDigest, now, false)
    workingMeta = mut.meta
    existingSlots.add(copySlot)
    slotStates.push(mut.slotState)
    enqueue.push(mut.entry)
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
