// explore:map（Q112）：真实 VM 与导航验证等待、原剧情返回及中止清理；不写额外结果旗标。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import type { MapLogic } from '../../src/core/explore/index'
import type { VmService } from '../../src/core/scriptplay/index'
import type { FlagsService } from '../../src/core/scriptplay/flags'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

async function setup() {
  h = await startKernel({ explore: true })
  const graph = { ir: '1.0', id: 'demo:flow', entry: 'start', nodes: { start: { body: [
    { op: 'explore:map', args: { map: 'demo:map' } },
    { op: 'core:set', args: { ops: [{ flag: 'demo:after-map', op: 'set', value: true }] } },
    { op: 'core:end' },
  ] } }, edges: [] }
  const files = await makeUnit({ ...baseManifest, id: 'demo.explore-flow', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
    'data/script/graphs/demo/flow.json': JSON.stringify({ value: graph }),
    'data/explore/maps/demo/map.json': JSON.stringify({ value: { start: 'entry', nodes: { entry: { presentation: 'demo:room' } } } }),
    'data/explore/presentations/demo/room.json': JSON.stringify({ value: { background: 'assets/demo/image/room.png' } }),
  })
  const outcomes = await h.control.load({ form: 'builtin', source: { files } })
  expect(outcomes, JSON.stringify(outcomes)).toMatchObject([{ status: 'loaded' }])
  const nav = h.root.get('ui:navigator') as { open(name: string, params?: Record<string, unknown>): void; back(): boolean; current(): { name: string } | undefined }
  const vm = h.root.get('script:vm') as VmService
  const logic = h.root.get('map:logic') as MapLogic
  const flags = h.root.get('state:flags') as FlagsService
  // 内核夹具不挂外壳；补上外壳的主页内置条目，导航仍使用真实 Navigator。
  const screens = (h.root.get('ui:screen@1') as unknown as Record<symbol, { registerBuiltin(name: string, entry: unknown): void }>)[Symbol.for('cordis.original')]
  screens!.registerBuiltin('core:home', { screen: 'core:home', render: () => () => {} })
  nav.open('core:home')
  nav.open('core:story', { chapter: 'demo:origin' })
  const play = () => { vm.start('demo:flow', 1); return vm.play() }
  return { nav, vm, logic, flags, play }
}

describe('explore:map', () => {
  it('地图 → 剧情 → 地图 → 原剧情，退栈后才继续下一条剧本指令', async () => {
    const t = await setup()
    const done = t.play()
    await tick()
    expect(t.nav.current()?.name).toBe('core:explore')
    expect(t.logic.snapshot()).toEqual({ map: 'demo:map', node: 'entry' })
    t.nav.open('core:story', { chapter: 'demo:branch' })
    t.nav.back()
    expect(t.nav.current()?.name).toBe('core:explore')
    await tick()
    expect(t.flags.get('demo:after-map')).toBeUndefined()
    t.nav.back()
    await expect(done).resolves.toMatchObject({ status: 'ended' })
    expect(t.nav.current()?.name).toBe('core:story')
    expect(t.flags.get('demo:after-map')).toBe(true)
    expect(t.logic.snapshot()).toBeUndefined()
  })

  it('中止取消等待、退回原剧情并关闭地图，库存保持会话内独立', async () => {
    const t = await setup()
    const items = h!.root.get('explore:items') as { list(): unknown[] }
    const done = t.play()
    await tick()
    expect(t.logic.snapshot()).toBeDefined()
    await t.vm.stop()
    await expect(done).resolves.toMatchObject({ status: 'stopped' })
    expect(t.nav.current()?.name).toBe('core:story')
    expect(t.logic.snapshot()).toBeUndefined()
    expect(t.flags.get('demo:after-map')).toBeUndefined()
    expect(items.list()).toEqual([])
  })

  it('缺失地图与错误参数明确失败，不留下地图会话', async () => {
    const t = await setup()
    const commands = (h!.root.get('script:command-set@1') as { get(name: string): { commands: Record<string, (args: Record<string, unknown>, vm: { signal: AbortSignal }) => Promise<void>> } }).get('explore').commands
    await expect(commands.map!({ map: 'demo:map', extra: true }, { signal: new AbortController().signal })).rejects.toThrow('不认识的参数')
    await expect(commands.map!({ map: 'demo:map', at: 'bad id' }, { signal: new AbortController().signal })).rejects.toThrow('at')
    await expect(commands.map!({ map: 'demo:missing' }, { signal: new AbortController().signal })).rejects.toThrow('地图不存在')
    expect(t.logic.snapshot()).toBeUndefined()
    expect(t.nav.current()?.name).toBe('core:story')
  })
})
