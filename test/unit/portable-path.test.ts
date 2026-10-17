// 各平台都能落盘的产物路径（漏洞审计报告 P3-06，§22.3 R6）：前端规则；Tauri 宿主同一规则见 pack_writer.rs 的测试。
import { describe, expect, it } from 'vitest'
import { isPortablePath } from '../../src/shared/paths'
import { checkOutputPath } from '../../src/host/shared/pack-writer'

describe('isPortablePath', () => {
  it('接受普通的包内相对路径', () => {
    for (const p of ['pack.json', 'assets/demo/image/bg-01.png', 'data/script/graphs/demo/ch1.json', 'a/b.c.d', 'console/x.txt']) {
      expect(isPortablePath(p), p).toBe(true)
    }
  })
  it('拒绝各平台中任何一端落不了盘的写法', () => {
    for (const p of ['a:b', 'C:/x', 'https://x/y', 'a/b?', 'a/<b>', 'a/"q"', 'a/b|c', 'a/b*', 'a/tab\tname', 'dir./x', 'x ', 'a/b.',
      'CON', 'con.txt', 'a/NUL.json', 'COM1', 'lpt9.bin', '../x', '/abs', 'a\b', '']) {
      expect(isPortablePath(p), JSON.stringify(p)).toBe(false)
    }
    expect(isPortablePath('COM0.txt')).toBe(true)
    expect(() => checkOutputPath('assets/demo/aux.png')).toThrow('各平台都能落盘')
  })
})
