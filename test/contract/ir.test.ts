// 内部剧本 IR v1 校验（设计文稿 §12、TBD 11，doc-v1.21.0）：两端各跑一遍。
import { describe, expect, it } from 'vitest'
import { IR_BUDGET, validateIr, type ScriptGraph } from '../../src/shared/ir'
import { defaultFlow } from '../../src/core/scriptplay/vm'

const graph = (): ScriptGraph => ({
  ir: '1.0',
  id: 'demo:prologue',
  entry: 'start',
  nodes: {
    start: {
      body: [
        { op: 'core:bg', args: { asset: 'assets/demo/image/road.png', transition: 'core:fade', ms: 300 } },
        { op: 'core:say', args: { speaker: '巡查员', text: [{ text: '注意' }, { text: '前方', bold: true, color: 'accent' }], voice: 'assets/demo/voice/v1.ogg' } },
        { op: 'core:set', args: { ops: [{ flag: 'demo:met', op: 'set', value: true }, { flag: 'demo:count', op: 'add', value: 1 }] } },
        { op: 'core:jump-if', args: { when: { all: [{ flag: 'demo:met', op: 'eq', value: true }, { not: { flag: 'demo:skip', op: 'set' } }] }, to: 'ask' } },
        { op: 'core:say', args: { speaker: null, text: '（不会到这里）' } },
        { op: 'core:choice', label: 'ask', args: { prompt: '怎么走？', options: [{ text: '左', edge: 'go-left' }, { text: '原地等待', edge: 'continue' }, { text: '撬锁', edge: 'go-lock' }] } },
        { op: 'demo:custom', args: { anything: 1 }, optional: true },
      ],
    },
    left: { body: [{ op: 'core:end' }] },
    lock: { body: [{ op: 'core:cast', args: { id: 'guard', action: 'show', asset: 'assets/demo/image/guard.png', position: 'left' } }] },
  },
  edges: [
    { id: 'go-left', from: 'start', to: 'left' },
    { id: 'go-lock', from: 'start', to: 'lock', when: { flag: 'demo:tool', op: 'set' }, unmet: 'disable', unmetText: '需要工具' },
    { from: 'start', to: 'demo:chapter2#begin', weight: 2, once: true },
  ],
})

const code = (doc: unknown) => {
  const r = validateIr(doc)
  return r.ok ? 'ok' : r.code
}
const mutate = (f: (g: ScriptGraph) => void) => {
  const g = graph()
  f(g)
  return g
}

