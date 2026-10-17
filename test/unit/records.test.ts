// 运行期记录的保留上限（漏洞审计报告 P3-05）。
import { describe, expect, it } from 'vitest'
import { pushBounded, RECORD_LIMIT } from '../../src/shared/records'

describe('pushBounded', () => {
  it('只留最近的若干条，最早的先丢', () => {
    expect(RECORD_LIMIT).toBe(1000)
    const list: number[] = []
    for (let i = 0; i < RECORD_LIMIT + 5; i++) pushBounded(list, i)
    expect(list).toHaveLength(RECORD_LIMIT)
    expect([list[0], list.at(-1)]).toEqual([5, RECORD_LIMIT + 4])
    const small: number[] = []
    for (const n of [1, 2, 3]) pushBounded(small, n, 2)
    expect(small).toEqual([2, 3])
  })
})
