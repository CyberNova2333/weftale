// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内部剧本 IR v1（设计文稿 §12、TBD 11，doc-v1.21.0；v1.1 为 core:cast 增加可选 params，附录 D Q68，doc-v1.57.0）。
// IR_V1_SCHEMA 是唯一来源：发布的 ir-1.schema.json 由它序列化而来，校验器直接解释它（A13「同源」）；
// schema 表达不了的跨字段约束（引用、标签、预算）在 validateIr 里补查。
import { validateSchema, type Schema } from './json-schema.ts'

export type SemanticColor = 'accent' | 'success' | 'warning' | 'danger' | 'neutral'
export interface TextRun { text: string; bold?: true; color?: SemanticColor }
/** 台词文本：字符串、文本段数组，或引用资源包 lang 表的键（TBD 11）。字符串内不解析任何标记。 */
export type IrText = string | TextRun[] | { key: string }
export type FlagValue = boolean | number | string
export type Condition =
  | { flag: string; op: 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge' | 'set' | 'unset'; value?: FlagValue }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
export interface FlagOp { flag: string; op: 'set' | 'add' | 'toggle' | 'unset'; value?: FlagValue }
export interface Instruction { op: string; args?: Record<string, unknown>; label?: string; optional?: true }
export interface Edge {
  id?: string
  from: string
  /** 本图节点 ID，或「<图 ID>#<节点 ID>」。 */
  to: string
  when?: Condition
  weight?: number
  once?: boolean
  unmet?: 'hide' | 'disable'
  unmetText?: IrText
}
export interface ScriptGraph {
  ir: string
  id: string
  entry: string
  nodes: Record<string, { body: Instruction[] }>
  edges: Edge[]
}

/** 预算默认值（TBD 11；castParamsBytes 为 core:cast 的 params 序列化上限，Q68；choiceOptions、setOps 为单条指令的数组上限，Q76；instructions 为全图指令总数，Q78）。 */
export const IR_BUDGET = { nodes: 10_000, instructionsPerNode: 10_000, instructions: 1_000_000, edges: 50_000, textBytes: 16 * 1024, conditionDepth: 16, castParamsBytes: 4 * 1024, choiceOptions: 64, setOps: 1024 } as const

const ID = '^[^\\s#]{1,128}$'
const NS_NAME = '^[a-z0-9][a-z0-9_.-]{0,63}:[^\\s#]{1,256}$'
const namespacedId = new RegExp(NS_NAME, 'u')
export const isNamespacedId = (value: string): boolean => namespacedId.test(value)
const OP = '^[a-z0-9][a-z0-9_.-]{0,63}:[a-z][a-z0-9-]{0,63}$'
const VPATH = '^assets/[a-z0-9][a-z0-9_.-]{0,63}/[a-z0-9][a-z0-9_.-]{0,63}/[^\\s]{1,512}$'
const TARGET = '^(?:[a-z0-9][a-z0-9_.-]{0,63}:[^\\s#]{1,256}#)?[^\\s#]{1,128}$'

const ms = { type: 'integer', minimum: 0 }
const volume = { type: 'number', minimum: 0, maximum: 1 }
const ref = (name: string) => ({ $ref: `#/$defs/${name}` })
const obj = (properties: Record<string, unknown>, required: string[] = [], extra: Record<string, unknown> = {}) =>
  ({ type: 'object', properties, required, additionalProperties: false, ...extra })
const whenOp = (op: string, args: string) => ({
  if: { properties: { op: { const: op } }, required: ['op'] },
  then: { properties: { args: ref(args) }, ...(op === 'core:end' ? {} : { required: ['args'] }) },
})

/** 核心指令与演出类指令的参数形状（TBD 11，doc-v1.21.0）。 */
const CORE_ARGS: Record<string, string> = {
  'core:say': 'args-say', 'core:choice': 'args-choice', 'core:set': 'args-set', 'core:jump': 'args-jump',
  'core:jump-if': 'args-jump-if', 'core:wait': 'args-wait', 'core:end': 'args-end',
  'core:bg': 'args-bg', 'core:cast': 'args-cast', 'core:bgm': 'args-bgm', 'core:se': 'args-se',
  'core:effect': 'args-effect', 'core:transition': 'args-transition', 'core:camera': 'args-camera',
}
export const CORE_OPS: readonly string[] = Object.keys(CORE_ARGS)
export const PRESENTATION_OPS: readonly string[] = ['core:bg', 'core:cast', 'core:bgm', 'core:se', 'core:effect', 'core:transition', 'core:camera']

export const IR_V1_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'ir-1.schema.json',
  title: '内部剧本 IR v1（剧本图）',
  type: 'object',
  properties: {
    ir: { type: 'string', pattern: '^1\\.(0|[1-9][0-9]*)$' },
    id: { type: 'string', pattern: NS_NAME },
    entry: { type: 'string', pattern: ID },
    nodes: { type: 'object', propertyNames: { pattern: ID }, additionalProperties: ref('node') },
    edges: { type: 'array', items: ref('edge') },
  },
  required: ['ir', 'id', 'entry', 'nodes', 'edges'],
  additionalProperties: false,
  $defs: {
    id: { type: 'string', pattern: ID },
    nsName: { type: 'string', pattern: NS_NAME },
    vpath: { type: 'string', pattern: VPATH },
    run: obj({ text: { type: 'string' }, bold: { const: true }, color: { enum: ['accent', 'success', 'warning', 'danger', 'neutral'] } }, ['text']),
    text: { oneOf: [{ type: 'string' }, { type: 'array', minItems: 1, items: ref('run') }, obj({ key: ref('nsName') }, ['key'])] },
    flagValue: { type: ['boolean', 'number', 'string'] },
    condition: {
      oneOf: [
        obj({ flag: ref('nsName'), op: { enum: ['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'set', 'unset'] }, value: ref('flagValue') }, ['flag', 'op'], {
          allOf: [
            { if: { properties: { op: { enum: ['eq', 'ne'] } } }, then: { required: ['value'] } },
            { if: { properties: { op: { enum: ['lt', 'le', 'gt', 'ge'] } } }, then: { required: ['value'], properties: { value: { type: 'number' } } } },
            { if: { properties: { op: { enum: ['set', 'unset'] } } }, then: { not: { required: ['value'] } } },
          ],
        }),
        obj({ all: { type: 'array', minItems: 1, items: ref('condition') } }, ['all']),
        obj({ any: { type: 'array', minItems: 1, items: ref('condition') } }, ['any']),
        obj({ not: ref('condition') }, ['not']),
      ],
    },
    flagOp: obj({ flag: ref('nsName'), op: { enum: ['set', 'add', 'toggle', 'unset'] }, value: ref('flagValue') }, ['flag', 'op'], {
      allOf: [
        { if: { properties: { op: { const: 'set' } } }, then: { required: ['value'] } },
        { if: { properties: { op: { const: 'add' } } }, then: { required: ['value'], properties: { value: { type: 'number' } } } },
        { if: { properties: { op: { enum: ['toggle', 'unset'] } } }, then: { not: { required: ['value'] } } },
      ],
    }),
    instruction: obj({ op: { type: 'string', pattern: OP }, args: { type: 'object' }, label: ref('id'), optional: { const: true } }, ['op'], {
      allOf: Object.entries(CORE_ARGS).map(([op, args]) => whenOp(op, args)),
    }),
    node: obj({ body: { type: 'array', items: ref('instruction') } }, ['body']),
    edge: obj({
      id: ref('id'), from: ref('id'), to: { type: 'string', pattern: TARGET }, when: ref('condition'),
      weight: { type: 'number', exclusiveMinimum: 0 }, once: { type: 'boolean' },
      unmet: { enum: ['hide', 'disable'] }, unmetText: ref('text'),
    }, ['from', 'to']),
    'args-say': obj({ speaker: { oneOf: [ref('text'), { type: 'null' }] }, text: ref('text'), voice: ref('vpath') }, ['text']),
    'args-choice': obj({ prompt: ref('text'), options: { type: 'array', minItems: 1, items: obj({ text: ref('text'), edge: ref('id') }, ['text', 'edge']) } }, ['options']),
    'args-set': obj({ ops: { type: 'array', minItems: 1, items: ref('flagOp') } }, ['ops']),
    'args-jump': obj({ to: ref('id') }, ['to']),
    'args-jump-if': obj({ when: ref('condition'), to: ref('id') }, ['when', 'to']),
    'args-wait': obj({ ms }, ['ms']),
    'args-end': obj({}),
    'args-bg': obj({ asset: { oneOf: [ref('vpath'), { type: 'null' }] }, transition: ref('nsName'), ms }, ['asset']),
    // Q68：params 交给立绘渲染器解释；change 对在场立绘可只给 params（不在场时由 Stage 按 show 要求 asset）；move／hide 不带 params
    'args-cast': obj({
      id: ref('id'), action: { enum: ['show', 'hide', 'change', 'move'] }, asset: ref('vpath'),
      position: { oneOf: [{ enum: ['left', 'center', 'right'] }, { type: 'number', minimum: 0, maximum: 1 }] },
      // 立绘底边高度比例与缩放（附录 D Q97）：IR v1 新增的可选字段
      y: { type: 'number', minimum: 0, maximum: 1 }, scale: { type: 'number', exclusiveMinimum: 0, maximum: 8 },
      layer: { type: 'integer' }, params: { type: 'object' }, transition: ref('nsName'), ms,
    }, ['id', 'action'], {
      allOf: [
        { if: { properties: { action: { const: 'show' } } }, then: { required: ['asset'] } },
        { if: { properties: { action: { const: 'change' } } }, then: { anyOf: [{ required: ['asset'] }, { required: ['params'] }] } },
        { if: { properties: { action: { enum: ['hide', 'move'] } } }, then: { not: { required: ['params'] } } },
      ],
    }),
    'args-bgm': obj({ action: { enum: ['play', 'stop'] }, asset: ref('vpath'), loop: { type: 'boolean' }, volume, fadeMs: ms }, ['action'], {
      if: { properties: { action: { const: 'play' } } }, then: { required: ['asset'] },
    }),
    'args-se': obj({ asset: ref('vpath'), volume }, ['asset']),
    'args-effect': obj({ name: ref('nsName'), target: { anyOf: [{ const: 'screen' }, ref('id')] }, params: { type: 'object' } }, ['name']),
    'args-transition': obj({ name: ref('nsName'), ms }, ['name']),
    'args-camera': obj({ action: { enum: ['shake', 'zoom', 'pan', 'reset'] }, params: { type: 'object' }, ms }, ['action']),
  },
} as const

export type IrResult = { ok: true; graph: ScriptGraph } | { ok: false; code: 'LOADER_MANIFEST_INVALID' | 'GUARD_BUDGET_EXCEEDED'; detail: string }

const utf8Length = (s: string) => new TextEncoder().encode(s).length
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

/**
 * 预算（TBD 11）：先于结构校验，对任意形状都只做计数，不会因形状不合格而误判。
 * 也供章节条目复用（其中的文本与条件与剧本图同一套预算，复核审计报告 P2-06）。
 */
export function irBudgetProblem(doc: unknown): string | undefined {
  return budgetProblem(doc)
}

function budgetProblem(doc: unknown): string | undefined {
  if (!isObj(doc)) return undefined
  if (isObj(doc.nodes)) {
    const nodes = Object.values(doc.nodes)
    if (nodes.length > IR_BUDGET.nodes) return `节点数超过 ${IR_BUDGET.nodes}`
    let instructionCount = 0
    for (const n of nodes) {
      if (!isObj(n) || !Array.isArray(n.body)) continue
      if (n.body.length > IR_BUDGET.instructionsPerNode) return `单节点指令数超过 ${IR_BUDGET.instructionsPerNode}`
      instructionCount += n.body.length
      if (instructionCount > IR_BUDGET.instructions) return `剧本图指令总数超过 ${IR_BUDGET.instructions}`
    }
    // 单条指令里的数组（Q76）：选项与旗标操作各有上限，免得一个节点塞进上百万项
    for (const n of nodes) {
      if (!isObj(n) || !Array.isArray(n.body)) continue
      for (const ins of n.body) {
        if (!isObj(ins) || !isObj(ins.args)) continue
        if (ins.op === 'core:choice' && Array.isArray(ins.args.options) && ins.args.options.length > IR_BUDGET.choiceOptions) return `core:choice 的选项超过 ${IR_BUDGET.choiceOptions} 项`
        if (ins.op === 'core:set' && Array.isArray(ins.args.ops) && ins.args.ops.length > IR_BUDGET.setOps) return `core:set 的操作超过 ${IR_BUDGET.setOps} 项`
      }
    }
  }
  if (Array.isArray(doc.edges) && doc.edges.length > IR_BUDGET.edges) return `边数超过 ${IR_BUDGET.edges}`
  const MAX_STRUCT_DEPTH = 64
  let problem: string | undefined
  const walk = (v: unknown, depth: number, structDepth = 0) => {
    if (problem) return
    if (structDepth > MAX_STRUCT_DEPTH) {
      problem = `剧本数据结构嵌套深度超过 ${MAX_STRUCT_DEPTH}`
      return
    }
    if (typeof v === 'string') {
      if (utf8Length(v) > IR_BUDGET.textBytes) problem = '单条文本超过 16 KiB'
      return
    }
    if (Array.isArray(v)) {
      // 文本段数组整体算一条文本
      if (v.length > 0 && v.every((r) => isObj(r) && typeof r.text === 'string')) {
        if (v.reduce((n, r) => n + utf8Length((r as TextRun).text), 0) > IR_BUDGET.textBytes) problem = '单条文本超过 16 KiB'
      }
      for (const x of v) walk(x, depth, structDepth + 1)
      return
    }
    if (isObj(v)) {
      const nested = Object.hasOwn(v, 'all') || Object.hasOwn(v, 'any') || Object.hasOwn(v, 'not')
      const d = nested ? depth + 1 : depth
      if (d > IR_BUDGET.conditionDepth) {
        problem = `条件嵌套深度超过 ${IR_BUDGET.conditionDepth}`
        return
      }
      for (const x of Object.values(v)) walk(x, d, structDepth + 1)
    }
  }
  walk(doc, 0, 0)
  return problem
}

/** 校验一张剧本图：预算 → schema → 跨字段约束。 */
export function validateIr(doc: unknown): IrResult {
  const budget = budgetProblem(doc)
  if (budget) return { ok: false, code: 'GUARD_BUDGET_EXCEEDED', detail: budget }
  const shape = validateSchema(IR_V1_SCHEMA as unknown as Schema, doc)
  if (shape) return { ok: false, code: 'LOADER_MANIFEST_INVALID', detail: shape }
  const g = doc as ScriptGraph
  const bad = (detail: string): IrResult => ({ ok: false, code: 'LOADER_MANIFEST_INVALID', detail })
  if (!Object.hasOwn(g.nodes, g.entry)) return bad(`entry 指向不存在的节点：${g.entry}`)
  const edgeIds = new Map<string, Edge>()
  for (const e of g.edges) {
    if (!Object.hasOwn(g.nodes, e.from)) return bad(`边的 from 指向不存在的节点：${e.from}`)
    if (!e.to.includes('#') && !Object.hasOwn(g.nodes, e.to)) return bad(`节点 ${e.from} 的边 ${e.id ?? e.to} 指向不存在的节点：${e.to}`)
    if (e.id !== undefined) {
      if (e.id === 'continue') return bad('边 ID 不得取 continue')
      if (edgeIds.has(e.id)) return bad(`边 ID 重复：${e.id}`)
      edgeIds.set(e.id, e)
    }
  }
  for (const [nodeId, node] of Object.entries(g.nodes)) {
    const labels = new Set<string>()
    for (const ins of node.body) {
      if (ins.label !== undefined) {
        if (labels.has(ins.label)) return bad(`节点 ${nodeId} 内标签重复：${ins.label}`)
        labels.add(ins.label)
      }
    }
    for (const ins of node.body) {
      const args = ins.args ?? {}
      if (ins.op === 'core:cast' && args.params !== undefined) {
        // Q68：用到 params 的图须写 ir 1.1 及以上；params 序列化后不超过 4 KiB
        if (Number(g.ir.slice(2)) < 1) return bad(`节点 ${nodeId} 的 core:cast 带 params，剧本图须写 ir: "1.1"`)
        if (utf8Length(JSON.stringify(args.params)) > IR_BUDGET.castParamsBytes) return bad(`节点 ${nodeId} 的 core:cast params 超过 4 KiB`)
      }
      if ((ins.op === 'core:jump' || ins.op === 'core:jump-if') && !labels.has(args.to as string)) {
        return bad(`节点 ${nodeId} 内跳转到不存在的标签：${String(args.to)}`)
      }
      if (ins.op === 'core:choice') {
        for (const o of args.options as Array<{ edge: string }>) {
          if (o.edge === 'continue') continue
          const e = edgeIds.get(o.edge)
          if (!e) return bad(`节点 ${nodeId} 的选项引用不存在的边：${o.edge}`)
          if (e.from !== nodeId) return bad(`节点 ${nodeId} 的选项引用的边不从本节点出发：${o.edge}`)
        }
      }
    }
  }
  return { ok: true, graph: g }
}
