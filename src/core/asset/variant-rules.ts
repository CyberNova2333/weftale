// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 自动变体规则只描述候选文件，不接触解码器、生成器或异步 I/O。
import type { FrameTier } from '../../shared/perf-tier'
import type { AssetAs } from './pipeline'

export interface VariantEnvironment {
  readonly language: string
  readonly tier: FrameTier
}

interface VariantRule {
  readonly as: AssetAs
  readonly when?: { readonly language?: string; readonly tier?: FrameTier }
  readonly variants: readonly string[]
}

export const VARIANT_RULE_BYTES = 64 * 1024
const RULE_LIMIT = 64
const VARIANT_LIMIT = 16
const AS = new Set(['bytes', 'text', 'json', 'texture', 'stream', 'font'])
const TIERS = new Set(['unknown', 'low', 'standard'])
const utf8 = new TextDecoder('utf-8', { fatal: true })

/** 语言只忽略 ASCII 大小写；不建立额外的语言回退链。 */
export const normalizeLanguage = (language: string): string => language.replace(/[A-Z]/g, (c) => c.toLowerCase())

function object(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).every((key) => keys.includes(key))
}

/** 调用方先核字节预算；固定结构、未知字段和路径均在这里一次性验证。 */
export function parseVariantRules(bytes: Uint8Array, validVariant: (name: string) => boolean): readonly VariantRule[] {
  const fail = (): never => { throw new Error('自动变体规则格式不合法') }
  if (bytes.byteLength > VARIANT_RULE_BYTES) return fail()
  let raw: unknown
  try { raw = JSON.parse(utf8.decode(bytes)) as unknown } catch { return fail() }
  if (!object(raw, ['format', 'rules']) || raw.format !== 1 || !Array.isArray(raw.rules) || raw.rules.length > RULE_LIMIT) return fail()
  const rules: VariantRule[] = []
  for (const item of raw.rules as unknown[]) {
    if (!object(item, ['as', 'when', 'variants']) || typeof item.as !== 'string' || !AS.has(item.as)
      || !Array.isArray(item.variants) || item.variants.length === 0 || item.variants.length > VARIANT_LIMIT
      || !item.variants.every((name: unknown) => typeof name === 'string' && validVariant(name))) return fail()
    let when: VariantRule['when']
    if (Object.hasOwn(item, 'when')) {
      if (!object(item.when, ['language', 'tier'])) return fail()
      const condition = item.when as Record<string, unknown>
      if (Object.hasOwn(condition, 'language') && typeof condition.language !== 'string') return fail()
      if (Object.hasOwn(condition, 'tier') && (typeof condition.tier !== 'string' || !TIERS.has(condition.tier))) return fail()
      when = Object.freeze({
        ...(typeof condition.language === 'string' ? { language: normalizeLanguage(condition.language) } : {}),
        ...(typeof condition.tier === 'string' ? { tier: condition.tier as FrameTier } : {}),
      })
    }
    rules.push(Object.freeze({
      as: item.as as AssetAs,
      ...(when ? { when } : {}),
      variants: Object.freeze([...(item.variants as string[])]),
    }))
  }
  return Object.freeze(rules)
}

export function matchingVariants(rules: readonly VariantRule[], as: AssetAs, environment: VariantEnvironment): readonly string[] {
  const selected = new Set<string>()
  for (const rule of rules) {
    if (rule.as !== as || (rule.when?.language !== undefined && rule.when.language !== environment.language)
      || (rule.when?.tier !== undefined && rule.when.tier !== environment.tier)) continue
    for (const variant of rule.variants) selected.add(variant)
  }
  return Object.freeze([...selected])
}
