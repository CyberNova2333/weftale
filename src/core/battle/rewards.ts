// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Battle 奖励（Q115）：数据表、解析机制与显式领取旗标；同一奖励不会重复写入。
import type { FlagOp, FlagValue } from '../../shared/ir'
import type { BattleResult } from './runtime'

export interface RewardItem { readonly flag: string; readonly count: number }
export interface RewardEntry {
  readonly when?: { readonly outcomes: readonly ('win' | 'lose' | 'complete')[] }
  readonly claimed: string
  readonly items?: readonly RewardItem[]
}
export interface RewardGrant {
  readonly reward: string
  readonly granted: boolean
  readonly claimed: boolean
  readonly items: readonly RewardItem[]
}
export interface RewardLogicDeps {
  get(id: string): RewardEntry | undefined
  flags(): { get(name: string): FlagValue | undefined; apply(op: FlagOp): void } | undefined
  owners(): ReadonlySet<string>
  ownerOf?(rewardId: string): string | undefined
  unitOwnsNamespace?(unitId: string, namespace: string): boolean
  resolve(input: { reward: string; result: BattleResult; items: readonly RewardItem[] }): unknown
}

const FLAG = /^[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const flagProblem = (value: unknown): string | undefined => typeof value !== 'string' || !FLAG.test(value) || value.startsWith('core:') || value.startsWith('sui:') ? '奖励须使用非保留命名空间的合法旗标名' : undefined

export function validateRewardItems(value: unknown, allowEmpty = false): string | undefined {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) return allowEmpty ? '基础奖励须为数组' : '实际奖励须为非空数组'
  const seen = new Set<string>()
  for (const item of value) {
    if (!object(item)) return '奖励项须为对象'
    const extra = Object.keys(item).find((key) => key !== 'flag' && key !== 'count')
    if (extra) return `奖励项不认识的字段：${extra}`
    const flag = flagProblem(item.flag)
    if (flag) return flag
    if (seen.has(item.flag as string)) return `奖励旗标重复：${item.flag}`
    seen.add(item.flag as string)
    if (!Number.isSafeInteger(item.count) || (item.count as number) <= 0) return '奖励数量须为正安全整数'
  }
  return undefined
}

export function validateReward(value: unknown): string | undefined {
  if (!object(value)) return '奖励条目须为对象'
  const extra = Object.keys(value).find((key) => key !== 'when' && key !== 'claimed' && key !== 'items')
  if (extra) return `奖励条目不认识的字段：${extra}`
  if (value.when !== undefined) {
    if (!object(value.when)) return 'when 须为对象'
    const extraWhen = Object.keys(value.when).find((key) => key !== 'outcomes')
    if (extraWhen) return `when 不认识的字段：${extraWhen}`
    if (!Array.isArray(value.when.outcomes) || value.when.outcomes.length === 0 || value.when.outcomes.some((outcome) => outcome !== 'win' && outcome !== 'lose' && outcome !== 'complete')) return 'when.outcomes 须为非空 win／lose／complete 列表'
    if (new Set(value.when.outcomes).size !== value.when.outcomes.length) return 'when.outcomes 不得重复'
  }
  const claimed = flagProblem(value.claimed)
  if (claimed) return claimed
  return value.items === undefined ? undefined : validateRewardItems(value.items, true)
}

export function createRewards(deps: RewardLogicDeps): { claim(reward: string, result: BattleResult): RewardGrant } {
  return Object.freeze({
    claim(reward, result) {
      const entry = deps.get(reward)
      if (!entry) throw new Error(`奖励条目不存在：${reward}`)
      const service = deps.flags()
      if (!service) throw new Error('旗标服务不可用，不能读取奖励进度')
      const claimed = service.get(entry.claimed)
      if (claimed !== undefined && typeof claimed !== 'boolean') throw new Error(`领取旗标 ${entry.claimed} 须为布尔值`)
      const outcomes = entry.when?.outcomes ?? ['win']
      if (!outcomes.includes(result.outcome as 'win' | 'lose' | 'complete')) return { reward, granted: false, claimed: claimed === true, items: [] }
      const output = deps.resolve({ reward, result: structuredClone(result), items: structuredClone(entry.items ?? []) })
      const items = object(output) ? output.items : undefined
      const problem = validateRewardItems(items)
      if (problem) throw new Error(problem)
      const actual = structuredClone(items) as RewardItem[]
      if (claimed === true) return { reward, granted: false, claimed: true, items: actual }
      const writes: FlagOp[] = []
      for (const item of actual) {
        const current = service.get(item.flag)
        if (current !== undefined && (!Number.isSafeInteger(current) || (current as number) < 0)) throw new Error(`奖励进度旗标 ${item.flag} 须为非负安全整数`)
        const total = (current as number | undefined ?? 0) + item.count
        if (!Number.isSafeInteger(total)) throw new Error('奖励进度数量超出可精确表示的范围')
        writes.push({ flag: item.flag, op: 'set', value: total })
      }
      writes.push({ flag: entry.claimed, op: 'set', value: true })
      const names = writes.map((op) => op.flag)
      if (new Set(names).size !== names.length) throw new Error('奖励的领取旗标与进度旗标必须互不相同')
      const owners = deps.owners()
      const entryOwner = deps.ownerOf?.(reward)
      for (const name of names) {
        const namespace = name.slice(0, name.indexOf(':'))
        if (!owners.has(namespace)) throw new Error(`旗标命名空间没有已装载的所有者：${namespace}`)
        if (entryOwner !== undefined && deps.unitOwnsNamespace && !deps.unitOwnsNamespace(entryOwner, namespace)) {
          throw new Error(`奖励条目所属单元 ${entryOwner} 未声明旗标命名空间：${namespace}`)
        }
      }
      for (const op of writes) service.apply(op)
      return { reward, granted: true, claimed: true, items: actual }
    },
  })
}
