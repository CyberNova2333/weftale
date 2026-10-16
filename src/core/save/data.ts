import { copySaveState, type SaveState } from '../../shared/save-state'

export interface SaveRecord extends SaveState {
  format: 1
  slot: string
  savedAt: number
  units: Array<{ id: string; version: string }>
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

export function copySaveRecord(input: unknown): SaveRecord {
  if (!input || typeof input !== 'object') throw new Error('存档须为对象')
  const record = input as SaveRecord
  if (record.format !== 1) throw new Error('不支持的存档格式版本')
  checkSlot(record.slot)
  if (!timestamp(record.savedAt)) throw new Error('存档时间不合法')
  if (!Array.isArray(record.units) || !record.units.every((unit) => unit && typeof unit.id === 'string' && stableId.test(unit.id)
    && typeof unit.version === 'string' && version.test(unit.version))) throw new Error('存档单元列表不合法')
  if (new Set(record.units.map((unit) => unit.id)).size !== record.units.length) throw new Error('存档单元列表含重复身份')
  return { format: 1, slot: record.slot, savedAt: record.savedAt, ...copySaveState(record), units: record.units.map((unit) => ({ id: unit.id, version: unit.version })) }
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
