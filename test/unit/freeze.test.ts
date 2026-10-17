// 深冻结（漏洞审计报告 P3-01）：带环、嵌套很深的值都能处理。
import { describe, expect, it } from 'vitest'
import { deepFreeze } from '../../src/shared/freeze'

describe('deepFreeze', () => {
  it('带环的值不会无限递归；每一层都冻结', () => {
    const a: Record<string, unknown> = { n: 1 }
    const b: Record<string, unknown> = { a }
    a.b = b
    a.list = [b, { a }]
    expect(deepFreeze(a)).toBe(a)
    expect([Object.isFrozen(a), Object.isFrozen(b), Object.isFrozen(a.list), Object.isFrozen((a.list as object[])[1])]).toEqual([true, true, true, true])
  })
  it('嵌套十万层也不爆调用栈；字节视图原样保留', () => {
    let deep: Record<string, unknown> = {}
    const top = deep
    for (let i = 0; i < 100_000; i++) deep = (deep.next = {}) as Record<string, unknown>
    expect(() => deepFreeze(top)).not.toThrow()
    expect(Object.isFrozen(deep)).toBe(true)
    const bytes = new Uint8Array([1, 2])
    const holder = deepFreeze({ bytes })
    expect(Object.isFrozen(holder)).toBe(true)
    expect(holder.bytes).toBe(bytes)
  })
})
