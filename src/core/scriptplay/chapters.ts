// 章节序列 registry script:chapters（设计文稿 TBD 9，doc-v1.17.0）。纯函数。
import { validateSchema, type Schema } from '../../shared/json-schema'
import { IR_V1_SCHEMA, type Condition, type IrText } from '../../shared/ir'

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

export function validateChapter(value: unknown): string | undefined {
  return validateSchema(CHAPTER_SCHEMA as unknown as Schema, value)
}

const anchorOf = (c: Chapter): string | undefined => c.after ?? c.before

/** 插入关系成环（TBD 9）：沿锚点走，回到走过的条目即成环。 */
export function chapterCycle(entries: ReadonlyMap<string, unknown>): 'LOADER_REGISTRY_CYCLE' | undefined {
  for (const start of entries.keys()) {
    const seen = new Set<string>()
    let at: string | undefined = start
    while (at !== undefined && entries.has(at)) {
      if (seen.has(at)) return 'LOADER_REGISTRY_CYCLE'
      seen.add(at)
      at = anchorOf(entries.get(at) as Chapter)
    }
  }
  return undefined
}

/**
 * 按插入点排出章节顺序（TBD 9）。entries 的迭代顺序即装载顺序。
 * 都不写锚点的追加到末尾；同一锚点上先装载者靠近锚点；锚点缺失的条目（及依赖它的）暂不出现，列入 hidden。
 */
export function orderChapters(entries: ReadonlyMap<string, Chapter>): { order: string[]; hidden: string[] } {
  const order: string[] = []
  const pending: string[] = []
  for (const [id, c] of entries) (anchorOf(c) === undefined ? order : pending).push(id)
  const placedAfter = new Map<string, number>()
  const placedBefore = new Map<string, number>()
  let progress = true
  while (progress && pending.length > 0) {
    progress = false
    for (let i = 0; i < pending.length; i++) {
      const id = pending[i]!
      const c = entries.get(id)!
      const anchor = anchorOf(c)!
      const at = order.indexOf(anchor)
      if (at < 0) continue
      if (c.after !== undefined) {
        const n = placedAfter.get(anchor) ?? 0
        order.splice(at + 1 + n, 0, id)
        placedAfter.set(anchor, n + 1)
      } else {
        const n = placedBefore.get(anchor) ?? 0
        order.splice(at - n, 0, id)
        placedBefore.set(anchor, n + 1)
      }
      pending.splice(i, 1)
      i--
      progress = true
    }
  }
  return { order, hidden: pending }
}
