import { afterEach, describe, expect, it } from 'vitest'
import { indexedDbSaveStorage } from '../../src/core/save/storage'
import { blockId, defaultProvenanceSummary, type SaveRecord, type Provenance, type ProvenanceV1 } from '../../src/core/save/data'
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
  const name = `adv-save-test-${crypto.randomUUID()}`
  databaseNames.push(name)
  return { name, storage: indexedDbSaveStorage(name) }
}

const data: SaveRecord = { format: 1, slot: 'one', savedAt: 123, position: { graph: 'demo:story', node: 'start', pc: 0 },
  flags: { 'demo:route': true }, rng: 7, visited: [], units: [{ id: 'demo.story', version: '1.0.0' }] }
const record: Provenance = {
  schema: 2, unitId: 'demo.story', unitName: 'demo.story', version: '1.0.0',
  blockId: blockId('indexeddb', 'one', 'demo'), summary: defaultProvenanceSummary(blockId('indexeddb', 'one', 'demo')),
  bytes: 19, firstWrittenAt: 123, lastClaimedAt: 123, cleanable: 'closed',
}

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
      const request = indexedDB.open(name)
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

  it('版本 3 数据库持久化 GC 配置、兼容迁移 schema 1 归属记录、并原子清除孤儿进度与可清理块', async () => {
    const { name, storage } = database()
    const legacyId = blockId('indexeddb', 'one', 'demo')
    const legacy: ProvenanceV1 = {
      schema: 1, unitId: 'demo.story', version: '1.0.0', blockId: legacyId,
      bytes: 20, firstWrittenAt: 100, lastClaimedAt: 100, cleanable: 'closed',
    }
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(name, 3)
      req.onupgradeneeded = () => {
        for (const store of ['slots', 'provenance', 'progress', 'gcConfig', 'publicBlocks']) {
          if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store)
        }
      }
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction(['slots', 'provenance'], 'readwrite')
        tx.objectStore('slots').put({
          ...data,
          flags: { 'core:keep': 1, 'demo:route': true },
        }, 'one')
        tx.objectStore('provenance').put(legacy, [legacy.unitId, legacy.blockId])
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => { db.close(); reject(tx.error) }
      }
      req.onerror = () => reject(req.error)
    })

    const reopened = indexedDbSaveStorage(name)
    const migrated = await reopened.records()
    expect(migrated).toHaveLength(1)
    expect(migrated[0]).toMatchObject({ schema: 2, unitId: 'demo.story', unitName: 'demo.story', blockId: legacyId })

    await reopened.saveGcConfig({ schema: 1, enabled: false, maxAgeDays: 14, maxBytes: 1024 * 1024, cooldownDays: 30, lastNotifiedAt: 500, skippedBatchDigest: 'sha256:abc' })
    expect(await reopened.gcConfig()).toMatchObject({ enabled: false, maxAgeDays: 14, cooldownDays: 30, skippedBatchDigest: 'sha256:abc' })

    await reopened.commitSlotAndPurgeProvenance({ ...data, flags: { 'core:keep': 1 }, units: [] }, [{ unitId: 'demo.story', blockId: legacyId }])
    expect((await reopened.backend.read('one'))!.flags).toEqual({ 'core:keep': 1 })
    expect(await reopened.records()).toEqual([])

    const pubId = blockId('public', 'cache', 'k1')
    const pubRecord: Provenance = {
      schema: 2, unitId: 'demo.pub', unitName: '可清理缓存', version: '1.0.0', blockId: pubId,
      summary: defaultProvenanceSummary(pubId), bytes: 4, firstWrittenAt: 100, lastClaimedAt: 100, cleanable: 'public',
    }
    await reopened.writePublicBlock(pubRecord, 'test')
    expect(await reopened.readPublicBlock('demo.pub', pubId)).toBe('test')
    await reopened.removePublicBlocks([{ unitId: 'demo.pub', blockId: pubId }])
    expect(await reopened.readPublicBlock('demo.pub', pubId)).toBeUndefined()
    expect(await reopened.records()).toEqual([])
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
