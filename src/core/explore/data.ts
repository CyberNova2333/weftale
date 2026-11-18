// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Explore 数据与校验（Q112）：逻辑只记稳定表现 ID；资源 VPath 只在表现条目中。
import type { Condition, FlagOp, IrText } from '../../shared/ir'
import { IR_BUDGET, IR_V1_SCHEMA } from '../../shared/ir'
import { validateSchema, type Schema } from '../../shared/json-schema'
import { isVpath } from '../../shared/paths'

export type ExploreAction =
  | { readonly type: 'move'; readonly node: string }
  | { readonly type: 'flags'; readonly ops: readonly FlagOp[] }
  | { readonly type: 'script'; readonly chapter: string }
  | { readonly type: 'inspect'; readonly text: IrText }

export interface HotspotData {
  readonly id: string
  readonly when?: Condition
  readonly action: ExploreAction
}
export interface MapNodeData {
  readonly presentation: string
  readonly hotspots?: readonly HotspotData[]
}
export interface MapData {
  readonly start: string
  readonly nodes: Readonly<Record<string, MapNodeData>>
}
export interface HotspotArea {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly label?: IrText
}
export interface PresentationData {
  readonly background?: string
  readonly icon?: string
  readonly hotspots?: Readonly<Record<string, HotspotArea>>
}
export interface ItemData {
  readonly name: IrText
  readonly description?: IrText
  readonly icon?: string
  readonly consumable?: boolean
  readonly action?: ExploreAction
}

export type Problem = string | undefined
const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const LOCAL = /^[a-z][a-z0-9-]{0,31}$/
const IMAGE = /\.(?:png|webp|jpe?g|avif)$/i
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const only = (value: Record<string, unknown>, keys: readonly string[], label: string): Problem => {
  const key = Object.keys(value).find((key) => !keys.includes(key))
  return key ? `${label} 不认识的字段：${key}` : undefined
}
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const ir = (definition: 'text' | 'condition' | 'flagOp', value: unknown): Problem => {
  const schema: Schema = { ...IR_V1_SCHEMA, properties: { value: { $ref: `#/$defs/${definition}` } }, required: ['value'], additionalProperties: false }
  return validateSchema(schema, { value })
}

function conditionDepth(value: Condition, depth = 0): boolean {
  if (depth > IR_BUDGET.conditionDepth) return false
  if ('all' in value) return value.all.every((entry) => conditionDepth(entry, depth + 1))
  if ('any' in value) return value.any.every((entry) => conditionDepth(entry, depth + 1))
  return 'not' in value ? conditionDepth(value.not, depth + 1) : true
}

export function validateAction(value: unknown): Problem {
  if (!object(value)) return '动作须为对象'
  if (typeof value.type !== 'string') return '动作缺少 type'
  const keys: Record<string, readonly string[]> = { move: ['type', 'node'], flags: ['type', 'ops'], script: ['type', 'chapter'], inspect: ['type', 'text'] }
  const allowed = keys[value.type]
  if (!allowed) return '动作 type 只取 move／flags／script／inspect'
  const extra = only(value, allowed, '动作')
  if (extra) return extra
  if (value.type === 'move') return typeof value.node === 'string' && LOCAL.test(value.node) ? undefined : 'move.node 须为本地节点 ID'
  if (value.type === 'script') return typeof value.chapter === 'string' && REF.test(value.chapter) ? undefined : 'script.chapter 须为 <ns>:<名>'
  if (value.type === 'inspect') return ir('text', value.text)
  if (!Array.isArray(value.ops) || value.ops.length === 0 || value.ops.length > IR_BUDGET.setOps) return `flags.ops 须为 1–${IR_BUDGET.setOps} 项`
  for (const op of value.ops) {
    const problem = ir('flagOp', op)
    if (problem) return problem
  }
  return undefined
}

