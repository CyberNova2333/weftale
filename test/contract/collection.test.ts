// Collection 数据、长期旗标、机制、任务奖励与购买（Q114、Q122）：真实装载、通知、卸载回落与 Save 往返。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { validateQuest, questTrackingProblem } from '../../src/core/collection/data'
import { builtinTracker, createCollectionLogic } from '../../src/core/collection/logic'
import { evaluateCondition } from '../../src/shared/conditions'
import { createFlags, type FlagsService } from '../../src/core/scriptplay/flags'
import type { ArchiveGallery, QuestRegistry, VendorShop } from '../../src/core/collection/index'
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

  it('Q122 数据校验与跨任务冲突：合法多奖励与独立副本；非法及状态／追踪冲突整包拒绝', async () => {
    const sparse = new Array(2)
    sparse[0] = { flag: 'demo:coins', count: 1 }
    expect(validateQuest({ title: '稀疏', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:s', rewards: sparse })).toContain('稀疏')
    expect(questTrackingProblem(new Map([
      ['demo:q1', { title: '一', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q1.state', rewards: [{ flag: 'demo:q2.state', count: 1 }] }],
      ['demo:q2', { title: '二', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q2.state' }],
    ]))).toBe('LOADER_MANIFEST_INVALID')

    h = await startKernel({ collection: true })
    const invalid: Record<string, unknown>[] = [
      { 'data/quest/definitions/demo/empty.json': { title: '空奖励', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', rewards: [] } },
      { 'data/quest/definitions/demo/dup.json': { title: '重旗标', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', rewards: [{ flag: 'demo:c', count: 1 }, { flag: 'demo:c', count: 2 }] } },
      { 'data/quest/definitions/demo/neg.json': { title: '负数', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', rewards: [{ flag: 'demo:c', count: -1 }] } },
      { 'data/quest/definitions/demo/zero.json': { title: '零', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', rewards: [{ flag: 'demo:c', count: 0 }] } },
      { 'data/quest/definitions/demo/float.json': { title: '小数', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', rewards: [{ flag: 'demo:c', count: 1.5 }] } },
      { 'data/quest/definitions/demo/unsafe.json': { title: '不安全', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', rewards: [{ flag: 'demo:c', count: Number.MAX_SAFE_INTEGER + 1 }] } },
      { 'data/quest/definitions/demo/reserved.json': { title: '保留空间', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', rewards: [{ flag: 'core:coins', count: 1 }] } },
      { 'data/quest/definitions/demo/extra.json': { title: '未知字段', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', rewards: [{ flag: 'demo:c', count: 1, extra: true }] } },
      { 'data/quest/definitions/demo/self-state.json': { title: '撞状态', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', rewards: [{ flag: 'demo:q.s', count: 1 }] } },
      { 'data/quest/definitions/demo/self-track.json': { title: '撞追踪', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:q.s', tracking: 'demo:t', rewards: [{ flag: 'demo:t', count: 1 }] } },
      {
        'data/quest/definitions/demo/cross-state-a.json': { title: 'A', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:a.s', rewards: [{ flag: 'demo:b.s', count: 1 }] },
        'data/quest/definitions/demo/cross-state-b.json': { title: 'B', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:b.s' },
      },
      {
        'data/quest/definitions/demo/cross-track-a.json': { title: 'A', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:a.s', rewards: [{ flag: 'demo:track', count: 1 }] },
        'data/quest/definitions/demo/cross-track-b.json': { title: 'B', when: { flag: 'demo:allow', op: 'set' }, state: 'demo:b.s', tracking: 'demo:track' },
      },
    ]
    for (const files of invalid) {
      const outcomes = await h.control.load({
        form: 'builtin',
        source: { files: await fixture(Object.fromEntries(Object.entries(files).map(([path, value]) => [path, entry(value)])), 'none') },
      })
      expect(outcomes, JSON.stringify(files)).toMatchObject([{ status: 'rejected', code: 'LOADER_MANIFEST_INVALID' }])
    }

    const validFiles = await fixture({
      'data/quest/definitions/demo/survey.json': entry({
        title: '完成调查',
        when: { flag: 'demo:allow', op: 'eq', value: true },
        state: 'demo:survey.state',
        rewards: [{ flag: 'demo:coins', count: 3 }, { flag: 'demo:supplies', count: 1 }],
      }),
      'data/quest/definitions/demo/share.json': entry({
        title: '共享奖励',
        when: { flag: 'demo:allow', op: 'eq', value: true },
        state: 'demo:share.state',
        rewards: [{ flag: 'demo:coins', count: 2 }],
      }),
    })
    expect(await h.control.load({ form: 'builtin', source: { files: validFiles } })).toMatchObject([{ status: 'loaded' }])
    const quests = h.root.get('quest:registry') as QuestRegistry
    const flags = h.root.get('state:flags') as FlagsService
    const oldView = quests.read('demo:quest')
    expect('rewards' in oldView).toBe(false)
    const surveyView = quests.read('demo:survey')
    expect(surveyView.rewards).toEqual([{ flag: 'demo:coins', count: 3 }, { flag: 'demo:supplies', count: 1 }])
    ;(surveyView.rewards as unknown as Array<{ count: number }>)[0]!.count = 999
    expect(quests.read('demo:survey').rewards?.[0]?.count).toBe(3)

    flags.apply({ flag: 'demo:coins', op: 'set', value: 2 })
    flags.apply({ flag: 'demo:allow', op: 'set', value: true })
    expect(() => quests.claim('demo:survey')).toThrow('尚未完成')
    expect(quests.complete('demo:survey').state).toBe('completed')
    // 完成之后条件转为 false，仍可领取已完成的任务；写入后重领与共享任务各自独立幂等
    flags.apply({ flag: 'demo:allow', op: 'set', value: false })
    const claimed = quests.claim('demo:survey')
    expect(claimed.state).toBe('claimed')
    expect(claimed.rewards).toEqual([{ flag: 'demo:coins', count: 3 }, { flag: 'demo:supplies', count: 1 }])
    expect(flags.snapshot()).toMatchObject({ 'demo:coins': 5, 'demo:supplies': 1, 'demo:survey.state': 'claimed' })
    expect(quests.claim('demo:survey').state).toBe('claimed')
    expect(flags.get('demo:coins')).toBe(5)

    flags.apply({ flag: 'demo:allow', op: 'set', value: true })
    quests.complete('demo:share')
    quests.claim('demo:share')
    expect(flags.get('demo:coins')).toBe(7)
    expect(quests.claim('demo:share').state).toBe('claimed')
    expect(flags.get('demo:coins')).toBe(7)
  })

  it('Q122 领取预检、写入顺序、重入锁、扩展篡改拒绝与预检/read 差异；卸载新增奖励不补发旧 claimed', async () => {
    const flags = createFlags()
    const owners = new Set(['demo', 'bag'])
    let resolveCalls = 0
    let selectCalls = 0
    let phaseTamper: 'none' | 'balance' | 'state' | 'definition' | 'owner' | 'bad-completion' | 'bad-tracker' = 'none'
    let dynamicRewardCount = 1
    let trackerBreak = false
    const questsMap = new Map<string, {
      title: string
      when: { flag: string; op: 'eq'; value: number }
      state: string
      tracking?: string
      rewards?: Array<{ flag: string; count: number }>
    }>([
      ['demo:q1', {
        title: '一',
        when: { flag: 'demo:trigger', op: 'eq', value: 0 },
        state: 'demo:q1.state',
        tracking: 'demo:track',
        rewards: [{ flag: 'demo:trigger', count: dynamicRewardCount }, { flag: 'demo:coins', count: 4 }],
      }],
      ['demo:q2', {
        title: '二',
        when: { flag: 'demo:allow', op: 'eq', value: 1 },
        state: 'demo:q2.state',
        tracking: 'demo:track',
        rewards: [{ flag: 'bag:gem', count: 2 }],
      }],
    ])
    const reentrantErrors: string[] = []
    let testReentrant = false
    const order: string[] = []
    flags.subscribe((name) => {
      order.push(`${name}=${String(flags.get(name))}`)
      if (testReentrant) {
        try { svc.quests.claim('demo:q1') } catch (err) { reentrantErrors.push(`self:${(err as Error).message}`) }
        try { svc.quests.claim('demo:q2') } catch (err) { reentrantErrors.push(`other:${(err as Error).message}`) }
        try { svc.quests.complete('demo:q2') } catch (err) { reentrantErrors.push(`complete:${(err as Error).message}`) }
        try { svc.quests.track('demo:q2') } catch (err) { reentrantErrors.push(`track:${(err as Error).message}`) }
      }
    })
    const svc = createCollectionLogic({
      entries: { ids: () => [], get: () => undefined },
      quests: {
        ids: () => [...questsMap.keys()],
        get: (id) => {
          const def = questsMap.get(id)
          if (!def) return undefined
          return id === 'demo:q1' && dynamicRewardCount !== def.rewards?.[0]?.count
            ? { ...def, rewards: [{ flag: 'demo:trigger', count: dynamicRewardCount }, { flag: 'demo:coins', count: 4 }] }
            : def
        },
      },
      products: { ids: () => [], get: () => undefined },
      flags: () => flags,
      owners: () => owners,
      resolveCompletion(input) {
        resolveCalls++
        if (phaseTamper === 'bad-completion') throw new Error('机制失败')
        if (phaseTamper === 'balance' && input.quest === 'demo:q1') {
          phaseTamper = 'none'
          flags.apply({ flag: 'demo:coins', op: 'set', value: 99 })
        } else if (phaseTamper === 'state' && input.quest === 'demo:q1') {
          phaseTamper = 'none'
          flags.apply({ flag: 'demo:q1.state', op: 'set', value: 'pending' })
        } else if (phaseTamper === 'definition' && input.quest === 'demo:q1') {
          phaseTamper = 'none'
          dynamicRewardCount = 9
        } else if (phaseTamper === 'owner' && input.quest === 'demo:q1') {
          phaseTamper = 'none'
          owners.delete('demo')
        }
        return { eligible: evaluateCondition(input.when, flags) }
      },
      resolvePrice: (input) => ({ price: input.price }),
      completed: () => {},
      purchased: () => {},
      tracker: () => trackerBreak ? undefined : ({
        select({ quests, current }) {
          selectCalls++
          if (phaseTamper === 'bad-tracker') throw new Error('追踪失败')
          return current && quests.some((q) => q.id === current) ? current : undefined
        },
      }),
    })

    flags.apply({ flag: 'demo:trigger', op: 'set', value: 0 })
    flags.apply({ flag: 'demo:allow', op: 'set', value: 1 })
    svc.quests.complete('demo:q1')
    svc.quests.complete('demo:q2')

    // 余额损坏或溢出（即使第二项溢出）均全不写
    flags.apply({ flag: 'demo:coins', op: 'set', value: 'bad' })
    expect(() => svc.quests.claim('demo:q1')).toThrow('非负安全整数')
    expect(flags.get('demo:trigger')).toBe(0)
    expect(flags.get('demo:q1.state')).toBe('completed')

    flags.apply({ flag: 'demo:coins', op: 'set', value: Number.MAX_SAFE_INTEGER })
    expect(() => svc.quests.claim('demo:q1')).toThrow('超出可精确表示的范围')
    expect(flags.get('demo:trigger')).toBe(0)
    expect(flags.get('demo:q1.state')).toBe('completed')

    // 命名空间所有者缺失拒绝全不写
    flags.apply({ flag: 'demo:coins', op: 'set', value: 1 })
    owners.delete('bag')
    expect(() => svc.quests.claim('demo:q2')).toThrow('没有已装载的所有者')
    expect(flags.get('bag:gem')).toBeUndefined()
    expect(flags.get('demo:q2.state')).toBe('completed')
    owners.add('bag')

    // 机制／追踪失败与扩展在 preView 期间篡改余额／状态／定义／所有者均拒绝且不写，锁也释放
    phaseTamper = 'bad-completion'
    expect(() => svc.quests.claim('demo:q1')).toThrow('机制失败')
    phaseTamper = 'bad-tracker'
    expect(() => svc.quests.claim('demo:q1')).toThrow('追踪失败')
    phaseTamper = 'balance'
    expect(() => svc.quests.claim('demo:q1')).toThrow('余额在领取预检期间发生变化')
    expect(flags.get('demo:coins')).toBe(99)
    expect(flags.get('demo:q1.state')).toBe('completed')
    phaseTamper = 'state'
    expect(() => svc.quests.claim('demo:q1')).toThrow('状态在领取预检期间发生变化')
    flags.apply({ flag: 'demo:q1.state', op: 'set', value: 'completed' })
    phaseTamper = 'definition'
    expect(() => svc.quests.claim('demo:q1')).toThrow('定义在领取预检期间发生变化')
    dynamicRewardCount = 1
    phaseTamper = 'owner'
    expect(() => svc.quests.claim('demo:q1')).toThrow('没有已装载的所有者')
    owners.add('demo')

    // 正常领取：按顺序写入（奖励先，state 最后）、同步订阅重入被拒且锁释放；提交后不再调机制或 tracker；返回预检快照与随后 read() 区分
    flags.apply({ flag: 'demo:coins', op: 'set', value: 1 })
    order.length = 0
    testReentrant = true
    const beforeResolve = resolveCalls
    const beforeSelect = selectCalls
    const claimedSnapshot = svc.quests.claim('demo:q1')
    testReentrant = false

    expect(order).toEqual(['demo:trigger=1', 'demo:coins=5', 'demo:q1.state=claimed'])
    expect(reentrantErrors.length).toBeGreaterThanOrEqual(4)
    expect(reentrantErrors.every((msg) => msg.includes('任务写入进行中'))).toBe(true)
    // 仅在写前 read(id) 调了 1 次 list 轮次，写后绝不再次调用机制与追踪
    expect(resolveCalls - beforeResolve).toBe(2)
    expect(selectCalls - beforeSelect).toBe(1)
    expect(claimedSnapshot).toMatchObject({ id: 'demo:q1', state: 'claimed', eligible: true })
    // 随后另行 read() 能看到 demo:trigger 变为 1 导致的最新 eligible=false
    expect(svc.quests.read('demo:q1')).toMatchObject({ id: 'demo:q1', state: 'claimed', eligible: false })
    // 锁在完成后已释放，仍可正常继续操作 q2
    expect(svc.quests.claim('demo:q2').state).toBe('claimed')
    expect(flags.get('bag:gem')).toBe(2)

    // 卸载后重装更新包：旧 claimed 任务新增/更改 rewards 绝不补发；未领 completed 按新定义发奖
    const kernel = await startKernel({ collection: true })
    h = kernel
    const packV1 = await makeUnit({ ...baseManifest, id: 'demo.rel', kind: 'datapack', ir: '^1', persistence: 'none', flagNamespaces: ['demo'] }, {
      'data/quest/definitions/demo/legacy.json': entry({ title: '旧任务', when: { flag: 'demo:allow', op: 'eq', value: true }, state: 'demo:leg.state' }),
      'data/quest/definitions/demo/pending_reward.json': entry({ title: '待领更新', when: { flag: 'demo:allow', op: 'eq', value: true }, state: 'demo:pend.state', rewards: [{ flag: 'demo:gold', count: 1 }] }),
    })
    expect(await kernel.control.load({ form: 'builtin', source: { files: packV1 } })).toMatchObject([{ status: 'loaded' }])
    const kFlags = kernel.root.get('state:flags') as FlagsService
    const kQuests = kernel.root.get('quest:registry') as QuestRegistry
    kFlags.apply({ flag: 'demo:allow', op: 'set', value: true })
    kQuests.complete('demo:legacy')
    kQuests.claim('demo:legacy')
    kQuests.complete('demo:pending_reward')
    await kernel.control.unload('demo.rel')
    expect(kFlags.get('demo:leg.state')).toBe('claimed')

    const packV2 = await makeUnit({ ...baseManifest, id: 'demo.rel', kind: 'datapack', ir: '^1', persistence: 'none', flagNamespaces: ['demo'] }, {
      'data/quest/definitions/demo/legacy.json': entry({ title: '旧任务', when: { flag: 'demo:allow', op: 'eq', value: true }, state: 'demo:leg.state', rewards: [{ flag: 'demo:gold', count: 99 }] }),
      'data/quest/definitions/demo/pending_reward.json': entry({ title: '待领更新', when: { flag: 'demo:allow', op: 'eq', value: true }, state: 'demo:pend.state', rewards: [{ flag: 'demo:gold', count: 7 }] }),
    })
    expect(await kernel.control.load({ form: 'builtin', source: { files: packV2 } })).toMatchObject([{ status: 'loaded' }])
    expect(kQuests.claim('demo:legacy').state).toBe('claimed')
    expect(kFlags.get('demo:gold')).toBeUndefined()
    expect(kQuests.claim('demo:pending_reward').state).toBe('claimed')
    expect(kFlags.get('demo:gold')).toBe(7)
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

      // Q122：声明奖励的任务随真实 Save 写入并读回；读回后重领、缺包后装回与旧 claimed 增配 rewards 均不重发
      flags.apply({ flag: 'demo:allow', op: 'set', value: true })
      const packWithReward = await fixture({
        'data/quest/definitions/demo/rewarded.json': entry({
          title: '带奖调查',
          when: { flag: 'demo:allow', op: 'eq', value: true },
          state: 'demo:rewarded.state',
          rewards: [{ flag: 'demo:coins', count: 3 }, { flag: 'demo:token', count: 2 }],
        }),
      }, 'closed')
      await h.control.unload('demo.collection')
      expect(await h.control.load({ form: 'builtin', source: { files: packWithReward } })).toMatchObject([{ status: 'loaded' }])
      quests.complete('demo:rewarded')
      expect(quests.claim('demo:rewarded').state).toBe('claimed')
      expect(flags.snapshot()).toMatchObject({ 'demo:coins': 5, 'demo:token': 2, 'demo:rewarded.state': 'claimed' })
      await slots.save(slot)

      flags.apply({ flag: 'demo:coins', op: 'set', value: 99 })
      await slots.load(slot)
      expect(flags.snapshot()).toMatchObject({ 'demo:coins': 5, 'demo:token': 2, 'demo:rewarded.state': 'claimed' })
      expect(quests.claim('demo:rewarded').state).toBe('claimed')
      expect(flags.get('demo:coins')).toBe(5)

      await h.control.unload('demo.collection')
      const upgradedPack = await fixture({
        'data/quest/definitions/demo/rewarded.json': entry({
          title: '带奖调查',
          when: { flag: 'demo:allow', op: 'eq', value: true },
          state: 'demo:rewarded.state',
          rewards: [{ flag: 'demo:coins', count: 50 }],
        }),
        'data/quest/definitions/demo/quest.json': entry({
          title: '完成调查',
          when: { flag: 'demo:allow', op: 'eq', value: true },
          state: 'demo:quest.state',
          tracking: 'demo:tracking',
          rewards: [{ flag: 'demo:coins', count: 80 }],
        }),
      }, 'closed')
      expect(await h.control.load({ form: 'builtin', source: { files: upgradedPack } })).toMatchObject([{ status: 'loaded' }])
      expect(quests.claim('demo:quest').state).toBe('claimed')
      expect(quests.claim('demo:rewarded').state).toBe('claimed')
      expect(flags.get('demo:coins')).toBe(5)
    } finally {
      await slots.remove(slot)
    }
  })
})
