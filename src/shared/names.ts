// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 发布者名的规范化、字符集与同形检测（设计文稿 §16.7、NM1–NM3、TBD 19）。
// 规范化与比对只用框架内置实现，不接受来自单元的任何数据作为规范化输入（NM2）。
//
// - 规范化：Unicode NFC；随后拒绝一切 Cc／Cf／Cn／Co 类字符（含 Bidi 控制符、零宽字符、未分配码位与私用区字符）及首尾空白。
// - 字符集：ASCII 名须匹配 [A-Za-z0-9][A-Za-z0-9 ._-]{0,63}；非 ASCII 名中的 ASCII 字符只能是字母（按拉丁脚本参与脚本判定）、数字与分隔符。
// - 混合脚本：按 UTS #39 的增强脚本集判定单一脚本（汉字＋平假名＋片假名算日文，汉字＋谚文算韩文，汉字＋注音算中文）。
// - 同形：UTS #39 skeleton（NFD → confusables 映射 → NFD）。

import { confusables, scriptCodes } from 'virtual:adv-unicode'

export type NameRejectCode = 'GUARD_NAME_FORBIDDEN_CHAR' | 'GUARD_NAME_CHARSET' | 'GUARD_NAME_CONFUSABLE'

export type NameCheck =
  | { ok: true; normalized: string; skeleton: string; ascii: boolean }
  | { ok: false; code: NameRejectCode }

const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Cn}\p{Co}]/u
const ASCII_ONLY = /^[\x00-\x7f]*$/
const ASCII_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/
const ASCII_IN_NON_ASCII = /^[A-Za-z0-9 ._-]$/
const NEUTRAL = new Set(['Zyyy', 'Zinh'])
/** UTS #39 §5.1 的增强脚本集。 */
const AUGMENTED: Readonly<Record<string, readonly string[]>> = {
  Hani: ['Hani', 'Hanb', 'Jpan', 'Kore'],
  Hira: ['Hira', 'Jpan'],
  Kana: ['Kana', 'Jpan'],
  Hang: ['Hang', 'Kore'],
  Bopo: ['Bopo', 'Hanb'],
}

let scriptTests: Array<readonly [string, RegExp]> | undefined

function tests(): Array<readonly [string, RegExp]> {
  if (!scriptTests) {
    scriptTests = []
    for (const code of scriptCodes) {
      try {
        scriptTests.push([code, new RegExp(`^\\p{scx=${code}}$`, 'u')])
      } catch {
        // 当前引擎不认得该脚本代码；含这类字符的名字会落到 Zzzz 而无法与其他脚本同属一类
      }
    }
  }
  return scriptTests
}

/** 字符的 Script_Extensions；中性字符（Common／Inherited）返回 undefined。 */
export function scriptExtensions(ch: string): ReadonlySet<string> | undefined {
  const found = tests().filter(([, re]) => re.test(ch)).map(([code]) => code)
  if (found.length === 0) return new Set(['Zzzz'])
  if (found.every((code) => NEUTRAL.has(code))) return undefined
  return new Set(found)
}

/** 名字的解析脚本集（UTS #39 resolved script set，已按增强集展开）；空集即混合脚本。undefined 表示全为中性字符。 */
export function resolvedScriptSet(text: string): ReadonlySet<string> | undefined {
  let resolved: Set<string> | undefined
  for (const ch of text) {
    const scx = scriptExtensions(ch)
    if (!scx) continue
    const augmented = new Set<string>()
    for (const code of scx) for (const a of AUGMENTED[code] ?? [code]) augmented.add(a)
    resolved = resolved ? new Set([...resolved].filter((code) => augmented.has(code))) : augmented
  }
  return resolved
}

/** UTS #39 skeleton：NFD → 按 confusables 逐码位映射 → NFD。 */
export function skeleton(text: string): string {
  let out = ''
  for (const ch of text.normalize('NFD')) out += confusables.get(ch.codePointAt(0)!) ?? ch
  return out.normalize('NFD')
}

export function checkPublisherName(raw: string): NameCheck {
  const normalized = raw.normalize('NFC')
  if (FORBIDDEN.test(normalized) || normalized !== normalized.trim()) return { ok: false, code: 'GUARD_NAME_FORBIDDEN_CHAR' }
  if (!normalized) return { ok: false, code: 'GUARD_NAME_CHARSET' }
  const ascii = ASCII_ONLY.test(normalized)
  if (ascii) {
    if (!ASCII_NAME.test(normalized)) return { ok: false, code: 'GUARD_NAME_CHARSET' }
  } else {
    for (const ch of normalized) {
      if (ASCII_ONLY.test(ch) && !ASCII_IN_NON_ASCII.test(ch)) return { ok: false, code: 'GUARD_NAME_CHARSET' }
    }
    const resolved = resolvedScriptSet(normalized)
    if (resolved && resolved.size === 0) return { ok: false, code: 'GUARD_NAME_CONFUSABLE' }
  }
  return { ok: true, normalized, skeleton: skeleton(normalized), ascii }
}

export type NameRelation = 'distinct' | 'same' | 'confusable'

/** 两个已通过检查的名字之间的关系：同名（字符串相同）、同形（skeleton 相同而字符串不同）或互不相干。 */
export function relateNames(a: { normalized: string; skeleton: string }, b: { normalized: string; skeleton: string }): NameRelation {
  if (a.normalized === b.normalized) return 'same'
  if (a.skeleton === b.skeleton) return 'confusable'
  return 'distinct'
}
