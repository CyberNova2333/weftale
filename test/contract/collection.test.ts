// Collection 数据、长期旗标、机制与购买（Q114）：真实装载、通知、卸载回落与 Save 往返。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import type { ArchiveGallery, QuestRegistry, VendorShop } from '../../src/core/collection/index'
import type { FlagsService } from '../../src/core/scriptplay/flags'
import type { SaveSlotsService } from '../../src/core/save/index'
import type { SaveRecord } from '../../src/core/save/data'
import type { VmService } from '../../src/core/scriptplay/index'
import type { Registry } from '../../src/shared/registry'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const entry = (value: unknown) => JSON.stringify({ value })
const fixture = (extra: Record<string, string> = {}, persistence: 'none' | 'closed' = 'none') => makeUnit({ ...baseManifest, id: 'demo.collection', kind: 'datapack', ir: '^1', persistence, flagNamespaces: ['demo'] }, {
  'data/archive/entries/demo/memo.json': entry({ title: '调查记录', description: '一段说明', presentation: 'demo:memo-icon', unlocked: 'demo:memo.unlocked', when: { flag: 'demo:allow', op: 'eq', value: true } }),
  'data/quest/definitions/demo/quest.json': entry({ title: '完成调查', when: { flag: 'demo:allow', op: 'eq', value: true }, state: 'demo:quest.state', tracking: 'demo:tracking' }),
  'data/vendor/items/demo/supply.json': entry({ name: '补给包', price: [{ flag: 'demo:coins', count: 3 }], grant: 'demo:supplies', stock: 'demo:stock' }),
  'data/explore/presentations/demo/memo-icon.json': entry({ icon: 'assets/demo/image/memo.png' }),
  ...extra,
})

