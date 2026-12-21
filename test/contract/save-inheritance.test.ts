// 以真实数据包登记起点，通过玩家使用的槽位服务走完预览、建槽、读回与再次继承。
import { afterEach, describe, expect, it } from 'vitest'
import { awakeningDependency, growthSaveHarness, skillDependency, type GrowthSaveHarness } from '../helpers/growth-save-pack'
import { baseManifest, makeUnit, newKeyPair, rawPublicKey } from '../helpers/packs'
import { startKernel } from '../helpers/kernel-harness'
import { publicKeyFingerprint } from '../../src/shared/ed25519'
import { canonicalize } from '../../src/shared/jcs'
import type { ImplSlot } from '../../src/shared/slots'
import type { SaveCloudService } from '../../src/core/save'
import { cycleLabel } from '../../src/shared/save-state'
import type { InheritanceRule } from '../../src/core/save/inheritance'
import { computeSaveDigest } from '../../src/core/save/cloud'
import { prepareSlotMutation } from '../../src/core/save/cloud-sync'
import { indexedDbSaveStorage } from '../../src/core/save/storage'
import { SaveManager, type SaveDependencies } from '../../src/core/save/manager'
import { jsonCodec, type SaveBackend, type SaveRecord } from '../../src/core/save/data'

const graph = { ir: '1.0', id: 'demo:new', entry: 'opening', nodes: { opening: { body: [] } }, edges: [] }
const rule: InheritanceRule = { title: '从序章开始', fromGraphs: ['demo:story', 'demo:new'], startChapter: 'demo:opening',
  endings: [{ flag: 'demo:ending', value: true }], permanent: ['demo:ending'], groups: [
    { label: '角色等级', kind: 'levels', entries: ['demo:hero'] }, { label: '技能', kind: 'skills', entries: ['demo:training'] },
    { label: '装备', kind: 'equipment', entries: ['demo:absent'] }] }
