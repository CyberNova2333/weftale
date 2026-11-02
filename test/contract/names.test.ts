// 发布者名规范化与同形检测（§16.7、§15.8「零宽／控制字符」「视觉同形」用例的底层）：两端各跑一遍。
import { describe, expect, it } from 'vitest'
import { confusablesVersion } from 'virtual:adv-unicode'
import { checkPublisherName, relateNames, resolvedScriptSet, skeleton } from '../../src/shared/names'

const ok = (raw: string) => {
  const r = checkPublisherName(raw)
  if (!r.ok) throw new Error(`应通过却被拒：${raw} → ${r.code}`)
  return r
}
const code = (raw: string) => {
  const r = checkPublisherName(raw)
  return r.ok ? 'ok' : r.code
}

describe('数据', () => {
  it('confusables 固定 18.0.0', () => {
    expect(confusablesVersion).toBe('18.0.0')
  })
})

describe('规范化与禁用字符（K1、NM3）', () => {
  it('NFC 规范化', () => {
    expect(ok('Café Team').normalized).toBe('Café Team'.normalize('NFC'))
  })
  it('拒绝控制字符、零宽字符、Bidi 控制符与首尾空白', () => {
    for (const raw of ['Alice​', 'Al‍ice', '﻿Alice', 'Alice‮', 'Al⁦ice', 'Ali\u0007ce', ' Alice', 'Alice '])
      expect(code(raw)).toBe('GUARD_NAME_FORBIDDEN_CHAR')
  })
  it('拒绝未分配码位（Cn）与私用区字符（Co）', () => {
    expect(code('魔法͸')).toBe('GUARD_NAME_FORBIDDEN_CHAR')
    expect(code('魔法')).toBe('GUARD_NAME_FORBIDDEN_CHAR')
    expect(code('魔法\u{f0000}')).toBe('GUARD_NAME_FORBIDDEN_CHAR')
  })
})

describe('字符集（NM1）', () => {
  it('ASCII 名', () => {
    expect(code('ADV-Framework_2.0 Team')).toBe('ok')
    expect(code('-leading')).toBe('GUARD_NAME_CHARSET')
    expect(code('bad!name')).toBe('GUARD_NAME_CHARSET')
    expect(code('a'.repeat(65))).toBe('GUARD_NAME_CHARSET')
    expect(code('')).toBe('GUARD_NAME_CHARSET')
  })
  it('非 ASCII 名里的 ASCII 只能是字母、数字与分隔符', () => {
    expect(code('框架示例 2.0')).toBe('ok')
    expect(code('Café Team')).toBe('ok') // 拉丁脚本的非 ASCII 名，ASCII 字母同属拉丁
    expect(code('框架示例!')).toBe('GUARD_NAME_CHARSET')
  })
})

describe('混合脚本（UTS #39 增强脚本集）', () => {
  it('日文、韩文、中文的增强集算单一脚本', () => {
    expect(code('物語のつづき')).toBe('ok')
    expect(code('テストサークル')).toBe('ok')
    expect(code('한국어팀')).toBe('ok')
    expect(code('漢字한글')).toBe('ok')
    expect(code('ㄅㄆ注音')).toBe('ok')
    expect([...(resolvedScriptSet('物語のつづき') ?? [])]).toContain('Jpan')
  })
  it('跨脚本混用即拒绝', () => {
    expect(code('Pаypal')).toBe('GUARD_NAME_CONFUSABLE') // 拉丁 + 西里尔 а
    expect(code('魔法Team')).toBe('GUARD_NAME_CONFUSABLE') // 汉字 + 拉丁
    expect(code('Ρуссκий')).toBe('GUARD_NAME_CONFUSABLE') // 希腊 + 西里尔
    expect(code('つづき한글')).toBe('GUARD_NAME_CONFUSABLE') // 平假名 + 谚文
  })
})

describe('同形（skeleton）', () => {
  it('西里尔字母与拉丁字母同形', () => {
    expect(skeleton('pаypal')).toBe(skeleton('paypal'))
  })
  it('1 / I / l 同形', () => {
    expect(skeleton('Wor1d')).toBe(skeleton('World'))
  })
  it('关系判定', () => {
    const a = ok('Wor1d'), b = ok('World'), c = ok('Other')
    expect(relateNames(a, b)).toBe('confusable')
    expect(relateNames(a, ok('Wor1d'))).toBe('same')
    expect(relateNames(a, c)).toBe('distinct')
  })
})
