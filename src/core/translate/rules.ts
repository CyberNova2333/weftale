// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 翻译规则条目（设计文稿 §10.1、附录 D Q52：translate:rules，schema rule-1）。
//   { "format": "<格式名>", "entry": "<输入内的入口相对路径>", "detect": { "paths": [...] }, "rule": <任意 JSON> }
// 识别只看输入中是否存在 detect.paths 所列路径：置信度 = 命中数 ÷ 总数，零命中不列出；不读内容、不做魔数匹配。
import type { JsonValue } from '../../shared/jcs'
import { isSafeRelativePath } from '../../shared/paths'

export interface TranslateRule {
  format: string
  entry: string
  detect: { paths: string[] }
  rule: JsonValue
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** 输入内相对路径：与 codec 的获准目录同一规则（不能是 URL 或越出目录）。 */
export const inputPathSafe = (p: unknown): p is string => typeof p === 'string' && isSafeRelativePath(p) && !/^[a-z][a-z0-9+.-]*:/i.test(p)

function isJson(v: unknown, depth = 0): boolean {
  if (depth > 64) return false
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true
  if (typeof v === 'number') return Number.isFinite(v)
  if (Array.isArray(v)) return v.every((x) => isJson(x, depth + 1))
  return record(v) && Object.getPrototypeOf(v) === Object.prototype && Object.values(v).every((x) => isJson(x, depth + 1))
}

/** registry 写入前的条目校验；返回错误说明或 undefined。 */
export function validateRule(v: unknown): string | undefined {
  if (!record(v)) return '翻译规则须为对象'
  if (Object.keys(v).some((k) => !['format', 'entry', 'detect', 'rule'].includes(k))) return '翻译规则含未知字段'
  if (typeof v.format !== 'string' || !v.format.trim()) return 'format 须为非空字符串'
  if (!inputPathSafe(v.entry)) return 'entry 须为输入内的相对路径'
  if (!record(v.detect) || Object.keys(v.detect).some((k) => k !== 'paths')) return 'detect 只能含 paths'
  const paths = v.detect.paths
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every(inputPathSafe) || new Set(paths).size !== paths.length) {
    return 'detect.paths 须为非空、去重的输入内相对路径数组'
  }
  if (!('rule' in v) || !isJson(v.rule)) return 'rule 只接受 JSON 数据'
  return undefined
}

export interface DetectResult {
  rule: string
  format: string
  confidence: number
}

/** 按规则的 detect.paths 打分；结果按置信度降序，同分按条目 ID。 */
export function detectRules(paths: ReadonlySet<string>, rules: ReadonlyArray<[string, TranslateRule]>): DetectResult[] {
  const out: DetectResult[] = []
  for (const [id, rule] of rules) {
    const hit = rule.detect.paths.filter((p) => paths.has(p)).length
    if (hit > 0) out.push({ rule: id, format: rule.format, confidence: hit / rule.detect.paths.length })
  }
  return out.sort((a, b) => b.confidence - a.confidence || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0))
}
