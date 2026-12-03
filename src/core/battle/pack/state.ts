// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置战斗包的战斗状态（设计文稿附录 D Q93、Q96、Q109）：BattleFrame.data 的形状与开局。
// 状态自成一体：开局时把单位与规则表复制进来，此后数据包装卸不影响这场战斗，同一状态与行动序列可重放。
import type { ActiveSkill, Card, CardKind, Element, EncounterData, FormationData, PassiveAbility, PierceDirection, Range, Ruleset, UnitData } from './data'
import type { Effect, Status } from './effects'
import type { SequenceCarry, SequenceParticipation } from '../sequence'
import type { FormulaTrace } from '../damage'

export type Side = 'ally' | 'enemy'

export interface UnitState {
  /** 本场战斗里的标识：a0…（我方）、e0…（敌方）。 */
  readonly id: string
  readonly side: Side
  /** registry battle:units 的条目名。 */
  readonly ref: string
  readonly name: string
  readonly element: Element
  /** 是否为属性强化攻击（Q111）。 */
  readonly elementalBoost: boolean
  readonly role: string
  /** 核心格：0–8，从上到下、从左到右。 */
  readonly cell: number
  /** 全部占位，按格号升序；单格单位为 [cell]（Q109）。 */
  readonly cells: readonly number[]
  hp: number
  readonly maxHp: number
  /** 战斗初始攻防＝白值 × 阵形加成（阵形是独立系数）。 */
  readonly atk: number
  readonly def: number
  /** 逐格绝对防御；未登记的格子使用 def（Q109）。 */
  readonly cellDef: Readonly<Record<string, number>>
  /** MP 以 0.1 为最小单位，存十倍的整数。 */
  mp10: number
  readonly mpCap10: number
  /** 蓄势层数。 */
  stacks: number
  /** 接力槽。 */
  gauge: number
  readonly cards: readonly Card[]
  readonly cardBonus: Readonly<Partial<Record<CardKind, number>>>
  readonly finisher?: { readonly coefficient: number; readonly range: Range; readonly effects: readonly Effect[] }
  readonly avatar?: { readonly coefficient: number; readonly range: Range; readonly effects: readonly Effect[] }
  readonly relayDamage: number
  /** 接力成立时生效的附带效果（Q99）。 */
  readonly relayEffects: readonly Effect[]
  /** 单位内联的主动技能；remaining 在战斗中递减，pending 等待首次所属方结算初始化（Q111）。 */
  skills: Array<Omit<ActiveSkill, 'growth'> & { remaining: number | 'pending' }>
  /** 单位内联的被动能力。 */
  readonly passives: readonly PassiveAbility[]
  /** 身上的增减益与异常（Q99），按获得的先后排列。 */
  statuses: Status[]
  readonly portrait?: string
  /** 标签与等级（Q100）。 */
  readonly tags: readonly string[]
  readonly level: number
}

/** 手牌里的一张：属于哪个单位的第几张卡。 */
export interface HandCard {
  readonly owner: string
  readonly card: number
}

export interface TargetRolls {
  readonly crit: number
  readonly ignoreDef: number
  readonly variable: number
  readonly ignoreCut: number
}

/** 引擎在交给伤害插槽之前判定好的随机项（Q100）：真实结算为 0 或 1，推演为成立的概率。 */
export interface AttackRolls {
  /** 显式选用单精度暴击规则时，本击已取的伤害浮动原始字。推演不取字。 */
  readonly varianceWord?: number
  /** 每个目标：暴击、无视防御、全属性有利、无视伤害削减。 */
  readonly targets: Readonly<Record<string, TargetRolls>>
  /** 多格目标的逐格判定，键为「单位标识:格号」（Q109）。 */
  readonly cells?: Readonly<Record<string, TargetRolls>>
  /** 非必定的线性叠加强化状态逐一判定的结果，键为「单位标识#状态下标」；不在表里的按必定计。 */
  readonly linear: Readonly<Record<string, number>>
}

/** 正在结算的这一击：交给机制插槽的只读副本里带着它（Q94 的 frame）。 */
export interface CurrentAttack {
  readonly actor: string
  /** 卡型；秘技、化身技为 finisher／avatar；反击、追击为 counter／chase（Q100）。 */
  readonly kind: CardKind | 'finisher' | 'avatar' | 'counter' | 'chase'
  /** 反击、追击的系数。 */
  readonly coefficient?: number
  readonly rolls?: AttackRolls
  readonly direction?: PierceDirection
  readonly range?: Range
  /** 指定的目标（攻击方选的那一个）。 */
  readonly target: string
  /** 选中的目标格；省略时为核心格（Q109）。 */
  readonly targetCell?: number
  /** 每个目标本次覆盖的占位格，按格号升序（Q109）。 */
  readonly hitCells?: Readonly<Record<string, readonly number[]>>
  /** 0–2：本组第几张；敌方单次行动为 0。 */
  readonly position: number
  /** 0 普通、1 独奏、2 三连、3 独奏且三连。 */
  readonly combo: number
  /** 秘技连位：连续的第几张（0 起），不连续时为 −1。 */
  readonly chain: number
  /** 接力带来的伤害加成（小数）。 */
  readonly relayDamage: number
  /** 推演模式：随机项取期望、不消耗随机数（Q96 搜索式 AI）。 */
  readonly expected: boolean
}

