// Author 的 editor:doc（设计文稿 §18 Author，附录 D Q38／Q54，doc-v1.38.0）：两端各跑一遍；夹具全部自造。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { CORE_OPS } from '../../src/shared/ir'
import type { ImplSlot } from '../../src/shared/slots'
import type { AuthorControl } from '../../src/core/author/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const say = (text: string) => ({ op: 'core:say', args: { text } })
const graph = () => ({
  ir: '1.0', id: 'demo:ch1', entry: 'start',
  nodes: { start: { body: [say('开场')] }, end: { body: [say('结束')] } },
  edges: [{ from: 'start', to: 'end' }],
})

async function setup() {
  let control: AuthorControl | undefined
  h = await startKernel({ author: true, onAuthorControl: value => { control = value } })
  if (!control) throw new Error('编辑器未取得控制面')
  const changes: Array<string | undefined> = []
  h.root.on('editor:on-doc-change', (p) => void changes.push(p.graphId))
  return { doc: control, changes, harness: h }
}

describe('editor:doc', () => {
  it('草稿模型：编辑不校验，可暂时不完整；每次修改都发变更通知', async () => {
    const { doc, changes } = await setup()
    expect(() => doc.saveDraft()).toThrow('尚未载入')
    doc.load(graph())
    doc.removeNode('end') // 仍被边引用，草稿允许
    doc.putNode('mid', { body: [say('中间')] })
    doc.addEdge({ from: 'start', to: 'mid' })
    doc.removeEdge(0)
    doc.setEntry('mid')
    expect(changes).toEqual(['demo:ch1', 'demo:ch1', 'demo:ch1', 'demo:ch1', 'demo:ch1', 'demo:ch1'])
    expect(doc.snapshot()).toMatchObject({ entry: 'mid', edges: [{ from: 'start', to: 'mid' }] })
    expect(Object.keys(doc.snapshot()!.nodes as object)).toEqual(['start', 'mid'])
    expect(JSON.parse(doc.saveDraft())).toEqual(doc.snapshot())
  })
  it('validate() 只在显式调用时校验；exportFormal() 先校验，不通过即报错', async () => {
    const { doc } = await setup()
    doc.load(graph())
    doc.removeNode('end')
    expect(doc.validate()).toMatchObject({ ok: false, code: 'LOADER_MANIFEST_INVALID' })
    expect(() => doc.exportFormal()).toThrow('未通过校验')
    expect(doc.saveDraft()).toContain('"edges"') // 草稿仍可保存
    doc.putNode('end', { body: [] })
    expect(doc.validate()).toEqual({ ok: true })
    expect(JSON.parse(doc.exportFormal())).toEqual(doc.snapshot())
  })
  it('拒绝非 JSON 数据与越界序号；快照与输入互不影响', async () => {
    const { doc } = await setup()
    expect(() => doc.load([1, 2])).toThrow('JSON 对象')
    expect(() => doc.load({ f: () => 1 })).toThrow('JSON 对象')
    const input = graph()
    doc.load(input)
    input.entry = 'changed'
    expect(doc.snapshot()!.entry).toBe('start')
    const snap = doc.snapshot()!
    snap.entry = 'changed'
    expect(doc.snapshot()!.entry).toBe('start')
    expect(() => doc.putNode('x', 'not-object')).toThrow('JSON 对象')
    expect(() => doc.removeEdge(5)).toThrow('没有序号')
    expect(() => doc.setEntry('')).toThrow('非空')
    expect(doc.removeNode('none')).toBe(false)
  })

  it('接受同主版本与缺版本的未完成草稿，拒绝未来或无效版本时保留原稿且不发通知', async () => {
    const { doc, changes } = await setup()
    doc.load({ id: 'demo:draft' })
    expect(doc.validate().ok).toBe(false)
    doc.load({ ...graph(), ir: '1.12' })
    const saved = doc.saveDraft()
    for (const version of ['^1', '1.0', '1.12']) expect(() => doc.checkIrCompatibility(version)).not.toThrow()
    for (const version of ['2.0', '^2', '1.0.0', '01.0', '', null, 1]) {
      expect(() => doc.checkIrCompatibility(version)).toThrowError(expect.objectContaining({ code: 'GUARD_IR_UNSUPPORTED' }))
      expect(() => doc.load({ ir: version })).toThrowError(expect.objectContaining({ code: 'GUARD_IR_UNSUPPORTED' }))
    }
    expect(doc.saveDraft()).toBe(saved)
    expect(changes).toEqual(['demo:draft', 'demo:ch1'])
  })

  it('经装载器装入的插件可以查询草稿，写入与正式输出由方法守卫拒绝', async () => {
    const { doc, harness, changes } = await setup()
    doc.load(graph())
    const files = await makeUnit({
      ...baseManifest, kind: 'plugin', entry: 'code/index.js', targets: ['author@1', 'sample@2'], budget: {},
      registers: [{ slot: 'sample:renderer@1', name: 'reader' }],
    }, { 'code/index.js': `
      export const inject = ['editor:doc', 'sample:renderer@1']
      export function apply(ctx) {
        const doc = ctx['editor:doc']
        ctx['sample:renderer@1'].register('reader', (method, ...args) => doc[method](...args))
      }` }, await newKeyPair())
    expect(await harness.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
    const slot = harness.root.get('sample:renderer@1') as ImplSlot<(method: string, ...args: unknown[]) => unknown>
    const query = slot.get('reader')!
    const palette = doc.inspectBlockPalette()
    expect(query('inspectBlockPalette')).toEqual(palette)
    expect(new Set(palette.map(t => t.instruction.op))).toEqual(new Set(CORE_OPS))
    palette[0]!.instruction.op = 'changed'
    expect(doc.inspectBlockPalette()[0]!.instruction.op).not.toBe('changed')
    expect(query('snapshot')).toEqual(graph())
    expect(query('projectSnapshot')).toEqual({
      activeGraphId: 'demo:ch1',
      graphs: { 'demo:ch1': graph() },
      chapters: [],
      flagNamespaces: [],
    })
    expect(query('listGraphs')).toEqual(['demo:ch1'])
    expect(query('listChapters')).toEqual([])
    const queriedProject = query('projectSnapshot') as { flagNamespaces: string[]; graphs: Record<string, unknown> }
    queriedProject.flagNamespaces.push('tampered')
    queriedProject.graphs['demo:tampered'] = {}
    expect(doc.projectSnapshot().flagNamespaces).toEqual([])
    expect(doc.listGraphs()).toEqual(['demo:ch1'])
    expect(query('validate')).toEqual({ ok: true })
    expect(query('saveDraft')).toBe(doc.saveDraft())
    expect(() => query('checkIrCompatibility', '^1')).not.toThrow()
    for (const method of ['load', 'setEntry', 'putNode', 'removeNode', 'addEdge', 'removeEdge', 'exportFormal', 'exportDatapack']) {
      expect(() => query(method)).toThrow(`无权调用 editor:doc#${method}`)
    }
    expect(doc.snapshot()).toEqual(graph())
    expect(changes).toEqual(['demo:ch1'])
  })

  it('创建多图多章项目工作区后，editor:doc 只读方法实时反映多图、章节、旗标与当前草稿切换', async () => {
    const { doc } = await setup()
    doc.load(graph())
    const project = doc.createProjectWorkspace()
    const ch2Graph = {
      ir: '1.1',
      id: 'demo:ch2',
      entry: 'intro',
      nodes: { intro: { body: [say('第二张图'), { op: 'core:end' }] } },
      edges: [],
    }
    project.putGraph(ch2Graph)
    project.putChapter({ id: 'demo:c1', title: '第一章', entry: 'demo:ch1' })
    project.putChapter({ id: 'demo:c2', title: '第二章', entry: 'demo:ch2', after: 'demo:c1' })
    project.setFlagNamespaces(['demo', 'side'])

    expect(doc.listGraphs()).toEqual(['demo:ch1', 'demo:ch2'])
    expect(doc.listChapters().map((c) => c.id)).toEqual(['demo:c1', 'demo:c2'])
    expect(doc.projectSnapshot()).toEqual({
      activeGraphId: 'demo:ch1',
      graphs: { 'demo:ch1': graph(), 'demo:ch2': ch2Graph },
      chapters: [
        { id: 'demo:c1', title: '第一章', entry: 'demo:ch1' },
        { id: 'demo:c2', title: '第二章', entry: 'demo:ch2', after: 'demo:c1' },
      ],
      flagNamespaces: ['demo', 'side'],
    })

    // 通过 doc.load / putNode 修改当前活动草稿时，同步刷新项目快照
    doc.putNode('extra', { body: [say('新增节点')] })
    expect((doc.projectSnapshot().graphs['demo:ch1']!.nodes as Record<string, unknown>).extra).toEqual({
      body: [say('新增节点')],
    })

    // 切换项目激活图会切回 editor:doc 当前草稿
    project.activateGraph('demo:ch2')
    expect(doc.snapshot()).toEqual(ch2Graph)
    expect(doc.projectSnapshot().activeGraphId).toBe('demo:ch2')
  })

  it('积木库随扩展命令集装卸更新，查询结果可作为普通草稿插入', async () => {
    h = await startKernel({ author: true, scriptplay: true })
    const doc = h.root.get('editor:doc') as AuthorControl
    const files = await makeUnit({
      ...baseManifest, id: 'demo.blocks', kind: 'plugin', entry: 'code/index.js', targets: ['scriptplay@1'], budget: {},
      registers: [{ slot: 'script:command-set@1', name: 'example' }],
    }, { 'code/index.js': `
      export const inject = ['script:command-set@1']
      export function apply(ctx) {
        ctx['script:command-set@1'].register('example', { ns: 'example', commands: { greet() {} } })
      }` }, await newKeyPair())
    expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
    const custom = doc.inspectBlockPalette().filter(t => t.group === '我的积木')
    expect(custom.map(t => t.instruction)).toEqual([{ op: 'example:greet', args: {} }])
    await h.control.unload('demo.blocks')
    expect(doc.inspectBlockPalette().some(t => t.instruction.op === 'example:greet')).toBe(false)
  })

  it('putNode 与 removeNode 支持 __proto__ 节点名且不污染或改变原型链', async () => {
    const { doc } = await setup()
    doc.load(graph())
    doc.putNode('__proto__', { body: [say('特殊节点名')] })
    const snap = doc.snapshot()!
    const nodes = snap.nodes as Record<string, unknown>
    expect(Object.getPrototypeOf(nodes)).toBe(Object.prototype)
    expect(Object.hasOwn(nodes, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(nodes, '__proto__')!.value).toEqual({ body: [say('特殊节点名')] })
    expect(doc.removeNode('__proto__')).toBe(true)
    expect(Object.hasOwn(doc.snapshot()!.nodes as object, '__proto__')).toBe(false)
    expect(doc.removeNode('__proto__')).toBe(false)
  })
})
