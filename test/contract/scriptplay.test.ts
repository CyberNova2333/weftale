// ScriptPlay（设计文稿 §12、§18、TBD 9／11，附录 D Q36／Q46，doc-v1.22.0）：两端各跑一遍。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { FlowService, VmService } from '../../src/core/scriptplay/index'
import type { ImplSlot } from '../../src/shared/slots'
import type { ScriptGraph } from '../../src/shared/ir'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

interface Probe { lines: unknown[]; choices: Array<{ options: Array<{ enabled: boolean; hint?: unknown }> }>; pick: (req: unknown) => number }
const probe = () => (globalThis as unknown as { __sp: Probe }).__sp
beforeEach(() => {
  ;(globalThis as unknown as { __sp: Probe }).__sp = { lines: [], choices: [], pick: () => 0 }
})

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const entry = (value: unknown) => JSON.stringify({ value })
const say = (text: string) => ({ op: 'core:say', args: { text } })

const ch1: ScriptGraph = {
  ir: '1.0', id: 'demo:ch1', entry: 'start',
  nodes: {
    start: { body: [say('开场'), { op: 'core:choice', args: { prompt: '去哪', options: [{ text: '左', edge: 'e-left' }, { text: '右', edge: 'e-right' }, { text: '锁', edge: 'e-lock' }] } }] },
    left: { body: [{ op: 'core:set', args: { ops: [{ flag: 'demo:route', op: 'set', value: 'left' }] } }, say('左边')] },
    right: { body: [say('右边')] },
    lock: { body: [say('开锁')] },
  },
  edges: [
    { id: 'e-left', from: 'start', to: 'left' },
    { id: 'e-right', from: 'start', to: 'right' },
    { id: 'e-lock', from: 'start', to: 'lock', when: { flag: 'demo:key', op: 'set' }, unmet: 'disable', unmetText: '需要钥匙' },
  ],
}
const ch2: ScriptGraph = { ir: '1.0', id: 'demo:ch2', entry: 'start', nodes: { start: { body: [say('第二章')] } }, edges: [] }

const story = (graphs: ScriptGraph[], chapters: Record<string, unknown> = {}) => {
  const files: Record<string, string> = {}
  for (const g of graphs) files[`data/script/graphs/${g.id.replace(':', '/')}.json`] = entry(g)
  for (const [id, c] of Object.entries(chapters)) files[`data/script/chapters/${id.replace(':', '/')}.json`] = entry(c)
  return makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, files)
}

const keys = newKeyPair()
const presentationModKeys = newKeyPair()
const rendererPlugin = async () => makeUnit({
  ...baseManifest, id: 'demo.renderer', kind: 'plugin', entry: 'code/index.js', budget: {},
  registers: [{ slot: 'dialog:renderer@1', name: 'test' }, { slot: 'choice:renderer@1', name: 'test' }],
}, {
  'code/index.js': `export const inject = ['dialog:renderer@1', 'choice:renderer@1']
export function apply(ctx) {
  ctx['dialog:renderer@1'].register('test', { say: async (line) => { globalThis.__sp.lines.push(line.text) } })
  ctx['choice:renderer@1'].register('test', { choose: async (req) => { globalThis.__sp.choices.push(req); return globalThis.__sp.pick(req) } })
}`,
}, await keys)

const presentationMod = async () => makeUnit({
  ...baseManifest,
  id: 'demo.presentation-mod',
  kind: 'mod',
  entry: 'code/index.js',
  budget: {},
  targets: ['scriptplay@1'],
  writes: { hooks: [{ slot: 'script:resolve-presentation', phase: 'after' }], intercepts: [], isolateProvides: [] },
}, {
  'code/index.js': `export function apply(ctx) {
  ctx['script:resolve-presentation'].hook('after', (out, input) => {
    if (input.op !== 'core:effect') return out
    return async () => { globalThis.__spEffectRuns = (globalThis.__spEffectRuns || 0) + 1 }
  })
}`,
}, await presentationModKeys)

