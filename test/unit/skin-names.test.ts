// 内置界面的皮肤名表（设计文稿附录 D Q85、Q87）：名字合语法、状态在 Q74 之内、实例名都能回退到登记过的同类名或更上一级。
import { describe, expect, it } from 'vitest'
import { SKIN_NAMES } from '../../src/shared/skin-names'
import { isSkinName, SKIN_STATES, skinFallbacks } from '../../src/shared/skin'

describe('SKIN_NAMES', () => {
  it('每个名字都合皮肤名语法、不带状态；状态只取 Q74 的六种', () => {
    expect(SKIN_NAMES.size).toBeGreaterThan(100)
    for (const [name, entry] of SKIN_NAMES) {
      expect(isSkinName(name) && !name.includes(':'), name).toBe(true)
      for (const s of entry.states) expect(SKIN_STATES, `${name}:${s}`).toContain(s)
    }
  })
  it('只有带交互的控件与列表项会出现 hover／pressed', () => {
    for (const [name, entry] of SKIN_NAMES) {
      if (entry.states.includes('hover') || entry.states.includes('pressed')) expect(['control', 'list'], name).toContain(entry.kind)
    }
  })
  it('回退链的每一级都是合法皮肤名', () => {
    for (const name of SKIN_NAMES.keys()) for (const level of skinFallbacks(`${name}:hover`)) expect(isSkinName(level), level).toBe(true)
  })
})
