// 章节序列（设计文稿 TBD 9 修订、附录 D Q80；复核审计报告 P2-06）：子树连续、一遍排出、条件预算。
import { describe, expect, it } from 'vitest'
import { chapterCycle, orderChapters, validateChapter, type Chapter } from '../../src/core/scriptplay/chapters'

const chapter = (anchor?: { after?: string; before?: string }): Chapter => ({ title: '原创章节', entry: 'demo:graph', ...anchor })
const order = (entries: Array<[string, Chapter]>) => orderChapters(new Map(entries))

describe('章节排序（TBD 9 修订：子树连续）', () => {
  it('同一锚点上先装载者靠近锚点；每个章节连同挂在它前后的章节连续排列', () => {
    expect(order([
      ['c1', chapter()],
      ['a1', chapter({ after: 'c1' })],
      ['a1x', chapter({ after: 'a1' })],
      ['a2', chapter({ after: 'c1' })],
      ['b1', chapter({ before: 'c1' })],
      ['b2', chapter({ before: 'c1' })],
      ['b1x', chapter({ before: 'b1' })],
    ])).toEqual({ order: ['b2', 'b1x', 'b1', 'c1', 'a1', 'a1x', 'a2'], hidden: [] })
  })
  it('不写锚点的按装载顺序排在后面；锚点缺失的条目及依赖它的都暂不出现', () => {
    expect(order([
      ['c1', chapter()],
      ['orphan', chapter({ after: 'missing' })],
      ['child', chapter({ before: 'orphan' })],
      ['c2', chapter()],
    ])).toEqual({ order: ['c1', 'c2'], hidden: ['orphan', 'child'] })
  })
  it('五万个章节串成一条链也一遍排完', () => {
    const entries: Array<[string, Chapter]> = [['c0', chapter()]]
    for (let i = 1; i < 50_000; i++) entries.push([`c${i}`, chapter({ after: `c${i - 1}` })])
    const started = performance.now()
    const result = order(entries)
    expect(result.order).toHaveLength(50_000)
    expect(result.order.at(-1)).toBe('c49999')
    expect(chapterCycle(new Map(entries))).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(2000)
  })
  it('插入关系成环即报 LOADER_REGISTRY_CYCLE', () => {
    expect(chapterCycle(new Map([['a', chapter({ after: 'b' })], ['b', chapter({ after: 'a' })], ['c', chapter()]]))).toBe('LOADER_REGISTRY_CYCLE')
  })
})

describe('章节条目的预算（TBD 11 同一套）', () => {
  it('条件嵌套超过 16 层即 GUARD_BUDGET_EXCEEDED，不进入结构校验', () => {
    let requires: unknown = { flag: 'demo:x' }
    for (let i = 0; i < 17; i++) requires = { not: requires }
    expect(validateChapter({ ...chapter(), requires })).toMatchObject({ code: 'GUARD_BUDGET_EXCEEDED' })
    expect(validateChapter({ ...chapter(), title: 'x'.repeat(16 * 1024 + 1) })).toMatchObject({ code: 'GUARD_BUDGET_EXCEEDED' })
    expect(validateChapter(chapter())).toBeUndefined()
  })
})
