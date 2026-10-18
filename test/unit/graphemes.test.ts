// 没有 Intl.Segmenter 时的字素切分（设计文稿附录 D Q67；复核审计报告 P2-18）：与 Intl.Segmenter 的结果逐条对照。
import { describe, expect, it } from 'vitest'
import { graphemes } from '../../src/core/text/graphemes'

const samples = [
  '日本語のテキスト',
  'e\u0301te\u0301',
  '\u2764\uFE0F 爱心',
  '\u{1F44D}\u{1F3FD} 点赞',
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F467} 一家',
  '\u{1F1EF}\u{1F1F5}\u{1F1E8}\u{1F1F3}\u{1F1FA}',
  '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
  '1\uFE0F\u20E3 按键',
  'a\r\nb',
  '\u{1F9D1}\u{1F3FB}\u200D\u{1F4BB}',
]

describe('字素切分回退', () => {
  it('与 Intl.Segmenter 的切分一致', () => {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    for (const text of samples) expect(graphemes(text), JSON.stringify(text)).toEqual(Array.from(segmenter.segment(text), (s) => s.segment))
  })
  it('不拆代理对，也不把连在一起的组合拆开', () => {
    expect(graphemes('\u{1F468}\u200D\u{1F469}\u200D\u{1F467}')).toHaveLength(1)
    expect(graphemes('\u{1F1EF}\u{1F1F5}\u{1F1E8}\u{1F1F3}\u{1F1FA}')).toHaveLength(3)
    expect(graphemes('')).toEqual([])
  })
})
