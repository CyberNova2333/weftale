// Growth 数据、等级服务与扩展撤销（Q113）：真实装载器挂层，等级与素材只写数据包声明的旗标。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import type { EnhanceNotice, GrowthItems, GrowthStats } from '../../src/core/growth/index'
import type { Registry } from '../../src/shared/registry'
import type { FlagsService } from '../../src/core/scriptplay/flags'
import type { VmService } from '../../src/core/scriptplay/index'
import type { SaveSlotsService } from '../../src/core/save/index'
import type { SaveRecord } from '../../src/core/save/data'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const entry = (value: unknown) => JSON.stringify({ value })
const table = {
  levels: {
    1: { stats: { power: 10, guard: 4 } },
    2: { stats: { power: 13, guard: 5 }, cost: [{ item: 'demo:shard', count: 2 }] },
    3: { stats: { power: 17, guard: 7 }, cost: [{ item: 'demo:shard', count: 3 }, { item: 'demo:core', count: 1 }] },
  },
}
const fixture = (extra: Record<string, string> = {}) => makeUnit({ ...baseManifest, id: 'demo.growth', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
  'data/growth/profiles/demo/hero.json': entry({ table: 'demo:hero', level: 'demo:hero.level' }),
  'data/growth/tables/demo/hero.json': entry(table),
  'data/growth/items/demo/shard.json': entry({ name: '碎片', description: '合成素材', count: 'demo:shard' }),
  'data/growth/items/demo/core.json': entry({ name: '核心', count: 'demo:core' }),
  ...extra,
})

async function setup(): Promise<{ stats: GrowthStats; items: GrowthItems; flags: FlagsService }> {
  h = await startKernel({ growth: true })
  const outcomes = await h.control.load({ form: 'builtin', source: { files: await fixture() } })
  expect(outcomes, JSON.stringify(outcomes)).toMatchObject([{ status: 'loaded' }])
  return {
    stats: h.root.get('growth:stats') as GrowthStats,
    items: h.root.get('growth:items') as GrowthItems,
    flags: h.root.get('state:flags') as FlagsService,
  }
}

