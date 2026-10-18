// 字段级覆盖（设计文稿 TBD 7、§4「字段级 replace／merge／append」）。
import { describe, expect, it } from 'vitest'
import { combine, RegistryError } from '../../src/shared/registry'

describe('字段级覆盖：不可信 JSON 的键', () => {
  it('merge 时 __proto__ 键作为普通数据字段写入，不改动结果对象的原型', () => {
    const next = JSON.parse('{"__proto__":{"polluted":true},"a":1}') as Record<string, unknown>
    const out = combine({ a: 0 }, next, { '': 'merge' }) as Record<string, unknown>
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.hasOwn(out, '__proto__')).toBe(true)
    expect((out as { polluted?: unknown }).polluted).toBeUndefined()
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
  })
  it('strategy 的 JSON Pointer 只认 ~0 与 ~1 两种转义', () => {
    expect(() => combine({ a: 1 }, { a: 2 }, { '/a~2': 'replace' })).toThrow(RegistryError)
  })
})

describe('字段级覆盖', () => {
  it('未写 strategy 等于根路径 replace', () => {
    expect(combine({ a: 1, b: 2 }, { a: 9 })).toEqual({ a: 9 })
  })
  it('merge 递归合并对象，子对象默认继续 merge，数组默认 replace', () => {
    expect(combine({ a: { x: 1, y: 2 }, list: [1] }, { a: { y: 3 }, list: [2] }, { '': 'merge' }))
      .toEqual({ a: { x: 1, y: 3 }, list: [2] })
  })
  it('append 只用于数组；可在 merge 内对某路径显式 append', () => {
    expect(combine({ list: [1], n: 1 }, { list: [2] }, { '': 'merge', '/list': 'append' })).toEqual({ list: [1, 2], n: 1 })
  })
  it('merge 不允许以 null 删字段；类型不符或路径不存在即拒绝', () => {
    const code = (f: () => unknown) => {
      try {
        f()
        return 'ok'
      } catch (e) {
        return e instanceof RegistryError ? e.code : 'other'
      }
    }
    expect(code(() => combine({ a: 1 }, { a: null }, { '': 'merge' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(() => combine({ a: 1 }, { a: [2] }, { '/a': 'append' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(() => combine([1], { a: 1 }, { '': 'merge' }))).toBe('LOADER_MANIFEST_INVALID')
    expect(code(() => combine({}, { a: 1 }, { '/missing': 'merge' }))).toBe('LOADER_MANIFEST_INVALID')
  })
  it('JSON Pointer 的 ~0／~1 转义', () => {
    expect(combine({ 'a/b': [1] }, { 'a/b': [2] }, { '': 'merge', '/a~1b': 'append' })).toEqual({ 'a/b': [1, 2] })
  })
  it('不修改入参', () => {
    const prev = { a: { x: 1 } }
    const next = { a: { y: 2 } }
    combine(prev, next, { '': 'merge' })
    expect(prev).toEqual({ a: { x: 1 } })
    expect(next).toEqual({ a: { y: 2 } })
  })
})
