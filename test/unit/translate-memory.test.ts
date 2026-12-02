// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { describe, expect, it } from 'vitest'
import { createMemoryOutput, MemoryBudgetError, memoryEmitter } from '../../src/core/translate/memory'

describe('在线内存产物', () => {
  it('封存完整文件表，输入、列举与读回都不能原地修改来源', async () => {
    const output = createMemoryOutput(() => 20)
    const files = { 'pack.json': new Uint8Array([1, 2]), 'assets/demo/raw/a.bin': new Uint8Array([3, 4, 5]) }
    const source = await output.emit(files)
    files['pack.json'][0] = 99
    const listed = await source.list()
    listed[0]!.path = 'changed'
    const bytes = await source.read('assets/demo/raw/a.bin')
    bytes[0] = 99
    expect(await source.read('pack.json')).toEqual(new Uint8Array([1, 2]))
    expect(await source.read('assets/demo/raw/a.bin')).toEqual(new Uint8Array([3, 4, 5]))
    expect((await source.list()).map(f => f.path)).toEqual(['pack.json', 'assets/demo/raw/a.bin'])
    expect(output.retainedBytes).toBe(5)
    output.release()
    output.release()
    expect(output.retainedBytes).toBe(0)
    await expect(source.list()).rejects.toThrow('已释放')
    await expect(source.read('pack.json')).rejects.toThrow('已释放')
    await expect(output.emit(files)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('预算包含清单，先前包保留到释放；并发封存不能复用剩余额度', async () => {
    const output = createMemoryOutput(() => 9)
    const first = output.emit({ 'pack.json': new Uint8Array(3), 'a.bin': new Uint8Array(2) })
    const second = output.emit({ 'pack.json': new Uint8Array(3), 'b.bin': new Uint8Array(2) })
    await expect(second).rejects.toMatchObject({ name: 'MemoryBudgetError', used: 10, limit: 9 })
    const source = await first
    expect(output.retainedBytes).toBe(5)
    await expect(output.emit({ 'pack.json': new Uint8Array(5) })).rejects.toBeInstanceOf(MemoryBudgetError)
    expect((await source.list()).length).toBe(2)
    expect(output.retainedBytes).toBe(5)
    output.release()
  })

  it('封存 await 中撤销时丢弃迟到来源，不回写字节计账', async () => {
    const output = createMemoryOutput(() => 8)
    const pending = output.emit({ 'pack.json': new Uint8Array([1, 2]) })
    output.release()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(output.retainedBytes).toBe(0)
  })

  it('路径与重名沿用标准包写出约束，失败不保留半包', async () => {
    const output = createMemoryOutput(() => 100)
    await expect(output.emit({ '../outside': new Uint8Array(1) })).rejects.toThrow('路径')
    await expect(output.emit({ 'Pack.json': new Uint8Array(1), 'pack.json': new Uint8Array(1) })).rejects.toThrow('重名')
    expect(output.retainedBytes).toBe(0)
    const a = await memoryEmitter.emit({ 'pack.json': new Uint8Array([1]) })
    const b = await memoryEmitter.emit({ 'pack.json': new Uint8Array([2]) })
    expect(await a.read('pack.json')).toEqual(new Uint8Array([1]))
    expect(await b.read('pack.json')).toEqual(new Uint8Array([2]))
  })
})