async function setup(graphs: ScriptGraph[] = [ch1, ch2], chapters: Record<string, unknown> = { 'demo:c1': { title: '第一章', entry: 'demo:ch1' }, 'demo:c2': { title: '第二章', entry: 'demo:ch2', after: 'demo:c1' } }) {
  h = await startKernel({ scriptplay: true })
  expect(status(await h.control.load(builtin(await story(graphs, chapters))))).toEqual(['loaded:datapack'])
  // L5：渲染器注册到实现位，判为插件，不触发 Mod 审计
  expect(status(await h.control.load(builtin(await rendererPlugin())))).toEqual(['loaded:plugin'])
  ;(h.root.get('dialog:renderer@1') as ImplSlot<unknown>).select('test')
  ;(h.root.get('choice:renderer@1') as ImplSlot<unknown>).select('test')
  return { vm: h.root.get('script:vm') as VmService, flow: h.root.get('script:flow') as FlowService }
}

describe('ScriptPlay', () => {
  it('通关含分支的剧本；条件不成立的选项置灰并只显示提示文本；一章播完自动接下一章', async () => {
    const { flow } = await setup()
    probe().pick = () => 1
    const { result, chapter } = await flow.play('demo:c1', 7)
    expect(result.status).toBe('ended')
    expect(chapter).toBe('demo:c2')
    expect(probe().lines).toEqual(['开场', '右边', '第二章'])
    expect(probe().choices[0]!.options.map((o) => [o.enabled, o.hint])).toEqual([[true, undefined], [true, undefined], [false, '需要钥匙']])
    expect(flow.chapters().map((c) => c.id)).toEqual(['demo:c1', 'demo:c2'])
  })
  it('通知型监听器抛错不改变剧本推进：照样播完（§3，复核审计报告 P2-42）', async () => {
    const { flow } = await setup()
    probe().pick = () => 1
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    h!.root.on('script:on-command', () => { throw new Error('监听器故障') })
    h!.root.on('script:on-advance', () => { throw new Error('监听器故障') })
    const { result } = await flow.play('demo:c1', 7)
    expect(result.status).toBe('ended')
    expect(probe().lines).toEqual(['开场', '右边', '第二章'])
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
  it('在分支点存档，读档后改选另一支', async () => {
    const { vm } = await setup()
    let saved: ReturnType<VmService['snapshot']>
    probe().pick = () => {
      saved ??= vm.snapshot()
      return 0
    }
    vm.start('demo:ch1', 1)
    expect((await vm.play()).status).toBe('ended')
    expect(probe().lines).toEqual(['开场', '左边'])
    expect(saved!.position).toEqual({ graph: 'demo:ch1', node: 'start', pc: 1 })
    probe().lines = []
    probe().pick = () => 1
    vm.restore(saved!)
    expect((await vm.play()).status).toBe('ended')
    expect(probe().lines).toEqual(['右边'])
  })
  it('未知指令：可选的跳过并留痕，否则停止并报 SCRIPT_UNKNOWN_COMMAND；演出指令留降级提示照常推进', async () => {
    const g: ScriptGraph = {
      ir: '1.0', id: 'demo:odd', entry: 'start',
      nodes: { start: { body: [
        { op: 'core:bgm', args: { action: 'play', asset: 'assets/demo/audio/a.ogg' } },
        { op: 'demo:sparkle', optional: true },
        say('还在'),
        { op: 'demo:explode' },
        say('不会到这里'),
      ] } },
      edges: [],
    }
    const { vm } = await setup([g], {})
    vm.start('demo:odd', 1)
    const r = await vm.play()
    expect(r).toMatchObject({ status: 'halted', code: 'SCRIPT_UNKNOWN_COMMAND', op: 'demo:explode', at: { node: 'start', pc: 3 } })
    expect(probe().lines).toEqual(['还在'])
    expect(vm.notices().map((n) => `${n.kind}:${n.op}`)).toEqual(['presentation-degraded:core:bgm', 'optional-skipped:demo:sparkle'])
  })
  it('Mod 经 script:resolve-presentation 改写执行者，卸载后审计作用域回滚', async () => {
    const g: ScriptGraph = {
      ir: '1.0', id: 'demo:mod-effect', entry: 'start',
      nodes: { start: { body: [{ op: 'core:effect', args: { name: 'demo:flash' } }, { op: 'core:end', args: {} }] } },
      edges: [],
    }
    const { vm } = await setup([g], {})
    delete (globalThis as Record<string, unknown>).__spEffectRuns
    vm.start('demo:mod-effect', 1)
    expect((await vm.play()).status).toBe('ended')
    expect(vm.notices().map((n) => n.op)).toEqual(['core:effect'])
    expect((globalThis as Record<string, unknown>).__spEffectRuns).toBeUndefined()

    expect(status(await h!.control.load(builtin(await presentationMod())))).toEqual(['loaded:mod'])
    probe().lines = []
    vm.start('demo:mod-effect', 1)
    expect((await vm.play()).status).toBe('ended')
    expect(vm.notices().map((n) => n.op)).toEqual(['core:effect'])
    expect((globalThis as Record<string, unknown>).__spEffectRuns).toBe(1)

    await h!.control.unload('demo.presentation-mod')
    vm.start('demo:mod-effect', 1)
    expect((await vm.play()).status).toBe('ended')
    expect(vm.notices().map((n) => n.op)).toEqual(['core:effect', 'core:effect'])
    expect((globalThis as Record<string, unknown>).__spEffectRuns).toBe(1)
  })
  it('带权重的出边：同一种子结果一致；未写权重的按 1 计', async () => {
    const g: ScriptGraph = {
      ir: '1.0', id: 'demo:dice', entry: 'start',
      nodes: { start: { body: [] }, a: { body: [say('A')] }, b: { body: [say('B')] } },
      edges: [{ from: 'start', to: 'a', weight: 1 }, { from: 'start', to: 'b' }],
    }
    const { vm } = await setup([g], {})
    const run = async (seed: number) => {
      probe().lines = []
      vm.start('demo:dice', seed)
      await vm.play()
      return probe().lines.join('')
    }
    const results = new Set<string>()
    for (let seed = 1; seed <= 40; seed++) results.add(await run(seed))
    expect([...results].sort()).toEqual(['A', 'B'])
    expect(await run(5)).toBe(await run(5))
  })
  it('章节插入点：after／before 与锚点缺失', async () => {
    const { flow } = await setup([ch1, ch2], {
      'demo:c1': { title: '一', entry: 'demo:ch1' },
      'demo:c3': { title: '三', entry: 'demo:ch2', after: 'demo:c1' },
      'demo:c0': { title: '零', entry: 'demo:ch2', before: 'demo:c1' },
      'demo:orphan': { title: '孤', entry: 'demo:ch2', after: 'demo:missing' },
    })
    expect(flow.chapters().map((c) => c.id)).toEqual(['demo:c0', 'demo:c1', 'demo:c3'])
    expect(flow.hidden()).toEqual(['demo:orphan'])
  })
  it('损坏快照不会部分覆盖当前播放状态', async () => {
    const { vm } = await setup()
    vm.start('demo:ch1', 123)
    const before = vm.snapshot()!
    expect(() => vm.restore({ ...before, position: { ...before.position, pc: -1 }, rng: 9 })).toThrow('播放位置')
    expect(vm.snapshot()).toEqual(before)
    expect(() => vm.restore({ ...before, flags: { 'demo:bad': Infinity } })).toThrow('旗标不合法')
    expect(vm.snapshot()).toEqual(before)
  })
  it('剧本图正文的 id 与条目 ID 不一致 → LOADER_MANIFEST_INVALID', async () => {
    h = await startKernel({ scriptplay: true })
    const files = await makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1' }, { 'data/script/graphs/demo/other.json': entry(ch1) })
    expect(status(await h.control.load(builtin(files)))).toEqual(['LOADER_MANIFEST_INVALID'])
  })
  it('章节身份随分支快照保留；读档继续后自动衔接下一章，旧存档不猜章节', async () => {
    const { vm, flow } = await setup()
    let saved: ReturnType<VmService['snapshot']>
    probe().pick = () => { saved ??= vm.snapshot(); return 0 }
    await flow.play('demo:c1', 7)
    expect(saved!.position.chapter).toBe('demo:c1')
    probe().lines = []
    probe().pick = () => 1
    vm.restore(saved!)
    expect((await flow.resume()).chapter).toBe('demo:c2')
    expect(probe().lines).toEqual(['右边', '第二章'])
    probe().lines = []
    const old = structuredClone(saved!)
    delete old.position.chapter
    vm.restore(old)
    expect((await flow.resume()).chapter).toBeUndefined()
    expect(probe().lines).toEqual(['右边'])
    vm.restore({ ...saved!, position: { ...saved!.position, chapter: 'demo:missing' } })
    expect((await flow.resume()).result).toMatchObject({ status: 'error', detail: expect.stringContaining('章节不存在') })
  })
  it('章节插入成环 → LOADER_REGISTRY_CYCLE', async () => {
    h = await startKernel({ scriptplay: true })
    const files = await story([ch1], { 'demo:a': { title: 'a', entry: 'demo:ch1', after: 'demo:b' }, 'demo:b': { title: 'b', entry: 'demo:ch1', after: 'demo:a' } })
    expect(status(await h.control.load(builtin(files)))).toEqual(['LOADER_REGISTRY_CYCLE'])
  })
})

describe('剧情界面 core:story 与 script:on-flow-end（附录 D Q74、Q89）', () => {
  interface StoryEntry { render(container: unknown, options: { params: Record<string, unknown>; navigate(): void; back(): boolean }): () => void }
  const open = (params: Record<string, unknown>) => {
    const slot = h!.root.get('ui:screen@1') as { resolve(screen: string): { name: string; impl: StoryEntry } | undefined }
    const resolved = slot.resolve('core:story')!
    expect(resolved.name).toBe('core:story')
    return resolved.impl.render({}, { params, navigate: () => {}, back: () => false })
  }
  const ends = () => {
    const seen: unknown[] = []
    h!.root.on('script:on-flow-end', (payload) => void seen.push(payload))
    return seen
  }

  it('ScriptPlay 把 core:story 登记进界面实现位；以 { chapter } 打开即播放，播完广播 ended 并带停下时的章节', async () => {
    await setup()
    const seen = ends()
    probe().pick = () => 1
    open({ chapter: 'demo:c1' })
    for (let i = 0; i < 200 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    expect(seen).toEqual([{ status: 'ended', at: expect.objectContaining({ graph: 'demo:ch2' }), chapter: 'demo:c2' }])
    expect(probe().lines).toEqual(['开场', '右边', '第二章'])
  })
  it('撤销即停播，不广播；停下后可以再开一局', async () => {
    const { flow } = await setup()
    const seen = ends()
    let answer!: (n: number) => void
    probe().pick = () => new Promise<number>((r) => { answer = r }) as unknown as number
    const dispose = open({ chapter: 'demo:c1' })
    for (let i = 0; i < 200 && probe().choices.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    dispose()
    answer(1)
    await new Promise((r) => setTimeout(r, 30))
    expect(seen).toEqual([])
    probe().pick = () => 1
    await expect(flow.play('demo:c2', 1)).resolves.toMatchObject({ result: { status: 'ended' } })
  })
  it('同一事件循环内撤销旧 core:story 并立刻重新挂载 { chapter } 或 { resume: true }，等待收尾而不报剧本运行中', async () => {
    const { vm } = await setup()
    const seen = ends()
    let answer!: (n: number) => void
    probe().pick = () => new Promise<number>((r) => { answer = r }) as unknown as number
    const dispose1 = open({ chapter: 'demo:c1' })
    for (let i = 0; i < 200 && probe().choices.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    const saved = vm.snapshot()!
    probe().pick = () => 1
    dispose1()
    const dispose2 = open({ chapter: 'demo:c2' })
    answer(0)
    for (let i = 0; i < 200 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    expect(seen).toEqual([{ status: 'ended', at: expect.objectContaining({ graph: 'demo:ch2' }), chapter: 'demo:c2' }])
    dispose2()

    probe().lines = []
    probe().choices = []
    vm.restore(saved)
    let answer2!: (n: number) => void
    probe().pick = () => new Promise<number>((r) => { answer2 = r }) as unknown as number
    const dispose3 = open({ resume: true })
    for (let i = 0; i < 200 && probe().choices.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    probe().pick = () => 1
    dispose3()
    const dispose4 = open({ resume: true })
    answer2(0)
    for (let i = 0; i < 200 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 5))
    expect(seen).toHaveLength(2)
    expect(seen[1]).toEqual({ status: 'ended', at: expect.objectContaining({ graph: 'demo:ch2' }), chapter: 'demo:c2' })
    expect(probe().lines).toContain('右边')
    dispose4()
  })
  it('参数不对即报错，不启动播放', async () => {
    await setup()
    expect(() => open({ chapter: 'demo:c1', resume: true })).toThrow('core:story 的参数')
    expect(probe().lines).toEqual([])
  })
})