async function mod(id: string, hook: { slot: string; phase: 'before' | 'after' | 'replace' }, body: string) {
  const files = await makeUnit({ ...baseManifest, id, kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['growth@1'], writes: { hooks: [hook], intercepts: [], isolateProvides: [] } }, {
    'code/index.js': `export const inject = [${JSON.stringify(hook.slot)}]
export function apply(ctx) { ctx[${JSON.stringify(hook.slot)}].hook(${JSON.stringify(hook.phase)}, ${body}) }`,
  }, await newKeyPair())
  expect(await h!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
}

describe('Growth 等级与强化', () => {
  it('装载、授予、强化、通知与卸载撤层都走真实 registry、旗标与服务', async () => {
    const { stats, items, flags } = await setup()
    const registry = h!.root.get('growth:items') as unknown as Registry<unknown>
    expect(registry.ids()).toEqual(['demo:shard', 'demo:core'])
    expect(registry.policyOf('demo:shard')).toBe('public')
    expect(stats.read('demo:hero')).toEqual({ target: 'demo:hero', tier: 0, level: 1, cap: 3, stats: { power: 10, guard: 4 }, next: { level: 2, cost: [{ item: 'demo:shard', count: 2 }] } })
    expect(flags.has('demo:hero.level')).toBe(false)
    expect(() => stats.enhance('demo:hero')).toThrow('素材不足')
    expect(items.grant('demo:shard', 5)).toBe(5)
    expect(items.grant('demo:core')).toBe(1)
    expect(items.balance('demo:shard')).toBe(5)
    expect(items.list()).toEqual([{ item: 'demo:shard', count: 5 }, { item: 'demo:core', count: 1 }])
    const events: EnhanceNotice[] = []
    h!.root.on('growth:on-enhance', (payload) => void events.push(payload))
    expect(stats.enhance('demo:hero')).toMatchObject({ level: 2, stats: { power: 13, guard: 5 } })
    expect(stats.enhance('demo:hero')).toMatchObject({ level: 3, cap: 3, stats: { power: 17, guard: 7 } })
    expect(stats.read('demo:hero').next).toBeUndefined()
    expect(() => stats.enhance('demo:hero')).toThrow('已达等级上限')
    expect(events.map((event) => [event.previous, event.level])).toEqual([[1, 2], [2, 3]])
    expect(events[1]!.cost).toEqual([{ item: 'demo:shard', count: 3 }, { item: 'demo:core', count: 1 }])
    expect(flags.get('demo:hero.level')).toBe(3)
    expect(items.list()).toEqual([])

    await h!.control.unload('demo.growth')
    expect(registry.ids()).toEqual([])
    expect(() => stats.read('demo:hero')).toThrow('养成目标不存在')
    // 撤层不清长期旗标；素材条目随层撤下，不能再授予
    expect(flags.get('demo:hero.level')).toBe(3)
    expect(() => items.grant('demo:shard')).toThrow('素材不存在')
  })

  it('不合格的属性表与素材整包拒绝装载', async () => {
    h = await startKernel({ growth: true })
    for (const [name, value] of [
      ['data/growth/tables/demo/gap.json', { levels: { 1: { stats: {} }, 3: { stats: {}, cost: [{ item: 'demo:shard', count: 1 }] } } }],
      ['data/growth/tables/demo/free.json', { levels: { 1: { stats: {} }, 2: { stats: {} } } }],
      ['data/growth/items/demo/bad.json', { name: '坏素材', count: 'core:bad' }],
      ['data/growth/profiles/demo/bad.json', { table: 'demo:hero', level: 'demo:l', unknown: 1 }],
    ] as const) {
      const outcomes = await h.control.load({ form: 'builtin', source: { files: await fixture({ [name]: entry(value) }) } })
      expect(outcomes, name).toMatchObject([{ status: 'rejected', code: 'LOADER_MANIFEST_INVALID' }])
    }
    expect((h.root.get('growth:tables') as Registry<unknown>).ids()).toEqual([])
  })

  it('公式实现可经注册与选择替换，指定公式不匹配即报错，卸载后回落内置 table', async () => {
    const { stats } = await setup()
    const files = await makeUnit({ ...baseManifest, id: 'demo.formula', kind: 'plugin', entry: 'code/index.js', budget: {}, registers: [{ slot: 'growth:formula@1', name: 'double' }] }, {
      'code/index.js': `export const inject = ['growth:formula@1']
export function apply(ctx) {
  ctx['growth:formula@1'].register('double', { calculate({ level, table }) {
    const stats = table.levels[String(level)].stats
    return Object.fromEntries(Object.entries(stats).map(([key, value]) => [key, value * 2]))
  } })
}`,
    }, await newKeyPair())
    expect(await h!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded', kind: 'plugin' }])
    const formulas = h!.root.get('growth:formula@1') as { current(): { name: string }; select(name?: string): void }
    expect(formulas.current().name).toBe('table')
    formulas.select('double')
    expect(stats.read('demo:hero').stats).toEqual({ power: 20, guard: 8 })
    const pinned = await makeUnit({ ...baseManifest, id: 'demo.pinned', kind: 'datapack', ir: '^1' }, {
      'data/growth/profiles/demo/pinned.json': entry({ table: 'demo:hero', level: 'demo:pinned.level', formula: 'table' }),
    })
    expect(await h!.control.load({ form: 'builtin', source: { files: pinned } })).toMatchObject([{ status: 'loaded' }])
    expect(() => stats.read('demo:pinned')).toThrow('当前生效的是 double')
    expect(h!.control.report().filter((r) => r.code.startsWith('AUDIT_'))).toEqual([])
    await h!.control.unload('demo.formula')
    expect(formulas.current().name).toBe('table')
    expect(stats.read('demo:hero').stats).toEqual({ power: 10, guard: 4 })
    expect(stats.read('demo:pinned').stats).toEqual({ power: 10, guard: 4 })
  })

  it('上限与消耗机制可被 Mod 改写并留审计；机制异常与非法输出不写旗标、不发通知', async () => {
    const { stats, items, flags } = await setup()
    items.grant('demo:shard', 9)
    items.grant('demo:core', 2)
    await mod('demo.cap', { slot: 'growth:resolve-cap', phase: 'replace' }, '() => ({ cap: 2 })')
    expect(stats.read('demo:hero')).toMatchObject({ cap: 2 })
    expect(h!.control.report()).toContainEqual(expect.objectContaining({ code: 'AUDIT_TRUSTED_WRITE_ON', target: 'growth:resolve-cap' }))
    await mod('demo.cost', { slot: 'growth:resolve-cost', phase: 'after' }, '(output) => ({ cost: output.cost.map((c) => ({ ...c, count: c.count * 2 })) })')
    expect(stats.enhance('demo:hero')).toMatchObject({ level: 2, cap: 2 })
    expect(items.balance('demo:shard')).toBe(5)
    await h!.control.unload('demo.cap')
    await h!.control.unload('demo.cost')
    expect(h!.control.report().filter((r) => r.code === 'AUDIT_TRUSTED_WRITE_OFF').map((r) => r.target)).toEqual(['growth:resolve-cap', 'growth:resolve-cost'])
    expect(stats.read('demo:hero')).toMatchObject({ level: 2, cap: 3, next: { level: 3 } })

    const events: unknown[] = []
    h!.root.on('growth:on-enhance', (payload) => void events.push(payload))
    const before = flags.snapshot()
    await mod('demo.cost-error', { slot: 'growth:resolve-cost', phase: 'replace' }, '() => { throw new Error("消耗机制失败") }')
    expect(() => stats.enhance('demo:hero')).toThrow('消耗机制失败')
    await h!.control.unload('demo.cost-error')
    await mod('demo.cost-invalid', { slot: 'growth:resolve-cost', phase: 'after' }, '() => ({ cost: [{ item: "demo:shard", count: 0 }] })')
    expect(() => stats.enhance('demo:hero')).toThrow('正安全整数')
    await h!.control.unload('demo.cost-invalid')
    await mod('demo.cap-invalid', { slot: 'growth:resolve-cap', phase: 'replace' }, '() => ({ cap: 1 })')
    expect(() => stats.enhance('demo:hero')).toThrow('小于当前等级')
    await h!.control.unload('demo.cap-invalid')
    expect(flags.snapshot()).toEqual(before)
    expect(events).toEqual([])
    expect(stats.enhance('demo:hero')).toMatchObject({ level: 3 })
    expect(events).toHaveLength(1)
  })
})

describe.skipIf(typeof indexedDB === 'undefined')('Growth 旗标随存档往返', () => {
  it('等级与素材经真实 Save 写入并读回；读档恢复存档时的值，撤层不影响已存进度', async () => {
    h = await startKernel({ growth: true, save: true })
    const files = await makeUnit({ ...baseManifest, id: 'demo.growth', kind: 'datapack', ir: '^1', persistence: 'closed', flagNamespaces: ['demo'] }, {
      'data/growth/profiles/demo/hero.json': entry({ table: 'demo:hero', level: 'demo:hero.level' }),
      'data/growth/tables/demo/hero.json': entry(table),
      'data/growth/items/demo/shard.json': entry({ name: '碎片', count: 'demo:shard' }),
      'data/growth/items/demo/core.json': entry({ name: '核心', count: 'demo:core' }),
    })
    expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
    const stats = h.root.get('growth:stats') as GrowthStats
    const items = h.root.get('growth:items') as GrowthItems
    const slots = h.root.get('save:slots') as SaveSlotsService
    const vm = h.root.get('script:vm') as VmService
    const slot = `growth-${crypto.randomUUID()}`
    const start: SaveRecord = { format: 1, slot, savedAt: 1, position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 7, visited: [], units: [] }
    try {
      vm.restore(start)
      expect(items.grant('demo:shard', 2)).toBe(2)
      expect(items.grant('demo:shard', 3)).toBe(5)
      expect(stats.enhance('demo:hero').level).toBe(2)
      await slots.save(slot)
      const backend = (h.root.get('save:backend@1') as { current(): { impl: { read(slot: string): Promise<SaveRecord | undefined> } } }).current().impl
      expect((await backend.read(slot))?.flags).toEqual({ 'demo:shard': 3, 'demo:hero.level': 2 })

      items.grant('demo:core')
      expect(stats.enhance('demo:hero').level).toBe(3)
      await slots.load(slot)
      expect(stats.read('demo:hero').level).toBe(2)
      expect(items.list()).toEqual([{ item: 'demo:shard', count: 3 }])
    } finally {
      await slots.remove(slot)
    }
  })
})
