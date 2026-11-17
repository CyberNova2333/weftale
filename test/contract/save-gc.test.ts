// §20 完整版孤儿垃圾清理（GC）、TBD 21 阈值与 TBD 22 schema 迁移契约（Q121）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockId, blockLocation, copyProvenance, copySaveRecord, defaultProvenanceSummary, type Provenance, type SaveRecord } from '../../src/core/save/data'
import { copyGcConfig, DEFAULT_GC_AGE_DAYS, DEFAULT_GC_CONFIG, DEFAULT_GC_COOLDOWN_DAYS, DEFAULT_GC_MAX_BYTES, MS_PER_DAY, patchGcConfig, type GcConfig, type GcPurgeResult } from '../../src/core/save/gc'
import { SaveManager, type SaveDependencies, type SaveUnit } from '../../src/core/save/manager'
import { jsonCodec } from '../../src/core/save/data'
import type { SaveStorage } from '../../src/core/save/storage'
import { copySaveState, type SaveState } from '../../src/shared/save-state'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import * as savePlugin from '../../src/core/save/index'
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
})
