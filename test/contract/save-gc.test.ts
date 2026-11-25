// §20 完整版孤儿垃圾清理（GC）、TBD 21 阈值与 TBD 22 schema 迁移契约（Q121）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockId, blockLocation, copyProvenance, copySaveRecord, defaultProvenanceSummary, type Provenance, type SaveRecord } from '../../src/core/save/data'
import { copyGcConfig, DEFAULT_GC_AGE_DAYS, DEFAULT_GC_CONFIG, DEFAULT_GC_COOLDOWN_DAYS, DEFAULT_GC_MAX_BYTES, MS_PER_DAY, patchGcConfig, type GcConfig, type GcPurgeResult } from '../../src/core/save/gc'
import { SaveManager, type SaveDependencies, type SaveUnit } from '../../src/core/save/manager'
import { jsonCodec } from '../../src/core/save/data'
import { createMemoryCloudStorage, type SaveStorage } from '../../src/core/save/storage'
import { copySaveState, type SaveState } from '../../src/shared/save-state'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import * as savePlugin from '../../src/core/save/index'
import { createGrowthProgress } from '../../src/core/growth/progress'
import type { GrowthAwakening, GrowthSkillUp } from '../../src/core/growth/data'
import { baseManifest, makeUnit } from '../helpers/packs'
import { toBytes } from '../../src/shared/bytes'

const harnesses: Harness[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (harnesses.length) await harnesses.pop()!.dispose()
})

