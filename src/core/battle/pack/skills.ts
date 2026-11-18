// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// S4 技能与被动能力的执行边界（附录 D Q101–Q108）；C2 开场冷却例外见 Q111。
// 主动技能是选卡前的 immediate action；被动能力只在已登记的事件点执行，效果仍复用 Q100 的 effects。
import { applyEffects, type EffectContext } from './apply'
import type { ActiveSkill, PassiveAbility, PassiveTrigger, SkillTarget } from './data'
import type { Engine } from './engine'
import { isRedraw } from './effects'
import { chanceOf, judge, log } from './kit'
import { alive, sideOf, unitOf, type Side, type UnitState } from './state'
import { controlled, enhances, has } from './status'

export interface SkillAction {
  readonly unit: string
  readonly skill: string
  readonly target?: string
}

export interface PassiveContext extends EffectContext {
  readonly targets: readonly string[]
}

export interface SkillContext extends EffectContext {
  readonly targets: readonly string[]
}

const liveIds = (e: Engine, side: Side) => sideOf(e.state, side).map((u) => u.id)

/** 按 Q102 展开主动技能的目标范围；target 为范围中的首个单位，供 effects.to=target 使用。 */
export function skillContext(e: Engine, actor: UnitState, target: SkillTarget, selected?: string): SkillContext {
  const ids = (() => {
    switch (target) {
      case 'self': return [actor.id]
      case 'target': return selected ? [selected] : []
      case 'targets': return liveIds(e, actor.side === 'ally' ? 'enemy' : 'ally')
      case 'allies': return liveIds(e, actor.side)
      case 'enemies': return liveIds(e, actor.side === 'ally' ? 'enemy' : 'ally')
    }
  })()
  return { target: ids[0], targets: ids }
}

/** 读取并校验给玩家提交的主动技能动作；目标校验放在状态副本上，保证管线失败时不改真实状态。 */
export function readSkillAction(state: { readonly units: readonly UnitState[] }, value: unknown, side: Side = 'ally'): SkillAction {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('即时技能动作须为对象')
  const v = value as Record<string, unknown>
  for (const key of Object.keys(v)) if (!['unit', 'skill', 'target'].includes(key)) throw new Error(`即时技能动作不认识字段：${key}`)
  if (typeof v.unit !== 'string' || typeof v.skill !== 'string') throw new Error('即时技能动作须给出 unit 与 skill')
  const actor = state.units.find((u) => u.id === v.unit)
  if (!actor || actor.side !== side) throw new Error('即时技能的 unit 不属于当前行动方')
  if (!alive(actor)) throw new Error('即时技能的 unit 已倒下')
  // 被控制（魅惑、眩晕、拘束）时不能用主动技能（Q105）
  if (controlled(actor)) throw new Error('即时技能的 unit 被控制，不能使用')
  const skill = actor.skills.find((s) => s.id === v.skill)
  if (!skill) throw new Error('即时技能不存在')
  if (actor.side !== 'ally' && skill.effects.some(isRedraw)) throw new Error('重抽只允许我方主动技能使用')
  if (skill.remaining !== 0) throw new Error(skill.remaining === 'pending' ? '即时技能等待首次回合结算初始化' : '即时技能仍在冷却')
  if (has(actor, ['skill-seal'])) throw new Error('即时技能被技能封印')
  if (skill.target === 'target') {
    if (typeof v.target !== 'string') throw new Error('单体即时技能须选择 target')
    const target = state.units.find((u) => u.id === v.target)
    if (!target || !alive(target)) throw new Error('即时技能的 target 须为存活单位')
  } else if (v.target !== undefined) {
    throw new Error('范围即时技能不接受单独 target')
  }
  return { unit: v.unit, skill: v.skill, ...(v.target === undefined ? {} : { target: v.target }) }
}

/** 触发一个单位在指定事件点登记的全部被动能力。 */
export function triggerPassives(e: Engine, owner: UnitState, trigger: PassiveTrigger, context: PassiveContext): void {
  for (const passive of owner.passives) {
    if (passive.trigger !== trigger) continue
    e.state.log.push({ t: 'passive', unit: owner.id, passive: passive.id })
    applyEffects(e, owner, passive.effects, context, 'passive')
  }
}

