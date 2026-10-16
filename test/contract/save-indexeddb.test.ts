import { afterEach, describe, expect, it } from 'vitest'
import { indexedDbSaveStorage } from '../../src/core/save/storage'
import { blockId, type SaveRecord, type Provenance } from '../../src/core/save/data'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import type { SaveSlotsService, SaveOrphansService } from '../../src/core/save/index'
import type { VmService } from '../../src/core/scriptplay/index'
import type { ImplSlot } from '../../src/shared/slots'
import type { SaveBackend } from '../../src/core/save/data'

const databaseNames: string[] = []
let harness: Harness | undefined
afterEach(async () => {
  await harness?.dispose()
  harness = undefined
  for (const name of databaseNames.splice(0)) await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('测试数据库仍被占用'))
  })
})

function database() {
  const name = `mr-save-test-${crypto.randomUUID()}`
  databaseNames.push(name)
  return { name, storage: indexedDbSaveStorage(name) }
}

const data: SaveRecord = { format: 1, slot: 'one', savedAt: 123, position: { graph: 'demo:story', node: 'start', pc: 0 },
  flags: { 'demo:route': true }, rng: 7, visited: [], units: [{ id: 'demo.story', version: '1.0.0' }] }
const record: Provenance = { schema: 1, unitId: 'demo.story', version: '1.0.0', blockId: blockId('indexeddb', 'one', 'demo'),
  bytes: 19, firstWrittenAt: 123, lastClaimedAt: 123, cleanable: 'closed' }

describe.skipIf(typeof indexedDB === 'undefined')('真实 IndexedDB 存档', () => {
  it('重建存储实例后仍可读；覆盖与删除同步更新归属', async () => {
    const { name, storage } = database()
    await storage.commit(data, [record])
    const reopened = indexedDbSaveStorage(name)
    expect(await reopened.backend.read('one')).toEqual(data)
    expect(await reopened.records()).toEqual([record])
    await reopened.commit({ ...data, flags: {} }, [])
    expect(await storage.records()).toEqual([])
    await reopened.remove('one')
    expect(await storage.backend.list()).toEqual([])
  })

  it('归属记录损坏时事务中止，原存档既不能被覆盖也不能被删除', async () => {
    const { name, storage } = database()
    await storage.commit(data, [record])
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const database = request.result
        const tx = database.transaction('provenance', 'readwrite')
        tx.objectStore('provenance').put({ schema: 999 }, ['broken', 'broken'])
        tx.oncomplete = () => { database.close(); resolve() }
        tx.onabort = () => { database.close(); reject(tx.error) }
      }
    })
    await expect(storage.commit({ ...data, rng: 999 }, [record])).rejects.toThrow('中止')
    expect(await storage.backend.read('one')).toEqual(data)
    await expect(storage.remove('one')).rejects.toThrow('中止')
    expect(await storage.backend.read('one')).toEqual(data)
    await expect(storage.records()).rejects.toThrow('归属登记')
  })

  it('真实 Kernel 经 Save 保存并恢复 VM；包卸载后只提示缺失并保留旗标', async () => {
    harness = await startKernel({ save: true })
    const files = await makeUnit({ ...baseManifest, id: 'demo.save-story', kind: 'datapack', ir: '^1', persistence: 'closed', flagNamespaces: ['demo'] }, {})
    expect((await harness.control.load({ form: 'builtin', source: { files } }))[0]!.status).toBe('loaded')
    const slots = harness.root.get('save:slots') as SaveSlotsService
    const orphans = harness.root.get('save:orphans') as SaveOrphansService
    const vm = harness.root.get('script:vm') as VmService
    const slot = `test-${crypto.randomUUID()}`
    try {
      vm.restore(data)
      await slots.save(slot)
      const backend = (harness.root.get('save:backend@1') as ImplSlot<SaveBackend>).current()!.impl
      await backend.write(slot, { ...data, slot, units: [{ id: 'demo.save-story', version: '1.0.0' }] })
      expect((await orphans.list()).find((entry) => entry.blockId === blockId('indexeddb', slot, 'demo'))).toMatchObject({ unitId: 'demo.save-story' })
      await harness.control.unload('demo.save-story')
      expect((await slots.load(slot)).missingUnits.map((unit) => unit.id)).toContain('demo.save-story')
      expect(vm.snapshot()!.flags).toEqual(data.flags)
      expect((await orphans.list()).find((entry) => entry.blockId === blockId('indexeddb', slot, 'demo'))).toMatchObject({ orphan: true, cleanable: 'closed' })
    } finally {
      await slots.remove(slot)
    }
  })
})
