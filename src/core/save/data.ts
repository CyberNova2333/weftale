// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { copySaveState, type SaveState } from '../../shared/save-state'
import { copyGrowthSnapshot, type GrowthSaveSnapshot } from '../../shared/growth-save'

/** 舞台快照（Q56／Q61：stage:compose.snapshot() 随存档保存为可选字段 stage；立绘可带 params，Q68）；Save 不 import Stage，按其形状在此声明。 */
export interface StageSnapshotData {
  bg: string | null
  cast: Array<{ id: string; asset: string; position: 'left' | 'center' | 'right' | number; y?: number; scale?: number; layer: number; params?: Record<string, unknown> }>
  camera: { zoom: number; x: number; y: number }
}

export interface SaveRecord extends SaveState {
  format: 1
  slot: string
  savedAt: number
  units: Array<{ id: string; version: string }>
  stage?: StageSnapshotData
  growth?: GrowthSaveSnapshot
}

export interface ProvenanceV1 {
  schema: 1
  unitId: string
  version: string
  blockId: string
  bytes: number
  firstWrittenAt: number
  lastClaimedAt: number
  cleanable: 'closed' | 'public'
}

export interface Provenance {
  schema: 2
  unitId: string
  unitName: string
  version: string
  blockId: string
  summary: string
  bytes: number
  firstWrittenAt: number
  lastClaimedAt: number
  cleanable: 'closed' | 'public'
}

export type AnyProvenance = ProvenanceV1 | Provenance

export interface InheritedWrite {
  id: string
  source: SaveRecord
  target: SaveRecord
}

export interface SaveBackend {
  /** 标识实际存储空间。切换账号或存储目录时须使用不同身份。 */
  inheritanceId?: string
  /** 原子核对原档且仅建空槽；同一操作重试须返回原裁决。 */
  createInherited?(write: InheritedWrite): Promise<'created' | 'occupied' | 'source-changed'>
  list(): Promise<string[]>
  read(slot: string): Promise<SaveRecord | undefined>
  write(slot: string, data: SaveRecord): Promise<void>
  remove(slot: string): Promise<void>
}

export interface SaveCodec {
  encode(data: SaveRecord): string
  decode(text: string): SaveRecord
}

export function checkSlot(slot: string): void {
  if (typeof slot !== 'string' || slot.length === 0) throw new Error('存档槽位编号须为非空字符串')
}

const stableId = /^[a-z0-9][a-z0-9.-]{2,127}$/
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const timestamp = (value: number) => Number.isSafeInteger(value) && value >= 0

const unit01 = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1