export function validateMap(value: unknown): Problem {
  if (!object(value)) return '地图须为对象'
  const extra = only(value, ['start', 'nodes'], '地图')
  if (extra) return extra
  if (typeof value.start !== 'string' || !LOCAL.test(value.start)) return 'start 须为本地节点 ID'
  if (!object(value.nodes) || Object.keys(value.nodes).length === 0) return 'nodes 至少需要一个节点'
  for (const [id, raw] of Object.entries(value.nodes)) {
    if (!LOCAL.test(id)) return `节点 ID 不合法：${id}`
    if (!object(raw)) return `节点 ${id} 须为对象`
    const extraNode = only(raw, ['presentation', 'hotspots'], `节点 ${id}`)
    if (extraNode) return extraNode
    if (typeof raw.presentation !== 'string' || !REF.test(raw.presentation)) return `节点 ${id} 的 presentation 须为稳定表现 ID`
    if (raw.hotspots !== undefined && !Array.isArray(raw.hotspots)) return `节点 ${id} 的 hotspots 须为数组`
    const seen = new Set<string>()
    for (const hotspot of raw.hotspots ?? []) {
      if (!object(hotspot)) return `节点 ${id} 的热区须为对象`
      const extraHotspot = only(hotspot, ['id', 'when', 'action'], `节点 ${id} 的热区`)
      if (extraHotspot) return extraHotspot
      if (typeof hotspot.id !== 'string' || !LOCAL.test(hotspot.id)) return `节点 ${id} 的热区 ID 不合法`
      if (seen.has(hotspot.id)) return `节点 ${id} 的热区 ID 重复：${hotspot.id}`
      seen.add(hotspot.id)
      if (hotspot.when !== undefined) {
        const problem = ir('condition', hotspot.when)
        if (problem) return problem
        if (!conditionDepth(hotspot.when as Condition)) return `条件嵌套深度超过 ${IR_BUDGET.conditionDepth}`
      }
      const problem = validateAction(hotspot.action)
      if (problem) return problem
      const action = hotspot.action as ExploreAction
      if (action.type === 'move' && !Object.hasOwn(value.nodes, action.node)) return `move 目标不存在：${action.node}`
    }
  }
  if (!Object.hasOwn(value.nodes, value.start)) return 'start 指向不存在的节点'
  return undefined
}

export function validatePresentation(value: unknown): Problem {
  if (!object(value)) return '表现条目须为对象'
  const extra = only(value, ['background', 'icon', 'hotspots'], '表现条目')
  if (extra) return extra
  if (value.background === undefined && value.icon === undefined && value.hotspots === undefined) return '表现条目至少需要背景、图标或热区之一'
  for (const key of ['background', 'icon'] as const) {
    const path = value[key]
    if (path !== undefined && (typeof path !== 'string' || !isVpath(path) || !IMAGE.test(path))) return `${key} 须为图片 VPath`
  }
  if (value.hotspots !== undefined && !object(value.hotspots)) return 'hotspots 须为对象'
  for (const [id, raw] of Object.entries(value.hotspots ?? {})) {
    if (!LOCAL.test(id)) return `热区几何 ID 不合法：${id}`
    if (!object(raw)) return `热区 ${id} 须为对象`
    const extraArea = only(raw, ['x', 'y', 'width', 'height', 'label'], `热区 ${id}`)
    if (extraArea) return extraArea
    for (const key of ['x', 'y', 'width', 'height'] as const) if (!finite(raw[key]) || raw[key] < 0 || raw[key] > 1) return `热区 ${id}.${key} 须为 0–1`
    const area = raw as unknown as HotspotArea
    if (area.width <= 0 || area.height <= 0 || area.x + area.width > 1 || area.y + area.height > 1) return `热区 ${id} 须为正尺寸且不得越界`
    if (raw.label !== undefined) {
      const problem = ir('text', raw.label)
      if (problem) return problem
    }
  }
  return undefined
}

export function validateItem(value: unknown): Problem {
  if (!object(value)) return '道具须为对象'
  const extra = only(value, ['name', 'description', 'icon', 'consumable', 'action'], '道具')
  if (extra) return extra
  const name = ir('text', value.name)
  if (name) return name
  if (value.description !== undefined) {
    const description = ir('text', value.description)
    if (description) return description
  }
  if (value.icon !== undefined && (typeof value.icon !== 'string' || !REF.test(value.icon))) return 'icon 须为稳定表现 ID，不是 VPath'
  if (value.consumable !== undefined && typeof value.consumable !== 'boolean') return 'consumable 只能是布尔值'
  return value.action === undefined ? undefined : validateAction(value.action)
}
