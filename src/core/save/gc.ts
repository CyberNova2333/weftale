// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// §20 孤儿垃圾清理（GC）纯函数逻辑与 TBD 21 配置口径（Q121）。
import { canonicalize } from '../../shared/jcs'
import { toBytes } from '../../shared/bytes'
import { sha256 } from '../../shared/hash'
import { blockLocation, copySaveRecord, type Provenance, type SaveRecord } from './data'
import type { OrphanPurgeTombstone } from './cloud'

export const MS_PER_DAY = 86_400_000
export const DEFAULT_GC_AGE_DAYS = 30
export const DEFAULT_GC_MAX_BYTES = 64 * 1024 * 1024
export const DEFAULT_GC_COOLDOWN_DAYS = 7

const MAX_AGE_DAYS = 3650
const MIN_MAX_BYTES = 1024
const MAX_MAX_BYTES = 10 * 1024 * 1024 * 1024
const MAX_COOLDOWN_DAYS = 365

/** 闭环保存于 adv-save 库的孤儿清理配置（§20.10：扩展单元不可读写或改写）。 */
export interface GcConfig {
  readonly schema: 1
  readonly enabled: boolean
  readonly maxAgeDays: number
  readonly maxBytes: number
  readonly cooldownDays: number
  readonly lastNotifiedAt: number
  readonly skippedBatchDigest: string
}

export type GcConfigPatch = Partial<Pick<GcConfig, 'enabled' | 'maxAgeDays' | 'maxBytes' | 'cooldownDays'>>

export const DEFAULT_GC_CONFIG: Readonly<GcConfig> = Object.freeze({
  schema: 1,
  enabled: true,
  maxAgeDays: DEFAULT_GC_AGE_DAYS,
  maxBytes: DEFAULT_GC_MAX_BYTES,
  cooldownDays: DEFAULT_GC_COOLDOWN_DAYS,
  lastNotifiedAt: 0,
  skippedBatchDigest: '',
})

export type GcReason = 'age' | 'size'

export interface GcCandidate {
  readonly unitId: string
  readonly unitName: string
  readonly version: string
  readonly blockId: string
  readonly summary: string
  readonly bytes: number
  readonly firstWrittenAt: number
  readonly lastClaimedAt: number
  readonly cleanable: 'closed' | 'public'
  readonly unitTotalBytes: number
  readonly reasons: readonly GcReason[]
  /** 仅可清理且达标的 public 数据块允许默认勾选；closed 进度块始终默认不勾选（§20.9／Q121）。 */
  readonly defaultChecked: boolean
  /** TBD 22／Q123：另一设备已确认清除并随云同步传入的建议（始终维持不默认勾选、不自动删）。 */
  readonly remoteSuggested?: boolean
  readonly remoteTombstoneId?: string
}

export interface GcScanResult {
  readonly all: readonly GcCandidate[]
  readonly triggered: readonly GcCandidate[]
  readonly batchDigest: string
  readonly shouldPrompt: boolean
  readonly totalOrphanBytes: number
  readonly config: GcConfig
}

export interface GcPurgeResult {
  readonly purgedBlocks: number
  readonly freedBytes: number
  readonly blockIds: readonly string[]
  readonly cleanedAt: number
}

const isSafeTimestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** 读取并校验闭环 GC 配置；缺失时回落 TBD 21 默认配置，损坏则抛错（fail-closed）。 */
export function copyGcConfig(input: unknown): GcConfig {
  if (input === undefined) return { ...DEFAULT_GC_CONFIG }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('孤儿清理配置损坏')
  const raw = input as Record<string, unknown>
  if (raw.schema !== 1 || typeof raw.enabled !== 'boolean'
    || typeof raw.maxAgeDays !== 'number' || !Number.isInteger(raw.maxAgeDays) || raw.maxAgeDays < 1 || raw.maxAgeDays > MAX_AGE_DAYS
    || typeof raw.maxBytes !== 'number' || !Number.isSafeInteger(raw.maxBytes) || raw.maxBytes < MIN_MAX_BYTES || raw.maxBytes > MAX_MAX_BYTES
    || typeof raw.cooldownDays !== 'number' || !Number.isInteger(raw.cooldownDays) || raw.cooldownDays < 0 || raw.cooldownDays > MAX_COOLDOWN_DAYS
    || !isSafeTimestamp(raw.lastNotifiedAt) || typeof raw.skippedBatchDigest !== 'string' || raw.skippedBatchDigest.length > 128) {
    throw new Error('孤儿清理配置损坏或超出允许范围')
  }
  return {
    schema: 1,
    enabled: raw.enabled,
    maxAgeDays: raw.maxAgeDays,
    maxBytes: raw.maxBytes,
    cooldownDays: raw.cooldownDays,
    lastNotifiedAt: raw.lastNotifiedAt,
    skippedBatchDigest: raw.skippedBatchDigest,
  }
}

