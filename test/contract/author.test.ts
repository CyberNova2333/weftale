// Author 的 editor:doc（设计文稿 §18 Author，附录 D Q38／Q54，doc-v1.38.0）：两端各跑一遍；夹具全部自造。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import type { EditorDocService } from '../../src/core/author/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const say = (text: string) => ({ op: 'core:say', args: { text } })
const graph = () => ({
  ir: '1.0', id: 'demo:ch1', entry: 'start',
  nodes: { start: { body: [say('开场')] }, end: { body: [say('结束')] } },
  edges: [{ from: 'start', to: 'end' }],
})

async function setup() {
  h = await startKernel({ author: true })
  const changes: Array<string | undefined> = []
  h.root.on('editor:on-doc-change', (p) => void changes.push(p.graphId))
  return { doc: h.root.get('editor:doc') as EditorDocService, changes }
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
