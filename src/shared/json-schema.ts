// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// JSON Schema（2020-12）子集解释器：只实现 IR schema 用到的关键字，让发布的 schema 文件与校验器同源（TBD 11 A13）。
// 不支持的关键字一律报错（fail-closed），以免 schema 写了而校验器悄悄忽略。

export type Schema = { [k: string]: unknown } | boolean

const SUPPORTED = new Set([
  '$schema', '$id', '$defs', '$ref', 'title', 'description',
  'type', 'enum', 'const', 'pattern', 'minLength', 'maxLength',
  'minimum', 'maximum', 'exclusiveMinimum', 'multipleOf',
  'properties', 'required', 'additionalProperties', 'propertyNames', 'maxProperties',
  'items', 'minItems', 'maxItems',
  'oneOf', 'anyOf', 'allOf', 'not', 'if', 'then',
])

// JSON 本身写不出 Infinity／NaN，但 1e400 之类会被解析成 Infinity：非有限数不算 number（漏洞审计报告 P2-23）
const typeOf = (v: unknown): string =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (!Number.isFinite(v) ? 'non-finite' : Number.isInteger(v) ? 'integer' : 'number') : typeof v

function matchesType(v: unknown, t: string): boolean {
  const actual = typeOf(v)
  return actual === t || (t === 'number' && actual === 'integer')
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

/** 校验 value；返回第一处不合格的位置与说明，合格返回 undefined。 */
export function validateSchema(root: Schema, value: unknown): string | undefined {
  const resolve = (ref: string): Schema => {
    if (!ref.startsWith('#/$defs/')) throw new Error(`只支持本文件内的 $ref：${ref}`)
    const defs = (root as { $defs?: Record<string, Schema> }).$defs ?? {}
    const name = ref.slice('#/$defs/'.length)
    const s = Object.hasOwn(defs, name) ? defs[name] : undefined
    if (s === undefined) throw new Error(`$ref 指向不存在的定义：${ref}`)
    return s
  }
  const check = (s: Schema, v: unknown, at: string): string | undefined => {
    if (s === true) return undefined
    if (s === false) return `${at}：不允许出现`
    for (const k of Object.keys(s)) if (!SUPPORTED.has(k)) throw new Error(`schema 用到了未支持的关键字：${k}`)
    if (typeof s.$ref === 'string') {
      const r = check(resolve(s.$ref), v, at)
      if (r) return r
    }
    if (s.type !== undefined) {
      const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string]
      if (!types.some((t) => matchesType(v, t))) return `${at}：类型应为 ${types.join('／')}`
    }
    if (s.enum !== undefined && !(s.enum as unknown[]).some((e) => e === v)) return `${at}：取值不在允许范围内`
    if ('const' in s && s.const !== v) return `${at}：取值应为 ${JSON.stringify(s.const)}`
    if (typeof v === 'string') {
      if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) return `${at}：格式不符`
      if (typeof s.minLength === 'number' && [...v].length < s.minLength) return `${at}：过短`
      if (typeof s.maxLength === 'number' && [...v].length > s.maxLength) return `${at}：过长`
    }
    if (typeof v === 'number') {
      if (typeof s.minimum === 'number' && v < s.minimum) return `${at}：不得小于 ${s.minimum}`
      if (typeof s.maximum === 'number' && v > s.maximum) return `${at}：不得大于 ${s.maximum}`
      if (typeof s.exclusiveMinimum === 'number' && v <= s.exclusiveMinimum) return `${at}：须大于 ${s.exclusiveMinimum}`
      if (typeof s.multipleOf === 'number' && v % s.multipleOf !== 0) return `${at}：须为 ${s.multipleOf} 的倍数`
    }
    if (isObj(v)) {
      const props = (s.properties ?? {}) as Record<string, Schema>
      for (const req of (s.required ?? []) as string[]) if (!Object.hasOwn(v, req)) return `${at}：缺少 ${req}`
      if (typeof s.maxProperties === 'number' && Object.keys(v).length > s.maxProperties) return `${at}：字段过多`
      for (const [k, sub] of Object.entries(v)) {
        if (s.propertyNames !== undefined) {
          const r = check(s.propertyNames as Schema, k, `${at}（键 ${k}）`)
          if (r) return r
        }
        const ps = (Object.hasOwn(props, k) ? props[k] : undefined) ?? (s.additionalProperties as Schema | undefined) ?? true
        const r = check(ps, sub, `${at}.${k}`)
        if (r) return r
      }
    }
    if (Array.isArray(v)) {
      if (typeof s.minItems === 'number' && v.length < s.minItems) return `${at}：元素过少`
      if (typeof s.maxItems === 'number' && v.length > s.maxItems) return `${at}：元素过多`
      if (s.items !== undefined) {
        for (let i = 0; i < v.length; i++) {
          const r = check(s.items as Schema, v[i], `${at}[${i}]`)
          if (r) return r
        }
      }
    }
    if (Array.isArray(s.allOf)) for (const sub of s.allOf as Schema[]) {
      const r = check(sub, v, at)
      if (r) return r
    }
    if (Array.isArray(s.anyOf) && !(s.anyOf as Schema[]).some((sub) => !check(sub, v, at))) return `${at}：不符合任何一种允许的形状`
    if (Array.isArray(s.oneOf)) {
      const hits = (s.oneOf as Schema[]).filter((sub) => !check(sub, v, at)).length
      if (hits !== 1) return `${at}：${hits === 0 ? '不符合任何一种允许的形状' : '同时符合多种形状'}`
    }
    if (s.not !== undefined && !check(s.not as Schema, v, at)) return `${at}：不允许的形状`
    if (s.if !== undefined && !check(s.if as Schema, v, at) && s.then !== undefined) {
      const r = check(s.then as Schema, v, at)
      if (r) return r
    }
    return undefined
  }
  return check(root, value, '$')
}