const value = (entry: unknown) => JSON.stringify({ value: entry })
let f: GrowthSaveHarness | undefined
const cleanup: string[] = []
const newSlot = () => { const name = crypto.randomUUID(); cleanup.push(name); return name }
afterEach(async () => {
  if (f) { for (const slot of cleanup.splice(0)) await f.slots.remove(slot); await f.h.dispose(); f = undefined }
})
async function fixture() {
  f = await growthSaveHarness(true, true)
  const files = await makeUnit({ ...baseManifest, id: 'demo.inheritance', kind: 'datapack', ir: '^1' }, {
    'data/script/chapters/demo/opening.json': value({ title: '序章', entry: graph.id }),
    'data/growth/equipments/demo/boots.json': value({ name: '鞋', count: 'demo:boots', stats: { power: 1 } }),
    'data/growth/profiles/demo/walker.json': value({ table: 'demo:base', level: 'demo:walker-level', equipments: { 'demo:boots': 'demo:wear' } }),
    'data/save/inheritance/demo/supplies.json': value({ title: '保留物资', fromGraphs: ['demo:supplies'], startChapter: rule.startChapter,
      groups: [{ kind: 'currency', label: '金币', entries: ['demo:coins'] }, { kind: 'equipment', label: '装备', entries: ['demo:boots'], required: true },
        { kind: 'items', label: '道具', entries: ['demo:stone'] }] }),
    'data/script/graphs/demo/new.json': value(graph), 'data/save/inheritance/demo/replay.json': value(rule),
  })
  expect((await f.h.control.load({ form: 'builtin', source: { files } }))[0]).toMatchObject({ status: 'loaded' })
  return f
}
describe.skipIf(typeof indexedDB === 'undefined')('新周目槽位契约', () => {
  it('旧档预览不动原档，按组带入；确认只建一槽，重存、互导和再次继承保留计数', async () => {
    const { vm, slots, backend, h } = await fixture()
    const from = newSlot(), to = newSlot(), later = newSlot()
    vm.restore({ position: { graph: 'demo:story', node: 'end', pc: 4 }, rng: 7, visited: ['once'],
      flags: { 'demo:ending': true, [awakeningDependency.flag]: true, [skillDependency.flag]: 2, 'demo:stones': 8, 'demo:quest': 'claimed' } })
    await slots.save(from)
    const original = await backend.read(from)
    const before = vm.snapshot()
    const [plan] = await slots.previewInheritance(from)
    expect(plan!.blocked).toEqual([])
    expect(plan!.skipped.join()).toContain('demo:absent')
    expect(cycleLabel(plan!.cycle)).toBe('首次继承')
    expect(await backend.read(to)).toBeUndefined()
    const cloud = h.root.get('save:cloud') as SaveCloudService
    const args = [from, to, plan!.id, plan!.token] as const
    const results = await Promise.allSettled([slots.inherit(...args), slots.inherit(...args)])
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(vm.snapshot()).toEqual(before)
    expect(await backend.read(from)).toEqual(original)
    const next = await backend.read(to)
    expect(next?.position).toEqual({ graph: graph.id, chapter: rule.startChapter, node: 'opening', pc: 0 })
    expect(next?.flags).toEqual({ 'demo:ending': true, [awakeningDependency.flag]: true, [skillDependency.flag]: 2 })
    expect(next?.growth).toMatchObject({ awakenings: [{ id: 'demo:first' }], skillUps: [{ id: 'demo:training' }] })
    expect(next?.visited).toEqual([])
    expect(next?.stage?.cast).toEqual([])
    expect((await cloud.queue()).filter(q => q.slot === to)).toHaveLength(1)
    await slots.load(to)
    await slots.save(to)
    const [again] = await slots.previewInheritance(to)
    expect(cycleLabel(again!.cycle)).toBe('第 2 次继承')
    await slots.inherit(to, later, again!.id, again!.token)
    const bundle = await cloud.exportBundle({ slots: [later] })
    const snapshot = await backend.read(later)
    await slots.remove(later)
    await cloud.importBundle(bundle.json)
    expect(await backend.read(later)).toEqual(snapshot)
  })
  it('缺通关凭据可续原档；原槽变化或目标已被抢占后不沿用旧预览', async () => {
    const { slots, vm, backend } = await fixture()
    const from = newSlot(), to = newSlot()
    vm.start(graph.id, 42)
    await slots.save(from)
    const [missing] = await slots.previewInheritance(from)
    expect(missing!.blocked.join()).toContain('通关')
    expect(cycleLabel(missing!.cycle)).toBe('第 2 周目')
    await expect(slots.inherit(from, to, missing!.id, missing!.token)).rejects.toThrow('通关')
    await slots.load(from)
    f!.flags.apply({ flag: 'demo:ending', op: 'set', value: true })
    await slots.save(from)
    const [valid] = await slots.previewInheritance(from)
    expect(valid!.blocked).toEqual([])
    await backend.write(from, { ...(await backend.read(from))!, rng: 92 })
    await expect(slots.inherit(from, to, valid!.id, valid!.token)).rejects.toThrow('重新预览')
    expect(await backend.read(to)).toBeUndefined()
    const [fresh] = await slots.previewInheritance(from)
    await slots.save(to)
    const occupied = await backend.read(to)
    await expect(slots.inherit(from, to, fresh!.id, fresh!.token)).rejects.toThrow('占用')
    expect(await backend.read(to)).toEqual(occupied)
  })
  it('作者开放的货币、道具和装备按组带入；必需装备份额不足时阻止创建', async () => {
    const { slots, vm, backend } = await fixture()
    const from = newSlot(), to = newSlot()
    const state = { position: { graph: 'demo:supplies', node: 'end', pc: 0 }, visited: [], rng: 5,
      flags: { 'demo:coins': 20, 'demo:stones': 4, 'demo:boots': 0, 'demo:wear': true, 'demo:quest': 'done' } }
    vm.restore(state)
    await slots.save(from)
    const [blocked] = await slots.previewInheritance(from)
    expect(blocked!.blocked.join()).toContain('穿戴份数')
    await expect(slots.inherit(from, to, blocked!.id, blocked!.token)).rejects.toThrow('份数')
    expect(await backend.read(to)).toBeUndefined()
    state.flags['demo:boots'] = 1
    vm.restore(state)
    await slots.save(from)
    const [valid] = await slots.previewInheritance(from)
    await slots.inherit(from, to, valid!.id, valid!.token)
    expect((await backend.read(to))!.flags).toEqual({ 'demo:coins': 20, 'demo:stones': 4, 'demo:boots': 1, 'demo:wear': true })
  })
  it('两个独立连接争用同一空槽时只提交一份，并拒绝覆盖这条同步记录的过期批次', async () => {
    const db = `race-test-${crypto.randomUUID()}`
    const a = indexedDbSaveStorage(db), b = indexedDbSaveStorage(db)
    const source: SaveRecord = { format: 1, slot: 'source', savedAt: 1, flags: {}, units: [], visited: [], rng: 3,
      position: { graph: graph.id, node: graph.entry, pc: 0 } }
    const target = { ...source, slot: 'target', cycle: { kind: 'inheritance' as const, count: 1 } }
    const intent = { id: 'one', source, target, backend: 'indexeddb', storeId: '', provenance: [], digest: await computeSaveDigest(target) }
    try {
      await a.commit(source, [])
      const meta = await a.cloud!.meta()
      const stale = prepareSlotMutation(meta, source.slot, undefined, source, await computeSaveDigest(source), 1, false)
      const results = await Promise.all([a.inheritance!.finish(intent), b.inheritance!.finish({ ...intent, id: 'two' })])
      expect(results.sort()).toEqual([false, true])
      await expect(b.cloud!.applyBatch({ meta: stale.meta, enqueue: [stale.entry], slotStates: [stale.slotState] })).rejects.toThrow()
      expect((await a.cloud!.queue()).map(entry => entry.slot)).toEqual(['target'])
      expect(await a.backend.read('source')).toEqual(source)
    } finally {
      await new Promise<void>((resolve, reject) => { const req = indexedDB.deleteDatabase(db); req.onsuccess = () => resolve(); req.onerror = () => reject(req.error) })
    }
  })
  it('真实插件重新登记时恢复本插件的请求；同名的其他插件或不同存储空间不能接手', async () => {
    const keys = await newKeyPair()
    const fingerprint = await publicKeyFingerprint(await rawPublicKey(keys))
    const boot = () => startKernel({ save: true, signingList: { publishers: [{ name: 'Tester', fingerprint }], revoked: [], expired: false } })
    const implName = 'inherit-fixture'
    const plugin = async (id: string) => makeUnit({ ...baseManifest, id, kind: 'plugin', budget: {},
      registers: [{ slot: 'save:backend@1', name: implName }], entry: 'code/index.js' }, {
      'code/index.js': `export function apply(ctx) { ctx['save:backend@1'].register('inherit-fixture', globalThis.__inheritBackend) }`,
    }, keys)
    const firstPack = await plugin('demo.provider'), otherPack = await plugin('demo.other-provider')
    let kernel = await boot()
    const records = new Map<string, SaveRecord>()
    const from = crypto.randomUUID(), to = crypto.randomUUID()
    const receipts = new Set<string>()
    const calls: string[] = []
    const backend: SaveBackend = { inheritanceId: 'account-a', list: async () => [...records.keys()], read: async slot => records.get(slot),
      write: async (slot, record) => { records.set(slot, record) }, remove: async slot => { records.delete(slot) },
      async createInherited({ id, source, target }) {
        calls.push(id)
        if (receipts.has(id)) return 'created'
        if (records.has(target.slot)) return 'occupied'
        if (!records.has(source.slot) || canonicalize(records.get(source.slot)) !== canonicalize(source)) return 'source-changed'
        records.set(target.slot, target); receipts.add(id)
        throw new Error('已写槽，连接中断')
      } }
    const globals = globalThis as Record<string, unknown>
    globals.__inheritBackend = backend
    const load = async (files: Awaited<typeof firstPack>) => {
      expect((await kernel.control.load({ form: 'builtin', source: { files } }))[0]).toMatchObject({ status: 'loaded' })
    }
    try {
      const data = await makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1' }, {
        'data/script/graphs/demo/new.json': value(graph), 'data/script/chapters/demo/opening.json': value({ title: '序章', entry: graph.id }),
        'data/save/inheritance/demo/new.json': value({ title: '重玩', fromGraphs: [graph.id], startChapter: rule.startChapter }),
      })
      await load(data)
      await load(firstPack)
      const backendSlot = kernel.root.get('save:backend@1') as ImplSlot<SaveBackend>
      backendSlot.select(implName)
      records.set(from, { format: 1, slot: from, position: { graph: graph.id, node: 'end', pc: 1 }, savedAt: 1, flags: {}, units: [], visited: [], rng: 4 })
      const slots = kernel.root.get('save:slots') as import('../../src/core/save').SaveSlotsService
      const [plan] = await slots.previewInheritance(from)
      await expect(slots.inherit(from, to, plan!.id, plan!.token)).rejects.toThrow()
      expect(calls).toHaveLength(1)
      await kernel.dispose()
      kernel = await boot()
      const cloud = kernel.root.get('save:cloud') as SaveCloudService
      await load(otherPack)
      await cloud.queue()
      expect(calls).toHaveLength(1)
      await kernel.control.unload('demo.other-provider')
      backend.inheritanceId = 'account-b'
      await load(firstPack)
      await cloud.queue()
      expect(calls).toHaveLength(1)
      await kernel.control.unload('demo.provider')
      backend.inheritanceId = 'account-a'
      await load(firstPack)
      expect((await cloud.queue()).filter(q => q.slot === to)).toHaveLength(1)
      expect(calls).toEqual([calls[0], calls[0]])
    } finally {
      await kernel.dispose()
      delete globals.__inheritBackend
    }
  })
  it('第三方插件已建槽即断开；重建管理器后按原操作补同步，并行恢复只入队一次', async () => {
    const db = `inherit-test-${crypto.randomUUID()}`
    const storage = indexedDbSaveStorage(db)
    const records = new Map<string, SaveRecord>()
    const receipts = new Set<string>()
    let interrupted = true
    const backend: SaveBackend = { list: async () => [...records.keys()], read: async slot => records.get(slot),
      write: async (slot, r) => { records.set(slot, r) }, remove: async slot => { records.delete(slot) },
      inheritanceId: 'fixture.local', async createInherited({ id, source, target }) {
        if (receipts.has(id)) return 'created'
        if (records.has(target.slot)) return 'occupied'
        if (records.get(source.slot)?.savedAt !== source.savedAt) return 'source-changed'
        records.set(target.slot, target); receipts.add(id)
        if (interrupted) { interrupted = false; throw new Error('模拟中断') }
        return 'created'
      } }
    const deps: SaveDependencies = { storage, backend: () => ({ name: 'fixture', impl: backend }), codec: () => jsonCodec,
      units: () => [], vm: () => { throw new Error('继承不应访问当前播放') }, resolveField: v => v.value, emit() {},
      inheritance: { ids: () => ['demo:test'], get: () => ({ title: '新开局', fromGraphs: [graph.id], startChapter: rule.startChapter }),
        start: () => ({ position: { graph: graph.id, node: graph.entry, pc: 0 } }) } }
    records.set('a', { slot: 'a', format: 1, savedAt: 10, rng: 3, visited: [], units: [], flags: {}, position: { graph: graph.id, node: 'end', pc: 1 } })
    try {
      const manager = new SaveManager(deps)
      const [plan] = await manager.previewInheritance('a')
      await expect(manager.inherit('a', 'b', plan!.id, plan!.token)).rejects.toThrow('模拟中断')
      expect(records.size).toBe(2)
      expect(await storage.cloud!.queue()).toEqual([])
      const restart = () => new SaveManager({ ...deps, storage: indexedDbSaveStorage(db) })
      await Promise.all([restart().recoverInheritance(), restart().recoverInheritance()])
      expect(receipts.size).toBe(1)
      expect((await storage.cloud!.queue()).map(q => q.slot)).toEqual(['b'])
      expect(await storage.inheritance!.pending('fixture', 'fixture.local')).toEqual([])
    } finally {
      await new Promise<void>((resolve, reject) => { const req = indexedDB.deleteDatabase(db); req.onsuccess = () => resolve(); req.onerror = () => reject(req.error) })
    }
  })
})
