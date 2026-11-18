// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 动态代码的可观测与留痕（设计文稿 §15.8：已装载单元尝试 eval／new Function 植入代码——不可防护，仅要求可观测与留痕）。
// 宿主的 CSP 不放行 unsafe-eval，浏览器拦下时发出 securitypolicyviolation；这里只把它转成留痕，不据此宣称已守护（§8.9）。
// blockedURI 为 'eval' 覆盖 eval、new Function 与字符串形式的定时器；'wasm-eval' 覆盖 WebAssembly 编译。

const DYNAMIC_CODE = new Set(['eval', 'wasm-eval'])

/** 订阅动态代码拦截事件；record 收到发起脚本的地址（取不到时为「(未知)」）。返回取消订阅。 */
export function watchDynamicCode(target: EventTarget, record: (source: string) => void): () => void {
  const listener = (event: Event) => {
    const e = event as SecurityPolicyViolationEvent
    if (!DYNAMIC_CODE.has(e.blockedURI)) return
    record(e.sourceFile || '(未知)')
  }
  target.addEventListener('securitypolicyviolation', listener)
  return () => target.removeEventListener('securitypolicyviolation', listener)
}