export function patchGcConfig(current: GcConfig, patch: GcConfigPatch): GcConfig {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('无效的孤儿清理配置修改')
  for (const key of Object.keys(patch)) {
    if (!['enabled', 'maxAgeDays', 'maxBytes', 'cooldownDays'].includes(key)) throw new Error(`不允许通过用户设置修改字段：${key}`)
  }
  return copyGcConfig({
    ...current,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.maxAgeDays !== undefined ? { maxAgeDays: patch.maxAgeDays } : {}),
    ...(patch.maxBytes !== undefined ? { maxBytes: patch.maxBytes } : {}),
    ...(patch.cooldownDays !== undefined ? { cooldownDays: patch.cooldownDays } : {}),
  })
}

export async function scanOrphanCandidates(
  records: ReadonlyArray<Provenance & { orphan: boolean }>,
  config: GcConfig,
  now = Date.now(),
  remoteSuggestions: ReadonlyArray<OrphanPurgeTombstone> = [],
): Promise<GcScanResult> {
  const activeTombstones = remoteSuggestions.filter((t) => !t.status || t.status === 'pending-confirm')
  const matchTombstone = (record: Provenance): OrphanPurgeTombstone | undefined => {
    const [scope, slot, namespace] = blockLocation(record.blockId)
    if (scope === 'public') return undefined
    return activeTombstones.find((t) => (
      t.unitId === record.unitId
      && (t.blockId === record.blockId || (slot !== '' && t.slot === slot && t.namespace === namespace))
    ))
  }
  const orphans = records.filter((record) => record.orphan)
  const unitBytes = new Map<string, number>()
  let totalOrphanBytes = 0
  for (const record of orphans) {
    unitBytes.set(record.unitId, (unitBytes.get(record.unitId) ?? 0) + record.bytes)
    totalOrphanBytes += record.bytes
  }
  const maxAgeMs = config.maxAgeDays * MS_PER_DAY
  const all: GcCandidate[] = orphans.map((record) => {
    const unitTotalBytes = unitBytes.get(record.unitId) ?? record.bytes
    const reasons: GcReason[] = []
    if (now - record.lastClaimedAt >= maxAgeMs) reasons.push('age')
    if (unitTotalBytes >= config.maxBytes) reasons.push('size')
    const matched = matchTombstone(record)
    return {
      unitId: record.unitId,
      unitName: record.unitName,
      version: record.version,
      blockId: record.blockId,
      summary: record.summary,
      bytes: record.bytes,
      firstWrittenAt: record.firstWrittenAt,
      lastClaimedAt: record.lastClaimedAt,
      cleanable: record.cleanable,
      unitTotalBytes,
      reasons,
      defaultChecked: record.cleanable === 'public' && reasons.length > 0,
      ...(matched ? { remoteSuggested: true, remoteTombstoneId: matched.id } : {}),
    }
  }).sort((a, b) => {
    const trigDiff = Number(b.reasons.length > 0 || Boolean(b.remoteSuggested)) - Number(a.reasons.length > 0 || Boolean(a.remoteSuggested))
    if (trigDiff) return trigDiff
    if (a.cleanable !== b.cleanable) return a.cleanable === 'public' ? -1 : 1
    if (Boolean(a.remoteSuggested) !== Boolean(b.remoteSuggested)) return a.remoteSuggested ? -1 : 1
    if (a.unitTotalBytes !== b.unitTotalBytes) return b.unitTotalBytes - a.unitTotalBytes
    if (a.lastClaimedAt !== b.lastClaimedAt) return a.lastClaimedAt - b.lastClaimedAt
    return a.blockId < b.blockId ? -1 : a.blockId > b.blockId ? 1 : 0
  })

  const triggered = all.filter((item) => item.reasons.length > 0 || Boolean(item.remoteSuggested))
  const batchDigest = triggered.length === 0
    ? ''
    : await sha256(toBytes(canonicalize(
      triggered.map((item) => ({
        unitId: item.unitId,
        blockId: item.blockId,
        cleanable: item.cleanable,
        reasons: item.reasons,
        ...(item.remoteSuggested ? { remoteTombstoneId: item.remoteTombstoneId ?? '' } : {}),
      })).sort((x, y) => (x.blockId < y.blockId ? -1 : x.blockId > y.blockId ? 1 : 0)),
    )))

  const shouldPrompt = config.enabled
    && triggered.length > 0
    && (
      batchDigest !== config.skippedBatchDigest
      || (config.cooldownDays > 0 && now - config.lastNotifiedAt >= config.cooldownDays * MS_PER_DAY)
    )

  return { all, triggered, batchDigest, shouldPrompt, totalOrphanBytes, config }
}

