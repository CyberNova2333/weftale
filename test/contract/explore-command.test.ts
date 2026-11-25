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

  it('地图中叠加打开真实 core:story 支线再退回：不报错、不清空历史且不误停父剧情', async () => {
    const t = await setup()
    // 补装一条主线 + 支线真实剧情图与章节
    const dialogSlot = h!.root.get('dialog:renderer@1') as { select(n: string): void }
    const dialogOriginal = (dialogSlot as unknown as Record<symbol, { registerBuiltin(n: string, impl: { say(line: unknown, signal?: AbortSignal): Promise<void> }): void }>)[Symbol.for('cordis.original')]!
    const waiters: Array<() => void> = []
    const lines: string[] = []
    dialogOriginal.registerBuiltin('probe', {
      say(line, signal) {
        lines.push((line as { text: string }).text)
        return new Promise<void>((resolve, reject) => {
          if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'))
          const finish = () => resolve()
          waiters.push(finish)
          signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true })
        })
      },
    })
    dialogSlot.select('probe')

    const originGraph = {
      ir: '1.0', id: 'subdemo:origin-nested', entry: 'start',
      nodes: {
        start: { body: [{ op: 'core:say', args: { text: '主线开场' } }] },
        mid: { body: [
          { op: 'explore:map', args: { map: 'demo:map' } },
          { op: 'core:set', args: { ops: [{ flag: 'subdemo:origin-done', op: 'set', value: true }] } },
          { op: 'core:end' },
        ] },
      },
      edges: [{ id: 'once-edge', from: 'start', to: 'mid', once: true }],
    }
    const branchGraph = {
      ir: '1.0', id: 'subdemo:branch-nested', entry: 'start',
      nodes: { start: { body: [
        { op: 'core:say', args: { text: '支线台词' } },
        { op: 'core:set', args: { ops: [{ flag: 'subdemo:branch-done', op: 'set', value: true }] } },
        { op: 'core:end' },
      ] } }, edges: [],
    }
    const extra = await makeUnit({ ...baseManifest, id: 'subdemo.nested-story', kind: 'datapack', ir: '^1', flagNamespaces: ['subdemo'] }, {
      'data/script/graphs/subdemo/origin-nested.json': JSON.stringify({ value: originGraph }),
      'data/script/graphs/subdemo/branch-nested.json': JSON.stringify({ value: branchGraph }),
      'data/script/chapters/subdemo/origin-nested.json': JSON.stringify({ value: { title: '主线', entry: 'subdemo:origin-nested' } }),
      'data/script/chapters/subdemo/branch-nested.json': JSON.stringify({ value: { title: '支线', entry: 'subdemo:branch-nested' } }),
    })
    expect(await h!.control.load({ form: 'builtin', source: { files: extra } })).toMatchObject([{ status: 'loaded' }])

    const screens = h!.root.get('ui:screen@1') as { resolve(name: string): { impl: { render(c: unknown, o: { params: Record<string, unknown>; navigate(): void; back(): boolean }): () => void } } }
    const storyEntry = screens.resolve('core:story').impl

    const disposeOrigin = storyEntry.render({}, { params: { chapter: 'subdemo:origin-nested' }, navigate: () => {}, back: () => false })
    await tick()
    expect(lines).toEqual(['主线开场'])
    waiters.shift()!()
    await tick()
    expect(t.nav.current()?.name).toBe('core:explore')
    const parentSnapshotBeforeBranch = t.vm.snapshot()!
    expect(parentSnapshotBeforeBranch.visited).toEqual(['subdemo:origin-nested#once-edge'])

    // 1. 地图上叠加启动支线 core:story 后中途撤下支线（不推进完即退出）：回到地图且不误停父剧情
    const disposeAbortedBranch = storyEntry.render({}, { params: { chapter: 'subdemo:branch-nested' }, navigate: () => {}, back: () => false })
    await tick()
    expect(lines).toEqual(['主线开场', '支线台词'])
    disposeAbortedBranch()
    waiters.shift()?.()
    await tick()
    expect(t.flags.get('subdemo:branch-done')).toBeUndefined()
    expect(t.vm.snapshot()!.visited).toEqual(parentSnapshotBeforeBranch.visited)

    // 2. 再次从同一地图启动支线并完整播完：离开地图后父剧情正常继续并保留父剧情状态
    const disposeBranch = storyEntry.render({}, { params: { chapter: 'subdemo:branch-nested' }, navigate: () => {}, back: () => false })
    await tick()
    waiters.shift()!()
    await tick()
    expect(t.flags.get('subdemo:branch-done')).toBe(true)
    disposeBranch()

    expect(t.nav.current()?.name).toBe('core:explore')
    expect(t.vm.snapshot()!.position.graph).toBe('subdemo:origin-nested')
    t.nav.back()
    await tick()
    expect(t.flags.get('subdemo:origin-done')).toBe(true)
    expect(t.vm.snapshot()!.visited).toEqual(['subdemo:origin-nested#once-edge'])
    disposeOrigin()
  })

  it('地图中叠加打开另一张地图（explore -> story -> explore2）后退出：逐层恢复父地图会话且同步撤下时 vm.stop 等待子帧收尾', async () => {
    const t = await setup()
    const dialogSlot = h!.root.get('dialog:renderer@1') as { select(n: string): void }
    const dialogOriginal = (dialogSlot as unknown as Record<symbol, { registerBuiltin(n: string, impl: { say(line: unknown, signal?: AbortSignal): Promise<void> }): void }>)[Symbol.for('cordis.original')]!
    const waiters: Array<() => void> = []
    dialogOriginal.registerBuiltin('slow-probe', {
      say() {
        return new Promise<void>((resolve) => {
          waiters.push(resolve)
        })
      },
    })
    dialogSlot.select('slow-probe')

    const originGraph = {
      ir: '1.0', id: 'subdemo:outer', entry: 'start',
      nodes: { start: { body: [{ op: 'explore:map', args: { map: 'demo:map' } }, { op: 'core:end' }] } },
      edges: [],
    }
    const innerGraph = {
      ir: '1.0', id: 'subdemo:inner', entry: 'start',
      nodes: { start: { body: [
        { op: 'explore:map', args: { map: 'subdemo:map2' } },
        { op: 'core:set', args: { ops: [{ flag: 'subdemo:inner-done', op: 'set', value: true }] } },
        { op: 'core:end' },
      ] } },
      edges: [],
    }
    const pauseGraph = {
      ir: '1.0', id: 'subdemo:pause', entry: 'start',
      nodes: { start: { body: [{ op: 'core:say', args: { text: '慢收尾支线' } }, { op: 'core:end' }] } },
      edges: [],
    }
    const extra = await makeUnit({ ...baseManifest, id: 'subdemo.nested-explore', kind: 'datapack', ir: '^1', flagNamespaces: ['subdemo'] }, {
      'data/explore/maps/subdemo/map2.json': JSON.stringify({ value: { start: 'room2', nodes: { room2: { presentation: 'demo:room' }, next2: { presentation: 'demo:room' } } } }),
      'data/script/graphs/subdemo/outer.json': JSON.stringify({ value: originGraph }),
      'data/script/graphs/subdemo/inner.json': JSON.stringify({ value: innerGraph }),
      'data/script/graphs/subdemo/pause.json': JSON.stringify({ value: pauseGraph }),
      'data/script/chapters/subdemo/outer.json': JSON.stringify({ value: { title: '外层', entry: 'subdemo:outer' } }),
      'data/script/chapters/subdemo/inner.json': JSON.stringify({ value: { title: '内层探图', entry: 'subdemo:inner' } }),
      'data/script/chapters/subdemo/pause.json': JSON.stringify({ value: { title: '慢支线', entry: 'subdemo:pause', requires: { flag: 'subdemo:pause-ok', op: 'eq', value: true } } }),
    })
    expect(await h!.control.load({ form: 'builtin', source: { files: extra } })).toMatchObject([{ status: 'loaded' }])

    const screens = h!.root.get('ui:screen@1') as { resolve(name: string): { impl: { render(c: unknown, o: { params: Record<string, unknown>; navigate(): void; back(): boolean }): () => void } } }
    const storyEntry = screens.resolve('core:story').impl
    const disposeOuter = storyEntry.render({}, { params: { chapter: 'subdemo:outer' }, navigate: () => {}, back: () => false })
    await tick()
    expect(t.nav.current()?.name).toBe('core:explore')
    expect(t.logic.snapshot()).toEqual({ map: 'demo:map', node: 'entry' })

    // 在 map1 内再叠加进入 inner（进入 map2）：退栈后恢复 map1，不误清为 undefined
    const disposeInner = storyEntry.render({}, { params: { chapter: 'subdemo:inner' }, navigate: () => {}, back: () => false })
    await tick()
    expect(t.nav.current()?.name).toBe('core:explore')
    expect(t.logic.snapshot()).toEqual({ map: 'subdemo:map2', node: 'room2' })
    t.nav.back()
    await tick()
    expect(t.flags.get('subdemo:inner-done')).toBe(true)
    expect(t.logic.snapshot()).toEqual({ map: 'demo:map', node: 'entry' })
    disposeInner()

    // 同步撤下挂起中的子分支后，在微任务未收敛前 restore 必须被拒、vm.stop() 会等待子帧彻底退栈才兑现
    t.flags.apply({ flag: 'subdemo:pause-ok', op: 'set', value: true })
    const disposePause = storyEntry.render({}, { params: { chapter: 'subdemo:pause' }, navigate: () => {}, back: () => false })
    await tick()
    expect(waiters).toHaveLength(1)
    const snapBeforeStop = t.vm.snapshot()!
    disposePause()
    expect(() => t.vm.restore(snapBeforeStop)).toThrow('剧本运行中不能读档')
    await t.vm.stop()
    waiters.shift()!()
    expect(t.logic.snapshot()).toBeUndefined()
    expect(() => t.vm.restore(snapBeforeStop)).not.toThrow()
    disposeOuter()
  })
})
