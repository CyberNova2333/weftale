// Explore 数据、会话服务与扩展撤销（Q112）：真实装载器挂层，地图和库存不写 Save。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import type { ExploreItems, MapLogic, Pathfinder } from '../../src/core/explore/index'
import type { Registry } from '../../src/shared/registry'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const entry = (value: unknown) => JSON.stringify({ value })
const map = {
  start: 'entry',
  nodes: {
    entry: { presentation: 'demo:room', hotspots: [
      { id: 'locked', when: { flag: 'demo:open', op: 'set' }, action: { type: 'inspect', text: '尚未开启' } },
      { id: 'switch', action: { type: 'flags', ops: [{ flag: 'demo:open', op: 'set', value: true }] } },
      { id: 'leave', action: { type: 'move', node: 'end' } },
      { id: 'story', action: { type: 'script', chapter: 'demo:chapter' } },
    ] },
    end: { presentation: 'demo:end' },
  },
}
const fixture = () => makeUnit({ ...baseManifest, id: 'demo.explore', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
  'data/explore/maps/demo/map.json': entry(map),
  'data/explore/maps/demo/missing.json': entry({ start: 'entry', nodes: { entry: { presentation: 'demo:absent' } } }),
  'data/explore/presentations/demo/room.json': entry({ background: 'assets/demo/image/room.png', hotspots: Object.fromEntries(map.nodes.entry.hotspots.map(({ id }) => [id, { x: 0.1, y: 0.1, width: 0.2, height: 0.2, label: id }])) }),
  'data/explore/presentations/demo/end.json': entry({ background: 'assets/demo/image/end.png' }),
  'data/explore/items/demo/note.json': entry({ name: '调查笔记', description: '笔记说明', icon: 'demo:note-icon' }),
  'data/explore/items/demo/key.json': entry({ name: '小钥匙', consumable: true, action: { type: 'flags', ops: [{ flag: 'demo:key-used', op: 'add', value: 1 }] } }),
  'data/explore/presentations/demo/note-icon.json': entry({ icon: 'assets/demo/image/note.png' }),
})

async function setup(): Promise<{ logic: MapLogic; items: ExploreItems; registry: Registry<unknown> }> {
  h = await startKernel({ explore: true })
  const outcomes = await h.control.load({ form: 'builtin', source: { files: await fixture() } })
  expect(outcomes, JSON.stringify(outcomes)).toMatchObject([{ status: 'loaded' }])
  return {
    logic: h.root.get('map:logic') as MapLogic,
    items: h.root.get('explore:items') as ExploreItems,
    registry: h.root.get('explore:items') as unknown as Registry<unknown>,
  }
}

