// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 有界严格 JSON 解析、Base64url 编解码与 JCS 规范序列化（RFC 8785）。

import { fail } from './errors'
import { strictByteView } from './bytes'
import { canonicalize as baseCanonicalize } from '../../shared/jcs'

export const JSON_LIMITS = Object.freeze({
  maxBytes: 8 * 1024 * 1024,
  maxDepth: 64,
  maxNodes: 200_000,
})

export interface JsonLimitOptions {
  readonly maxBytes?: number
  readonly maxDepth?: number
  readonly maxNodes?: number
  readonly canonical?: boolean
}

const encoder = new TextEncoder()

function resolveLimits(options: JsonLimitOptions = {}) {
  const maxBytes = options.maxBytes ?? JSON_LIMITS.maxBytes
  const maxDepth = options.maxDepth ?? JSON_LIMITS.maxDepth
  const maxNodes = options.maxNodes ?? JSON_LIMITS.maxNodes
  for (const [val, cap] of [
    [maxBytes, JSON_LIMITS.maxBytes],
    [maxDepth, JSON_LIMITS.maxDepth],
    [maxNodes, JSON_LIMITS.maxNodes],
  ] as const) {
    if (!Number.isSafeInteger(val) || val < 1 || val > cap) {
      fail('INVALID_LIMIT', '预算须为正安全整数且不得超过协议硬上限')
    }
  }
  return { maxBytes, maxDepth, maxNodes }
}

function validString(value: string): void {
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i)
    if (ch >= 0xd800 && ch <= 0xdbff) {
      const next = value.charCodeAt(++i)
      if (!(next >= 0xdc00 && next <= 0xdfff)) fail('INVALID_UNICODE', '字符串含孤立代理字符')
    } else if (ch >= 0xdc00 && ch <= 0xdfff) {
      fail('INVALID_UNICODE', '字符串含孤立代理字符')
    }
  }
}

function checkedNumber(value: number): void {
  if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
    fail('INVALID_NUMBER', '不允许非有限数或不安全整数')
  }
}

function decodeTextInput(input: unknown, maxBytes: number): string {
  if (typeof input === 'string') {
    if (input.length > maxBytes) fail('JSON_LIMIT', 'JSON 超过字节预算')
    validString(input)
    if (encoder.encode(input).byteLength > maxBytes) fail('JSON_LIMIT', 'JSON 超过字节预算')
    if (input.charCodeAt(0) === 0xfeff) fail('INVALID_UTF8', 'JSON 不允许 BOM')
    return input
  }
  if (!(input instanceof Uint8Array)) fail('INVALID_INPUT', '输入须为字符串或 UTF-8 字节')
  const view = strictByteView(input)
  if (view.byteLength > maxBytes) fail('JSON_LIMIT', 'JSON 超过字节预算')
  const bytes = new Uint8Array(view)
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) fail('INVALID_UTF8', 'JSON 不允许 BOM')
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    fail('INVALID_UTF8', '输入不是合法 UTF-8')
  }
}

/** 严格 JCS 序列化：委托工程内 shared/jcs 并附加节点、深度、不可变结构及字节预算守卫。 */
export function canonicalize(input: unknown, options: JsonLimitOptions = {}): string {
  const budget = resolveLimits(options)
  const ancestors = new Set<object>()
  let nodes = 0

  function verifyShape(value: unknown, depth: number): void {
    if (++nodes > budget.maxNodes) fail('JSON_LIMIT', 'JSON 超过节点预算')
    if (value === null) return
    if (typeof value === 'string') { validString(value); return }
    if (typeof value === 'number') { checkedNumber(value); return }
    if (typeof value === 'boolean') return
    if (typeof value !== 'object') fail('INVALID_JSON_VALUE', '值不属于 JSON 数据模型')
    if (depth + 1 > budget.maxDepth) fail('JSON_LIMIT', 'JSON 超过嵌套深度')
    if (ancestors.has(value)) fail('INVALID_JSON_VALUE', 'JSON 不允许循环引用')
    ancestors.add(value)
    const array = Array.isArray(value)
    const proto = Object.getPrototypeOf(value)
    if (!array && proto !== Object.prototype && proto !== null) {
      fail('INVALID_JSON_VALUE', '只接受普通 JSON 对象')
    }
    const keys = Reflect.ownKeys(value)
    if (keys.some((k) => typeof k !== 'string')) fail('INVALID_JSON_VALUE', 'JSON 不允许 Symbol 属性')
    if (array) {
      if (value.length > budget.maxNodes - nodes || keys.length !== value.length + 1) {
        fail('INVALID_JSON_VALUE', '数组须稠密且不得附加属性')
      }
      for (let i = 0; i < value.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(value, String(i))
        if (!desc || !Object.hasOwn(desc, 'value') || !desc.enumerable) {
          fail('INVALID_JSON_VALUE', '数组元素须为可枚举数据属性')
        }
        verifyShape(desc.value, depth + 1)
      }
    } else {
      if (keys.length > budget.maxNodes - nodes) fail('JSON_LIMIT', 'JSON 超过节点预算')
      for (const key of keys as string[]) {
        if (++nodes > budget.maxNodes) fail('JSON_LIMIT', 'JSON 超过节点预算')
        validString(key)
        const desc = Object.getOwnPropertyDescriptor(value, key)
        if (!desc || !Object.hasOwn(desc, 'value') || !desc.enumerable) {
          fail('INVALID_JSON_VALUE', '对象属性须为可枚举数据属性')
        }
        verifyShape(desc.value, depth + 1)
      }
    }
    ancestors.delete(value)
  }

  verifyShape(input, 0)
  const out = baseCanonicalize(input)
  if (encoder.encode(out).byteLength > budget.maxBytes) fail('JSON_LIMIT', 'JSON 超过字节预算')
  return out
}