/** 冷却加速逐条独立判定，一次结果共用于持有者的全部已初始化技能；受控时来源限制由 enhances 处理。 */
function settleHaste(e: Engine, owner: UnitState, initialized: ReadonlySet<object>): void {
  const entries = enhances(owner, 'cooldown-haste')
  if (entries.length === 0) return
  const canHaste = (skill: UnitState['skills'][number]) => typeof skill.remaining === 'number' && !initialized.has(skill)
  if (e.expected) {
    // 零下限是非线性的：先计算成功次数分布，再对各结果截断求期望。
    // 超过最大剩余冷却的成功次数合并，分布最多 100 格，不随状态数平方增长。
    const cap = Math.ceil(Math.max(0, ...owner.skills.filter(canHaste).map((s) => s.remaining as number)))
    if (cap === 0) return
    let probabilities = Array<number>(cap + 1).fill(0)
    probabilities[0] = 1
    for (const { s } of entries) {
      const p = chanceOf(s)
      const next = Array<number>(cap + 1).fill(0)
      for (let count = 0; count <= cap; count++) {
        next[count]! += probabilities[count]! * (1 - p)
        next[Math.min(cap, count + 1)]! += probabilities[count]! * p
      }
      probabilities = next
    }
    for (const skill of owner.skills) if (canHaste(skill)) skill.remaining = probabilities.reduce((sum, p, count) => sum + p * Math.max(0, (skill.remaining as number) - count), 0)
    return
  }
  const amount = entries.reduce((sum, { s }) => sum + judge(e, chanceOf(s)), 0)
  const changed = amount > 0 && owner.skills.some((s) => canHaste(s) && (s.remaining as number) > 0)
  for (const skill of owner.skills) if (canHaste(skill)) skill.remaining = Math.max(0, (skill.remaining as number) - amount)
  if (changed) log(e, { t: 'haste', unit: owner.id, amount })
}

/** 回合结算时触发被动，初始化 pending 或递减数值冷却，再加速已初始化的其他技能（Q111）。 */
export function settleSkills(e: Engine, sides: readonly Side[]): void {
  const initialized = new Set<object>()
  for (const owner of e.state.units) {
    if (!alive(owner) || !sides.includes(owner.side)) continue
    triggerPassives(e, owner, 'round-end', { target: owner.id, targets: [owner.id] })
    for (const skill of owner.skills) {
      if (skill.remaining === 'pending') {
        skill.remaining = Math.floor(skill.cooldown / 2)
        initialized.add(skill)
      } else {
        skill.remaining = Math.max(0, skill.remaining - 1)
      }
    }
  }
  // 全部回合被动执行后再判定，避免加速效果受单位在列表中的先后位置影响。
  for (const owner of e.state.units) if (alive(owner) && sides.includes(owner.side)) settleHaste(e, owner, initialized)
}

/** 执行主动技能。调用者已在 validate 阶段限制行动方；这里仍复核状态，供敌方 AI 推演复用。 */
export function useSkill(e: Engine, action: SkillAction): void {
  const checked = readSkillAction(e.state, action, unitOf(e.state, action.unit)?.side ?? 'ally')
  const actor = unitOf(e.state, checked.unit)
  if (!actor || !alive(actor)) throw new Error('即时技能的 unit 已倒下或不存在')
  const skill = actor.skills.find((s) => s.id === checked.skill)
  if (!skill) throw new Error('即时技能不存在')
  if (skill.remaining !== 0) throw new Error(skill.remaining === 'pending' ? '即时技能等待首次回合结算初始化' : '即时技能仍在冷却')
  if (has(actor, ['skill-seal'])) throw new Error('即时技能被技能封印')
  const context = skillContext(e, actor, skill.target, checked.target)
  if (skill.target === 'target' && context.target === undefined) throw new Error('单体即时技能须选择 target')
  if (context.targets.length === 0) return
  const involved = [...new Set([actor.id, ...context.targets])]
  triggerPassives(e, actor, 'before-action', { target: actor.id, targets: involved })
  skill.remaining = skill.cooldown
  applyEffects(e, actor, skill.effects, context, 'active')
  e.state.log.push({ t: 'skill', unit: actor.id, skill: skill.id, targets: context.targets })
  if (!e.expected) e.state.stats.skills += 1
  triggerPassives(e, actor, 'after-action', { target: actor.id, targets: involved })
}

