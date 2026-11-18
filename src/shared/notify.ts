// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 通知型插槽的广播（设计文稿 §3：通知型 `ctx.emit` 是读边，返回值不参与本体流程，只收通知、不改任何人）。
// Cordis 的 emit 遇到监听器抛错会原样抛出、并跳过后面的监听器：一个出错的订阅者就能打断剧本推进或资源失效
// （复核审计报告 P2-42）。这里改用 parallel：所有监听器照样同步依次调用，某一个出错只告警，不影响其他监听器，
// 也不改变发出方的流程。
import type { Context, Events } from 'cordis'

export function notify<K extends keyof Events>(ctx: Context, event: K, ...args: Parameters<Events[K]>): void {
  // parallel 在返回前已同步调用全部监听器；监听器的同步抛错与异步拒绝都汇到这一个 Promise 上
  const settled = (ctx.parallel as (name: K, ...rest: Parameters<Events[K]>) => Promise<void>)(event, ...args)
  settled.catch((error: unknown) => console.warn(`[通知] ${String(event)} 的监听器出错，已忽略：`, error))
}
