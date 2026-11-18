// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 函数形态的服务（设计文稿 §19.9：`asset:acquire(vpath, opts)` 等一个服务即一个函数，附录 D Q50）。
// 普通函数经 ctx[服务名] 取到时不带调用方；这里按 Cordis 的约定挂上 tracker 与 invoke，
// 调用时 this.ctx 即调用方上下文（不 import cordis，靠 Symbol.for 约定，与 slots.ts 同一方式）。

import type { CallerCtx } from './slots'

const TRACKER = Symbol.for('cordis.tracker')
const INVOKE = Symbol.for('cordis.invoke')

/** 生成可直接调用的服务：经 ctx[名] 或 ctx.get(名) 调用时 caller 为调用方，直接调用时为 undefined。 */
export function callableService<A extends unknown[], R>(fn: (caller: CallerCtx | undefined, ...args: A) => R): (...args: A) => R {
  const self = function (...args: A): R {
    return fn(undefined, ...args)
  }
  Object.defineProperty(self, TRACKER, { value: { property: 'ctx' } })
  Object.defineProperty(self, INVOKE, {
    value(this: { ctx?: CallerCtx }, ...args: A): R {
      return fn(this.ctx, ...args)
    },
  })
  return self
}
