// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// IR 条件的纯求值（Q112）：只读旗标，供 ScriptPlay 与 Explore 共用；不 import 任一插件。
import type { Condition, FlagValue } from './ir'

export interface ConditionFlags {
  get(name: string): FlagValue | undefined
}

/** recurse 允许宿主把每个子条件继续交给自己的机制插槽。 */
export function evaluateCondition(condition: Condition, flags: ConditionFlags, recurse: (condition: Condition) => boolean = (entry) => evaluateCondition(entry, flags)): boolean {
  if ('all' in condition) return condition.all.every(recurse)
  if ('any' in condition) return condition.any.some(recurse)
  if ('not' in condition) return !recurse(condition.not)
  const value = flags.get(condition.flag)
  switch (condition.op) {
    case 'set': return value !== undefined
    case 'unset': return value === undefined
    case 'eq': return value === condition.value
    case 'ne': return value !== condition.value
    case 'lt': return typeof value === 'number' && value < (condition.value as number)
    case 'le': return typeof value === 'number' && value <= (condition.value as number)
    case 'gt': return typeof value === 'number' && value > (condition.value as number)
    case 'ge': return typeof value === 'number' && value >= (condition.value as number)
  }
}
