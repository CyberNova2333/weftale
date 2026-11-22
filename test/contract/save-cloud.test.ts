// §28 Phase 4 云存档离线队列、确定性冲突裁决、TBD 22 孤儿删除传播、Web↔Tauri 存档包及 Kernel 契约守卫测试（Q123）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockId, copyProvenance, copySaveRecord, jsonCodec, blockLocation, type Provenance, type SaveRecord } from '../../src/core/save/data'
import { SaveManager, type SaveDependencies, type SaveUnit } from '../../src/core/save/manager'
import { copyGcConfig, DEFAULT_GC_CONFIG, type GcConfig } from '../../src/core/save/gc'
import { indexedDbSaveStorage, type SaveStorage } from '../../src/core/save/storage'
import { encodeSaveBundle, type CloudConflictRecord, type OrphanPurgeTombstone, type RemoteSaveSnapshot, type SaveCloudTransport, type SyncQueueEntry } from '../../src/core/save/cloud'
import type { SaveCloudControl, SaveCloudService, SaveGcControl, SaveSlotsService } from '../../src/core/save/index'
import { copySaveState, type SaveState } from '../../src/shared/save-state'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, rawPublicKey } from '../helpers/packs'
import { publicKeyFingerprint } from '../../src/shared/ed25519'
import type { VmService } from '../../src/core/scriptplay/index'
import type { ImplSlot } from '../../src/shared/slots'
import type { FlagValue } from '../../src/shared/ir'

let activeHarness: Harness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await activeHarness?.dispose()
  activeHarness = undefined
})

class InMemoryCloudServer {
  revision = 0
  readonly remoteSlots = new Map<string, RemoteSaveSnapshot>()
  readonly tombstones: OrphanPurgeTombstone[] = []

  seed(snap: Omit<RemoteSaveSnapshot, 'revision'> & { revision?: number }): RemoteSaveSnapshot {
    const rev = snap.revision ?? ++this.revision
    this.revision = Math.max(this.revision, rev)
    const full: RemoteSaveSnapshot = { ...snap, revision: rev }
    this.remoteSlots.set(snap.slot, structuredClone(full))
    return full
  }

  transport(failOnNext?: string): SaveCloudTransport {
    return {
      pull: async () => {
        if (failOnNext) throw new Error(failOnNext)
        return {
          slots: [...this.remoteSlots.values()].map((s) => structuredClone(s)),
          tombstones: structuredClone(this.tombstones),
          cursor: `c-${this.revision}`,
        }
      },
      push: async (batch) => {
        if (failOnNext) throw new Error(failOnNext)
        const accepted: Array<{ slot: string; seq: number; revision: number; digest: string }> = []
        const conflicts: RemoteSaveSnapshot[] = []
        for (const op of batch.operations) {
          if (op.kind === 'orphan-tombstone') {
            if (op.tombstone && !this.tombstones.some((t) => t.id === op.tombstone!.id)) {
              this.tombstones.push(structuredClone(op.tombstone))
            }
            accepted.push({ slot: op.slot, seq: op.seq, revision: op.revision, digest: op.digest })
            continue
          }
          const rev = ++this.revision
          const snap: RemoteSaveSnapshot = {
            slot: op.slot,
            revision: rev,
            digest: op.digest,
            updatedAt: op.queuedAt,
            deleted: op.kind === 'remove',
            ...(op.record ? { record: copySaveRecord(op.record) } : {}),
            deviceId: batch.deviceId,
          }
          this.remoteSlots.set(op.slot, snap)
          accepted.push({ slot: op.slot, seq: op.seq, revision: rev, digest: op.digest })
        }
        return { accepted, conflicts, cursor: `c-${this.revision}` }
      },
    }
  }
}