/** 给界面播放的事实记录（只留最近一次提交的）。 */
export type LogEntry =
  | FormulaTrace
  | { readonly t: 'turn'; readonly turn: number }
  | { readonly t: 'deal'; readonly hand: readonly HandCard[] }
  | { readonly t: 'redraw'; readonly hand: readonly HandCard[] }
  | { readonly t: 'combo'; readonly solo: boolean; readonly trio?: CardKind }
  | { readonly t: 'relay'; readonly from: string; readonly to: string }
  | { readonly t: 'act'; readonly actor: string; readonly kind: CurrentAttack['kind']; readonly direction?: PierceDirection; readonly targets: readonly string[] }
  | { readonly t: 'skill'; readonly unit: string; readonly skill: string; readonly targets: readonly string[] }
  | { readonly t: 'haste'; readonly unit: string; readonly amount: number }
  /** 被动能力在某个事件点触发（Q105：演出里提示其名称）。 */
  | { readonly t: 'passive'; readonly unit: string; readonly passive: string }
  | { readonly t: 'damage'; readonly target: string; readonly amount: number; readonly source?: 'poison' | 'self'; readonly crit?: boolean; readonly absorbed?: number }
  | { readonly t: 'miss'; readonly target: string }
  | { readonly t: 'status'; readonly unit: string; readonly statuses: readonly Status[] }
  /** 异常或减益没有落上：概率没过、某异常无效、一次性的无效、减益反射。 */
  | { readonly t: 'resist'; readonly unit: string; readonly kind: string; readonly by?: 'immune' | 'guard' | 'reflect' }
  | { readonly t: 'skip'; readonly unit: string }
  | { readonly t: 'evade'; readonly target: string }
  | { readonly t: 'provoke'; readonly unit: string }
  | { readonly t: 'protect'; readonly protector: string; readonly protected: string }
  | { readonly t: 'endure'; readonly unit: string }
  | { readonly t: 'survive'; readonly unit: string }
  | { readonly t: 'heal'; readonly unit: string; readonly amount: number }
  | { readonly t: 'revive'; readonly unit: string; readonly hp: number }
  | { readonly t: 'mp'; readonly unit: string; readonly mp10: number }
  | { readonly t: 'stacks'; readonly unit: string; readonly stacks: number }
  | { readonly t: 'down'; readonly unit: string }
  | { readonly t: 'outcome'; readonly outcome: 'win' | 'lose' | 'complete' }

/** 供场景评价使用的真实提交统计；不包含推演的虚拟结果（Q111）。 */
export interface BattleStats {
  damage: number
  relays: number
  skills: number
  finishers: number
  avatars: number
  readonly teamSize: number
}

export interface PackState {
  readonly format: 1
  /** 我方的回合计数（界面显示的回合数）。 */
  turn: number
  /** 敌方的回合计数：一起结算时与 turn 相同；双方分开结算时从 0 起（Q99）。 */
  enemyTurn: number
  readonly ruleset: Ruleset
  units: UnitState[]
  readonly leader?: string
  hand: HandCard[]
  /** 上一回合被选过普通卡的单位（接力算原主）与独奏的单位：下一回合发卡的优先级据此调整。 */
  previous: { owners: string[]; solo?: string }
  readonly turnLimit?: number
  readonly onTurnLimit?: 'lose' | 'complete'
  readonly allyControl?: 'auto'
  readonly background?: string
  current?: CurrentAttack
  log: LogEntry[]
  stats: BattleStats
  /** 会话内序列的模式与当前阶段；不表示可持久恢复（Q111）。 */
  sequence?: { carry: SequenceCarry; participation: SequenceParticipation; stage?: string; used: string[] }
  outcome?: 'win' | 'lose' | 'complete'
}

export interface Lookup {
  unit(ref: string): UnitData | undefined
  ruleset(ref: string): Ruleset | undefined
  formation(ref: string): FormationData | undefined
}

const coefficient = (f: { value: number; growth?: number }, level: number) => f.value + (f.growth ?? 0) * (level - 1)

