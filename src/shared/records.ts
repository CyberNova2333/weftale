// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 运行期记录的保留上限（漏洞审计报告 P3-05，2026-10-17 开发者裁定）：缺键通知、VM 通知、装载报告与观测记录
// 只在内存里供界面与调试查看，各保留最近 1000 条，不随运行时间无限增长。

export const RECORD_LIMIT = 1000

/** 追加一条；超出上限即丢掉最早的。 */
export function pushBounded<T>(list: T[], item: T, limit = RECORD_LIMIT): void {
  list.push(item)
  if (list.length > limit) list.splice(0, list.length - limit)
}