function makeManagerDevice(
  hostKind: 'web' | 'tauri' = 'web',
  initialUnits: SaveUnit[] = [{ id: 'demo.story', version: '1.0.0', name: '初始章节显示名', flagNamespaces: ['demo'], persistence: 'closed' }],
) {
  let state: SaveState = { position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: { 'demo:step': 1 }, rng: 42, visited: ['demo:story#start'] }
  let records: Provenance[] = []
  let gcCfg: GcConfig = copyGcConfig(DEFAULT_GC_CONFIG)
  const publicPayloads = new Map<string, Uint8Array | string>()
  let units: SaveUnit[] = [...initialUnits]
  const slots = new Map<string, SaveRecord>()
  let cloudTransport: { name: string; impl: SaveCloudTransport } | undefined

  const backend = {
    list: async () => [...slots.keys()],
    read: async (slot: string) => (slots.has(slot) ? copySaveRecord(slots.get(slot)) : undefined),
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
    replaceRecords: async (b, slot, next) => {
      records = records.filter((entry) => {
        const [name, savedSlot] = blockLocation(entry.blockId)
        return name !== b || savedSlot !== slot
      })
      records.push(...next.map(copyProvenance))
    },
    remove: async (slot) => {
      slots.delete(slot)
      records = records.filter((entry) => blockLocation(entry.blockId)[1] !== slot)
    },
    gcConfig: async () => copyGcConfig(gcCfg),
    saveGcConfig: async (c) => { gcCfg = copyGcConfig(c) },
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
    readPublicBlock: async (unitId, bId) => publicPayloads.get(`${unitId}\0${bId}`),
    removePublicBlocks: async (entries) => {
      records = records.filter((r) => !entries.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
      for (const e of entries) publicPayloads.delete(`${e.unitId}\0${e.blockId}`)
    },
  }
  const events: Array<{ event: string; payload: unknown }> = []
  const deps: SaveDependencies = {
    storage,
    backend: () => ({ name: hostKind === 'tauri' ? 'tauri-fs' : 'indexeddb', impl: backend }),
    codec: () => jsonCodec,
    units: () => units,
    vm: () => ({
      snapshot: () => copySaveState(state),
      restore: (saved) => { state = copySaveState(saved) },
      stop: async () => {},
    }),
    cloud: () => cloudTransport,
    hostKind: () => hostKind,
    resolveField: ({ value }) => value,
    emit: (event, payload) => events.push({ event, payload }),
  }
  return {
    deps,
    manager: new SaveManager(deps),
    slots,
    events,
    state: () => state,
    setFlag: (k: string, v: FlagValue) => { state = { ...state, flags: { ...state.flags, [k]: v } } },
    setState: (next: SaveState) => { state = copySaveState(next) },
    setUnits: (next: SaveUnit[]) => { units = [...next] },
    connectCloud: (impl: SaveCloudTransport, name = 'test.cloud') => { cloudTransport = { name, impl } },
    disconnectCloud: () => { cloudTransport = undefined },
  }
}

describe('§28 Phase 4 云存档与同步策略（Q123）', () => {
  it.skipIf(typeof indexedDB === 'undefined')('断网保存并重开存储，恢复联网后按原队列同步一次', async () => {
    const database = 'adv-offline-resume-' + crypto.randomUUID()
    const server = new InMemoryCloudServer()
    const openDevice = (transport: SaveCloudTransport) => {
      const storage = indexedDbSaveStorage(database)
      const device = makeManagerDevice()
      device.connectCloud(transport)
      return new SaveManager({ ...device.deps, storage, backend: () => ({ name: 'indexeddb', impl: storage.backend }) })
    }
    try {
      const first = openDevice(server.transport('当前断网'))
      await first.save('01')
      expect((await first.syncNow()).status).toBe('error')
      const pending = await first.cloudQueue()
      expect(pending).toHaveLength(1)
      const reopened = openDevice(server.transport())
      expect(await reopened.cloudQueue()).toEqual(pending)
      expect(await reopened.syncNow()).toMatchObject({ status: 'synced', pushed: 1 })
      expect(server.remoteSlots.get('01')?.record?.flags['demo:step']).toBe(1)
      expect(await reopened.cloudQueue()).toEqual([])
      expect((await reopened.syncNow()).pushed).toBe(0)
      expect(server.revision).toBe(1)
    } finally {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(database)
        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error)
      })
    }
  })


  it('离线时持久记录操作队列，联网后同步清空；云后端异常退回 error 状态而不损坏本地', async () => {
    const dev = makeManagerDevice('web')
    await dev.manager.save('01')
    dev.setFlag('demo:step', 2)
    await dev.manager.save('02')
    await dev.manager.remove('02')

    const qOffline = await dev.manager.cloudQueue()
    expect(qOffline.map((q) => [q.kind, q.slot])).toEqual([['upsert', '01'], ['upsert', '02'], ['remove', '02']])
    expect(await dev.manager.syncNow()).toMatchObject({ status: 'offline', pushed: 0, pulled: 0 })

    const server = new InMemoryCloudServer()
    dev.connectCloud(server.transport('云存储暂时不可用'))
    const errRes = await dev.manager.syncNow()
    expect(errRes).toMatchObject({ status: 'error', error: '云存储暂时不可用' })
    expect((await dev.manager.cloudStatus()).lastError).toContain('云存储暂时不可用')
    expect((await dev.manager.cloudQueue())).toHaveLength(3)

    dev.connectCloud(server.transport())
    const syncRes = await dev.manager.syncNow()
    expect(syncRes).toMatchObject({ status: 'synced', pushed: 3, pulled: 0, conflicts: 0 })
    expect(await dev.manager.cloudQueue()).toEqual([])
    expect(server.remoteSlots.get('01')?.deleted).toBe(false)
    expect(server.remoteSlots.get('02')?.deleted).toBe(true)
  })

  it('拉取与推送等待远端期间仍可保存，本次回执只确认已经推送的修订', async () => {
    const dev = makeManagerDevice()
    const server = new InMemoryCloudServer()
    const transport = server.transport()
    function signal() {
      let resolve!: () => void
      const promise = new Promise<void>((done) => { resolve = done })
      return { promise, resolve }
    }
    const pulling = signal()
    const pulled = signal()
    const pushing = signal()
    const pushed = signal()
    dev.connectCloud({
      async pull(since) {
        pulling.resolve()
        await pulled.promise
        return transport.pull(since)
      },
      async push(batch) {
        pushing.resolve()
        await pushed.promise
        return transport.push(batch)
      },
    })

    await dev.manager.save('01')
    const syncing = dev.manager.syncNow()
    try {
      await pulling.promise
      dev.setFlag('demo:step', 2)
      await dev.manager.save('01')
      pulled.resolve()
      await pushing.promise
      dev.setFlag('demo:step', 3)
      await dev.manager.save('01')
    } finally {
      pulled.resolve()
      pushed.resolve()
    }
    expect((await syncing).status).toBe('synced')
    expect(server.remoteSlots.get('01')?.record?.flags['demo:step']).toBe(2)
    expect((await dev.manager.cloudQueue()).map((op) => op.record?.flags['demo:step'])).toEqual([3])
    expect((await dev.manager.syncNow()).status).toBe('synced')
    expect(server.remoteSlots.get('01')?.record?.flags['demo:step']).toBe(3)
    expect(await dev.manager.cloudQueue()).toEqual([])
  })

  it('跨端单边快进、摘要一致收敛与 §20.7 本地清单重塑归属', async () => {
    const server = new InMemoryCloudServer()
    const webDev = makeManagerDevice('web', [{ id: 'demo.story', version: '1.0.0', name: '网页端显示名', flagNamespaces: ['demo'], persistence: 'closed' }])
    const tauriDev = makeManagerDevice('tauri', [{ id: 'demo.story', version: '1.2.0', name: '桌面本地受审显示名', flagNamespaces: ['demo'], persistence: 'closed' }])
    webDev.connectCloud(server.transport())
    tauriDev.connectCloud(server.transport())

    webDev.setFlag('demo:step', 99)
    await webDev.manager.save('01')
    await webDev.manager.syncNow()

    const pullRes = await tauriDev.manager.syncNow()
    expect(pullRes).toMatchObject({ status: 'synced', pulled: 1, conflicts: 0 })
    const pulled = tauriDev.slots.get('01')!
    expect(pulled.flags['demo:step']).toBe(99)
    const prov = (await tauriDev.manager.orphans()).find((p) => p.unitId === 'demo.story')!
    expect(prov.unitName).toBe('桌面本地受审显示名')
    expect(prov.version).toBe('1.2.0')
    expect(prov.cleanable).toBe('closed')
    expect(blockLocation(prov.blockId)[0]).toBe('tauri-fs')

    // 若两端离线独立写出完全相同的状态与时间（内容摘要一致），应自动收敛为 converged 而非误报冲突
    const sharedSaved = copySaveRecord(pulled)
    tauriDev.setState({ position: sharedSaved.position, flags: sharedSaved.flags, rng: sharedSaved.rng, visited: sharedSaved.visited })
    const identicalRecord: SaveRecord = { ...sharedSaved }
    server.seed({ slot: '03', revision: 50, digest: await (await import('../../src/core/save/cloud')).computeSaveDigest(identicalRecord), updatedAt: identicalRecord.savedAt, deleted: false, record: identicalRecord })
    await tauriDev.manager.importBundle((await encodeSaveBundle([identicalRecord])).json, { onCollision: 'overwrite' })
    const synced = await tauriDev.manager.syncNow()
    expect(synced.conflicts).toBe(0)
  })

  it('分叉冲突冻结双端并支持 keep-local / use-remote / keep-both 三态确定性裁决', async () => {
    const server = new InMemoryCloudServer()
    const devA = makeManagerDevice('web')
    const devB = makeManagerDevice('tauri')
    devA.connectCloud(server.transport())
    devB.connectCloud(server.transport())

    await devA.manager.save('01')
    await devA.manager.syncNow()
    await devB.manager.syncNow()

    // 双端离线分叉修改同一个槽位 01
    devA.disconnectCloud()
    devB.disconnectCloud()
    devA.setFlag('demo:step', 100)
    await devA.manager.save('01')
    devB.setFlag('demo:step', 200)
    await devB.manager.save('01')

    devA.connectCloud(server.transport())
    await devA.manager.syncNow()

    // B 联网同步：命中真实分叉 -> 非破坏性冻结，绝不静默丢弃任一侧
    devB.connectCloud(server.transport())
    const conflictRes = await devB.manager.syncNow(5000)
    expect(conflictRes).toMatchObject({ status: 'conflict', conflicts: 1 })
    expect(devB.slots.get('01')!.flags['demo:step']).toBe(200)
    const conflicts: CloudConflictRecord[] = await devB.manager.cloudConflicts()
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.local.record?.flags['demo:step']).toBe(200)
    expect(conflicts[0]!.remote.record?.flags['demo:step']).toBe(100)
    expect(conflicts[0]!.orderKey).toMatch(/^(local-newer|remote-newer-or-tied)$/)
    expect(devB.events.some((e) => e.event === 'save:on-conflict')).toBe(true)

    // 运行时拒绝未登记的策略，保留冲突供后续显式裁决。
    await expect(devB.manager.resolveConflict('01', 'unknown' as never)).rejects.toThrow()
    expect(await devB.manager.cloudConflicts()).toHaveLength(1)

    // 玩家在查看冲突期间继续存档。保留本地时应推送最新进度，并把远端快照写入副本。
    devB.setFlag('demo:step', 201)
    await devB.manager.save('01')
    const bothRes = await devB.manager.resolveConflict('01', 'keep-both', 6000)
    expect(bothRes).toEqual({ slot: '01', resolution: 'keep-both', copySlot: '01-sync-1', conflictResolved: true })
    expect(devB.slots.get('01')!.flags['demo:step']).toBe(201)
    expect(devB.slots.get('01-sync-1')!.flags['demo:step']).toBe(100)
    expect(await devB.manager.cloudConflicts()).toEqual([])
    await devB.manager.syncNow(7000)
    expect(server.remoteSlots.get('01')!.record?.flags['demo:step']).toBe(201)
    expect(server.remoteSlots.get('01-sync-1')!.record?.flags['demo:step']).toBe(100)
    // A 先拉取 B 推送后的最新修订，再开始新一轮离线分叉测试 use-remote 与 keep-local
    await devA.manager.syncNow(7500)

    // 再制造一次分叉测试 keep-local 与 use-remote
    devA.disconnectCloud()
    devB.disconnectCloud()
    devA.setFlag('demo:step', 300)
    await devA.manager.save('01')
    devB.setFlag('demo:step', 400)
    await devB.manager.save('01')
    devA.connectCloud(server.transport())
    await devA.manager.syncNow(8000)
    devB.connectCloud(server.transport())
    await devB.manager.syncNow(9000)
    await devB.manager.resolveConflict('01', 'use-remote', 9500)
    expect(devB.slots.get('01')!.flags['demo:step']).toBe(300)

    devA.setFlag('demo:step', 500)
    await devA.manager.save('01')
    await devA.manager.syncNow(10_000)
    devB.setFlag('demo:step', 600)
    await devB.manager.save('01')
    await devB.manager.syncNow(11_000)
    await devB.manager.resolveConflict('01', 'keep-local', 11_500)
    await devB.manager.syncNow(12_000)
    expect(server.remoteSlots.get('01')!.record?.flags['demo:step']).toBe(600)
  })
})