export function canonicalBytes(input: unknown, options: JsonLimitOptions = {}): Uint8Array {
  return encoder.encode(canonicalize(input, options))
}

/** 有界严格 JSON 解析：拒绝重复键、原型污染键（以 null 原型承载）、非有限数与深嵌套。 */
export function parseStrictJSON(input: unknown, options: JsonLimitOptions = {}): unknown {
  const budget = resolveLimits(options)
  const text = decodeTextInput(input, budget.maxBytes)
  let position = 0
  let nodes = 0
  const bad = (): never => fail('INVALID_JSON', 'JSON 语法无效', '$@' + position)
  const whitespace = () => {
    while (position < text.length && ' \t\r\n'.includes(text[position]!)) position++
  }

  function parseString(): string {
    if (text[position] !== '"') bad()
    const start = position++
    while (position < text.length) {
      const ch = text.charCodeAt(position++)
      if (ch === 34) {
        let parsed: string
        try {
          parsed = JSON.parse(text.slice(start, position)) as string
        } catch {
          return bad()
        }
        validString(parsed)
        return parsed
      }
      if (ch < 32) bad()
      if (ch === 92) {
        if (position >= text.length) bad()
        const escaped = text[position++]!
        if (escaped === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(position, position + 4))) bad()
          position += 4
        } else if (!'"\\/bfnrt'.includes(escaped)) {
          bad()
        }
      }
    }
    return bad()
  }

  function parseValue(depth: number): unknown {
    if (++nodes > budget.maxNodes) fail('JSON_LIMIT', 'JSON 超过节点预算')
    whitespace()
    const ch = text[position]
    if (ch === '"') return parseString()
    if (ch === '{' || ch === '[') {
      if (depth + 1 > budget.maxDepth) fail('JSON_LIMIT', 'JSON 超过嵌套深度')
      const isObj = ch === '{'
      const objResult = isObj ? (Object.create(null) as Record<string, unknown>) : undefined
      const arrResult = isObj ? undefined : ([] as unknown[])
      const names = isObj ? new Set<string>() : undefined
      position++
      whitespace()
      const closing = isObj ? '}' : ']'
      if (text[position] === closing) {
        position++
        return isObj ? objResult : arrResult
      }
      while (position < text.length) {
        if (isObj && objResult && names) {
          whitespace()
          const key = parseString()
          if (++nodes > budget.maxNodes) fail('JSON_LIMIT', 'JSON 超过节点预算')
          if (names.has(key)) fail('DUPLICATE_KEY', 'JSON 含重复属性名', '$@' + position)
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            fail('INVALID_JSON', 'JSON 不允许保留原型属性名', '$@' + position)
          }
          names.add(key)
          whitespace()
          if (text[position++] !== ':') bad()
          Object.defineProperty(objResult, key, {
            value: parseValue(depth + 1),
            enumerable: true,
            writable: true,
            configurable: true,
          })
        } else if (arrResult) {
          arrResult.push(parseValue(depth + 1))
        }
        whitespace()
        if (text[position] === closing) {
          position++
          return isObj ? objResult : arrResult
        }
        if (text[position++] !== ',') bad()
      }
      bad()
    }
    for (const [literal, primitive] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(literal, position)) {
        position += literal.length
        return primitive
      }
    }
    const start = position
    if (text[position] === '-') position++
    if (text[position] === '0') position++
    else {
      if (!/[1-9]/.test(text[position] ?? '')) bad()
      while (/[0-9]/.test(text[position] ?? '')) position++
    }
    if (text[position] === '.') {
      position++
      if (!/[0-9]/.test(text[position] ?? '')) bad()
      while (/[0-9]/.test(text[position] ?? '')) position++
    }
    if (text[position] === 'e' || text[position] === 'E') {
      position++
      if (text[position] === '+' || text[position] === '-') position++
      if (!/[0-9]/.test(text[position] ?? '')) bad()
      while (/[0-9]/.test(text[position] ?? '')) position++
    }
    if (position === start) bad()
    const num = Number(text.slice(start, position))
    checkedNumber(num)
    return num
  }

  const result = parseValue(0)
  whitespace()
  if (position !== text.length) bad()
  if (options.canonical === true && canonicalize(result, budget) !== text) {
    fail('NON_CANONICAL', '公共 JSON 必须使用规范编码且不得含空白或尾换行')
  }
  return result
}

export function encodeBase64Url(inputBytes: Uint8Array): string {
  const bytes = strictByteView(inputBytes)
  if (bytes.byteLength > JSON_LIMITS.maxBytes) fail('JSON_LIMIT', '编码超过字节预算')
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function decodeBase64Url(value: unknown, expectedBytes?: number): Uint8Array {
  if (expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || expectedBytes > JSON_LIMITS.maxBytes)) {
    fail('INVALID_LIMIT', '编码长度约束无效')
  }
  if (typeof value !== 'string' || value.length > Math.ceil(JSON_LIMITS.maxBytes * 4 / 3) ||
      !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) {
    fail('INVALID_ENCODING', 'Base64url 编码无效')
  }
  if (expectedBytes !== undefined && value.length !== Math.ceil(expectedBytes * 8 / 6)) {
    fail('INVALID_ENCODING', '编码长度不符合所选参数')
  }
  let binary: string
  try {
    binary = atob(value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (value.length % 4)) % 4))
  } catch {
    fail('INVALID_ENCODING', 'Base64url 编码无效')
  }
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  if ((expectedBytes !== undefined && bytes.length !== expectedBytes) || encodeBase64Url(bytes) !== value) {
    fail('INVALID_ENCODING', 'Base64url 非规范编码')
  }
  return bytes
}
