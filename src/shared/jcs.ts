// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// RFC 8785 JSON 规范化（JCS）。manifestHash 与清单签名都对规范化后的文本计算（设计文稿 TBD 1、TBD 7）。
//
// 规则：对象键按 UTF-16 码元升序；数值按 ECMAScript Number→String 规则输出；字符串按 JSON.stringify 转义；
// 不接受 undefined、函数、symbol、bigint、非有限数（无法规范化即报错，不做静默丢弃）。

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

/** JCS 规范化递归深度与节点总数硬上限（H-16）：防御畸形深嵌套包引发栈溢出或 CPU 放大。 */
export const MAX_JCS_DEPTH = 128
export const MAX_JCS_NODES = 500_000

export function canonicalize(value: unknown): string {
  return serialize(value, '$', 0, { nodes: 0 })
}

function serialize(value: unknown, path: string, depth: number, state: { nodes: number }): string {
  if (depth > MAX_JCS_DEPTH) throw new RangeError(`${path}：JCS 嵌套深度超过上限（${MAX_JCS_DEPTH}）`)
  if (++state.nodes > MAX_JCS_NODES) throw new RangeError(`${path}：JCS 节点总数超过上限（${MAX_JCS_NODES}）`)
  if (value === null) return 'null'
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError(`${path}：JCS 不接受非有限数值`)
      // ECMAScript 的数值转字符串即 RFC 8785 §3.2.2.3 要求的格式；-0 输出为 0
      return Object.is(value, -0) ? '0' : String(value)
    case 'string':
      return JSON.stringify(value)
    case 'object': {
      if (Array.isArray(value)) {
        const items: string[] = new Array(value.length)
        for (let i = 0; i < value.length; i++) {
          items[i] = serialize(value[i], `${path}[${i}]`, depth + 1, state)
        }
        return `[${items.join(',')}]`
      }
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) throw new TypeError(`${path}：JCS 只接受普通对象`)
      const keys = Object.keys(value).sort(compareUtf16)
      const parts: string[] = []
      for (const key of keys) {
        const v = (value as Record<string, unknown>)[key]
        if (v === undefined) throw new TypeError(`${path}.${key}：JCS 不接受 undefined`)
        parts.push(`${JSON.stringify(key)}:${serialize(v, `${path}.${key}`, depth + 1, state)}`)
      }
      return `{${parts.join(',')}}`
    }
    default:
      throw new TypeError(`${path}：JCS 不接受 ${typeof value}`)
  }
}

/** 按 UTF-16 码元比较（RFC 8785 §3.2.3），不受区域设置影响。 */
function compareUtf16(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const d = a.charCodeAt(i) - b.charCodeAt(i)
    if (d !== 0) return d
  }
  return a.length - b.length
}