describe('TBD 22 孤儿删除跨端传播安全规则与 Web↔Tauri 存档包（Q123）', () => {
  it('public 块清理绝不跨端传播；closed 清理传至他端时：在场即胜出忽略，同卸载仅标建议且绝不自动删除', async () => {
    const server = new InMemoryCloudServer()
    const modUnit: SaveUnit = { id: 'mod.dlc', version: '1.0.0', name: '外传扩展', flagNamespaces: ['dlc'], persistence: 'closed' }
    const coreOnly: SaveUnit = { id: 'core.main', version: '1.0.0', name: '主线', flagNamespaces: ['main'], persistence: 'closed' }
    const devA = makeManagerDevice('web', [coreOnly, modUnit])
    const devB = makeManagerDevice('tauri', [coreOnly, modUnit])
    const devC = makeManagerDevice('web', [coreOnly, modUnit])
    devA.connectCloud(server.transport())
    devB.connectCloud(server.transport())
    devC.connectCloud(server.transport())

    for (const dev of [devA, devB, devC]) {
      dev.setState({ position: { graph: 'core:g', node: 'n1', pc: 0 }, flags: { 'main:k': 1, 'dlc:hero': 'scout' }, rng: 9, visited: [] })
    }
    await devA.manager.save('01')
    await devA.manager.syncNow(1000)
    await devB.manager.syncNow(1100)
    await devC.manager.syncNow(1200)

    // 1) Device A 装载 temp.cache、写入并卸载后再清理 public 缓存块 -> 不应生成任何 orphan-tombstone
    const tempUnit: SaveUnit = { id: 'temp.cache', version: '1.0.0', persistence: 'public' }
    devA.setUnits([coreOnly, modUnit, tempUnit])
    const pubProv = await devA.manager.writePublicBlock('temp.cache', 'map', 'tiles', 'cached-payload', '地图瓦片缓存')
    devA.setUnits([coreOnly, modUnit])
    await devA.manager.purgeOrphans([pubProv.blockId], { confirmed: true }, 1500)
    expect((await devA.manager.cloudQueue()).filter((q) => q.kind === 'orphan-tombstone')).toEqual([])

    // 2) Device A 卸载 mod.dlc，二次确认清理 closed 孤儿块后同步
    devA.setUnits([coreOnly])
    const closedBlock = blockId('indexeddb', '01', 'dlc')
    await devA.manager.purgeOrphans([closedBlock], { confirmed: true }, 2000)
    expect((await devA.manager.cloudQueue()).some((q) => q.kind === 'orphan-tombstone')).toBe(true)
    await devA.manager.syncNow(2100)
    expect(server.tombstones).toHaveLength(1)

    // 3) Device B 仍然装着 mod.dlc（在场已认领）：同步后“在场胜于删除”，直接忽略墓碑且保住 dlc:hero！
    const bOutcome = await devB.manager.syncNow(3000)
    expect(bOutcome.ignoredClaimedTombstones).toBe(1)
    expect(bOutcome.remoteTombstonesPending).toBe(0)
    expect(await devB.manager.pendingRemoteTombstones()).toEqual([])
    expect(devB.slots.get('01')!.flags['dlc:hero']).toBe('scout')

    // 4) Device C 也已卸载 mod.dlc（同未在场）：绝不静默删！登记为 pending-confirm，在 scanGc 中标 remoteSuggested 且 defaultChecked: false
    devC.setUnits([coreOnly])
    const cOutcome = await devC.manager.syncNow(4000)
    expect(cOutcome.remoteTombstonesPending).toBe(1)
    expect(devC.slots.get('01')!.flags['dlc:hero']).toBe('scout')
    const scanC = await devC.manager.scanGc(4100)
    expect(scanC.shouldPrompt).toBe(true)
    const remoteCand = scanC.triggered.find((c) => c.unitId === 'mod.dlc')!
    expect(remoteCand.remoteSuggested).toBe(true)
    expect(remoteCand.defaultChecked).toBe(false)

    // 在 Device C 人工二次确认 purge 后才剥离本地 dlc:hero 并将墓碑改为 applied
    await devC.manager.purgeOrphans([remoteCand.blockId], { confirmed: true }, 4200)
    expect(devC.slots.get('01')!.flags['dlc:hero']).toBeUndefined()
    expect(await devC.manager.pendingRemoteTombstones()).toEqual([])
  })

  it('SaveBundle 导出／导入校验证书摘要并防篡改，冲突槽默认另存为副本不静默覆盖', async () => {
    const webDev = makeManagerDevice('web')
    const tauriDev = makeManagerDevice('tauri')
    webDev.setFlag('demo:step', 77)
    await webDev.manager.save('01')

    const { json, bundle } = await webDev.manager.exportBundle()
    expect(bundle.format).toBe(1)
    expect(bundle.hostKind).toBe('web')
    expect(bundle.digest).toMatch(/^sha256:[0-9a-f]{64}$/)

    // 篡改存档包内任一字段即 fail-closed 拒绝
    const tampered = JSON.stringify({ ...JSON.parse(json), hostKind: 'tampered' })
    await expect(tauriDev.manager.importBundle(tampered)).rejects.toThrow('摘要校验失败')
    expect(tauriDev.slots.size).toBe(0)

    // 先在 tauriDev 存在不同的 01 存档 -> 默认导入自动存为 01-sync-1，两者无损共存
    tauriDev.setFlag('demo:step', 11)
    await tauriDev.manager.save('01')
    const importRes = await tauriDev.manager.importBundle(json)
    expect(importRes.copySlots).toEqual(['01-sync-1'])
    expect(tauriDev.slots.get('01')!.flags['demo:step']).toBe(11)
    expect(tauriDev.slots.get('01-sync-1')!.flags['demo:step']).toBe(77)

    const same = await webDev.manager.importBundle(json)
    expect(same.skippedSlots).toEqual(['01'])
    expect(same.copySlots).toEqual([])
  })

  it.each(['web', 'tauri'] as const)('%s 批量导入预留包内原槽名，本地原档、输入档和已有副本均可读回', async (host) => {
    const source = makeManagerDevice()
    source.setFlag('demo:step', 20)
    await source.manager.save('01')
    source.setFlag('demo:step', 30)
    await source.manager.save('01-sync-1')
    const { json } = await source.manager.exportBundle()

    const target = makeManagerDevice(host)
    target.setFlag('demo:step', 10)
    await target.manager.save('01')
    const result = await target.manager.importBundle(json)
    expect(result.copySlots).toEqual(['01-sync-2'])
    expect(result.importedSlots).toEqual(['01-sync-1'])
    for (const [slot, step] of [['01', 10], ['01-sync-1', 30], ['01-sync-2', 20]] as const) {
      await target.manager.load(slot)
      expect(target.state().flags['demo:step']).toBe(step)
    }
  })
})

