// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 字素切分的回退（设计文稿附录 D Q67「按字素簇逐个显示」；复核审计报告 P2-18）：纯函数，不依赖 DOM。

/** 接在前一个字素后面的码位：组合符号、ZWJ、变体选择符、emoji 肤色修饰、标签字符。 */
const EXTEND = /^[\p{M}\u200D\uFE00-\uFE0F\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}\u{E0100}-\u{E01EF}]$/u
const REGIONAL = /^[\u{1F1E6}-\u{1F1FF}]$/u

/**
 * 没有 Intl.Segmenter 时的最小字素切分（附录 D Q67「按字素簇逐个显示」，复核审计报告 P2-18）：
 * 合并组合符号、变体选择符、emoji 肤色修饰、ZWJ 链（ZWJ 后的码位并入）、区旗双字、标签序列与 CRLF。
 */
export function graphemes(text: string): string[] {
  const out: string[] = []
  let regional = 0
  let prev = ''
  for (const cp of text) {
    const isRegional = REGIONAL.test(cp)
    const join = out.length > 0
      && (EXTEND.test(cp) || prev === '\u200D' || (isRegional && regional === 1) || (prev === '\r' && cp === '\n'))
    if (join) {
      out[out.length - 1] += cp
      if (isRegional) regional++
    } else {
      out.push(cp)
      regional = isRegional ? 1 : 0
    }
    prev = cp
  }
  return out
}
