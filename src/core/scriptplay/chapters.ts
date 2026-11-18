// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 章节序列 registry script:chapters（设计文稿 TBD 9，doc-v1.70.0）。纯函数。
import { validateSchema, type Schema } from '../../shared/json-schema'
import { IR_V1_SCHEMA, irBudgetProblem, type Condition, type IrText } from '../../shared/ir'
import type { RegistryProblem } from '../../shared/registry'

export interface Chapter {
  title: IrText
  entry: string
  after?: string
  before?: string
  requires?: Condition
}

/** 复用 IR schema 的文本与条件定义，保证两处同源。 */
const CHAPTER_SCHEMA = {
  $defs: IR_V1_SCHEMA.$defs,
  type: 'object',
  properties: {
    title: { $ref: '#/$defs/text' },
    entry: { $ref: '#/$defs/nsName' },
    after: { $ref: '#/$defs/nsName' },
    before: { $ref: '#/$defs/nsName' },
    requires: { $ref: '#/$defs/condition' },
  },
  required: ['title', 'entry'],
  additionalProperties: false,
  // after／before 二选一
  not: { required: ['after', 'before'] },
}

/** 先按 IR 的同一套预算（条件嵌套深度、单条文本，TBD 11）核对，再做结构校验（复核审计报告 P2-06）。 */
export function validateChapter(value: unknown): string | RegistryProblem | undefined {
  const budget = irBudgetProblem(value)
  if (budget) return { code: 'GUARD_BUDGET_EXCEEDED', detail: `章节条目：${budget}` }
  return validateSchema(CHAPTER_SCHEMA as unknown as Schema, value)
}

const anchorOf = (c: Chapter): string | undefined => c.after ?? c.before

/**
 * 插入关系成环（TBD 9）：沿锚点走，回到本轮走过的条目即成环。已确认无环的条目不再重走，整体 O(n)。
 */
export function chapterCycle(entries: ReadonlyMap<string, unknown>): 'LOADER_REGISTRY_CYCLE' | undefined {
  const done = new Set<string>()
  for (const start of entries.keys()) {
    const walking = new Set<string>()
    let at: string | undefined = start
    while (at !== undefined && entries.has(at) && !done.has(at)) {
      if (walking.has(at)) return 'LOADER_REGISTRY_CYCLE'
      walking.add(at)
      at = anchorOf(entries.get(at) as Chapter)
    }
    for (const id of walking) done.add(id)
  }
  return undefined
}

/**
 * 按插入点排出章节顺序（TBD 9 修订，附录 D Q80）。entries 的迭代顺序即装载顺序。
 * 都不写锚点的按装载顺序追加到末尾；**每个章节连同挂在它前后的章节作为一组连续排列**（子树连续），
 * 同一锚点上先装载者靠近锚点；锚点缺失的条目（及依赖它的）暂不出现，列入 hidden。
 * 先建「锚点 → 前挂／后挂者」表，再用显式栈一遍展开，O(n)，不递归。
 */
export function orderChapters(entries: ReadonlyMap<string, Chapter>): { order: string[]; hidden: string[] } {
  const before = new Map<string, string[]>()
  const after = new Map<string, string[]>()
  const roots: string[] = []
  for (const [id, c] of entries) {
    const anchor = anchorOf(c)
    if (anchor === undefined) {
      roots.push(id)
      continue
    }
    const side = c.after !== undefined ? after : before
    const list = side.get(anchor)
    if (list) list.push(id)
    else side.set(anchor, [id])
  }
  // 栈里的项：expand 为展开该章节的整组，否则为输出该章节本身。出栈顺序即排出顺序，故逆序压栈
  const stack: Array<{ id: string; expand: boolean }> = []
  for (let i = roots.length - 1; i >= 0; i--) stack.push({ id: roots[i]!, expand: true })
  const order: string[] = []
  const placed = new Set<string>()
  while (stack.length > 0) {
    const { id, expand } = stack.pop()!
    if (!expand) {
      order.push(id)
      placed.add(id)
      continue
    }
    // 一组 = [前挂者（后装载者在最前）…] + 本章节 + [后挂者（先装载者紧随其后）…]，各自再展开
    const tail = after.get(id) ?? []
    for (let i = tail.length - 1; i >= 0; i--) stack.push({ id: tail[i]!, expand: true })
    stack.push({ id, expand: false })
    for (const head of before.get(id) ?? []) stack.push({ id: head, expand: true })
  }
  return { order, hidden: [...entries.keys()].filter((id) => !placed.has(id)) }
}