function gcFixture() {
  let state: SaveState = {
    position: { graph: 'core:main', node: 'n1', pc: 0 },
    flags: { 'core:visited': true, 'demo:flag': 'kept', 'other:hp': 100 },
    rng: 42,
    visited: ['core:main#n1'],
  }
  let records: Provenance[] = []
  let gcCfg: GcConfig = copyGcConfig(DEFAULT_GC_CONFIG)
  const publicPayloads = new Map<string, Uint8Array | string>()
  let units: SaveUnit[] = [
    { id: 'demo.story', name: '演示外传故事包', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' },
    { id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' },
    { id: 'cache.mod', name: '可清理缓存扩展', version: '1.0.0', persistence: 'public' },
  ]
  const slots = new Map<string, SaveRecord>()
  const backend = {
    list: async () => [...slots.keys()],
    read: async (slot: string) => slots.has(slot) ? copySaveRecord(slots.get(slot)) : undefined,
    write: async (slot: string, record: SaveRecord) => { slots.set(slot, copySaveRecord(record)) },
    remove: async (slot: string) => { slots.delete(slot) },
  }
  const storage: SaveStorage = {
    backend,
    records: async () => records.map(copyProvenance),
    record: async (next) => {
      for (const entry of next) {
        records = records.filter((old) => !(old.unitId === entry.unitId && old.blockId === entry.blockId))
        records.push(copyProvenance(entry))
      }
    },
    commit: async (data, next) => {
      slots.set(data.slot, copySaveRecord(data))
      records = records.filter((entry) => blockLocation(entry.blockId)[1] !== data.slot)
      records.push(...next.map(copyProvenance))
    },
    replaceRecords: async (backendName, slot, next) => {
      records = records.filter((entry) => {
        const [name, savedSlot] = blockLocation(entry.blockId)
        return name !== backendName || savedSlot !== slot
      })
      records.push(...next.map(copyProvenance))
    },
    remove: async (slot) => {
      slots.delete(slot)
      records = records.filter((entry) => blockLocation(entry.blockId)[1] !== slot)
    },
    gcConfig: async () => copyGcConfig(gcCfg),
    saveGcConfig: async (config) => { gcCfg = copyGcConfig(config) },
    removeProvenance: async (entries) => {
      records = records.filter((r) => !entries.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
    },
    commitSlotAndPurgeProvenance: async (data, purge) => {
      slots.set(data.slot, copySaveRecord(data))
      records = records.filter((r) => !purge.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
    },
    writePublicBlock: async (record, payload) => {
      records = records.filter((old) => !(old.unitId === record.unitId && old.blockId === record.blockId))
      records.push(copyProvenance(record))
      publicPayloads.set(`${record.unitId}\0${record.blockId}`, payload instanceof Uint8Array ? payload.slice() : payload)
    },
    readPublicBlock: async (unitId, id) => publicPayloads.get(`${unitId}\0${id}`),
    removePublicBlocks: async (entries) => {
      records = records.filter((r) => !entries.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
      for (const e of entries) publicPayloads.delete(`${e.unitId}\0${e.blockId}`)
    },
  }
  const emit = vi.fn()
  const deps: SaveDependencies = {
    storage,
    backend: () => ({ name: 'indexeddb', impl: backend }),
    codec: () => jsonCodec,
    units: () => units,
    vm: () => ({ snapshot: () => copySaveState(state), restore: (s) => { state = copySaveState(s) }, stop: async () => {} }),
    resolveField: ({ value }) => value,
    emit,
  }
  return {
    manager: new SaveManager(deps),
    slots,
    emit,
    publicPayloads,
    corruptRecords: () => { records = [{ schema: 99 } as unknown as Provenance] },
    setUnits: (next: SaveUnit[]) => { units = next },
    pushRawProvenance: (p: Provenance) => { records.push(p) },
  }
}

describe('§20 孤儿 GC 配置默认值（TBD 21）与归属迁移（TBD 22）', () => {
  it('默认阈值为开启、30 天未认领、64 MiB 占用与 7 天冷却；非法修补一律拒绝', () => {
    expect([DEFAULT_GC_CONFIG.enabled, DEFAULT_GC_AGE_DAYS, DEFAULT_GC_MAX_BYTES, DEFAULT_GC_COOLDOWN_DAYS])
      .toEqual([true, 30, 64 * 1024 * 1024, 7])
    expect(() => patchGcConfig(DEFAULT_GC_CONFIG, { maxAgeDays: 0 })).toThrow('超出允许范围')
    expect(() => patchGcConfig(DEFAULT_GC_CONFIG, { maxBytes: 512 })).toThrow('超出允许范围')
    expect(() => patchGcConfig(DEFAULT_GC_CONFIG, { cooldownDays: -1 })).toThrow('超出允许范围')
    expect(() => patchGcConfig(DEFAULT_GC_CONFIG, { lastNotifiedAt: 123 } as never)).toThrow('不允许')
  })

  it('兼容向前迁移 schema 1 归属记录并回退安全名称与中性摘要', () => {
    const id = blockId('indexeddb', 'slot-1', 'demo')
    const migrated = copyProvenance({
      schema: 1,
      unitId: 'demo.story',
      version: '1.0.0',
      blockId: id,
      bytes: 128,
      firstWrittenAt: 100,
      lastClaimedAt: 200,
      cleanable: 'closed',
    })
    expect(migrated).toEqual({
      schema: 2,
      unitId: 'demo.story',
      unitName: 'demo.story',
      version: '1.0.0',
      blockId: id,
      summary: defaultProvenanceSummary(id),
      bytes: 128,
      firstWrittenAt: 100,
      lastClaimedAt: 200,
      cleanable: 'closed',
    })
  })
})

describe('§20 孤儿候选扫描、防疲劳与安全清理（Q121）', () => {
  it('区分超时候选与空间超限候选，按可清理性设置默认勾选，并遵守 BS4 冷却与停用继续记账', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const f = gcFixture()
    await f.manager.save('slot-1')
    await f.manager.writePublicBlock('cache.mod', 'explore-cache', 'index', '{"cached":true}', '探索地图索引缓存')
    // 写入过大但未超时的 public 块到 cache.mod（累计达到 64 MiB）
    const bigBlockId = blockId('public', 'assets-cache', 'atlas')
    f.pushRawProvenance({
      schema: 2,
      unitId: 'cache.mod',
      unitName: '可清理缓存扩展',
      version: '1.0.0',
      blockId: bigBlockId,
      summary: '合批纹理缓存',
      bytes: DEFAULT_GC_MAX_BYTES,
      firstWrittenAt: 1_000_000,
      lastClaimedAt: 1_000_000,
      cleanable: 'public',
    })
    // 卸载 demo.story 与 cache.mod，保留 other.pack
    f.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])

    // 紧接当前时刻：cache.mod 因 64 MiB 触发 size；demo.story 未达 30 天亦未超 64 MiB
    const scan0 = await f.manager.scanGc(1_000_000)
    expect(scan0.all.every((c) => c.unitId !== 'other.pack')).toBe(true)
    expect(scan0.triggered.map((c) => [c.blockId, c.reasons, c.defaultChecked])).toEqual([
      [bigBlockId, ['size'], true],
      [blockId('public', 'explore-cache', 'index'), ['size'], true],
    ])
    expect(scan0.shouldPrompt).toBe(true)

    // 暂不处理后，同一批在 7 天冷却内不重复弹出
    await f.manager.skipGcBatch(scan0.batchDigest, 1_000_000)
    expect((await f.manager.scanGc(1_000_000 + 6 * MS_PER_DAY)).shouldPrompt).toBe(false)
    // 超过 7 天冷却再次提示
    expect((await f.manager.scanGc(1_000_000 + 7 * MS_PER_DAY)).shouldPrompt).toBe(true)

    // 到 30 天时 demo.story（closed）亦因超时进入 triggered，且 batchDigest 改变重新提示；closed 绝不默认勾选
    nowSpy.mockReturnValue(1_000_000 + 30 * MS_PER_DAY)
    const scan30 = await f.manager.scanGc(1_000_000 + 30 * MS_PER_DAY)
    const demoCandidate = scan30.triggered.find((c) => c.unitId === 'demo.story')!
    expect(demoCandidate).toMatchObject({
      unitName: '演示外传故事包',
      cleanable: 'closed',
      reasons: ['age'],
      defaultChecked: false,
    })
    expect(scan30.shouldPrompt).toBe(true)

    // 当设为 cooldownDays = 0（同批仅提示一次）：跳过后即使过再久、同一批都不重弹
    await f.manager.setGcConfig({ cooldownDays: 0 })
    await f.manager.skipGcBatch(scan30.batchDigest, 1_000_000 + 30 * MS_PER_DAY)
    expect((await f.manager.scanGc(1_000_000 + 90 * MS_PER_DAY)).shouldPrompt).toBe(false)

    // 关闭总开关后不再提示，但孤儿列表仍继续记录（§20.10）
    await f.manager.setGcConfig({ enabled: false, cooldownDays: 7 })
    const scanDisabled = await f.manager.scanGc(1_000_000 + 100 * MS_PER_DAY)
    expect(scanDisabled.shouldPrompt).toBe(false)
    expect(scanDisabled.all.length).toBeGreaterThanOrEqual(3)
  })

  it('§20.9 运行期可清理性不符降级为 closed；在场／未登记／未确认／损坏登记一律拒绝清理（GC1–GC6）', async () => {
    const f = gcFixture()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mismatch = await f.manager.writePublicBlock('demo.story', 'unit-cache', 'k1', 'data')
    expect(mismatch.cleanable).toBe('closed')
    expect(warn).toHaveBeenCalled()

    await f.manager.writePublicBlock('cache.mod', 'unit-cache', 'k2', toBytes('hello'))
    await f.manager.save('s-live')
    f.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])

    // 无二次确认、未登记块、或在场单元均拒绝
    await expect(f.manager.purgeOrphans([mismatch.blockId], { confirmed: false })).rejects.toThrow('二次确认')
    await expect(f.manager.purgeOrphans([blockId('public', 'absent', 'none')], { confirmed: true })).rejects.toThrow('未登记归属')
    await expect(f.manager.purgeOrphans([blockId('indexeddb', 's-live', 'other')], { confirmed: true })).rejects.toThrow('仍在场')

    // 仅清理 public 块成功，保留其他孤儿
    const pubId = blockId('public', 'unit-cache', 'k2')
    const purgePub = await f.manager.purgeOrphans([pubId], { confirmed: true }, 5000)
    expect(purgePub).toMatchObject({ purgedBlocks: 1, freedBytes: 5, blockIds: [pubId], cleanedAt: 5000 })
    expect(await f.manager.readPublicBlock('cache.mod', 'unit-cache', 'k2')).toBeUndefined()

    // GC6：归属记录损坏时拒绝清理
    f.corruptRecords()
    await expect(f.manager.purgeOrphans([mismatch.blockId], { confirmed: true })).rejects.toThrow('归属登记')
  })

  it('A2 二次确认清理 closed 孤儿存档旗标块：仅剥离已卸载单元，保留存档槽、core 旗标与在场单元并广播事件', async () => {
    const f = gcFixture()
    f.setUnits([
      { id: 'demo.story', name: '演示外传故事包', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' },
      { id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' },
    ])
    await f.manager.save('keep-slot')
    f.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])

    const demoBlockId = blockId('indexeddb', 'keep-slot', 'demo')
    const res = await f.manager.purgeOrphans([demoBlockId], { confirmed: true }, 9999)
    expect(res.purgedBlocks).toBe(1)
    expect(res.blockIds).toEqual([demoBlockId])

    // 存档槽位本身保留，core 与 other.pack 进度完好，仅移除 demo 命名空间旗标与 demo.story 关联
    const slotAfter = f.slots.get('keep-slot')!
    expect(slotAfter.flags).toEqual({ 'core:visited': true, 'other:hp': 100 })
    expect(slotAfter.units).toEqual([{ id: 'other.pack', version: '1.2.0' }])

    // on-gc-completed 通知负载准确
    const gcEvents = f.emit.mock.calls.filter(([event]) => event === 'save:on-gc-completed')
    expect(gcEvents).toHaveLength(1)
    expect(gcEvents[0]![1] as GcPurgeResult).toMatchObject({ purgedBlocks: 1, blockIds: [demoBlockId], cleanedAt: 9999 })
  })

  it('读档后清理在途孤儿块并立即另存：不因 VM 残余已清理命名空间旗标报错且不写回已清理块', async () => {
    const f = gcFixture()
    f.setUnits([
      { id: 'demo.story', name: '演示外传故事包', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' },
      { id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' },
    ])
    await f.manager.save('keep-slot')
    f.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])

    // 读档后再以 VM 内残存 demo:progress 状态执行孤儿清理，接着另存到新槽位与旧槽位
    await f.manager.load('keep-slot')
    const demoBlockId = blockId('indexeddb', 'keep-slot', 'demo')
    await f.manager.purgeOrphans([demoBlockId], { confirmed: true }, 8888)

    await f.manager.save('resaved-slot')
    const resaved = f.slots.get('resaved-slot')!
    expect(resaved.flags).toEqual({ 'core:visited': true, 'other:hp': 100 })
    expect(resaved.units).toEqual([{ id: 'other.pack', version: '1.2.0' }])
  })

  it('清理孤儿进度块后保留 SaveState.cycle（周目／继承计数）', async () => {
    const f = gcFixture()
    f.setUnits([
      { id: 'demo.story', name: '演示外传故事包', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' },
      { id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' },
    ])
    await f.manager.save('cycle-slot')
    const saved = f.slots.get('cycle-slot')!
    f.slots.set('cycle-slot', { ...saved, cycle: { kind: 'inheritance', count: 3 } })
    f.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])

    await f.manager.purgeOrphans([blockId('indexeddb', 'cycle-slot', 'demo')], { confirmed: true }, 9001)
    const after = f.slots.get('cycle-slot')!
    expect(after.cycle).toEqual({ kind: 'inheritance', count: 3 })
    expect(after.flags).toEqual({ 'core:visited': true, 'other:hp': 100 })
  })

  it('purgeOrphans 先验后端、无 record 时照常清理 provenance，且批提交失败完整回滚外部与 public 数据', async () => {
    // 1. 未挂接外部后端时先拒绝，不改动 public 与其他槽位；本地槽位已被删但 provenance 仍在时照常清理
    const f = gcFixture()
    await f.manager.writePublicBlock('cache.mod', 'unit-cache', 'k1', 'pub-data')
    await f.manager.save('live-slot')
    await f.manager.save('gone-slot')
    f.slots.delete('gone-slot')
    f.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])
    const missingBackendBlock = blockId('tauri-fs', 'ext-slot', 'demo')
    f.pushRawProvenance({
      schema: 2,
      unitId: 'demo.story',
      unitName: '演示外传故事包',
      version: '1.0.0',
      blockId: missingBackendBlock,
      cleanable: 'closed',
      firstWrittenAt: 100,
      lastClaimedAt: 100,
      bytes: 16,
      summary: defaultProvenanceSummary(missingBackendBlock),
    })
    const pubId = blockId('public', 'unit-cache', 'k1')
    const liveDemoId = blockId('indexeddb', 'live-slot', 'demo')
    await expect(f.manager.purgeOrphans([pubId, liveDemoId, missingBackendBlock], { confirmed: true })).rejects.toThrow('未挂接存档后端 tauri-fs')
    expect(await f.manager.readPublicBlock('cache.mod', 'unit-cache', 'k1')).toBe('pub-data')
    expect(f.slots.get('live-slot')!.flags['demo:flag']).toBe('kept')

    const goneDemoId = blockId('indexeddb', 'gone-slot', 'demo')
    const goneRes = await f.manager.purgeOrphans([goneDemoId], { confirmed: true }, 7777)
    expect(goneRes.blockIds).toEqual([goneDemoId])
    expect((await f.manager.scanGc(7777)).all.some((item) => item.blockId === goneDemoId)).toBe(false)

    // 2. applyBatch 失败时回滚已写入的外部后端槽位与已删除的 public 块
    let records3: Provenance[] = []
    let gcCfg3: GcConfig = copyGcConfig(DEFAULT_GC_CONFIG)
    const extSlots = new Map<string, SaveRecord>()
    const idbSlots = new Map<string, SaveRecord>()
    const pubPayloads = new Map<string, Uint8Array | string>()
    let units3: SaveUnit[] = [
      { id: 'demo.story', name: '演示外传故事包', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' },
      { id: 'cache.mod', name: '可清理缓存扩展', version: '1.0.0', persistence: 'public' },
    ]
    const extBackend = {
      list: async () => [...extSlots.keys()],
      read: async (slot: string) => extSlots.has(slot) ? copySaveRecord(extSlots.get(slot)) : undefined,
      write: async (slot: string, record: SaveRecord) => { extSlots.set(slot, copySaveRecord(record)) },
      remove: async (slot: string) => { extSlots.delete(slot) },
    }
    const idbBackend = {
      list: async () => [...idbSlots.keys()],
      read: async (slot: string) => idbSlots.has(slot) ? copySaveRecord(idbSlots.get(slot)) : undefined,
      write: async (slot: string, record: SaveRecord) => { idbSlots.set(slot, copySaveRecord(record)) },
      remove: async (slot: string) => { idbSlots.delete(slot) },
    }
    const baseStorage3: SaveStorage = {
      backend: idbBackend,
      records: async () => records3.map(copyProvenance),
      record: async (next) => {
        for (const entry of next) {
          records3 = records3.filter((old) => !(old.unitId === entry.unitId && old.blockId === entry.blockId))
          records3.push(copyProvenance(entry))
        }
      },
      commit: async (data, next) => {
        idbSlots.set(data.slot, copySaveRecord(data))
        records3 = records3.filter((entry) => blockLocation(entry.blockId)[1] !== data.slot)
        records3.push(...next.map(copyProvenance))
      },
      replaceRecords: async (b, slot, next) => {
        records3 = records3.filter((entry) => {
          const [name, savedSlot] = blockLocation(entry.blockId)
          return name !== b || savedSlot !== slot
        })
        records3.push(...next.map(copyProvenance))
      },
      remove: async (slot) => { idbSlots.delete(slot) },
      gcConfig: async () => copyGcConfig(gcCfg3),
      saveGcConfig: async (c) => { gcCfg3 = copyGcConfig(c) },
      removeProvenance: async (entries) => {
        records3 = records3.filter((r) => !entries.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
      },
      commitSlotAndPurgeProvenance: async (data, purge) => {
        idbSlots.set(data.slot, copySaveRecord(data))
        records3 = records3.filter((r) => !purge.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
      },
      writePublicBlock: async (record, payload) => {
        records3 = records3.filter((old) => !(old.unitId === record.unitId && old.blockId === record.blockId))
        records3.push(copyProvenance(record))
        pubPayloads.set(`${record.unitId}\0${record.blockId}`, payload instanceof Uint8Array ? payload.slice() : payload)
      },
      readPublicBlock: async (unitId, id) => pubPayloads.get(`${unitId}\0${id}`),
      removePublicBlocks: async (entries) => {
        records3 = records3.filter((r) => !entries.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
        for (const e of entries) pubPayloads.delete(`${e.unitId}\0${e.blockId}`)
      },
    }
    const memCloud = createMemoryCloudStorage(baseStorage3)
    let failApply = false
    const manager3 = new SaveManager({
      storage: {
        ...baseStorage3,
        cloud: {
          meta: () => memCloud.meta(),
          slotStates: () => memCloud.slotStates(),
          queue: () => memCloud.queue(),
          conflicts: () => memCloud.conflicts(),
          tombstones: () => memCloud.tombstones(),
          applyBatch: async (batch) => {
            if (failApply) throw new Error('原子批提交失败')
            await memCloud.applyBatch(batch)
          },
        },
      },
      backend: () => ({ name: 'tauri-fs', impl: extBackend }),
      codec: () => jsonCodec,
      units: () => units3,
      vm: () => ({
        snapshot: () => ({ position: { graph: 'core:main', node: 'n1', pc: 0 }, flags: { 'core:visited': true, 'demo:flag': 'kept' }, rng: 1, visited: [] }),
        restore: () => {},
        stop: async () => {},
      }),
      resolveField: ({ value }) => value,
      emit: () => {},
    })
    await manager3.writePublicBlock('cache.mod', 'unit-cache', 'k3', 'keep-me')
    await manager3.save('ext-s')
    units3 = []
    failApply = true
    await expect(manager3.purgeOrphans([
      blockId('public', 'unit-cache', 'k3'),
      blockId('tauri-fs', 'ext-s', 'demo'),
    ], { confirmed: true })).rejects.toThrow('原子批提交失败')
    expect((await extBackend.read('ext-s'))!.flags['demo:flag']).toBe('kept')
    expect((await extBackend.read('ext-s'))!.units).toEqual([
      { id: 'demo.story', version: '1.0.0' },
      { id: 'cache.mod', version: '1.0.0' },
    ])
    expect(await manager3.readPublicBlock('cache.mod', 'unit-cache', 'k3')).toBe('keep-me')
    expect((await manager3.scanGc()).all).toHaveLength(2)
  })

  it('读入 provenance 为空的槽位后清理另一槽位孤儿，不越槽误清当前保留上下文', async () => {
    const f = gcFixture()
    f.setUnits([
      { id: 'demo.story', name: '演示外传故事包', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' },
      { id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' },
    ])
    await f.manager.save('slot-other')
    f.slots.set('slot-empty-prov', {
      format: 1,
      slot: 'slot-empty-prov',
      savedAt: 50,
      position: { graph: 'core:main', node: 'n1', pc: 0 },
      flags: { 'core:visited': true, 'demo:retained-keep': 'stay', 'other:hp': 100 },
      rng: 42,
      visited: ['core:main#n1'],
      units: [
        { id: 'demo.story', version: '1.0.0' },
        { id: 'other.pack', version: '1.2.0' },
      ],
    })
    f.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])

    await f.manager.load('slot-empty-prov')
    await f.manager.purgeOrphans([blockId('indexeddb', 'slot-other', 'demo')], { confirmed: true }, 6666)
    await f.manager.save('slot-empty-copy')
    const copied = f.slots.get('slot-empty-copy')!
    expect(copied.flags['demo:retained-keep']).toBe('stay')
    expect(copied.units).toEqual([
      { id: 'other.pack', version: '1.2.0' },
      { id: 'demo.story', version: '1.0.0' },
    ])
  })

  it('Kernel 边界验证：save:orphans 对外仍只读；SaveGcControl 只交付给初始化句柄，不进入 ctx', async () => {
    let gcControl: savePlugin.SaveGcControl | undefined
    const harness = await startKernel({ save: true, onSaveGcControl: (c) => { gcControl = c } })
    harnesses.push(harness)
    const orphansService = harness.root.get('save:orphans') as Record<string, unknown>
    expect(Object.keys(orphansService)).toEqual(['list'])

    const mod = await makeUnit({ ...baseManifest, id: 'demo.unit-reader', name: '独立测试包', kind: 'datapack', ir: '^1', persistence: 'closed', flagNamespaces: ['demo'] }, {})
    expect((await harness.control.load({ form: 'builtin', source: { files: mod } }))[0]!.status).toBe('loaded')
    expect(gcControl).toBeDefined()
    expect(harness.control.units().find((u) => u.id === 'demo.unit-reader')!.name).toBe('独立测试包')
  })

  it('已读档状态清理孤儿后：#growthContext 与 live 养成服务同步剥离（含旧档与 schema 1/2），且保留未清理缺失包、不越槽或失败污染', async () => {
    function makeGrowthSources() {
      const awakenings = new Map<string, GrowthAwakening>([
        ['other:first', { profile: 'other:hero', tier: 1, flag: 'other:awakened', table: 'other:next', level: 'other:next-level', cost: [{ item: 'other:stone', count: 1 }] }],
      ])
      const skillUps = new Map<string, GrowthSkillUp>([
        ['other:training', { target: 'other:hero', skill: 'other:focus', level: 'other:skill-level', cap: 2, costs: { 1: [{ item: 'other:stone', count: 1 }] } }],
      ])
      return {
        entries: { ids: () => [...awakenings.keys()], get: (id: string) => awakenings.get(id) },
        skills: { ids: () => [...skillUps.keys()], get: (id: string) => skillUps.get(id) },
      }
    }

    function createSession(failWrite?: () => boolean) {
      let state: SaveState = {
        position: { graph: 'core:main', node: 'n1', pc: 0 },
        flags: { 'core:visited': true, 'demo:flag': 'kept', 'extra:keep': 1, 'other:awakened': true, 'other:skill-level': 1 },
        rng: 42,
        visited: ['core:main#n1'],
      }
      let units: SaveUnit[] = [
        { id: 'demo.story', name: '演示外传故事包', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' },
        { id: 'extra.story', name: '备用外传故事包', version: '1.0.0', flagNamespaces: ['extra'], persistence: 'closed' },
        { id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' },
      ]
      let records: Provenance[] = []
      let gcCfg: GcConfig = copyGcConfig(DEFAULT_GC_CONFIG)
      const slots = new Map<string, SaveRecord>()
      const sources = makeGrowthSources()
      const progress = createGrowthProgress({
        ...sources,
        flag: (name) => state.flags[name],
        units: () => units.map(({ id, version }) => ({ id, version })),
      })
      const backend = {
        list: async () => [...slots.keys()],
        read: async (slot: string) => (slots.has(slot) ? copySaveRecord(slots.get(slot)) : undefined),
        write: async (slot: string, record: SaveRecord) => {
          if (failWrite?.()) throw new Error('模拟盘面写入失败')
          slots.set(slot, copySaveRecord(record))
        },
        remove: async (slot: string) => { slots.delete(slot) },
      }
      const storage: SaveStorage = {
        backend,
        records: async () => records.map(copyProvenance),
        record: async (next) => {
          for (const entry of next) {
            records = records.filter((old) => !(old.unitId === entry.unitId && old.blockId === entry.blockId))
            records.push(copyProvenance(entry))
          }
        },
        commit: async (data, next) => {
          if (failWrite?.()) throw new Error('模拟事务写盘失败')
          slots.set(data.slot, copySaveRecord(data))
          records = records.filter((entry) => blockLocation(entry.blockId)[1] !== data.slot)
          records.push(...next.map(copyProvenance))
        },
        replaceRecords: async (backendName, slot, next) => {
          records = records.filter((entry) => {
            const [name, savedSlot] = blockLocation(entry.blockId)
            return name !== backendName || savedSlot !== slot
          })
          records.push(...next.map(copyProvenance))
        },
        remove: async (slot) => {
          slots.delete(slot)
          records = records.filter((entry) => blockLocation(entry.blockId)[1] !== slot)
        },
        gcConfig: async () => copyGcConfig(gcCfg),
        saveGcConfig: async (config) => { gcCfg = copyGcConfig(config) },
        removeProvenance: async (entries) => {
          records = records.filter((r) => !entries.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
        },
        commitSlotAndPurgeProvenance: async (data, purge) => {
          if (failWrite?.()) throw new Error('模拟事务提交失败')
          slots.set(data.slot, copySaveRecord(data))
          records = records.filter((r) => !purge.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
        },
        writePublicBlock: async () => {},
        readPublicBlock: async () => undefined,
        removePublicBlocks: async () => {},
      }
      const manager = new SaveManager({
        storage,
        backend: () => ({ name: 'indexeddb', impl: backend }),
        codec: () => jsonCodec,
        units: () => units,
        vm: () => ({ snapshot: () => copySaveState(state), restore: (s) => { state = copySaveState(s) }, stop: async () => {} }),
        growth: () => progress.save,
        resolveField: ({ value }) => value,
        emit: () => {},
      })
      const cloneWithSharedDisk = () => {
        const nextSources = makeGrowthSources()
        let nextState = copySaveState(state)
        let nextUnits = units.map((u) => ({ ...u }))
        const nextProgress = createGrowthProgress({
          ...nextSources,
          flag: (name) => nextState.flags[name],
          units: () => nextUnits.map(({ id, version }) => ({ id, version })),
        })
        const nextManager = new SaveManager({
          storage,
          backend: () => ({ name: 'indexeddb', impl: backend }),
          codec: () => jsonCodec,
          units: () => nextUnits,
          vm: () => ({ snapshot: () => copySaveState(nextState), restore: (s) => { nextState = copySaveState(s) }, stop: async () => {} }),
          growth: () => nextProgress.save,
          resolveField: ({ value }) => value,
          emit: () => {},
        })
        return { manager: nextManager, progress: nextProgress, setUnits: (u: SaveUnit[]) => { nextUnits = u } }
      }
      return { manager, progress, slots, setUnits: (u: SaveUnit[]) => { units = u }, cloneWithSharedDisk }
    }

    // 1. 旧档（growth === undefined）：load -> purgeOrphans -> 当场解锁 + save(s2) 无 unresolved -> 重载仍解锁
    let shouldFail = false
    const s = createSession(() => shouldFail)
    await s.manager.save('slot-legacy')
    const legacyDisk = copySaveRecord(s.slots.get('slot-legacy')!)
    delete legacyDisk.growth
    legacyDisk.units = [
      { id: 'demo.story', version: '1.0.0' },
      { id: 'other.pack', version: '1.2.0' },
    ]
    delete legacyDisk.flags['extra:keep']
    s.slots.set('slot-legacy', legacyDisk)
    s.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])

    await s.manager.load('slot-legacy')
    expect(() => s.progress.check('other:hero')).toThrow('尚未确认')
    expect(() => s.progress.checkSkill('other:hero', 'other:focus')).toThrow('尚未确认')

    await s.manager.purgeOrphans([blockId('indexeddb', 'slot-legacy', 'demo')], { confirmed: true }, 1000)
    expect(() => s.progress.check('other:hero')).not.toThrow()
    expect(() => s.progress.checkSkill('other:hero', 'other:focus')).not.toThrow()

    await s.manager.save('slot-legacy-clean')
    const savedClean = s.slots.get('slot-legacy-clean')!
    expect(savedClean.flags['demo:flag']).toBeUndefined()
    expect(savedClean.units).toEqual([{ id: 'other.pack', version: '1.2.0' }])
    if (savedClean.growth?.schema !== 2) throw new Error('应写回 schema 2 养成快照')
    expect(savedClean.growth.unresolvedUnits).toBeUndefined()
    expect(savedClean.growth.unresolvedSkillUnits).toBeUndefined()

    const reloadedClean = s.cloneWithSharedDisk()
    await reloadedClean.manager.load('slot-legacy-clean')
    expect(() => reloadedClean.progress.check('other:hero')).not.toThrow()
    expect(() => reloadedClean.progress.checkSkill('other:hero', 'other:focus')).not.toThrow()

    // 2. 双孤儿与 schema 1 部分清理：只清 demo，保留 extra 继续锁住数值并保留 schema: 1 原形
    const s2 = createSession(() => shouldFail)
    await s2.manager.save('slot-s1')
    const s1Disk = copySaveRecord(s2.slots.get('slot-s1')!)
    s1Disk.growth = {
      schema: 1,
      awakenings: [
        { id: 'demo:first', profile: 'demo:hero', tier: 1, flag: 'demo:awakened' },
        { id: 'other:first', profile: 'other:hero', tier: 1, flag: 'other:awakened' },
      ],
      unresolvedUnits: [
        { id: 'demo.story', version: '1.0.0' },
        { id: 'extra.story', version: '1.0.0' },
      ],
    }
    s2.slots.set('slot-s1', s1Disk)
    await s2.manager.save('slot-other')
    s2.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])

    await s2.manager.load('slot-s1')
    expect(() => s2.progress.check('other:hero')).toThrow('尚未确认')
    expect(() => s2.progress.checkSkill('other:hero', 'other:focus')).toThrow('尚未确认')

    // 2a. 清理另一槽 slot-other (!sameSlot) 与失败写盘均不得改写当前 #growthContext
    await s2.manager.purgeOrphans([blockId('indexeddb', 'slot-other', 'demo')], { confirmed: true }, 2000)
    expect(() => s2.progress.check('other:hero')).toThrow('尚未确认')
    shouldFail = true
    await expect(s2.manager.purgeOrphans([blockId('indexeddb', 'slot-s1', 'demo')], { confirmed: true }, 2100)).rejects.toThrow('模拟事务提交失败')
    shouldFail = false
    await s2.manager.save('slot-s1-unchanged')
    expect(s2.slots.get('slot-s1-unchanged')!.growth!.unresolvedUnits).toEqual([
      { id: 'demo.story', version: '1.0.0' },
      { id: 'extra.story', version: '1.0.0' },
    ])

    // 2b. 成功仅清理 slot-s1 的 demo：demo 已从 growth 移除，extra 仍保守锁住觉醒与技能
    await s2.manager.purgeOrphans([blockId('indexeddb', 'slot-s1', 'demo')], { confirmed: true }, 3000)
    expect(() => s2.progress.check('other:hero')).toThrow('尚未确认')
    expect(() => s2.progress.checkSkill('other:hero', 'other:focus')).toThrow('尚未确认')
    await s2.manager.save('slot-s1-partial')
    const partialDisk = s2.slots.get('slot-s1-partial')!
    expect(partialDisk.flags['demo:flag']).toBeUndefined()
    if (partialDisk.growth?.schema !== 2) throw new Error('应写回 schema 2 养成快照')
    expect(partialDisk.growth.awakenings.some((a) => a.flag.startsWith('demo:'))).toBe(false)
    expect(partialDisk.growth.unresolvedUnits).toEqual([{ id: 'extra.story', version: '1.0.0' }])
    expect(partialDisk.growth.unresolvedSkillUnits).toEqual([
      { id: 'extra.story', version: '1.0.0' },
      { id: 'other.pack', version: '1.2.0' },
    ])

    const reloadedPartial = s2.cloneWithSharedDisk()
    await reloadedPartial.manager.load('slot-s1-partial')
    expect(() => reloadedPartial.progress.check('other:hero')).toThrow('尚未确认')
    expect(() => reloadedPartial.progress.checkSkill('other:hero', 'other:focus')).toThrow('尚未确认')

    // 2c. 继续清理剩余孤儿 extra 后，当场解除全部保守锁
    await reloadedPartial.manager.purgeOrphans([blockId('indexeddb', 'slot-s1-partial', 'extra')], { confirmed: true }, 4000)
    expect(() => reloadedPartial.progress.check('other:hero')).not.toThrow()
    expect(() => reloadedPartial.progress.checkSkill('other:hero', 'other:focus')).not.toThrow()

    // 3. schema 2 存档同时带 unresolvedUnits 与 unresolvedSkillUnits：清理后当场及跨代 save->load 均彻底清零
    const s3 = createSession(() => shouldFail)
    await s3.manager.save('slot-s2')
    const s2Disk = copySaveRecord(s3.slots.get('slot-s2')!)
    s2Disk.growth = {
      schema: 2,
      awakenings: [
        { id: 'demo:first', profile: 'demo:hero', tier: 1, flag: 'demo:awakened' },
        { id: 'other:first', profile: 'other:hero', tier: 1, flag: 'other:awakened' },
      ],
      skillUps: [{ id: 'other:training', target: 'other:hero', skill: 'other:focus', flag: 'other:skill-level' }],
      unresolvedUnits: [{ id: 'demo.story', version: '1.0.0' }],
      unresolvedSkillUnits: [{ id: 'demo.story', version: '1.0.0' }],
    }
    s3.slots.set('slot-s2', s2Disk)
    s3.setUnits([{ id: 'other.pack', name: '常驻同伴扩展', version: '1.2.0', flagNamespaces: ['other'], persistence: 'closed' }])
    await s3.manager.load('slot-s2')
    expect(() => s3.progress.check('other:hero')).toThrow('尚未确认')
    await s3.manager.purgeOrphans([blockId('indexeddb', 'slot-s2', 'demo')], { confirmed: true }, 5000)
    expect(() => s3.progress.check('other:hero')).not.toThrow()
    expect(() => s3.progress.checkSkill('other:hero', 'other:focus')).not.toThrow()
    await s3.manager.save('slot-s2-clean')
    const s2CleanDisk = s3.slots.get('slot-s2-clean')!
    expect(s2CleanDisk.growth).toEqual({
      schema: 2,
      awakenings: [{ id: 'other:first', profile: 'other:hero', tier: 1, flag: 'other:awakened' }],
      skillUps: [{ id: 'other:training', target: 'other:hero', skill: 'other:focus', flag: 'other:skill-level' }],
    })
    const reloadedS2 = s3.cloneWithSharedDisk()
    await reloadedS2.manager.load('slot-s2-clean')
    expect(() => reloadedS2.progress.check('other:hero')).not.toThrow()
    expect(() => reloadedS2.progress.checkSkill('other:hero', 'other:focus')).not.toThrow()
  })
})
