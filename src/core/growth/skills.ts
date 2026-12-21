// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 技能强化只管理显式旗标与素材消耗，不解释战斗技能语义。
import type { FlagOp, FlagValue } from '../../shared/ir'
import type { Cost, GrowthSkillUp } from './data'

export interface SkillRead {
  readonly target: string
  readonly skill: string
  readonly level: number
  readonly cap: number
  readonly next?: { readonly level: number; readonly cost: readonly Cost[] }
}
export interface GrowthSkills {
  read(target: string, skill: string): SkillRead
  enhance(target: string, skill: string): SkillRead
  list(target: string): SkillRead[]
}
export interface SkillDeps {
  definitions: { ids(): string[]; get(id: string): GrowthSkillUp | undefined }
  checkTarget(target: string): void
  checkProgress(target: string, skill?: string): void
  flags(): { get(name: string): FlagValue | undefined; apply(op: FlagOp): void }
  /** 校验素材、余额、所有者、与所有进度字段的冲突，并准备写入。 */
  prepare(cost: readonly Cost[], level: string, value: number, skillUpId?: string): FlagOp[]
}
export function createSkills(deps: SkillDeps): GrowthSkills {
  const entries = (target: string) => {
    deps.checkTarget(target)
    return deps.definitions.ids().map(id => ({ id, entry: deps.definitions.get(id)! })).filter(({ entry }) => entry.target === target)
  }
  const definition = (target: string, skill: string) => {
    deps.checkProgress(target, skill)
    const matches = entries(target).filter(({ entry }) => entry.skill === skill)
    if (matches.length !== 1) throw new Error(`技能强化条目缺失或重复：${target} / ${skill}`)
    return matches[0]!
  }
  const at = (entry: GrowthSkillUp, level: number): SkillRead => {
    if (!Number.isSafeInteger(level) || level < 1 || level > entry.cap) throw new Error('技能等级须为上限范围内的正整数')
    const cost = entry.costs[String(level)]
    if (level < entry.cap && (!cost || cost.length === 0)) throw new Error('技能强化缺少当前级消耗')
    return { target: entry.target, skill: entry.skill, level, cap: entry.cap,
      ...(level < entry.cap ? { next: { level: level + 1, cost: structuredClone(cost!) } } : {}) }
  }
  const readEntry = (entry: GrowthSkillUp) => at(entry, (deps.flags().get(entry.level) ?? 1) as number)
  return Object.freeze({
    read: (target: string, skill: string) => readEntry(definition(target, skill).entry),
    list(target: string) { deps.checkProgress(target); return entries(target).map(({ entry }) => readEntry(entry)) },
    enhance(target: string, skill: string) {
      const { id, entry } = definition(target, skill)
      const before = readEntry(entry)
      if (!before.next) throw new Error('技能已达等级上限')
      const after = at(entry, before.next.level)
      const writes = deps.prepare(before.next.cost, entry.level, after.level, id)
      const flags = deps.flags()
      for (const op of writes) flags.apply(op)
      return after
    },
  })
}
