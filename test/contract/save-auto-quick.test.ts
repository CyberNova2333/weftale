// Q125 自动存档（auto-01..auto-10）与快速存档（quick-01..quick-06）契约、同步快照捕获、云同步隔离及真实 IndexedDB 往返测试。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AUTO_SLOTS,
  QUICK_SLOTS,
  autoSaveFingerprint,
  copyAutoSaveConfig,
  DEFAULT_AUTO_SAVE_CONFIG,
  isAutoSlot,
  isCloudSyncedSlot,
  isFixedAutoSlot,
  isFixedQuickSlot,
  isQuickSlot,
  isReservedAutoSlot,
  isReservedInheritanceTarget,
  patchAutoSaveConfig,
  pickLatestQuickSlot,
  pickNextRotatingSlot,
  slotDisplayLabel,
  slotKind,
  type SaveAutoQuickControl,
  type SaveSlotsService,
} from '../../src/core/save/index'
import { decodeSaveBundle, type RemoteSaveSnapshot, type SaveCloudTransport } from '../../src/core/save/cloud'
import { blockId, blockLocation, copyProvenance, copySaveRecord, jsonCodec, type Provenance, type SaveRecord, type StageSnapshotData } from '../../src/core/save/data'
import { copyGcConfig, DEFAULT_GC_CONFIG, type GcConfig } from '../../src/core/save/gc'
import { SaveManager, type SaveDependencies, type SaveUnit } from '../../src/core/save/manager'
import { createMemoryCloudStorage, indexedDbSaveStorage, type SaveStorage } from '../../src/core/save/storage'
import type { AutoSaveConfig } from '../../src/core/save/slots'
import type { FlowService, VmService } from '../../src/core/scriptplay/index'
import { copySaveState, type SaveState } from '../../src/shared/save-state'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { publicKeyFingerprint } from '../../src/shared/ed25519'
import { baseManifest, makeUnit, newKeyPair, rawPublicKey } from '../helpers/packs'
import type { ImplSlot } from '../../src/shared/slots'

const harnesses: Harness[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  while (harnesses.length) await harnesses.pop()!.dispose()
})

