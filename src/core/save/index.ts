import type { Context } from 'cordis'
import type { FlagValue } from '../../shared/ir'
import type { ImplSlotDecl } from '../../shared/contract-decl'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import contract from './contract'
import { jsonCodec, type SaveBackend, type SaveCodec } from './data'
import { SaveManager, type LoadResult, type OrphanRecord, type SaveDependencies, type SaveUnit, type SlotSummary } from './manager'
import { indexedDbSaveStorage } from './storage'

export { contract }
export type { SaveRecord, SaveBackend, SaveCodec, Provenance } from './data'
export type { SlotSummary, LoadResult, OrphanRecord } from './manager'

export interface SaveSlotsService {
  list(): Promise<SlotSummary[]>
  save(slot: string): Promise<SlotSummary>
  load(slot: string): Promise<LoadResult>
  remove(slot: string): Promise<void>
}

export interface SaveOrphansService { list(): Promise<OrphanRecord[]> }

declare module 'cordis' {
  interface Events {
    'save:on-save'(payload: SlotSummary): void
    'save:on-load'(payload: LoadResult): void
    'save:on-orphan-detected'(payload: { records: OrphanRecord[] }): void
  }
}

const implDecl = (name: string): ImplSlotDecl => {
  const declaration = contract.implSlots.find((slot) => slot.name === name)
  if (!declaration) throw new Error(`契约未登记实现位：${name}`)
  return declaration
}

export const name = 'save'
export const inject = ['kernel:loader', 'script:vm']

export function apply(ctx: Context): void {
  const loader = () => ctx.get('kernel:loader') as WriteAuthorizer & { units(): SaveUnit[] }
  const storage = indexedDbSaveStorage()
  const backends = new ImplSlot<SaveBackend>(implDecl('save:backend@1'), loader)
  const codecs = new ImplSlot<SaveCodec>(implDecl('save:codec-impl@1'), loader)
  const stores = new ImplSlot<SaveOrphansService>(implDecl('save:orphan-store@1'), loader)
  const resolveField = new MechanismSlot<{ name: string; value: FlagValue }, FlagValue>(contract.mechanismSlots[0], loader)
  codecs.registerBuiltin('json', jsonCodec)
  const codec = (): SaveCodec => {
    const current = codecs.current()
    if (!current) throw new Error('没有可用的存档编解码器')
    return current.impl
  }
  const manager = new SaveManager({
    storage,
    backend: () => {
      const current = backends.current()
      if (!current) throw new Error('没有可用的存档后端')
      return current
    },
    codec,
    units: () => loader().units(),
    vm: () => ctx.get('script:vm') as ReturnType<SaveDependencies['vm']>,
    resolveField: (input) => resolveField.run(input, (field) => field.value),
    emit: (event, payload) => {
      if (event === 'save:on-save') ctx.emit(event, payload as SlotSummary)
      else ctx.emit(event, payload as LoadResult)
    },
  })
  backends.registerBuiltin('indexeddb', Object.freeze({
    ...storage.backend,
    write: (slot: string, data: Parameters<SaveBackend['write']>[1]) => manager.writeBuiltin(slot, data),
  }))
  const orphans: SaveOrphansService = { list: () => manager.orphans() }
  stores.registerBuiltin('indexeddb', Object.freeze(orphans))
  ctx.provide('save:backend@1', backends)
  ctx.provide('save:codec-impl@1', codecs)
  ctx.provide('save:orphan-store@1', stores)
  ctx.provide('save:resolve-field', resolveField)
  ctx.provide('save:codec', { encode: (data) => codec().encode(data), decode: (text) => codec().decode(text) } satisfies SaveCodec)
  ctx.provide('save:orphans', orphans)
  ctx.provide('save:slots', {
    list: () => manager.list(), save: (slot) => manager.save(slot), load: (slot) => manager.load(slot), remove: (slot) => manager.remove(slot),
  } satisfies SaveSlotsService)
  ctx.on('kernel:on-unit-unloaded', (unit) => {
    void manager.orphans().then((records) => {
      const affected = records.filter((record) => record.unitId === unit.id && record.orphan)
      if (affected.length) ctx.emit('save:on-orphan-detected', { records: affected })
    }).catch((error: unknown) => console.error('归属登记读取失败，保留原数据', error))
  })
}
