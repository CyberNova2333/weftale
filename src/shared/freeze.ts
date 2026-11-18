// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 深冻结（漏洞审计报告 P3-01）：显式栈逐层冻结，已访问的对象不再进栈。
// structuredClone 会保留环，插件传入的参数也可能带环：这里不会无限递归，嵌套再深也不会爆调用栈。
// ArrayBuffer 视图（如 Uint8Array）带元素时不能冻结，原样保留；它们本身就是调用方拿到的副本。

export function deepFreeze<T>(value: T): T {
  const seen = new WeakSet<object>()
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const v = stack.pop()
    if (typeof v !== 'object' || v === null || seen.has(v) || ArrayBuffer.isView(v)) continue
    seen.add(v)
    Object.freeze(v)
    for (const child of Object.values(v)) stack.push(child)
  }
  return value
}