/** 按遭遇开局（不含发牌：第一手由规则在开局后的首次结算前发）。缺单位、规则表或阵形即报错。 */
export function setupState(encounter: EncounterData, lookup: Lookup, growth?: ReadonlyMap<string, UnitData>): PackState {
  const ruleset = lookup.ruleset(encounter.ruleset)
  if (!ruleset) throw new Error(`规则表不存在：${encounter.ruleset}`)
  const formation = encounter.formation === undefined ? undefined : lookup.formation(encounter.formation)
  if (encounter.formation !== undefined && !formation) throw new Error(`阵形不存在：${encounter.formation}`)
  const build = (side: Side, prefix: string) => (entry: EncounterData['allies'][number], index: number): UnitState => {
    const base = lookup.unit(entry.unit)
    const data = side === 'ally' ? growth?.get(entry.unit) ?? base : base
    if (!data) throw new Error(`单位不存在：${entry.unit}`)
    if (side === 'ally' && data.skills?.some(skill => skill.growth !== undefined) && !growth?.has(entry.unit)) throw new Error(`主动技能养成绑定尚未解析：${entry.unit}`)
    if (!ruleset.roles[data.role]) throw new Error(`规则表没有单位类型：${data.role}`)
    const bonus = side === 'ally' ? formation?.cells[String(entry.cell)] : undefined
    const level = data.finisher?.level ?? 1
    return {
      id: `${prefix}${index}`,
      side,
      ref: entry.unit,
      name: data.name,
      element: data.element,
      elementalBoost: data.elementalBoost === true,
      role: data.role,
      cell: entry.cell,
      cells: [...(entry.cells ?? [entry.cell])].sort((a, b) => a - b),
      hp: data.hp,
      maxHp: data.hp,
      atk: Math.round(data.atk * (1 + (bonus?.atk ?? 0))),
      def: Math.round(data.def * (1 + (bonus?.def ?? 0))),
      cellDef: { ...(entry.cellDef ?? {}) },
      mp10: Math.min(Math.round(ruleset.mp.cap[level >= 5 ? 1 : 0] * 10), Math.max(0, Math.round((entry.initialMp ?? data.initialMp ?? 0) * 10))),
      mpCap10: Math.round(ruleset.mp.cap[level >= 5 ? 1 : 0] * 10),
      stacks: 0,
      gauge: 0,
      cards: data.cards.map((c) => ({ ...c })),
      cardBonus: { ...(data.cardBonus ?? {}) },
      ...(data.finisher ? { finisher: { coefficient: coefficient(data.finisher, level), range: data.finisher.range, effects: structuredClone(data.finisher.effects ?? []) } } : {}),
      ...(data.avatar ? { avatar: { coefficient: coefficient(data.avatar, 5), range: data.avatar.range, effects: structuredClone(data.avatar.effects ?? []) } } : {}),
      relayDamage: data.relay?.damage ?? 0,
      relayEffects: structuredClone(data.relay?.effects ?? []),
      skills: (data.skills ?? []).map(({ growth: _growth, ...skill }) => ({
        ...structuredClone(skill),
        remaining: skill.opening === 'ruleset' && ruleset.cooldown?.initial === 'half'
          ? side === 'enemy' && ruleset.status.settle === 'split' ? 'pending' as const : Math.floor(skill.cooldown / 2)
          : 0,
      })),
      passives: structuredClone(data.passives ?? []),
      statuses: [],
      tags: [...(data.tags ?? [])],
      level: data.level ?? 1,
      ...(data.portrait ? { portrait: data.portrait } : {}),
    }
  }
  const allies = encounter.allies.map(build('ally', 'a'))
  const enemies = encounter.enemies.map(build('enemy', 'e'))
  const leader = encounter.allies.findIndex((a) => a.leader)
  return {
    format: 1,
    turn: 0,
    enemyTurn: 0,
    ruleset: structuredClone(ruleset),
    units: [...allies, ...enemies],
    ...(leader >= 0 ? { leader: `a${leader}` } : {}),
    hand: [],
    previous: { owners: [] },
    ...(encounter.turnLimit !== undefined ? { turnLimit: encounter.turnLimit } : {}),
    ...(encounter.onTurnLimit !== undefined ? { onTurnLimit: encounter.onTurnLimit } : {}),
    ...(encounter.allyControl === 'auto' ? { allyControl: 'auto' as const } : {}),
    ...(encounter.background !== undefined ? { background: encounter.background } : {}),
    log: [],
    stats: { damage: 0, relays: 0, skills: 0, finishers: 0, avatars: 0, teamSize: allies.length },
  }
}

export const alive = (u: UnitState) => u.hp > 0
export const unitOf = (state: PackState, id: string) => state.units.find((u) => u.id === id)
export const sideOf = (state: PackState, side: Side) => state.units.filter((u) => u.side === side && alive(u))