/**
 * 剥离已清理孤儿命名空间及已移除单元的养成依赖快照：
 * 保留 `undefined` 与 `schema: 1` 原形，以便仍有其他未清理缺失包时保守锁住数值读取。
 */
export function stripOrphanGrowthFromSnapshot(
  growth: SaveRecord['growth'],
  purgedNamespaces: ReadonlySet<string>,
  fullyRemovedUnitIds: ReadonlySet<string>,
): SaveRecord['growth'] {
  if (!growth) return undefined
  const inDeletedNamespace = (flag: string) => purgedNamespaces.has(flag.slice(0, flag.indexOf(':')))
  const unresolvedUnits = growth.unresolvedUnits?.filter((u) => !fullyRemovedUnitIds.has(u.id))
  const awakenings = growth.awakenings.filter((a) => !inDeletedNamespace(a.flag))
  if (growth.schema === 1) {
    return {
      schema: 1,
      awakenings,
      ...(unresolvedUnits?.length ? { unresolvedUnits } : {}),
    }
  }
  const unresolvedSkillUnits = growth.unresolvedSkillUnits?.filter((u) => !fullyRemovedUnitIds.has(u.id))
  const skillUps = growth.skillUps.filter((s) => !inDeletedNamespace(s.flag))
  return {
    schema: 2,
    awakenings,
    skillUps,
    ...(unresolvedUnits?.length ? { unresolvedUnits } : {}),
    ...(unresolvedSkillUnits?.length ? { unresolvedSkillUnits } : {}),
  }
}

/**
 * 在用户经过二次确认清理已卸载单元的 closed 存档旗标块时，从对应存档槽位安全剥离这些孤儿命名空间，
 * 保留槽位容器、core/sui 及其他单元与仍在场单元的全部进度（§20.8 GC2／§20.9／Q121）。
 */
export function stripOrphanFlagsFromSaveRecord(
  record: SaveRecord,
  purgedNamespaces: ReadonlySet<string>,
  fullyRemovedUnitIds: ReadonlySet<string>,
): SaveRecord {
  const nextFlags: Record<string, SaveRecord['flags'][string]> = {}
  for (const [key, value] of Object.entries(record.flags)) {
    const sep = key.indexOf(':')
    const namespace = sep >= 0 ? key.slice(0, sep) : ''
    if (purgedNamespaces.has(namespace)) continue
    nextFlags[key] = value
  }
  const nextUnits = record.units.filter((unit) => !fullyRemovedUnitIds.has(unit.id))
  const nextGrowth = stripOrphanGrowthFromSnapshot(record.growth, purgedNamespaces, fullyRemovedUnitIds)

  return copySaveRecord({
    format: record.format,
    slot: record.slot,
    savedAt: record.savedAt,
    ...(record.cycle !== undefined ? { cycle: record.cycle } : {}),
    position: record.position,
    flags: nextFlags,
    rng: record.rng,
    visited: record.visited,
    units: nextUnits,
    ...(record.stage !== undefined ? { stage: record.stage } : {}),
    ...(nextGrowth !== undefined ? { growth: nextGrowth } : {}),
  })
}