function autoQuickFixture() {
  let state: SaveState = {
    position: { graph: 'demo:story', node: 'n1', pc: 0 },
    flags: { 'core:step': 1, 'demo:route': 'a' },
    rng: 11,
    visited: [],
  }
  let stageSnap: StageSnapshotData = {
    bg: 'assets/demo/bg-1.png',
    cast: [],
    camera: { zoom: 1, x: 0.5, y: 0.5 },
  }
  let units: SaveUnit[] = [
    { id: 'demo.story', name: '演示主包', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' },
    { id: 'dlc.orphan', name: '孤儿拓展包', version: '1.0.0', flagNamespaces: ['dlc'], persistence: 'closed' },
  ]
  let records: Provenance[] = []
  let gcCfg: GcConfig = copyGcConfig(DEFAULT_GC_CONFIG)
  let autoCfg: AutoSaveConfig = copyAutoSaveConfig(DEFAULT_AUTO_SAVE_CONFIG)
  const slots = new Map<string, SaveRecord>()
  const publicPayloads = new Map<string, Uint8Array | string>()
  let writeHook: ((slot: string, record: SaveRecord) => void | Promise<void>) | undefined
  let cloudTransport: SaveCloudTransport | undefined

  const backend = {
    list: async () => [...slots.keys()],
    read: async (slot: string) => (slots.has(slot) ? copySaveRecord(slots.get(slot)) : undefined),
    write: async (slot: string, record: SaveRecord) => {
      await writeHook?.(slot, record)
      slots.set(slot, copySaveRecord(record))
    },
    remove: async (slot: string) => {
      slots.delete(slot)
    },
  }

  const baseStorage: SaveStorage = {
    backend,
    inheritance: {
      pending: async () => [],
      begin: async () => {},
      discard: async () => {},
      finish: async (intent) => {
        if (slots.has(intent.target.slot)) return false
        slots.set(intent.target.slot, copySaveRecord(intent.target))
        records = records.filter((entry) => blockLocation(entry.blockId)[1] !== intent.target.slot)
        records.push(...intent.provenance.map(copyProvenance))
        return true
      },
    },
    records: async () => records.map(copyProvenance),
    record: async (next) => {
      for (const entry of next) {
        records = records.filter((old) => !(old.unitId === entry.unitId && old.blockId === entry.blockId))
        records.push(copyProvenance(entry))
      }
    },
    replaceRecords: async (backendName, slot, next) => {
      records = records.filter((entry) => {
        const [name, savedSlot] = blockLocation(entry.blockId)
        return name !== backendName || savedSlot !== slot
      })
      records.push(...next.map(copyProvenance))
    },
    commit: async (data, next) => {
      await writeHook?.(data.slot, data)
      slots.set(data.slot, copySaveRecord(data))
      records = records.filter((entry) => blockLocation(entry.blockId)[1] !== data.slot)
      records.push(...next.map(copyProvenance))
    },
    remove: async (slot) => {
      slots.delete(slot)
      records = records.filter((entry) => blockLocation(entry.blockId)[1] !== slot)
    },
    gcConfig: async () => copyGcConfig(gcCfg),
    saveGcConfig: async (cfg) => { gcCfg = copyGcConfig(cfg) },
    autoSaveConfig: async () => copyAutoSaveConfig(autoCfg),
    saveAutoSaveConfig: async (cfg) => { autoCfg = copyAutoSaveConfig(cfg) },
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
      publicPayloads.set(`${record.unitId}\0${record.blockId}`, payload)
    },
    readPublicBlock: async (unitId, id) => publicPayloads.get(`${unitId}\0${id}`),
    removePublicBlocks: async (entries) => {
      records = records.filter((r) => !entries.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
      for (const e of entries) publicPayloads.delete(`${e.unitId}\0${e.blockId}`)
    },
  }

  const cloudStorage = createMemoryCloudStorage(baseStorage)
  const storage: SaveStorage = { ...baseStorage, cloud: cloudStorage }
  const events: Array<{ event: string; payload: unknown }> = []
  const deps: SaveDependencies = {
    storage,
    backend: () => ({ name: 'indexeddb', impl: backend }),
    codec: () => jsonCodec,
    units: () => units,
    vm: () => ({ snapshot: () => copySaveState(state), restore: (s) => { state = copySaveState(s) }, stop: async () => {} }),
    stage: () => ({ snapshot: () => structuredClone(stageSnap), restore: async (snap) => { stageSnap = snap } }),
    cloud: () => (cloudTransport ? { name: 'mem-cloud', impl: cloudTransport } : undefined),
    hostKind: () => 'web',
    inheritance: {
      ids: () => ['demo:ng'],
      get: () => ({ title: '新周目重开', fromGraphs: ['demo:story'], startChapter: 'demo:ch1', permanent: ['demo:route'] }),
      start: () => ({ position: { graph: 'demo:story', node: 'start', pc: 0, chapter: 'demo:ch1' } }),
    },
    resolveField: ({ value }) => value,
    emit: (event, payload) => { events.push({ event, payload }) },
  }

  return {
    manager: new SaveManager(deps),
    storage,
    slots,
    events,
    getState: () => state,
    setState: (next: SaveState) => { state = next },
    setStageBg: (bg: string | null) => { stageSnap = { ...stageSnap, bg } },
    getStageBg: () => stageSnap.bg,
    setUnits: (next: SaveUnit[]) => { units = next },
    setWriteHook: (hook: typeof writeHook) => { writeHook = hook },
    setCloudTransport: (transport: SaveCloudTransport | undefined) => { cloudTransport = transport },
  }
}

describe('slots.ts 分类、轮转与自动配置纯逻辑', () => {
  it('区分手动、自动与快速槽位并生成展示标题与护栏判定', () => {
    expect(slotKind('01')).toBe('manual')
    expect(slotKind('01-sync-1')).toBe('manual')
    expect(slotKind('auto-01')).toBe('auto')
    expect(slotKind('auto-10')).toBe('auto')
    expect(slotKind('quick-01')).toBe('quick')
    expect(slotKind('quick-06')).toBe('quick')

    expect(isAutoSlot('auto-01')).toBe(true)
    expect(isFixedAutoSlot('auto-10')).toBe(true)
    expect(isFixedAutoSlot('auto-11')).toBe(false)
    expect(isQuickSlot('quick-06')).toBe(true)
    expect(isFixedQuickSlot('quick-06')).toBe(true)
    expect(isFixedQuickSlot('quick-07')).toBe(false)

    expect(isReservedAutoSlot('auto-03')).toBe(true)
    expect(isReservedAutoSlot('quick-01')).toBe(false)
    expect(isReservedInheritanceTarget('auto-01')).toBe(true)
    expect(isReservedInheritanceTarget('quick-02')).toBe(true)
    expect(isReservedInheritanceTarget('01')).toBe(false)

    expect(isCloudSyncedSlot('01')).toBe(true)
    expect(isCloudSyncedSlot('quick-01')).toBe(true)
    expect(isCloudSyncedSlot('auto-01')).toBe(false)
    expect(isCloudSyncedSlot('auto-01-sync-1')).toBe(false)

    expect(slotDisplayLabel('01')).toBe('01')
    expect(slotDisplayLabel('01-sync-1')).toBe('01-sync-1')
    expect(slotDisplayLabel('auto-01')).toBe('自动 01')
    expect(slotDisplayLabel('auto-01-sync-2')).toBe('自动 01（同步副本 2）')
    expect(slotDisplayLabel('quick-06')).toBe('快速 06')
    expect(slotDisplayLabel('quick-03-sync-1')).toBe('快速 03（同步副本 1）')
  })

  it('pickNextRotatingSlot 与 pickLatestQuickSlot 按空槽优先与时间轮转工作', () => {
    expect(pickNextRotatingSlot(QUICK_SLOTS, [])).toBe('quick-01')
    expect(pickNextRotatingSlot(QUICK_SLOTS, [{ slot: 'quick-01', savedAt: 10 }, { slot: 'quick-03', savedAt: 5 }])).toBe('quick-02')
    const fullQuick = QUICK_SLOTS.map((slot, i) => ({ slot, savedAt: i === 2 ? 100 : 1000 + i * 10 }))
    expect(pickNextRotatingSlot(QUICK_SLOTS, fullQuick)).toBe('quick-03')
    // 同时间戳时覆盖固定序号前者
    expect(pickNextRotatingSlot(AUTO_SLOTS, AUTO_SLOTS.map((slot) => ({ slot, savedAt: 500 })))).toBe('auto-01')

    expect(pickLatestQuickSlot([])).toBeUndefined()
    expect(pickLatestQuickSlot([
      { slot: '01', savedAt: 9999 },
      { slot: 'auto-01', savedAt: 9999 },
      { slot: 'quick-01', savedAt: 200 },
      { slot: 'quick-02', savedAt: 500 },
      { slot: 'quick-01-sync-1', savedAt: 500 },
    ])?.slot).toBe('quick-02')
  })

  it('AutoSaveConfig 损坏时 fail-closed 并校验补丁白名单；指纹按规范化状态生成', () => {
    expect(copyAutoSaveConfig(undefined)).toEqual(DEFAULT_AUTO_SAVE_CONFIG)
    expect(() => copyAutoSaveConfig({ schema: 2, enabled: true, onSceneEnter: true, onBeforeChoice: true })).toThrow('自动存档配置损坏')
    expect(() => copyAutoSaveConfig({ schema: 1, enabled: 'yes', onSceneEnter: true, onBeforeChoice: true })).toThrow('自动存档配置损坏')
    expect(() => patchAutoSaveConfig(DEFAULT_AUTO_SAVE_CONFIG, { unknown: true } as never)).toThrow('不允许')

    const updated = patchAutoSaveConfig(DEFAULT_AUTO_SAVE_CONFIG, { onSceneEnter: false })
    expect(updated).toEqual({ schema: 1, enabled: true, onSceneEnter: false, onBeforeChoice: true })

    const s1: SaveState = { position: { graph: 'demo:g', node: 'n', pc: 0 }, flags: { 'demo:a': 1, 'demo:b': 2 }, rng: 3, visited: ['e1'] }
    const s2: SaveState = { position: { graph: 'demo:g', node: 'n', pc: 0 }, flags: { 'demo:b': 2, 'demo:a': 1 }, rng: 3, visited: ['e1'] }
    expect(autoSaveFingerprint(s1)).toBe(autoSaveFingerprint(s2))
    expect(autoSaveFingerprint({ ...s1, position: { ...s1.position, pc: 1 } })).not.toBe(autoSaveFingerprint(s1))
  })
})

describe('SaveManager 自动存档、快速存档与云同步/GC 隔离', () => {
  it('禁止手动 save 到 auto-* 且禁止 inherit 目标选择 auto-*/quick-*，但允许从二者继承到手动槽', async () => {
    const f = autoQuickFixture()
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)

    await expect(f.manager.save('auto-01')).rejects.toThrow('不能手动写入或覆盖')
    await f.manager.triggerAutoSave('scene-enter')
    expect(f.slots.has('auto-01')).toBe(true)

    await f.manager.quickSave()
    expect(f.slots.has('quick-01')).toBe(true)

    const [autoPlan] = await f.manager.previewInheritance('auto-01')
    expect(autoPlan).toBeDefined()
    await expect(f.manager.inherit('auto-01', 'auto-02', autoPlan!.id, autoPlan!.token)).rejects.toThrow('目标槽不能选择自动存档或快速存档槽')
    await expect(f.manager.inherit('auto-01', 'quick-02', autoPlan!.id, autoPlan!.token)).rejects.toThrow('目标槽不能选择自动存档或快速存档槽')

    const inheritedFromAuto = await f.manager.inherit('auto-01', '01', autoPlan!.id, autoPlan!.token)
    expect(inheritedFromAuto.slot).toBe('01')

    const [quickPlan] = await f.manager.previewInheritance('quick-01')
    const inheritedFromQuick = await f.manager.inherit('quick-01', '02', quickPlan!.id, quickPlan!.token)
    expect(inheritedFromQuick.slot).toBe('02')
  })

  it('quickSave 满 6 槽轮转覆盖最旧，quickLoad 恢复最新快存并在无快存时报错', async () => {
    const f = autoQuickFixture()
    vi.useFakeTimers()
    await expect(f.manager.quickLoad()).rejects.toThrow('尚未创建快速存档')

    for (let i = 1; i <= 7; i++) {
      vi.setSystemTime(1_000_000 + i * 1000)
      f.setState({ position: { graph: 'demo:story', node: 'n1', pc: i }, flags: { 'core:step': i }, rng: 10 + i, visited: [] })
      const summary = await f.manager.quickSave()
      expect(summary.slot).toBe(i <= 6 ? `quick-0${i}` : 'quick-01')
    }

    expect((await f.manager.latestQuick())?.slot).toBe('quick-01')
    f.setState({ position: { graph: 'demo:story', node: 'other', pc: 99 }, flags: { 'core:step': 999 }, rng: 99, visited: [] })
    const loaded = await f.manager.quickLoad()
    expect(loaded.slot).toBe('quick-01')
    expect(f.getState().flags['core:step']).toBe(7)
    expect(f.getState().position.pc).toBe(7)
  })

  it('triggerAutoSave 同步捕获 VM 与舞台快照、去重连续同状态与读档首帧、并隔离写盘失败', async () => {
    const f = autoQuickFixture()
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000)

    // 同步捕获：发出 triggerAutoSave 后同一轮同步立即修改 VM 与舞台背景，落盘仍保留触发瞬间状态
    const p1 = f.manager.triggerAutoSave('scene-enter')
    f.setState({ position: { graph: 'demo:story', node: 'n2', pc: 5 }, flags: { 'core:step': 99, 'demo:route': 'mutated' }, rng: 88, visited: [] })
    f.setStageBg('assets/demo/bg-mutated.png')
    const s1 = await p1
    expect(s1?.slot).toBe('auto-01')
    expect(f.slots.get('auto-01')?.flags['core:step']).toBe(1)
    expect(f.slots.get('auto-01')?.stage?.bg).toBe('assets/demo/bg-1.png')

    // 紧接着同一状态再次触发（模拟节点首条即 core:choice）应被去重跳过
    vi.setSystemTime(2_001_000)
    f.setState({ position: { graph: 'demo:story', node: 'n1', pc: 0 }, flags: { 'core:step': 1, 'demo:route': 'a' }, rng: 11, visited: [] })
    expect(await f.manager.triggerAutoSave('before-choice')).toBeUndefined()

    // 读档恢复到 auto-01 后在同一位置立刻触发 scene-enter 也应去重跳过
    await f.manager.load('auto-01')
    expect(await f.manager.triggerAutoSave('scene-enter')).toBeUndefined()

    // 状态推进并写入满 10 槽，第 11 次轮转覆盖 auto-01
    for (let i = 2; i <= 11; i++) {
      vi.setSystemTime(2_000_000 + i * 1000)
      f.setState({ position: { graph: 'demo:story', node: `n${i}`, pc: 0 }, flags: { 'core:step': i }, rng: i, visited: [] })
      const summary = await f.manager.triggerAutoSave('scene-enter')
      expect(summary?.slot).toBe(i <= 10 ? `auto-${String(i).padStart(2, '0')}` : 'auto-01')
    }

    // 失败隔离 + 恢复可重试：写盘抛错时拒绝调用方并回滚最近指纹，恢复后同状态可再次保存成功
    vi.setSystemTime(2_020_000)
    f.setState({ position: { graph: 'demo:story', node: 'n99', pc: 0 }, flags: { 'core:step': 99 }, rng: 99, visited: [] })
    f.setWriteHook(() => { throw new Error('磁盘只读') })
    await expect(f.manager.triggerAutoSave('before-choice')).rejects.toThrow('磁盘只读')
    f.setWriteHook(undefined)
    const recovered = await f.manager.triggerAutoSave('before-choice')
    expect(recovered?.slot).toBe('auto-02')

    // 配置开关控制
    await f.manager.setAutoSaveConfig({ onSceneEnter: false })
    vi.setSystemTime(2_030_000)
    f.setState({ position: { graph: 'demo:story', node: 'n100', pc: 0 }, flags: { 'core:step': 100 }, rng: 100, visited: [] })
    expect(await f.manager.triggerAutoSave('scene-enter')).toBeUndefined()
    expect((await f.manager.triggerAutoSave('before-choice'))?.slot).toBe('auto-03')

    await f.manager.setAutoSaveConfig({ enabled: false })
    vi.setSystemTime(2_040_000)
    f.setState({ position: { graph: 'demo:story', node: 'n101', pc: 0 }, flags: { 'core:step': 101 }, rng: 101, visited: [] })
    expect(await f.manager.triggerAutoSave('before-choice')).toBeUndefined()
  })

  it('自动槽彻底隔离云同步与默认导出包（可显式指定导出）、孤儿清理不入云队列或发墓碑', async () => {
    const f = autoQuickFixture()
    vi.useFakeTimers()
    vi.setSystemTime(3_000_000)

    const pulled: RemoteSaveSnapshot[] = [
      {
        slot: 'auto-01',
        revision: 1,
        digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
        updatedAt: 9999,
        deleted: false,
        record: { format: 1, slot: 'auto-01', savedAt: 9999, position: { graph: 'remote:g', node: 'hack', pc: 0 }, flags: {}, rng: 1, visited: [], units: [] },
      },
    ]
    const pushedSlots: string[] = []
    f.setCloudTransport({
      pull: async () => ({ slots: pulled }),
      push: async (batch) => {
        pushedSlots.push(...batch.operations.map((o) => o.slot))
        return { accepted: batch.operations.map((o, idx) => ({ slot: o.slot, seq: o.seq, revision: idx + 1, digest: o.digest })) }
      },
    })

    // 写入带孤儿命名空间 dlc 的自动槽与快速槽
    f.setState({ position: { graph: 'demo:story', node: 'n1', pc: 0 }, flags: { 'demo:ok': 1, 'dlc:tmp': 'gone' }, rng: 5, visited: [] })
    await f.manager.triggerAutoSave('scene-enter')
    vi.setSystemTime(3_001_000)
    await f.manager.quickSave()
    vi.setSystemTime(3_002_000)
    await f.manager.save('01')

    expect((await f.manager.cloudQueue()).map((q) => q.slot).sort()).toEqual(['01', 'quick-01'])

    const syncRes = await f.manager.syncNow(3_003_000)
    expect(syncRes.status).toBe('synced')
    expect(pushedSlots.sort()).toEqual(['01', 'quick-01'])
    // 远端下发的 auto-01 不得覆盖本机 auto-01
    expect(f.slots.get('auto-01')?.position.graph).toBe('demo:story')

    // 默认导出包只含 01 与 quick-01，不含 auto-01；显式 slots 参数可导出 auto-01
    const defaultExport = await f.manager.exportBundle()
    expect(defaultExport.bundle.records.map((r) => r.slot).sort()).toEqual(['01', 'quick-01'])
    const explicitExport = await f.manager.exportBundle({ slots: ['auto-01'] })
    expect(explicitExport.bundle.records.map((r) => r.slot)).toEqual(['auto-01'])

    // 显式导入含 auto-01 的存档包：先修改本机 auto-01 再导入以触发 copy 碰撞生成 auto-01-sync-1，且均不入云队列
    vi.setSystemTime(3_004_000)
    await f.manager.remove('auto-01')
    f.setState({ position: { graph: 'demo:story', node: 'n2', pc: 0 }, flags: { 'demo:ok': 2, 'dlc:tmp': 'gone' }, rng: 6, visited: [] })
    await f.manager.triggerAutoSave('scene-enter')
    const imported = await f.manager.importBundle(explicitExport.json, { onCollision: 'copy' })
    expect(imported.copySlots).toEqual(['auto-01-sync-1'])
    expect(f.slots.has('auto-01-sync-1')).toBe(true)
    expect(await f.manager.cloudQueue()).toEqual([])
    const decoded = await decodeSaveBundle(explicitExport.json)
    expect(decoded.records.map((r) => r.slot)).toEqual(['auto-01'])

    // 卸载 dlc.orphan 后仅清理 auto-01 与 auto-01-sync-1 内的闭环孤儿块，绝不入云队列也不生成远端墓碑
    f.setUnits([{ id: 'demo.story', name: '演示主包', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' }])
    const autoBlock = blockId('indexeddb', 'auto-01', 'dlc')
    const purgeAuto = await f.manager.purgeOrphans([autoBlock], { confirmed: true }, 3_005_000)
    expect(purgeAuto.purgedBlocks).toBe(1)
    expect(f.slots.get('auto-01')?.flags['dlc:tmp']).toBeUndefined()
    expect(await f.manager.cloudQueue()).toEqual([])

    // 删除 auto-01 亦只清本机不入云队列
    await f.manager.remove('auto-01')
    expect(f.slots.has('auto-01')).toBe(false)
    expect(await f.manager.cloudQueue()).toEqual([])
  })
})

describe.skipIf(typeof indexedDB === 'undefined')('真实 IndexedDB 与 Kernel 自动／快速存档闭环', () => {
  it('DB_VERSION 4 → 5 无损升级并持久保存 AutoSaveConfig', async () => {
    const dbName = `adv-save-v5-${crypto.randomUUID()}`
    const legacyRecord: SaveRecord = {
      format: 1,
      slot: '01',
      savedAt: 1000,
      position: { graph: 'demo:g', node: 'n1', pc: 0 },
      flags: { 'core:old': true },
      rng: 9,
      visited: [],
      units: [],
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open(dbName, 4)
        req.onupgradeneeded = () => {
          for (const store of ['slots', 'provenance', 'progress', 'gcConfig', 'publicBlocks', 'syncMeta', 'syncQueue', 'syncConflicts', 'remoteTombstones']) {
            if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store)
          }
        }
        req.onsuccess = () => {
          const tx = req.result.transaction(['slots'], 'readwrite')
          tx.objectStore('slots').put(legacyRecord, '01')
          tx.oncomplete = () => { req.result.close(); resolve() }
          tx.onerror = () => { req.result.close(); reject(tx.error) }
        }
        req.onerror = () => reject(req.error)
      })

      const s1 = indexedDbSaveStorage(dbName)
      expect(await s1.backend.read('01')).toEqual(legacyRecord)
      expect(await s1.autoSaveConfig!()).toEqual(DEFAULT_AUTO_SAVE_CONFIG)
      await s1.saveAutoSaveConfig!({ schema: 1, enabled: true, onSceneEnter: false, onBeforeChoice: true })

      const s2 = indexedDbSaveStorage(dbName)
      expect(await s2.autoSaveConfig!()).toEqual({ schema: 1, enabled: true, onSceneEnter: false, onBeforeChoice: true })
    } finally {
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(dbName)
        req.onsuccess = () => resolve()
        req.onerror = () => resolve()
        req.onblocked = () => resolve()
      })
    }
  })

  it('真实 Kernel 播放剧情自动存档、快存快读往返，且隔离扩展权限与保持 save:slots 原契约', async () => {
    const surface = document.createElement('div')
    document.body.append(surface)
    let autoQuick!: SaveAutoQuickControl
    const keys = await newKeyPair()
    const fp = await publicKeyFingerprint(await rawPublicKey(keys))
    const harness = await startKernel({
      surface,
      scriptplay: true,
      text: true,
      save: true,
      signingList: { publishers: [{ name: 'Tester', fingerprint: fp }], revoked: [], expired: false },
      onSaveAutoQuickControl: (ctl) => { autoQuick = ctl },
    })
    harnesses.push(harness)

    const graph = {
      ir: '1.1',
      id: 'demo:aq-graph',
      entry: 'intro',
      nodes: {
        intro: {
          body: [
            { op: 'core:set', args: { ops: [{ flag: 'demo:stage', op: 'set', value: 'intro' }] } },
            { op: 'core:say', args: { text: '第一句' } },
          ],
        },
        fork: {
          body: [
            { op: 'core:set', args: { ops: [{ flag: 'demo:stage', op: 'set', value: 'before-choice' }] } },
            { op: 'core:choice', args: { options: [{ text: '前进', edge: 'go' }] } },
          ],
        },
        after: {
          body: [
            { op: 'core:set', args: { ops: [{ flag: 'demo:stage', op: 'set', value: 'after' }] } },
            { op: 'core:say', args: { text: '第二句' } },
          ],
        },
      },
      edges: [
        { id: 'e1', from: 'intro', to: 'fork' },
        { id: 'go', from: 'fork', to: 'after' },
      ],
    }

    const pack = await makeUnit({
      ...baseManifest,
      id: 'demo.autoquick',
      kind: 'datapack',
      ir: '^1',
      persistence: 'closed',
      flagNamespaces: ['demo'],
    }, {
      'data/script/graphs/demo/aq-graph.json': JSON.stringify({ value: graph }),
      'data/script/chapters/demo/ch1.json': JSON.stringify({ value: { title: '测试章', entry: graph.id } }),
    })
    expect((await harness.control.load({ form: 'builtin', source: { files: pack } }))[0]?.status).toBe('loaded')

    // 第三方插件拿不到 SaveAutoQuickControl，也不允许覆写 save:slots 既有 6 方法契约或写入 auto-*
    const probePack = await makeUnit({
      ...baseManifest,
      id: 'plugin.probe-aq',
      kind: 'plugin',
      budget: {},
      entry: 'code/index.js',
    }, {
      'code/index.js': `
        export const inject = ['save:slots']
        export function apply(ctx) {
          globalThis.__aqProbe = ctx['save:slots']
        }
      `,
    }, keys)
    expect((await harness.control.load({ form: 'builtin', source: { files: probePack } }))[0]?.status).toBe('loaded')
    const probeSlots = (globalThis as Record<string, unknown>).__aqProbe as Record<string, unknown>
    expect(probeSlots.quickSave).toBeUndefined()
    expect(probeSlots.quickLoad).toBeUndefined()
    harness.answer('approved')
    await expect((probeSlots as unknown as SaveSlotsService).save('auto-01')).rejects.toThrow('不能手动写入或覆盖')

    const slots = harness.root.get('save:slots') as SaveSlotsService
    const flow = harness.root.get('script:flow') as FlowService
    const vm = harness.root.get('script:vm') as VmService

    try {
      await autoQuick.resetConfig()
      for (const item of await slots.list()) {
        if (isAutoSlot(item.slot) || isQuickSlot(item.slot)) await slots.remove(item.slot)
      }

      const playDone = flow.play('demo:ch1', 7)
      // 在 intro 节点等候 say 渲染完成
      await vi.waitFor(() => expect(surface.querySelector('.adv-dialog-text')?.textContent).toContain('第一句'))
      // 自动存档已异步入队并在 intro 入口前捕获到了 pc=0 初始状态
      await vi.waitFor(async () => expect((await slots.list()).some((s) => isAutoSlot(s.slot) && s.position.node === 'intro')).toBe(true))

      // 在第一句完成快存
      const qSaved = await autoQuick.quickSave()
      expect(isFixedQuickSlot(qSaved.slot)).toBe(true)

      await new Promise((r) => setTimeout(r, 180))
      surface.querySelector<HTMLElement>('.adv-dialog-view')!.click()

      // 进入 fork 节点先执行 core:set，再遇到 core:choice 触发 before-choice 自动存档（含 demo:stage='before-choice'）
      await vi.waitFor(() => expect(surface.querySelector('.adv-choice-option')).not.toBeNull())
      await vi.waitFor(async () => {
        const list = await slots.list()
        return expect(list.some((s) => isAutoSlot(s.slot) && s.position.node === 'fork' && s.position.pc === 1)).toBe(true)
      })

      await new Promise((r) => setTimeout(r, 180))
      surface.querySelector<HTMLButtonElement>('.adv-choice-option')!.click()
      await vi.waitFor(() => expect(surface.querySelector('.adv-dialog-text')?.textContent).toContain('第二句'))
      await new Promise((r) => setTimeout(r, 180))
      surface.querySelector<HTMLElement>('.adv-dialog-view')!.click()
      await playDone

      // 快读恢复到 intro 第一句位置
      const qLoaded = await autoQuick.quickLoad()
      expect(qLoaded.slot).toBe(qSaved.slot)
      expect(vm.snapshot()?.position.node).toBe('intro')
      expect(vm.snapshot()?.flags['demo:stage']).toBe('intro')
    } finally {
      surface.remove()
      delete (globalThis as Record<string, unknown>).__aqProbe
      await autoQuick.resetConfig().catch(() => undefined)
      for (const item of await slots.list().catch(() => [])) {
        if (isAutoSlot(item.slot) || isQuickSlot(item.slot)) await slots.remove(item.slot).catch(() => undefined)
      }
    }
  })
})