describe('IR v1 校验', () => {
  it('合法的剧本图通过', () => {
    expect(validateIr(graph())).toMatchObject({ ok: true })
  })
  it('形状不合格 → LOADER_MANIFEST_INVALID', () => {
    const cases: Array<(g: ScriptGraph) => void> = [
      (g) => { g.ir = '2.0' },                                                              // 主版本不对
      (g) => { (g as unknown as Record<string, unknown>).extra = 1 },                      // 未知字段
      (g) => { Object.defineProperty(g, 'toString', { value: 1, enumerable: true, configurable: true, writable: true }) }, // 原型字段也不得绕过 additionalProperties
      (g) => { g.nodes.start!.body[1]!.args = { text: '<b>标记</b>', voice: 'voice.ogg' } }, // voice 不是 VPath
      (g) => { g.nodes.start!.body[1]!.args = { text: [{ text: 'x', color: 'red' }] } },    // 非语义色
      (g) => { g.nodes.start!.body[2]!.args = { ops: [{ flag: 'demo:x', op: 'add', value: 'a' }] } }, // add 须为数字
      (g) => { g.nodes.start!.body[3]!.args = { when: { flag: 'demo:x', op: 'set', value: 1 }, to: 'ask' } }, // set 不带值
      (g) => { g.nodes.lock!.body[0]!.args = { id: 'guard', action: 'show' } },             // show 须给 asset
      (g) => { g.nodes.left!.body[0]!.args = { x: 1 } },                                    // core:end 无参数
      (g) => { g.nodes['bad#id'] = { body: [] } },                                          // 节点 ID 含 #
      (g) => { g.edges[0]!.weight = 0 },                                                    // 权重须为正
    ]
    for (const f of cases) expect(code(mutate(f)), f.toString()).toBe('LOADER_MANIFEST_INVALID')
  })
  it('跨字段约束：entry、边端点、标签、选项引用的边', () => {
    expect(code(mutate((g) => { g.entry = 'nowhere' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(mutate((g) => { g.edges[0]!.to = 'nowhere' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(mutate((g) => { g.edges[0]!.id = 'continue' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(mutate((g) => { g.edges[1]!.id = 'go-left' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(mutate((g) => { g.nodes.start!.body[3]!.args!.to = 'missing' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(mutate((g) => { g.nodes.start!.body[4]!.label = 'ask' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(mutate((g) => { g.edges[0]!.from = 'left' }))).toBe('LOADER_MANIFEST_INVALID') // 选项引用的边不从本节点出发
  })
  it('预算超限 → GUARD_BUDGET_EXCEEDED', () => {
    expect(code(mutate((g) => { g.nodes.start!.body[1]!.args!.text = 'あ'.repeat(6000) }))).toBe('GUARD_BUDGET_EXCEEDED') // 18000 字节
    let cond: Record<string, unknown> = { flag: 'demo:x', op: 'set' }
    for (let i = 0; i < IR_BUDGET.conditionDepth + 1; i++) cond = { not: cond }
    expect(code(mutate((g) => { g.edges[1]!.when = cond as never }))).toBe('GUARD_BUDGET_EXCEEDED')
    expect(code(mutate((g) => {
      for (let i = 0; i <= IR_BUDGET.nodes; i++) g.nodes[`n${i}`] = { body: [] }
    }))).toBe('GUARD_BUDGET_EXCEEDED')
    expect(code(mutate((g) => {
      for (let i = 0; i < 101; i++) g.nodes[`bulk${i}`] = { body: Array.from({ length: 10_000 }, () => ({ op: 'core:end', args: {} })) }
    }))).toBe('GUARD_BUDGET_EXCEEDED')
  })
  it('跨字段引用不读取节点表原型链', () => {
    expect(code(mutate((g) => { g.entry = 'constructor' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(mutate((g) => { g.edges[0]!.to = 'toString' }))).toBe('LOADER_MANIFEST_INVALID')
  })
  it('单条指令的数组上限（附录 D Q76）：选项 64 项、旗标操作 1024 项，超出即预算拒绝', () => {
    expect([IR_BUDGET.choiceOptions, IR_BUDGET.setOps]).toEqual([64, 1024])
    const options = (n: number) => Array.from({ length: n }, () => ({ text: '原地', edge: 'continue' }))
    const ops = (n: number) => Array.from({ length: n }, () => ({ flag: 'demo:met', op: 'set', value: true }))
    expect(code(mutate((g) => { g.nodes.start!.body[5]!.args!.options = options(64) }))).toBe('ok')
    expect(code(mutate((g) => { g.nodes.start!.body[5]!.args!.options = options(65) }))).toBe('GUARD_BUDGET_EXCEEDED')
    expect(code(mutate((g) => { g.nodes.start!.body[2]!.args!.ops = ops(1024) }))).toBe('ok')
    expect(code(mutate((g) => { g.nodes.start!.body[2]!.args!.ops = ops(1025) }))).toBe('GUARD_BUDGET_EXCEEDED')
  })
  it('非有限数（如 1e400 解析出的 Infinity）不算 number，权重等字段即不合格（漏洞审计报告 P2-23）', () => {
    const doc = JSON.parse(JSON.stringify(graph()).replace('"weight":2', '"weight":1e400'))
    expect(doc.edges[2].weight).toBe(Infinity)
    expect(code(doc)).toBe('LOADER_MANIFEST_INVALID')
  })
})

describe('出边的权重抽取', () => {
  it('权重合计溢出也按比例抽取（P2-23）', () => {
    const edges = [{ from: 'a', to: 'b', weight: 1e308 }, { from: 'a', to: 'c', weight: 1e308 }]
    expect(defaultFlow(edges, () => 0.25)!.to).toBe('b')
    expect(defaultFlow(edges, () => 0.75)!.to).toBe('c')
    expect(defaultFlow([{ from: 'a', to: 'b', weight: 1 }, { from: 'a', to: 'c', weight: 3 }], () => 0.3)!.to).toBe('c')
  })
})

describe('IR v1.1：core:cast 的 params（Q68，doc-v1.57.0）', () => {
  const cast = (args: Record<string, unknown>, ir = '1.1') => mutate((g) => {
    g.ir = ir
    g.nodes.lock!.body.push({ op: 'core:cast', args: { id: 'guard', ...args } })
  })
  it('带 params 的图须写 ir 1.1 及以上；1.0 的图不带 params 照旧有效', () => {
    expect(code(cast({ action: 'change', params: { motion: 1 } }))).toBe('ok')
    expect(code(cast({ action: 'show', asset: 'assets/demo/l2d/a/model.model3.json', params: { motion: 1, face: 'smile' } }, '1.2'))).toBe('ok')
    expect(code(cast({ action: 'change', params: { motion: 1 } }, '1.0'))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(graph())).toBe('ok')
  })
  it('change 须给 asset 或 params；show 须给 asset；hide／move 不带 params；params 须为对象', () => {
    expect(code(cast({ action: 'change' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(cast({ action: 'change', asset: 'assets/demo/image/guard2.png' }))).toBe('ok')
    expect(code(cast({ action: 'show', params: { motion: 1 } }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(cast({ action: 'hide', params: {} }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(cast({ action: 'move', position: 'right', params: {} }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(cast({ action: 'change', params: [1] }))).toBe('LOADER_MANIFEST_INVALID')
  })
  it('params 序列化后超过 4 KiB 即不通过', () => {
    // {"s":"…"} 的外壳 8 字节：刚好 4096 字节通过，多 1 字节即不通过
    const fit = 'x'.repeat(IR_BUDGET.castParamsBytes - 8)
    expect(code(cast({ action: 'change', params: { s: fit } }))).toBe('ok')
    expect(code(cast({ action: 'change', params: { s: fit + 'x' } }))).toBe('LOADER_MANIFEST_INVALID')
  })
})