async function mod(id: string, hook: { slot: string; phase: 'before' | 'after' | 'replace' }, body: string) {
  const keys = newKeyPair()
  const files = await makeUnit({ ...baseManifest, id, kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['explore@1'], writes: { hooks: [hook], intercepts: [], isolateProvides: [] } }, {
    'code/index.js': `export const inject = [${JSON.stringify(hook.slot)}]
export function apply(ctx) { ctx[${JSON.stringify(hook.slot)}].hook(${JSON.stringify(hook.phase)}, ${body}) }`,
  }, await keys)
  expect(await h!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
}

describe('Explore 地图会话', () => {
  it('装载、条件、四类动作、路径与卸载撤销都走真实 registry 和服务', async () => {
    const { logic } = await setup()
    expect(logic.snapshot()).toBeUndefined()
    expect(logic.open('demo:map')).toEqual({ map: 'demo:map', node: 'entry' })
    const events: unknown[] = []
    h!.root.on('explore:on-hotspot-enter', (payload) => events.push(payload))
    expect(logic.activate('locked')).toEqual({ action: { type: 'inspect', text: '尚未开启' }, applied: false })
    expect(events).toEqual([])
    expect(logic.activate('switch')).toMatchObject({ applied: true, action: { type: 'flags' } })
    expect(logic.activate('locked')).toEqual({ action: { type: 'inspect', text: '尚未开启' }, applied: true })
    expect(logic.activate('story')).toEqual({ action: { type: 'script', chapter: 'demo:chapter' }, applied: true })
    expect(logic.path('end')).toEqual(['entry', 'end'])
    expect(logic.path('entry')).toEqual(['entry'])
    expect(logic.activate('leave')).toMatchObject({ applied: true })
    expect(logic.snapshot()).toEqual({ map: 'demo:map', node: 'end' })
    expect(logic.path('entry')).toEqual([])
    expect(events).toHaveLength(4)
    expect(events[2]).toMatchObject({ node: 'entry', hotspot: 'story' })
    logic.open('demo:map', 'end')
    expect(() => logic.open('demo:missing')).toThrow('表现条目不存在')
    expect(logic.snapshot()).toEqual({ map: 'demo:map', node: 'end' })
    expect(() => logic.activate('unknown')).toThrow('没有热区')
    logic.close()
    expect(logic.snapshot()).toBeUndefined()
    expect(() => logic.path('entry')).toThrow('尚未打开地图')
    await h!.control.unload('demo.explore')
    expect((h!.root.get('explore:maps') as Registry<unknown>).ids()).toEqual([])
  })

  it('机制异常与非法输出不改节点、旗标或通知', async () => {
    const { logic } = await setup()
    logic.open('demo:map')
    await mod('demo.explore-error', { slot: 'explore:resolve-hotspot', phase: 'replace' }, '() => { throw new Error("机制失败") }')
    expect(() => logic.activate('leave')).toThrow('机制失败')
    expect(logic.snapshot()).toEqual({ map: 'demo:map', node: 'entry' })
    await h!.control.unload('demo.explore-error')
    await mod('demo.explore-invalid', { slot: 'explore:resolve-hotspot', phase: 'after' }, 'output => ({ enabled: true, action: { type: "flags", ops: [] } })')
    expect(() => logic.activate('leave')).toThrow('动作不合格')
    expect(logic.snapshot()).toEqual({ map: 'demo:map', node: 'entry' })
  })

  it('公共寻路实现可替换，卸载后回落到稳定默认实现', async () => {
    const { logic } = await setup()
    logic.open('demo:map')
    const keys = newKeyPair()
    const files = await makeUnit({ ...baseManifest, id: 'demo.path', kind: 'plugin', entry: 'code/index.js', budget: {}, registers: [{ slot: 'explore:pathfinder@1', name: 'fixture' }] }, {
      'code/index.js': `export const inject = ['explore:pathfinder@1']
export function apply(ctx) { ctx['explore:pathfinder@1'].register('fixture', { find() { return [] } }) }`,
    }, await keys)
    const outcomes = await h!.control.load({ form: 'builtin', source: { files } })
    expect(outcomes, JSON.stringify(outcomes)).toMatchObject([{ status: 'loaded' }])
    const paths = h!.root.get('explore:pathfinder@1') as { current(): { name: string; impl: Pathfinder }; select(name?: string): void }
    paths.select('fixture')
    expect(paths.current().name).toBe('fixture')
    expect(logic.path('end')).toEqual([])
    await h!.control.unload('demo.path')
    expect(paths.current().name).toBe('builtin')
    expect(logic.path('end')).toEqual(['entry', 'end'])
  })
})

describe('Explore 库存与同名 registry 外观', () => {
  it('装载器可写同名服务，授予、成功扣减、重置与通知符合会话边界', async () => {
    const { logic, items, registry } = await setup()
    expect(registry.ids()).toEqual(['demo:note', 'demo:key'])
    expect(registry.get('demo:note')).toMatchObject({ name: '调查笔记', icon: 'demo:note-icon' })
    expect(registry.policyOf('demo:note')).toBe('public')
    expect(items.list()).toEqual([])
    expect(() => items.grant('demo:note', 0)).toThrow('正整数')
    expect(() => items.grant('demo:missing')).toThrow('不存在')
    expect(items.grant('demo:note')).toBe(1)
    expect(items.grant('demo:key', 2)).toBe(2)
    const listed = items.list()
    listed.pop()
    expect(items.list()).toEqual([{ item: 'demo:note', count: 1 }, { item: 'demo:key', count: 2 }])
    const used: unknown[] = []
    h!.root.on('explore:on-item-use', (payload) => used.push(payload))
    expect(items.use('demo:note')).toEqual({ type: 'inspect', text: '笔记说明' })
    expect(items.use('demo:key')).toMatchObject({ type: 'flags' })
    expect(items.use('demo:key')).toMatchObject({ type: 'flags' })
    expect(items.list()).toEqual([{ item: 'demo:note', count: 1 }])
    expect(() => items.use('demo:key')).toThrow('没有道具库存')
    expect(used.map((event) => (event as { remaining: number }).remaining)).toEqual([1, 1, 0])
    logic.open('demo:map')
    logic.close()
    expect(items.list()).toEqual([{ item: 'demo:note', count: 1 }])
    items.reset()
    expect(items.list()).toEqual([])
  })

  it('道具机制可改写动作，异常不扣库存，卸载后恢复原动作', async () => {
    const { items } = await setup()
    items.grant('demo:key', 2)
    await mod('demo.trigger', { slot: 'explore:resolve-trigger', phase: 'replace' }, 'input => ({ action: { type: "inspect", text: input.item } })')
    expect(items.use('demo:key')).toEqual({ type: 'inspect', text: 'demo:key' })
    expect(items.list()).toEqual([{ item: 'demo:key', count: 1 }])
    await h!.control.unload('demo.trigger')
    await mod('demo.trigger-error', { slot: 'explore:resolve-trigger', phase: 'replace' }, '() => { throw new Error("道具失败") }')
    expect(() => items.use('demo:key')).toThrow('道具失败')
    expect(items.list()).toEqual([{ item: 'demo:key', count: 1 }])
    await h!.control.unload('demo.trigger-error')
    expect(items.use('demo:key')).toMatchObject({ type: 'flags' })
    expect(items.list()).toEqual([])
  })
})
