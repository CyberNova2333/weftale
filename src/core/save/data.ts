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

export interface Provenance {
  schema: 1
  unitId: string
  version: string
  blockId: string
  bytes: number
  firstWrittenAt: number
  lastClaimedAt: number
  cleanable: 'closed' | 'public'
}

export interface SaveBackend {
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
    cast: s.cast.map((c) => ({ id: c.id, asset: c.asset, position: c.position, ...(c.y !== undefined ? { y: c.y } : {}), ...(c.scale !== undefined ? { scale: c.scale } : {}), layer: c.layer, ...(c.params !== undefined ? { params: structuredClone(c.params) } : {}) })),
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

export function copyProvenance(input: unknown): Provenance {
  if (!input || typeof input !== 'object') throw new Error('归属登记损坏')
  const record = input as Provenance
  if (record.schema !== 1 || typeof record.unitId !== 'string' || !stableId.test(record.unitId)
    || typeof record.version !== 'string' || !version.test(record.version) || typeof record.blockId !== 'string'
    || !timestamp(record.bytes) || !timestamp(record.firstWrittenAt) || !timestamp(record.lastClaimedAt)
    || record.lastClaimedAt < record.firstWrittenAt || !['closed', 'public'].includes(record.cleanable)) throw new Error('归属登记损坏或版本不受支持')
  blockLocation(record.blockId)
  return { schema: 1, unitId: record.unitId, version: record.version, blockId: record.blockId, bytes: record.bytes,
    firstWrittenAt: record.firstWrittenAt, lastClaimedAt: record.lastClaimedAt, cleanable: record.cleanable }
}

export const jsonCodec: SaveCodec = {
  encode: (data) => JSON.stringify(copySaveRecord(data)),
  decode: (text) => copySaveRecord(JSON.parse(text)),
}
