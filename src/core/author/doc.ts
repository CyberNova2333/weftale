// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// editor:doc 的文档模型（设计文稿 §18 Author，附录 D Q38／Q54，doc-v1.38.0）：直接以内部剧本 IR 为文档，不另建格式。
// 草稿模型：编辑操作不校验、允许暂时不完整，只拒绝非 JSON 数据等形状错误；校验只在调用方显式 validate()
// 与 exportFormal() 时发生。草稿保存与正式输出是两个方法，不混为同一行为。
import { IR_CURRENT, majorCompatible, parseIrRange } from '../../shared/contract'
import { validateIr } from '../../shared/ir'
import { canonicalize } from '../../shared/jcs'
import type { RejectCode } from '../../shared/codes'

export type Draft = Record<string, unknown>
export type Validation = { ok: true } | { ok: false; code: RejectCode; detail: string }

export class EditorError extends Error {
  constructor(message: string, readonly code?: RejectCode, readonly detail?: string) {
    super(message)
    this.name = 'EditorError'
  }
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function isJson(v: unknown, depth = 0): boolean {
  if (depth > 128) return false
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true
  if (typeof v === 'number') return Number.isFinite(v)
  if (Array.isArray(v)) return v.every((x) => isJson(x, depth + 1))
  return record(v) && Object.getPrototypeOf(v) === Object.prototype && Object.values(v).every((x) => isJson(x, depth + 1))
}

function jsonObject(v: unknown, what: string): Draft {
  if (!record(v) || !isJson(v)) throw new EditorError(`${what}须为 JSON 对象`)
  return structuredClone(v)
}

/** 包清单用 ^主版本，剧本图用 主.次。这里只判版本，允许草稿的内容尚未完成。 */
export function checkIrCompatibility(ir: unknown): void {
  const version = typeof ir === 'string' ? ir : ''
  const graph = /^([1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.exec(version)
  const major = graph ? Number(graph[1]) : parseIrRange(version)
  if (major === undefined || !majorCompatible(major, IR_CURRENT)) {
    throw new EditorError(`编辑器不支持此剧本 IR 版本（ir 字段为 ${String(ir)}，当前主版本 ${IR_CURRENT}）`, 'GUARD_IR_UNSUPPORTED')
  }
}

export class EditorDoc {
  #draft: Draft | undefined

  constructor(private readonly changed: (graphId: string | undefined) => void) {}

  load(draft: unknown): void {
    const next = jsonObject(draft, '草稿')
    if (Object.hasOwn(next, 'ir')) checkIrCompatibility(next.ir)
    this.#draft = next
    this.#notify()
  }

  snapshot(): Draft | undefined {
    return this.#draft === undefined ? undefined : structuredClone(this.#draft)
  }

  setEntry(nodeId: string): void {
    if (typeof nodeId !== 'string' || !nodeId) throw new EditorError('入口节点 ID 须为非空字符串')
    this.#doc().entry = nodeId
    this.#notify()
  }

  putNode(id: string, node: unknown): void {
    if (typeof id !== 'string' || !id) throw new EditorError('节点 ID 须为非空字符串')
    const value = jsonObject(node, '节点')
    const doc = this.#doc()
    if (!record(doc.nodes)) doc.nodes = {}
    Object.defineProperty(doc.nodes, id, { value, writable: true, enumerable: true, configurable: true })
    this.#notify()
  }

  /** 草稿模型：仍被引用的节点也可删除，草稿可暂时不完整；返回是否删除了节点。 */
  removeNode(id: string): boolean {
    const doc = this.#doc()
    if (!record(doc.nodes) || !Object.hasOwn(doc.nodes, id)) return false
    delete (doc.nodes as Record<string, unknown>)[id]
    this.#notify()
    return true
  }

  addEdge(edge: unknown): void {
    const value = jsonObject(edge, '边')
    const doc = this.#doc()
    if (!Array.isArray(doc.edges)) doc.edges = []
    ;(doc.edges as unknown[]).push(value)
    this.#notify()
  }

  /** 按序号删除；删除后其后的序号前移，调用方应重新取快照。 */
  removeEdge(index: number): void {
    const doc = this.#doc()
    const edges = Array.isArray(doc.edges) ? doc.edges : []
    if (!Number.isInteger(index) || index < 0 || index >= edges.length) throw new EditorError(`没有序号为 ${String(index)} 的边`)
    edges.splice(index, 1)
    this.#notify()
  }

  /** 由调用方显式发起；编辑操作与编辑预览本身不触发（Q54）。 */
  validate(): Validation {
    const result = validateIr(this.#doc())
    return result.ok ? { ok: true } : { ok: false, code: result.code, detail: result.detail }
  }

  /** 草稿保存：原样输出，不校验。 */
  saveDraft(): string {
    return JSON.stringify(this.#doc())
  }

  /** 正式输出：先校验，不通过即报错；通过才输出规范化的 JSON 文本。 */
  exportFormal(): string {
    const doc = this.#doc()
    const result = validateIr(doc)
    if (!result.ok) throw new EditorError(`剧本未通过校验，不能正式输出：${result.detail}`, result.code, result.detail)
    return canonicalize(doc)
  }

  #doc(): Draft {
    if (this.#draft === undefined) throw new EditorError('尚未载入文档')
    return this.#draft
  }

  #notify(): void {
    const id = this.#draft?.id
    this.changed(typeof id === 'string' ? id : undefined)
  }
}