async function setup() {
  h = await startKernel({ collection: true })
  const outcomes = await h.control.load({ form: 'builtin', source: { files: await fixture() } })
  expect(outcomes, JSON.stringify(outcomes)).toMatchObject([{ status: 'loaded' }])
  return {
    gallery: h.root.get('archive:gallery') as ArchiveGallery,
    quests: h.root.get('quest:registry') as QuestRegistry,
    shop: h.root.get('vendor:shop') as VendorShop,
    flags: h.root.get('state:flags') as FlagsService,
  }
}
async function mod(id: string, slot: string, body: string) {
  const files = await makeUnit({ ...baseManifest, id, kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['collection@1'], writes: { hooks: [{ slot, phase: 'replace' }], intercepts: [], isolateProvides: [] } }, {
    'code/index.js': `export const inject = [${JSON.stringify(slot)}]
export function apply(ctx) { ctx[${JSON.stringify(slot)}].hook('replace', ${body}) }`,
  }, await newKeyPair())
  expect(await h!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
}

describe('Collection 图鉴、任务与购买', () => {
  it('解锁幂等、完成领取、追踪与购买提交都写显式旗标，通知只发一次', async () => {
    const { gallery, quests, shop, flags } = await setup()
    expect(gallery.list()[0]).toMatchObject({ id: 'demo:memo', unlocked: false, available: false })
    expect(() => gallery.unlock('demo:memo')).toThrow('尚不可解锁')
    expect(quests.read('demo:quest')).toMatchObject({ state: 'pending', eligible: false, tracked: false })
    expect(() => quests.complete('demo:quest')).toThrow('尚未满足')
    flags.apply({ flag: 'demo:allow', op: 'set', value: true })
    expect(gallery.unlock('demo:memo')).toEqual({ id: 'demo:memo', unlocked: true, changed: true })
    expect(gallery.unlock('demo:memo')).toEqual({ id: 'demo:memo', unlocked: true, changed: false })
    const completed: string[] = []
    h!.root.on('quest:on-complete', (payload) => completed.push(payload.quest))
    expect(quests.complete('demo:quest')).toMatchObject({ state: 'completed', eligible: true })
    expect(quests.complete('demo:quest')).toMatchObject({ state: 'completed' })
    expect(completed).toEqual(['demo:quest'])
    expect(quests.claim('demo:quest')).toMatchObject({ state: 'claimed' })
    expect(quests.claim('demo:quest')).toMatchObject({ state: 'claimed' })
    expect(quests.track('demo:quest')).toMatchObject({ tracked: true })
    expect(flags.get('demo:tracking')).toBe('demo:quest')

    flags.apply({ flag: 'demo:coins', op: 'set', value: 5 })
    flags.apply({ flag: 'demo:stock', op: 'set', value: 2 })
    const purchases: unknown[] = []
    h!.root.on('vendor:on-purchase', (payload) => purchases.push(payload))
    expect(shop.purchase('demo:supply')).toEqual({ product: 'demo:supply', price: [{ flag: 'demo:coins', count: 3 }], remaining: 1, granted: 1 })
    expect(purchases).toHaveLength(1)
    expect(flags.snapshot()).toMatchObject({ 'demo:coins': 2, 'demo:supplies': 1, 'demo:stock': 1 })
    const before = flags.snapshot()
    expect(() => shop.purchase('demo:supply')).toThrow('货币不足')
    expect(flags.snapshot()).toEqual(before)
    expect(purchases).toHaveLength(1)

    await h!.control.unload('demo.collection')
    expect((h!.root.get('archive:entries') as Registry<unknown>).ids()).toEqual([])
    expect((h!.root.get('quest:definitions') as Registry<unknown>).ids()).toEqual([])
    expect((h!.root.get('vendor:items') as Registry<unknown>).ids()).toEqual([])
    expect(flags.get('demo:memo.unlocked')).toBe(true)
    expect(flags.get('demo:quest.state')).toBe('claimed')
    expect(flags.get('demo:supplies')).toBe(1)
  })

  it('不合格条目与冲突追踪旗标整包拒绝，已合格层不残留', async () => {
    h = await startKernel({ collection: true })
    const invalid: Record<string, unknown>[] = [
      { 'data/archive/entries/demo/bad.json': { title: '坏条目', unlocked: 'demo:x', extra: true } },
      { 'data/quest/definitions/demo/other.json': { title: '另一任务', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:other.state', tracking: 'demo:other.tracking' } },
      { 'data/vendor/items/demo/free.json': { name: '免费伪装', price: [], grant: 'demo:free' } },
      { 'data/vendor/items/demo/duplicate.json': { name: '重复货币', price: [{ flag: 'demo:coins', count: 1 }, { flag: 'demo:coins', count: 2 }], grant: 'demo:free' } },
      { 'data/vendor/items/demo/reserved.json': { name: '保留旗标', price: [{ flag: 'demo:coins', count: 1 }], grant: 'core:grant' } },
    ]
    for (const files of invalid) {
      const outcomes = await h.control.load({ form: 'builtin', source: { files: await fixture(Object.fromEntries(Object.entries(files).map(([path, value]) => [path, entry(value)])), 'none') } })
      expect(outcomes, JSON.stringify(files)).toMatchObject([{ status: 'rejected', code: 'LOADER_MANIFEST_INVALID' }])
    }
    expect((h.root.get('archive:entries') as Registry<unknown>).ids()).toEqual([])
    expect((h.root.get('quest:definitions') as Registry<unknown>).ids()).toEqual([])
    expect((h.root.get('vendor:items') as Registry<unknown>).ids()).toEqual([])
  })

  it('价格与任务机制异常不写旗标，审计在卸载时摘除', async () => {
    const { quests, shop, flags } = await setup()
    flags.apply({ flag: 'demo:allow', op: 'set', value: true })
    await mod('demo.quest-denied', 'quest:resolve-completion', '() => ({ eligible: false })')
    expect(() => quests.complete('demo:quest')).toThrow('尚未满足')
    expect(flags.get('demo:quest.state')).toBeUndefined()
    await h!.control.unload('demo.quest-denied')
    flags.apply({ flag: 'demo:coins', op: 'set', value: 6 })
    flags.apply({ flag: 'demo:stock', op: 'set', value: 1 })
    await mod('demo.price-double', 'vendor:resolve-price', 'output => ({ price: output.price.map(entry => ({ ...entry, count: entry.count * 2 })) })')
    expect(shop.purchase('demo:supply')).toEqual({ product: 'demo:supply', price: [{ flag: 'demo:coins', count: 6 }], remaining: 0, granted: 1 })
    expect(h!.control.report()).toContainEqual(expect.objectContaining({ code: 'AUDIT_TRUSTED_WRITE_ON', target: 'vendor:resolve-price' }))
    await h!.control.unload('demo.price-double')
    expect(h!.control.report().filter((entry) => entry.code === 'AUDIT_TRUSTED_WRITE_OFF').map((entry) => entry.target)).toContain('vendor:resolve-price')
    flags.apply({ flag: 'demo:coins', op: 'set', value: 5 })
    flags.apply({ flag: 'demo:stock', op: 'set', value: 1 })
    await mod('demo.price-invalid', 'vendor:resolve-price', '() => ({ price: [{ flag: "demo:coins", count: 0 }] })')
    const before = flags.snapshot()
    expect(() => shop.purchase('demo:supply')).toThrow('正安全整数')
    expect(flags.snapshot()).toEqual(before)
  })

  it('追踪与布局可经插件替换并回落；追踪插槽读取真实条件状态', async () => {
    const { quests, flags } = await setup()
    flags.apply({ flag: 'demo:allow', op: 'set', value: true })
    const plugin = await makeUnit({ ...baseManifest, id: 'demo.collection-impl', kind: 'plugin', entry: 'code/index.js', budget: {}, registers: [{ slot: 'quest:tracker@1', name: 'first' }, { slot: 'gallery:layout@1', name: 'one' }] }, {
      'code/index.js': `export const inject = ['quest:tracker@1', 'gallery:layout@1']
export function apply(ctx) {
  ctx['quest:tracker@1'].register('first', { select({ quests, current }) {
    globalThis.__collectionTrackerInput = { quests, current }
    return quests[0]?.id
  } })
  ctx['gallery:layout@1'].register('one', { layout() { return { columns: 1 } } })
}`,
    }, await newKeyPair())
    expect(await h!.control.load({ form: 'builtin', source: { files: plugin } })).toMatchObject([{ status: 'loaded', kind: 'plugin' }])
    const trackers = h!.root.get('quest:tracker@1') as { current(): { name: string }; select(name?: string): void }
    const layouts = h!.root.get('gallery:layout@1') as { current(): { name: string; impl: { layout(input: { width: number; count: number }): { columns: number } } }; select(name?: string): void }
    trackers.select('first')
    layouts.select('one')
    expect(quests.read('demo:quest').tracked).toBe(true)
    expect(layouts.current().impl.layout({ width: 480, count: 3 })).toEqual({ columns: 1 })
    const input = (globalThis as Record<string, unknown>).__collectionTrackerInput as { quests: Array<{ id: string; eligible: boolean }>; current?: string }
    expect(input.quests[0]).toMatchObject({ id: 'demo:quest', eligible: true })
    delete (globalThis as Record<string, unknown>).__collectionTrackerInput
    await h!.control.unload('demo.collection-impl')
    expect(trackers.current().name).toBe('builtin')
    expect(layouts.current().name).toBe('builtin')
    expect(layouts.current().impl.layout({ width: 480, count: 3 })).toEqual({ columns: 2 })
  })
})

describe.skipIf(typeof indexedDB === 'undefined')('Collection 旗标随存档往返', () => {
  it('解锁、任务、货币、库存与余量经真实 Save 写入并读回', async () => {
    h = await startKernel({ collection: true, save: true })
    expect(await h.control.load({ form: 'builtin', source: { files: await fixture({}, 'closed') } })).toMatchObject([{ status: 'loaded' }])
    const gallery = h.root.get('archive:gallery') as ArchiveGallery
    const quests = h.root.get('quest:registry') as QuestRegistry
    const shop = h.root.get('vendor:shop') as VendorShop
    const flags = h.root.get('state:flags') as FlagsService
    const slots = h.root.get('save:slots') as SaveSlotsService
    const vm = h.root.get('script:vm') as VmService
    const slot = `collection-${crypto.randomUUID()}`
    const start: SaveRecord = { format: 1, slot, savedAt: 1, position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 7, visited: [], units: [] }
    try {
      vm.restore(start)
      flags.apply({ flag: 'demo:allow', op: 'set', value: true })
      gallery.unlock('demo:memo')
      quests.complete('demo:quest')
      quests.claim('demo:quest')
      flags.apply({ flag: 'demo:coins', op: 'set', value: 5 })
      flags.apply({ flag: 'demo:stock', op: 'set', value: 2 })
      shop.purchase('demo:supply')
      await slots.save(slot)
      const backend = (h.root.get('save:backend@1') as { current(): { impl: { read(slot: string): Promise<SaveRecord | undefined> } } }).current().impl
      expect((await backend.read(slot))?.flags).toMatchObject({ 'demo:memo.unlocked': true, 'demo:quest.state': 'claimed', 'demo:coins': 2, 'demo:supplies': 1, 'demo:stock': 1 })
      flags.apply({ flag: 'demo:coins', op: 'set', value: 99 })
      await slots.load(slot)
      expect(flags.get('demo:coins')).toBe(2)
      expect(gallery.list()[0]?.unlocked).toBe(true)
      expect(quests.read('demo:quest').state).toBe('claimed')
      expect(shop.read('demo:supply')).toMatchObject({ owned: 1, remaining: 1 })
    } finally {
      await slots.remove(slot)
    }
  })
})