const STAGE_PARAMS_MAX_DEPTH = 32
const FORBIDDEN_PARAM_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** 递归校验并复制立绘 params：限制嵌套深度并拒绝原型污染保留键（H-11）。 */
function sanitizeStageParams(value: unknown, depth = 0): unknown {
  if (depth > STAGE_PARAMS_MAX_DEPTH) throw new Error('舞台快照立绘参数嵌套过深')
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => sanitizeStageParams(item, depth + 1))
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_PARAM_KEYS.has(key)) throw new Error(`舞台快照立绘参数包含禁止的原型键：${key}`)
  }
  const src = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(src)) {
    if (FORBIDDEN_PARAM_KEYS.has(key)) throw new Error(`舞台快照立绘参数包含禁止的原型键：${key}`)
    Object.defineProperty(out, key, {
      value: sanitizeStageParams(src[key], depth + 1),
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return out
}

/** 校验并复制舞台快照；形状不对即视为存档损坏。 */
export function copyStageSnapshot(input: unknown): StageSnapshotData {
  const s = input as StageSnapshotData | null
  if (!s || typeof s !== 'object') throw new Error('存档里的舞台快照须为对象')
  if (s.bg !== null && typeof s.bg !== 'string') throw new Error('舞台快照的背景不合法')
  if (!Array.isArray(s.cast) || !s.cast.every((c) => c && typeof c.id === 'string' && c.id !== '' && typeof c.asset === 'string'
    && (c.position === 'left' || c.position === 'center' || c.position === 'right' || unit01(c.position)) && Number.isInteger(c.layer)
    && (c.y === undefined || unit01(c.y)) && (c.scale === undefined || (typeof c.scale === 'number' && Number.isFinite(c.scale) && c.scale > 0 && c.scale <= 8))
    && (c.params === undefined || (typeof c.params === 'object' && c.params !== null && !Array.isArray(c.params))))) throw new Error('舞台快照的立绘列表不合法')
  if (new Set(s.cast.map((c) => c.id)).size !== s.cast.length) throw new Error('舞台快照的立绘 id 重复')
  const cam = s.camera
  if (!cam || typeof cam.zoom !== 'number' || !Number.isFinite(cam.zoom) || cam.zoom <= 0 || !unit01(cam.x) || !unit01(cam.y)) throw new Error('舞台快照的镜头不合法')
  return {
    bg: s.bg,
    cast: s.cast.map((c) => ({ id: c.id, asset: c.asset, position: c.position, ...(c.y !== undefined ? { y: c.y } : {}), ...(c.scale !== undefined ? { scale: c.scale } : {}), layer: c.layer, ...(c.params !== undefined ? { params: sanitizeStageParams(c.params) as Record<string, unknown> } : {}) })),
    camera: { zoom: cam.zoom, x: cam.x, y: cam.y },
  }
}

export function copySaveRecord(input: unknown): SaveRecord {
  if (!input || typeof input !== 'object') throw new Error('存档须为对象')
  const record = input as SaveRecord
  if (record.format !== 1) throw new Error('不支持的存档格式版本')
  checkSlot(record.slot)
  if (!timestamp(record.savedAt)) throw new Error('存档时间不合法')
  if (!Array.isArray(record.units) || !record.units.every((unit) => unit && typeof unit.id === 'string' && stableId.test(unit.id)
    && typeof unit.version === 'string' && version.test(unit.version))) throw new Error('存档单元列表不合法')
  if (new Set(record.units.map((unit) => unit.id)).size !== record.units.length) throw new Error('存档单元列表含重复身份')
  return {
    format: 1, slot: record.slot, savedAt: record.savedAt, ...copySaveState(record), units: record.units.map((unit) => ({ id: unit.id, version: unit.version })),
    ...(record.stage !== undefined ? { stage: copyStageSnapshot(record.stage) } : {}),
    ...(record.growth !== undefined ? { growth: copyGrowthSnapshot(record.growth) } : {}),
  }
}

export function blockId(backend: string, slot: string, namespace: string): string {
  return JSON.stringify([backend, slot, namespace])
}

export function blockLocation(id: string): [string, string, string] {
  const location: unknown = JSON.parse(id)
  if (!Array.isArray(location) || location.length !== 3 || !location.every((value) => typeof value === 'string')
    || !location[0] || !location[1] || !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(location[2]!)) throw new Error('归属登记的数据块编号损坏')
  return location as [string, string, string]
}

/** 将 blockId 转成不含绝对路径的中性默认摘要（兼容迁移 schema 1 归属记录）。 */
export function defaultProvenanceSummary(id: string): string {
  const [scope, slot, namespace] = blockLocation(id)
  if (scope === 'public') return `可清理数据块 ${slot}:${namespace}`
  return `存档槽「${slot}」的「${namespace}」进度块`
}

export function copyProvenance(input: unknown): Provenance {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('归属登记损坏')
  const record = input as Record<string, unknown>
  if ((record.schema !== 1 && record.schema !== 2) || typeof record.unitId !== 'string' || !stableId.test(record.unitId)
    || typeof record.version !== 'string' || !version.test(record.version) || typeof record.blockId !== 'string'
    || typeof record.bytes !== 'number' || !timestamp(record.bytes)
    || typeof record.firstWrittenAt !== 'number' || !timestamp(record.firstWrittenAt)
    || typeof record.lastClaimedAt !== 'number' || !timestamp(record.lastClaimedAt)
    || record.lastClaimedAt < record.firstWrittenAt || (record.cleanable !== 'closed' && record.cleanable !== 'public')) {
    throw new Error('归属登记损坏或版本不受支持')
  }
  blockLocation(record.blockId)
  if (record.schema === 1) {
    return {
      schema: 2,
      unitId: record.unitId,
      unitName: record.unitId,
      version: record.version,
      blockId: record.blockId,
      summary: defaultProvenanceSummary(record.blockId),
      bytes: record.bytes,
      firstWrittenAt: record.firstWrittenAt,
      lastClaimedAt: record.lastClaimedAt,
      cleanable: record.cleanable,
    }
  }
  if (typeof record.unitName !== 'string' || !record.unitName.trim() || record.unitName.length > 128
    || typeof record.summary !== 'string' || !record.summary.trim() || record.summary.length > 256) {
    throw new Error('归属登记损坏或版本不受支持')
  }
  return {
    schema: 2,
    unitId: record.unitId,
    unitName: record.unitName.trim(),
    version: record.version,
    blockId: record.blockId,
    summary: record.summary.trim(),
    bytes: record.bytes,
    firstWrittenAt: record.firstWrittenAt,
    lastClaimedAt: record.lastClaimedAt,
    cleanable: record.cleanable,
  }
}

export const jsonCodec: SaveCodec = {
  encode: (data) => JSON.stringify(copySaveRecord(data)),
  decode: (text) => copySaveRecord(JSON.parse(text)),
}