describe.skipIf(typeof indexedDB === 'undefined')('Kernel + Guard 契约测试：save:cloud 与 save:cloud@1', () => {
  it('save:cloud 权限策略生效，save:cloud@1 卸载即回 vacant', async () => {
    const keys = await newKeyPair()
    const fingerprint = await publicKeyFingerprint(await rawPublicKey(keys))
    let cloudCtl: SaveCloudControl | undefined
    const server = new InMemoryCloudServer()
    ;(globalThis as Record<string, unknown>).__cloudTestTransport = server.transport()

    try {
      activeHarness = await startKernel({
        save: true,
        hostKind: 'web',
        signingList: { publishers: [{ name: 'Tester', fingerprint }], revoked: [], expired: false },
        onSaveCloudControl: (ctl) => { cloudCtl = ctl },
      })
      expect(cloudCtl).toBeDefined()

      const packFiles = await makeUnit({
        ...baseManifest,
        id: 'mod.cloud-driver',
        kind: 'plugin',
        budget: {},
        registers: [{ slot: 'save:cloud@1', name: 'drive-1' }],
        entry: 'code/index.js',
      }, {
        'code/index.js': `
          export const inject = ['save:cloud@1']
          export function apply(ctx) {
            ctx['save:cloud@1'].register('drive-1', globalThis.__cloudTestTransport)
          }
        `,
      }, keys)
      const loaded = await activeHarness.control.load({ form: 'builtin', source: { files: packFiles } })
      expect(loaded[0]!.status).toBe('loaded')

      const cloudSvc = activeHarness.root.get('save:cloud') as SaveCloudService
      const cloudSlot = activeHarness.root.get('save:cloud@1') as ImplSlot<SaveCloudTransport>
      // TBD 6：仅注册不自动劫持；需经控制面 select('drive-1') 后生效，卸载即回 vacant
      expect(cloudSlot.current()).toBeUndefined()
      cloudSlot.select('drive-1')
      expect(cloudSlot.current()?.name).toBe('drive-1')
      expect((await cloudSvc.status())).toMatchObject({ connected: true, backendName: 'drive-1' })

      const vm = activeHarness.root.get('script:vm') as VmService
      const slots = activeHarness.root.get('save:slots') as SaveSlotsService
      expect(vm).toBeDefined()
      expect(slots).toBeDefined()

      // 联网时保存和删除都会提交后异步同步。恢复联网可重试此前离线入队的操作。
      vm.restore({ position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: { 'core:step': 1 }, rng: 42, visited: [] })
      await slots.save('cloud-online')
      await vi.waitFor(() => expect(server.remoteSlots.get('cloud-online')?.record?.flags['core:step']).toBe(1))
      await slots.remove('cloud-online')
      await vi.waitFor(() => expect(server.remoteSlots.get('cloud-online')?.deleted).toBe(true))
      cloudSlot.select(undefined)
      await slots.remove('cloud-reconnect')
      expect((await cloudSvc.queue()).some((entry) => entry.slot === 'cloud-reconnect')).toBe(true)
      cloudSlot.select('drive-1')
      window.dispatchEvent(new Event('online'))
      await vi.waitFor(() => expect(server.remoteSlots.get('cloud-reconnect')?.deleted).toBe(true))
      expect(await cloudSvc.queue()).toEqual([])

      await activeHarness.control.unload('mod.cloud-driver')
      expect(cloudSlot.current()).toBeUndefined()
      expect((await cloudSvc.status()).connected).toBe(false)

      // 验证第三方签名插件：public 只读放行、ask-on-use 拒绝即拦截、trusted-admin 非可信拒绝
      const probeKeys = await newKeyPair()
      const probeFiles = await makeUnit({
        ...baseManifest,
        id: 'mod.probe',
        publisher: 'ThirdPartyDev',
        kind: 'plugin',
        budget: {},
        entry: 'code/index.js',
      }, {
        'code/index.js': `
          export const inject = ['save:cloud']
          export function apply(ctx) {
            globalThis.__cloudProbeSvc = ctx['save:cloud']
          }
        `,
      }, probeKeys)
      const probeLoad = await activeHarness.control.load({ form: 'builtin', source: { files: probeFiles } })
      expect(probeLoad[0]!.status).toBe('loaded')
      const svcProxy = (globalThis as Record<string, unknown>).__cloudProbeSvc as SaveCloudService
      expect(await svcProxy.status()).toMatchObject({ connected: false })
      activeHarness.answer('declined')
      await expect(svcProxy.syncNow()).rejects.toThrow()
      await expect(svcProxy.resolveConflict('01', 'keep-local')).rejects.toThrow()
    } finally {
      delete (globalThis as Record<string, unknown>).__cloudTestTransport
      delete (globalThis as Record<string, unknown>).__cloudProbeSvc
    }
  })
})
