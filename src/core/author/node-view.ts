// SPDX-License-Identifier: AGPL-3.0-only
import { deepFreeze } from '../../shared/freeze'
import type { MechanismSlot } from '../../shared/slots'

export interface BlockSource {
  readonly graph: string
  readonly node: string
  readonly index: number
  readonly op: string
  readonly args: Readonly<Record<string, unknown>>
}

export interface BlockText {
  readonly title: string
  readonly parameterHints: Readonly<Record<string, string>>
}

type NodeView = Readonly<BlockSource & BlockText>
type TextPatch = Partial<BlockText>
export type NodeSlot = MechanismSlot<NodeView, TextPatch>
export type ResolveBlock = (source: BlockSource, title: string) => BlockText

function applyText(source: NodeView, previous: BlockText, patch: unknown): NodeView {
  if (patch instanceof Promise) {
    void patch.catch(() => {})
    throw new Error('节点钩子须同步返回展示文字。')
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('节点钩子须返回展示文字对象。')
  const { title = previous.title, parameterHints = {} } = patch as TextPatch
  if (typeof title !== 'string' || !title.trim() || typeof parameterHints !== 'object' || !parameterHints || Array.isArray(parameterHints)) {
    throw new Error('节点钩子的标题或参数提示格式有误。')
  }
  const hints = new Map(Object.entries(previous.parameterHints))
  for (const [key, value] of Object.entries(parameterHints)) {
    if (!Object.hasOwn(source.args, key)) continue
    if (typeof value !== 'string') throw new Error('参数 ' + key + ' 的提示须为文字。')
    hints.set(key, value)
  }
  return Object.freeze({ ...source, title, parameterHints: Object.freeze(Object.fromEntries(hints)) })
}

/** 每层只接收冻结的快照，只将允许的展示字段带到下一层。 */
export function resolveBlock(slot: NodeSlot, source: BlockSource, title: string): BlockText {
  if (!slot.hooked) return { title, parameterHints: {} }
  const view = deepFreeze({ ...structuredClone(source), title, parameterHints: {} })
  let current: NodeView = view
  const accept = (patch: TextPatch) => current = applyText(view, current, patch)
  slot.run(view, data => data, { input: accept, output: accept })
  return { title: current.title, parameterHints: current.parameterHints }
}
