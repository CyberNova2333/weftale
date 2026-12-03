// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置战斗包的数据（设计文稿附录 D Q96，doc-v1.86.0；草案「Battle 纵切片」§3、§4、§6）：单位、规则表、阵形、遭遇的形状与逐项校验。
// 内置战斗包使用中性机制名称（Q96、§11）；所有倍率、档位与上下限都在规则表里，代码只认表里的数。
// 校验函数是纯函数，合格返回 undefined，否则返回第一条原因；registry 据此逐条拒绝。
// S2（Q99）：秘技、化身技与接力带附带效果（词表见 effects.ts），规则表增 status 块与 ai.status 权重。
// S5 首批（Q109）：敌方多格占位、逐格绝对防御与规则表 modifiers；Q111 增加 C2、场景属性与限回合结果。
// 省略新增字段时保持单格、首回合可用与原数值。
import { AI_GROUPS, validateEffects, type AiGroup, type Effect } from './effects'

/** 行动卡的三种类型（聚能／贯穿／蓄势）。 */
export const CARD_KINDS = ['gather', 'pierce', 'build'] as const
export type CardKind = typeof CARD_KINDS[number]
/** 贯穿的方向：横、纵、斜、反斜（接力时斜等同横、反斜等同纵）。 */
export const PIERCE_DIRECTIONS = ['row', 'column', 'slash', 'backslash'] as const
export type PierceDirection = typeof PIERCE_DIRECTIONS[number]
/** 六种属性；火克木、木克水、水克火，光暗互克，无属性不克也不被克。 */
export const ELEMENTS = ['fire', 'water', 'wood', 'light', 'dark', 'none'] as const
export type Element = typeof ELEMENTS[number]
/** 秘技与化身技的范围。 */
export const RANGES = ['single', 'row', 'column', 'all'] as const
export type Range = typeof RANGES[number]
export const SKILL_TARGETS = ['self', 'target', 'targets', 'allies', 'enemies'] as const
export type SkillTarget = typeof SKILL_TARGETS[number]
export const PASSIVE_TRIGGERS = ['battle-start', 'before-action', 'after-action', 'round-end', 'on-damaged', 'on-down', 'on-kill'] as const
export type PassiveTrigger = typeof PASSIVE_TRIGGERS[number]

export interface Card {
  readonly kind: CardKind
  /** 只有贯穿卡有方向。 */
  readonly direction?: PierceDirection
}

export interface Finisher {
  /** 基础系数＝效果值＋成长值×（等级−1）。 */
  readonly value: number
  readonly growth?: number
  readonly range: Range
  /** 附带效果（Q99）。 */
  readonly effects?: readonly Effect[]
}

export interface ActiveSkillGrowth {
  readonly target: string
  readonly skill: string
  readonly levels: Readonly<Record<string, { readonly cooldown: number; readonly effects: readonly Effect[] }>>
}

export interface ActiveSkill {
  readonly id: string
  /** 显示名（Q105；不写时界面显示 id）。 */
  readonly name?: string
  /** 冷却归零后可在选卡前使用；使用后恢复到此值。 */
  readonly cooldown: number
  /** 开场是否服从规则表的冷却例外；缺省 ready，保持 Q103（Q111）。 */
  readonly opening?: 'ready' | 'ruleset'
  readonly target: SkillTarget
  readonly effects: readonly Effect[]
  /** 我方开局按显式技能等级选表；敌方沿用静态字段（Q118）。 */
  readonly growth?: ActiveSkillGrowth
}

export interface PassiveAbility {
  readonly id: string
  /** 显示名（Q105；不写时界面显示 id）。 */
  readonly name?: string
  readonly trigger: PassiveTrigger
  readonly effects: readonly Effect[]
}

export interface UnitData {
  readonly name: string
  readonly element: Element
  /** 克制时使用规则表的属性强化完整系数；缺省 false（Q111）。 */
  readonly elementalBoost?: boolean
  /** 单位类型：决定攻击与受击的 MP 率（规则表 roles）。 */
  readonly role: string
  readonly hp: number
  readonly atk: number
  readonly def: number
  /** 开场 MP，单位为 MP 点数；遭遇可覆写。 */
  readonly initialMp?: number
  /** 五张行动卡。 */
  readonly cards: readonly Card[]
  /** 卡型素材加成（小数，缺省 0）。 */
  readonly cardBonus?: Readonly<Partial<Record<CardKind, number>>>
  /** 秘技；等级 1–5，满级后 MP 上限提高、可解放化身技。 */
  readonly finisher?: Finisher & { readonly level: number }
  /** 化身技：存在即视为已解放（须秘技满级）。 */
  readonly avatar?: Finisher
  /** 接力：给接收方的这一张卡的伤害加成（小数），以及接力成立时生效的附带效果（Q99）。 */
  readonly relay?: { readonly damage?: number; readonly effects?: readonly Effect[] }
  /** 战场立绘（assets/<ns>/ 下的图片 VPath）。 */
  readonly portrait?: string
  /** 标签（Q100：「对带某标签的敌人伤害上升」按它判断，具体标签由数据包定义）。 */
  readonly tags?: readonly string[]
  /** 等级（Q100：单人复活先比等级；缺省 1）。 */
  readonly level?: number
  /** 单位内联的主动技能与被动能力（Q101、Q102）。 */
  readonly skills?: readonly ActiveSkill[]
  readonly passives?: readonly PassiveAbility[]
}

export interface FormationData {
  /** 3×3 格（0–8，从上到下、从左到右）上的加成；攻防为独立系数（小数）。 */
  readonly cells: Readonly<Record<string, { readonly atk?: number; readonly def?: number }>>
}

export interface EncounterSide {
  readonly unit: string
  /** 核心格：0–8。 */
  readonly cell: number
  /** 敌方多格单位的全部占位，须包含核心格（Q109）。 */
  readonly cells?: readonly number[]
  /** 逐格绝对防御；未写的占位使用单位基础防御（Q109）。 */
  readonly cellDef?: Readonly<Record<string, number>>
  readonly leader?: boolean
  /** 覆写单位的开场 MP（Q101）。 */
  readonly initialMp?: number
}

/** registry battle:encounters 条目的 data（由内置包校验）。 */
export interface EncounterData {
  readonly ruleset: string
  readonly allies: readonly EncounterSide[]
  readonly enemies: readonly EncounterSide[]
  readonly formation?: string
  /** 战斗背景（assets/<ns>/ 下的图片 VPath）。 */
  readonly background?: string
  /** 已允许的回合用完后按 onTurnLimit 结束；缺省不限。 */
  readonly turnLimit?: number
  /** 回合上限的结果；缺省 lose（Q111）。 */
  readonly onTurnLimit?: 'lose' | 'complete'
  /** 我方是否由 AI 自动提交整组出卡；缺省 manual（Q111）。 */
  readonly allyControl?: 'manual' | 'auto'
  /** 可选奖励条目（Q115）；由通用结算层读取，不参与战斗数值。 */
  readonly reward?: string
}

/** 规则表：§4 涉及的全部数值。 */
export interface Ruleset {
  readonly damage: {
    /** 基础伤害＝有效 ATK − 有效 DEF / defDivisor。 */
    readonly defDivisor: number
    /** 基础伤害乘系数前的下限。 */
    readonly baseMin: number
    /** 理论伤害（随机浮动前）的下限。 */
    readonly theoreticalMin: number
    readonly max: number
    /** 随机浮动的上下界。 */
    readonly variance: readonly [number, number]
  }
  /** 卡型基础系数：[无三连无独奏, 独奏, 三连, 独奏且三连]。 */
  readonly cardBase: Readonly<Record<CardKind, readonly [number, number, number, number]>>
  /** 贯穿在第 1／2／3 张时的位置系数。 */
  readonly piercePosition: readonly [number, number, number]
  readonly build: {
    readonly maxStacks: number
    /** 蓄势后伤害倍率的上限。 */
    readonly damageCap: number
    /** 第 n 层（下标 n−1）时聚能伤害、贯穿伤害与聚能 MP 的倍率。 */
    readonly gatherDamage: readonly number[]
    readonly pierceDamage: readonly number[]
    readonly gatherMp: readonly number[]
    /** 蓄势三连额外增加的层数。 */
    readonly trioStacks: number
  }
  readonly mp: {
    /** 单卡基础 MP。 */
    readonly base: Readonly<Record<CardKind, number>>
    /** 第 1／2／3 张的格位加成。 */
    readonly position: readonly [number, number, number]
    /** 第一张是聚能时每张都加的 MP。 */
    readonly leadGather: number
    /** 单次受击的基础 MP。 */
    readonly hit: number
    /** 聚能三连给全员的固定 MP。 */
    readonly gatherTrio: number
    /** 秘技未满级与满级时的 MP 上限。 */
    readonly cap: readonly [number, number]
    readonly finisherCost: number
    readonly avatarCost: number
  }
  /** 单位类型 → 攻击与受击 MP 率。 */
  readonly roles: Readonly<Record<string, { readonly attack: number; readonly hit: number }>>
  readonly element: {
    readonly advantage: number
    readonly disadvantage: number
    /** 其他关系且攻击方非无属性；缺省 1（Q111）。 */
    readonly neutral?: number
    /** 攻击方为无属性；缺省 1（Q111）。 */
    readonly none?: number
    /** 属性强化且克制时的完整系数；缺省沿用 advantage（Q111）。 */
    readonly boostedAdvantage?: number
  }
  /** 规则表级别的场景修正；未写项均为 1，不新增场景插件（Q109、Q111）。 */
  readonly modifiers?: {
    readonly damage?: { readonly card?: number; readonly finisher?: number; readonly built?: number; readonly extra?: number }
    readonly mp?: { readonly attack?: number; readonly hit?: number }
  }
  /** opening=ruleset 的主动技能如何初始化；整块缺省为 ready（Q111）。 */
  readonly cooldown?: { readonly initial: 'ready' | 'half' }
  /** 秘技、化身技连续出时第 1／2／3 张的连位加成。 */
  readonly finisherChain: readonly [number, number, number]
  readonly deal: {
    readonly hand: number
    readonly owners: number
    readonly priority: number
    /** 队长的优先级 +1 判定概率。 */
    readonly leaderChance: number
  }
  /** 接力槽满几格可接力。 */
  readonly relayGauge: number
  /** 增减益与异常状态的数值（Q99）。 */
  readonly status: {
    /** 回合结算时机：together 双方出手完毕后一起结算；split 双方分开结算，一方出手完毕后由对方先结算。 */
    readonly settle: 'together' | 'split'
    /** 12 类增减益同种叠加后的下限与上限（小数）。 */
    readonly cap: readonly [number, number]
    /** 卡型弱体、属性弱体、通用加伤系数各自的区间。 */
    readonly cardWeak: readonly [number, number]
    readonly elementWeak: readonly [number, number]
    readonly general: readonly [number, number]
    /** HP 低于最大 HP 的这一比例为濒死。 */
    readonly dying: number
    /** 毒系各自的掉血比例、合计比例上限与单次掉血上限。 */
    readonly poison: Readonly<Record<'poison' | 'burn' | 'curse', number>>
    readonly poisonCap: number
    readonly poisonMax: number
    /** 雾系各自的 miss 概率。 */
    readonly miss: Readonly<Record<'fog' | 'darkness' | 'illusion', number>>
    /** 中高级异常使来自不利属性的伤害上升的倍率。 */
    readonly exposed: number
    /** 受伤害上升合计的上限。 */
    readonly damageTakenMax: number
    /** 暴击（Q100）：通用加伤系数不超过 1 时乘 multiply，超过 1 时加 add。 */
    readonly crit: { readonly multiply: number; readonly add: number }
  }
  /** 搜索式 AI 的评估权重（Q96）；status 为施加的增减益与异常各组的价值（Q99）。 */
  readonly ai: {
    readonly kill: number
    readonly damage: number
    readonly threat: number
    readonly mp: number
    readonly status: Readonly<Record<AiGroup, number>>
  }
}

type Problem = string | undefined
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const finite = (v: unknown, min = -Infinity, max = Infinity): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const int = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max
const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const LOCAL_NAME = /^[a-z][a-z0-9-]{0,31}$/
const displayName = (v: unknown) => typeof v === 'string' && v.trim() !== '' && v.length <= 32
const VPATH = /^assets\/[a-z0-9][a-z0-9_.-]{0,63}\/[^\s\\]+\.(png|webp|jpg|jpeg)$/
const only = (v: Record<string, unknown>, keys: readonly string[], label: string): Problem => {
  for (const k of Object.keys(v)) if (!keys.includes(k)) return `${label} 不认识的字段：${k}`
  return undefined
}
const numbers = (v: unknown, length: number | undefined, label: string, min = 0, max = 1e6): Problem => {
  if (!Array.isArray(v) || (length !== undefined && v.length !== length) || v.length === 0) return `${label} 须为${length ?? '非空'}项的数组`
  return v.every((n) => finite(n, min, max)) ? undefined : `${label} 的每项须为 ${min}–${max} 的数`
}

function validateFinisher(v: unknown, label: string, withLevel: boolean): Problem {
  if (!isObject(v)) return `${label} 须为对象`
  const bad = only(v, withLevel ? ['value', 'growth', 'range', 'effects', 'level'] : ['value', 'growth', 'range', 'effects'], label)
  if (bad) return bad
  if (!finite(v.value, 0, 1000)) return `${label}.value 须为 0–1000 的数`
  if (v.growth !== undefined && !finite(v.growth, 0, 1000)) return `${label}.growth 须为 0–1000 的数`
  if (!RANGES.includes(v.range as Range)) return `${label}.range 只取 ${RANGES.join('／')}`
  if (withLevel && !int(v.level, 1, 5)) return `${label}.level 须为 1–5 的整数`
  return v.effects === undefined ? undefined : validateEffects(v.effects, `${label}.effects`, 'finisher')
}

function validateSkill(v: unknown, label: string): Problem {
  if (!isObject(v)) return `${label} 须为对象`
  const bad = only(v, ['id', 'name', 'cooldown', 'opening', 'target', 'effects', 'growth'], label)
  if (bad) return bad
  if (typeof v.id !== 'string' || !LOCAL_NAME.test(v.id)) return `${label}.id 须为小写本地标识`
  if (v.name !== undefined && !displayName(v.name)) return `${label}.name 须为 1–32 字的文本`
  if (!int(v.cooldown, 0, 99)) return `${label}.cooldown 须为 0–99 的整数`
  if (v.opening !== undefined && v.opening !== 'ready' && v.opening !== 'ruleset') return `${label}.opening 只取 ready／ruleset`
  if (!SKILL_TARGETS.includes(v.target as SkillTarget)) return `${label}.target 只取 ${SKILL_TARGETS.join('／')}`
  const p = validateEffects(v.effects, `${label}.effects`, 'skill')
  if (p) return p
  if (v.growth === undefined) return undefined
  const growth = v.growth
  if (!isObject(growth)) return `${label}.growth 须为对象`
  const extra = only(growth, ['target', 'skill', 'levels'], `${label}.growth`)
  if (extra) return extra
  for (const key of ['target', 'skill']) if (typeof growth[key] !== 'string' || !REF.test(growth[key])) return `${label}.growth.${key} 须为带命名空间的 ID`
  if (!isObject(growth.levels) || Object.keys(growth.levels).length === 0) return `${label}.growth.levels 须为非空等级表`
  const rows = Object.entries(growth.levels)
  for (const [level, row] of rows) {
    if (!/^[1-9]\d*$/.test(level) || !Number.isSafeInteger(Number(level)) || Number(level) > rows.length) return `${label}.growth.levels 须从 1 起连续，使用规范的正整数键`
    if (!isObject(row)) return `${label}.growth.levels.${level} 须为对象`
    const problem = only(row, ['cooldown', 'effects'], `${label}.growth.levels.${level}`)
    if (problem) return problem
    if (!int(row.cooldown, 0, 99)) return `${label}.growth.levels.${level}.cooldown 须为 0–99 的整数`
    const effects = validateEffects(row.effects, `${label}.growth.levels.${level}.effects`, 'skill')
    if (effects) return effects
  }
  return undefined
}

export function validatePassive(v: unknown, label: string): Problem {
  if (!isObject(v)) return `${label} 须为对象`
  const bad = only(v, ['id', 'name', 'trigger', 'effects'], label)
  if (bad) return bad
  if (typeof v.id !== 'string' || !LOCAL_NAME.test(v.id)) return `${label}.id 须为小写本地标识`
  if (v.name !== undefined && !displayName(v.name)) return `${label}.name 须为 1–32 字的文本`
  if (!PASSIVE_TRIGGERS.includes(v.trigger as PassiveTrigger)) return `${label}.trigger 只取 ${PASSIVE_TRIGGERS.join('／')}`
  return validateEffects(v.effects, `${label}.effects`, 'passive')
}

/** registry battle:units 的条目校验。 */
export function validateUnit(value: unknown): Problem {
  if (!isObject(value)) return '单位须为对象'
  const bad = only(value, ['name', 'element', 'elementalBoost', 'role', 'hp', 'atk', 'def', 'initialMp', 'cards', 'cardBonus', 'finisher', 'avatar', 'relay', 'portrait', 'tags', 'level', 'skills', 'passives'], '单位')
  if (bad) return bad
  if (typeof value.name !== 'string' || value.name.trim() === '' || value.name.length > 64) return '单位名须为 1–64 字的文本'
  if (!ELEMENTS.includes(value.element as Element)) return `属性只取 ${ELEMENTS.join('／')}`
  if (value.elementalBoost !== undefined && typeof value.elementalBoost !== 'boolean') return 'elementalBoost 只能是布尔值'
  if (typeof value.role !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(value.role)) return '单位类型须为小写标识'
  for (const k of ['hp', 'atk', 'def'] as const) if (!int(value[k], k === 'hp' ? 1 : 0, 99_999_999)) return `${k} 须为整数`
  if (value.initialMp !== undefined && !finite(value.initialMp, 0, 1000)) return 'initialMp 须为 0–1000 的 MP'
  if (!Array.isArray(value.cards) || value.cards.length !== 5) return '行动卡须为 5 张'
  for (const [i, c] of value.cards.entries()) {
    if (!isObject(c)) return `cards[${i}] 须为对象`
    const extra = only(c, ['kind', 'direction'], `cards[${i}]`)
    if (extra) return extra
    if (!CARD_KINDS.includes(c.kind as CardKind)) return `cards[${i}].kind 只取 ${CARD_KINDS.join('／')}`
    if (c.kind === 'pierce' ? !PIERCE_DIRECTIONS.includes(c.direction as PierceDirection) : c.direction !== undefined) {
      return `cards[${i}].direction 只用于贯穿卡，取 ${PIERCE_DIRECTIONS.join('／')}`
    }
  }
  if (value.cardBonus !== undefined) {
    if (!isObject(value.cardBonus)) return 'cardBonus 须为对象'
    for (const [k, n] of Object.entries(value.cardBonus)) {
      if (!CARD_KINDS.includes(k as CardKind) || !finite(n, 0, 10)) return `cardBonus.${k} 不合格`
    }
  }
  if (value.finisher !== undefined) {
    const p = validateFinisher(value.finisher, 'finisher', true)
    if (p) return p
  }
  if (value.avatar !== undefined) {
    const p = validateFinisher(value.avatar, 'avatar', false)
    if (p) return p
    if (!isObject(value.finisher) || value.finisher.level !== 5) return '化身技须在秘技满级（5 级）时才可解放'
  }
  if (value.relay !== undefined) {
    if (!isObject(value.relay)) return 'relay 须为对象'
    const extra = only(value.relay, ['damage', 'effects'], 'relay')
    if (extra) return extra
    if (value.relay.damage !== undefined && !finite(value.relay.damage, 0, 10)) return 'relay.damage 须为 0–10 的数'
    if (value.relay.effects !== undefined) {
      const p = validateEffects(value.relay.effects, 'relay.effects', 'relay')
      if (p) return p
    }
  }
  if (value.portrait !== undefined && !(typeof value.portrait === 'string' && VPATH.test(value.portrait))) return 'portrait 须为 assets/<ns>/ 下的图片'
  if (value.tags !== undefined) {
    if (!Array.isArray(value.tags) || value.tags.length > 16 || !value.tags.every((t) => typeof t === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(t))) return 'tags 须为至多 16 个小写标识'
    if (new Set(value.tags).size !== value.tags.length) return 'tags 不能重复'
  }
  if (value.level !== undefined && !int(value.level, 1, 999)) return 'level 须为 1–999 的整数'
  if (value.skills !== undefined) {
    if (!Array.isArray(value.skills) || value.skills.length > 16) return 'skills 须为至多 16 项的数组'
    const ids = new Set<string>()
    for (const [i, skill] of value.skills.entries()) {
      const p = validateSkill(skill, `skills[${i}]`)
      if (p) return p
      const id = (skill as Record<string, unknown>).id as string
      if (ids.has(id)) return `skills 不能重复：${id}`
      ids.add(id)
    }
  }
  if (value.passives !== undefined) {
    if (!Array.isArray(value.passives) || value.passives.length > 16) return 'passives 须为至多 16 项的数组'
    const ids = new Set<string>()
    for (const [i, passive] of value.passives.entries()) {
      const p = validatePassive(passive, `passives[${i}]`)
      if (p) return p
      const id = (passive as Record<string, unknown>).id as string
      if (ids.has(id)) return `passives 不能重复：${id}`
      ids.add(id)
    }
  }
  return undefined
}

/** registry battle:formations 的条目校验。 */
export function validateFormation(value: unknown): Problem {
  if (!isObject(value)) return '阵形须为对象'
  const bad = only(value, ['cells'], '阵形')
  if (bad) return bad
  if (!isObject(value.cells)) return '阵形 cells 须为对象'
  for (const [k, cell] of Object.entries(value.cells)) {
    if (!/^[0-8]$/.test(k)) return `阵形格号须为 0–8：${k}`
    if (!isObject(cell)) return `阵形格 ${k} 须为对象`
    const extra = only(cell, ['atk', 'def'], `阵形格 ${k}`)
    if (extra) return extra
    for (const s of ['atk', 'def'] as const) if (cell[s] !== undefined && !finite(cell[s], -0.95, 10)) return `阵形格 ${k}.${s} 须为 −0.95–10 的数`
  }
  return undefined
}

function validateSide(v: unknown, label: 'allies' | 'enemies'): Problem {
  if (!Array.isArray(v) || v.length === 0 || v.length > 9) return `${label} 须为 1–9 个单位`
  const occupied = new Set<number>()
  let leaders = 0
  for (const [i, s] of v.entries()) {
    if (!isObject(s)) return `${label}[${i}] 须为对象`
    const extra = only(s, ['unit', 'cell', 'cells', 'cellDef', 'leader', 'initialMp'], `${label}[${i}]`)
    if (extra) return extra
    if (typeof s.unit !== 'string' || !REF.test(s.unit)) return `${label}[${i}].unit 须为 <ns>:<名>`
    if (!int(s.cell, 0, 8)) return `${label}[${i}].cell 须为 0–8`
    if (s.cells !== undefined && label === 'allies') return '本期我方不得声明多格占位'
    if (s.cells !== undefined && (!Array.isArray(s.cells) || s.cells.length === 0 || !s.cells.every((cell) => int(cell, 0, 8)))) return `${label}[${i}].cells 须为 0–8 的非空数组`
    const cells = (s.cells as number[] | undefined) ?? [s.cell as number]
    if (new Set(cells).size !== cells.length) return `${label}[${i}].cells 不得重复`
    if (!cells.includes(s.cell as number)) return `${label}[${i}].cells 须包含核心格 ${s.cell}`
    for (const cell of cells) {
      if (occupied.has(cell)) return `${label} 的站位重复：${cell}`
      occupied.add(cell)
    }
    if (s.cellDef !== undefined) {
      if (label === 'allies') return '本期我方不得声明逐格防御'
      if (!isObject(s.cellDef)) return `${label}[${i}].cellDef 须为对象`
      for (const [key, def] of Object.entries(s.cellDef)) {
        if (!/^[0-8]$/.test(key) || !cells.includes(Number(key))) return `${label}[${i}].cellDef 只能覆盖本次占位`
        if (!int(def, 0, 99_999_999)) return `${label}[${i}].cellDef.${key} 须为非负整数`
      }
    }
    if (s.leader !== undefined && s.leader !== true) return `${label}[${i}].leader 只能写 true`
    if (s.initialMp !== undefined && !finite(s.initialMp, 0, 1000)) return `${label}[${i}].initialMp 须为 0–1000 的 MP`
    if (s.leader) leaders++
  }
  return leaders > 1 ? `${label} 至多一位队长` : undefined
}

/** battle:encounters 条目里内置包的 data 校验。 */
export function validateEncounterData(value: unknown): Problem {
  if (!isObject(value)) return '遭遇数据须为对象'
  const bad = only(value, ['ruleset', 'allies', 'enemies', 'formation', 'background', 'turnLimit', 'onTurnLimit', 'allyControl', 'reward'], '遭遇')
  if (bad) return bad
  if (typeof value.ruleset !== 'string' || !REF.test(value.ruleset)) return 'ruleset 须为 <ns>:<名>'
  const allies = validateSide(value.allies, 'allies')
  if (allies) return allies
  if ((value.allies as unknown[]).length > 5) return '我方至多 5 人'
  const enemies = validateSide(value.enemies, 'enemies')
  if (enemies) return enemies
  if (value.formation !== undefined && !(typeof value.formation === 'string' && REF.test(value.formation))) return 'formation 须为 <ns>:<名>'
  if (value.background !== undefined && !(typeof value.background === 'string' && VPATH.test(value.background))) return 'background 须为 assets/<ns>/ 下的图片'
  if (value.turnLimit !== undefined && !int(value.turnLimit, 1, 999)) return 'turnLimit 须为 1–999 的整数'
  if (value.onTurnLimit !== undefined && value.onTurnLimit !== 'lose' && value.onTurnLimit !== 'complete') return 'onTurnLimit 只取 lose／complete'
  if (value.allyControl !== undefined && value.allyControl !== 'manual' && value.allyControl !== 'auto') return 'allyControl 只取 manual／auto'
  if (value.reward !== undefined && (typeof value.reward !== 'string' || !REF.test(value.reward))) return 'reward 须为 <ns>:<名>'
  return undefined
}

/** registry battle:rulesets 的条目校验。 */
export function validateRuleset(value: unknown): Problem {
  if (!isObject(value)) return '规则表须为对象'
  const keys = ['damage', 'cardBase', 'piercePosition', 'build', 'mp', 'roles', 'element', 'modifiers', 'cooldown', 'finisherChain', 'deal', 'relayGauge', 'status', 'ai']
  const bad = only(value, keys, '规则表')
  if (bad) return bad
  for (const k of keys) if (k !== 'modifiers' && k !== 'cooldown' && value[k] === undefined) return `规则表缺少 ${k}`
  const d = value.damage
  if (!isObject(d)) return 'damage 须为对象'
  if (!finite(d.defDivisor, 0.01, 1000) || !finite(d.baseMin, 0) || !finite(d.theoreticalMin, 0) || !finite(d.max, 1)) return 'damage 的数值不合格'
  const variance = numbers(d.variance, 2, 'damage.variance', 0, 10)
  if (variance) return variance
  if ((d.variance as number[])[0]! > (d.variance as number[])[1]!) return 'damage.variance 须下界不大于上界'
  if (!isObject(value.cardBase)) return 'cardBase 须为对象'
  for (const k of CARD_KINDS) {
    const p = numbers(value.cardBase[k], 4, `cardBase.${k}`, 0, 100)
    if (p) return p
  }
  const pos = numbers(value.piercePosition, 3, 'piercePosition', 0, 100)
  if (pos) return pos
  const b = value.build
  if (!isObject(b)) return 'build 须为对象'
  if (!int(b.maxStacks, 1, 99) || !finite(b.damageCap, 1, 1000) || !int(b.trioStacks, 0, 99)) return 'build 的数值不合格'
  for (const t of ['gatherDamage', 'pierceDamage', 'gatherMp'] as const) {
    const p = numbers(b[t], b.maxStacks as number, `build.${t}`, 0, 1000)
    if (p) return p
  }
  const mp = value.mp
  if (!isObject(mp)) return 'mp 须为对象'
  if (!isObject(mp.base) || !CARD_KINDS.every((k) => finite((mp.base as Record<string, unknown>)[k], 0, 1000))) return 'mp.base 须给出三种卡的数'
  for (const [k, len] of [['position', 3], ['cap', 2]] as const) {
    const p = numbers(mp[k], len, `mp.${k}`, 0, 10000)
    if (p) return p
  }
  for (const k of ['leadGather', 'hit', 'gatherTrio', 'finisherCost', 'avatarCost'] as const) if (!finite(mp[k], 0, 10000)) return `mp.${k} 须为数`
  if (!isObject(value.roles) || Object.keys(value.roles).length === 0) return 'roles 须至少一种单位类型'
  for (const [k, r] of Object.entries(value.roles)) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(k) || !isObject(r) || !finite(r.attack, 0, 10) || !finite(r.hit, 0, 10)) return `roles.${k} 不合格`
  }
  const el = value.element
  if (!isObject(el) || !finite(el.advantage, 0, 100) || !finite(el.disadvantage, 0, 100)) return 'element 须给出克制与被克倍率'
  const extraElement = only(el, ['advantage', 'disadvantage', 'neutral', 'none', 'boostedAdvantage'], 'element')
  if (extraElement) return extraElement
  for (const key of ['neutral', 'none', 'boostedAdvantage']) if (el[key] !== undefined && !finite(el[key], 0, 100)) return `element.${key} 须为 0–100 的数`
  const modifiers = value.modifiers
  if (modifiers !== undefined) {
    if (!isObject(modifiers)) return 'modifiers 须为对象'
    const extra = only(modifiers, ['damage', 'mp'], 'modifiers')
    if (extra) return extra
    for (const [group, keys] of [['damage', ['card', 'finisher', 'built', 'extra']], ['mp', ['attack', 'hit']]] as const) {
      const rules = modifiers[group]
      if (rules === undefined) continue
      if (!isObject(rules)) return `modifiers.${group} 须为对象`
      const extraRules = only(rules, keys, `modifiers.${group}`)
      if (extraRules) return extraRules
      for (const key of keys) if (rules[key] !== undefined && !finite(rules[key], 0, 1000)) return `modifiers.${group}.${key} 须为 0–1000 的数`
    }
  }
  if (value.cooldown !== undefined) {
    if (!isObject(value.cooldown)) return 'cooldown 须为对象'
    const extra = only(value.cooldown, ['initial'], 'cooldown')
    if (extra) return extra
    if (value.cooldown.initial !== 'ready' && value.cooldown.initial !== 'half') return 'cooldown.initial 只取 ready／half'
  }
  const chain = numbers(value.finisherChain, 3, 'finisherChain', 0, 100)
  if (chain) return chain
  const deal = value.deal
  if (!isObject(deal) || !int(deal.hand, 1, 15) || !int(deal.owners, 1, 9) || !int(deal.priority, 0, 9) || !finite(deal.leaderChance, 0, 1)) return 'deal 的数值不合格'
  if (!int(value.relayGauge, 1, 99)) return 'relayGauge 须为 1–99 的整数'
  const status = validateStatusRules(value.status)
  if (status) return status
  const ai = value.ai
  if (!isObject(ai) || !(['kill', 'damage', 'threat', 'mp'] as const).every((k) => finite(ai[k], 0, 1e9))) return 'ai 须给出 kill／damage／threat／mp 四个权重'
  const extraAi = only(ai, ['kill', 'damage', 'threat', 'mp', 'status'], 'ai')
  if (extraAi) return extraAi
  if (!isObject(ai.status) || !AI_GROUPS.every((k) => finite((ai.status as Record<string, unknown>)[k], 0, 1e9))) return `ai.status 须给出 ${AI_GROUPS.join('／')} 各组的权重`
  const extraGroups = only(ai.status, AI_GROUPS, 'ai.status')
  return extraGroups
}

const range = (v: unknown, label: string, min: number, max: number): Problem => {
  const p = numbers(v, 2, label, min, max)
  if (p) return p
  return (v as number[])[0]! > (v as number[])[1]! ? `${label} 须下界不大于上界` : undefined
}

function validateStatusRules(s: unknown): Problem {
  if (!isObject(s)) return 'status 须为对象'
  const bad = only(s, ['settle', 'cap', 'cardWeak', 'elementWeak', 'general', 'dying', 'poison', 'poisonCap', 'poisonMax', 'miss', 'exposed', 'damageTakenMax', 'crit'], 'status')
  if (bad) return bad
  if (s.settle !== 'together' && s.settle !== 'split') return 'status.settle 只取 together／split'
  const cap = range(s.cap, 'status.cap', -1, 100)
  if (cap) return cap
  for (const k of ['cardWeak', 'elementWeak', 'general'] as const) {
    const p = range(s[k], `status.${k}`, 0, 1000)
    if (p) return p
  }
  if (!finite(s.dying, 0, 1)) return 'status.dying 须为 0–1 的数'
  if (!isObject(s.poison) || !(['poison', 'burn', 'curse'] as const).every((k) => finite((s.poison as Record<string, unknown>)[k], 0, 1))) return 'status.poison 须给出 poison／burn／curse 的掉血比例'
  if (!finite(s.poisonCap, 0, 1) || !finite(s.poisonMax, 0, 1e9)) return 'status.poisonCap／poisonMax 不合格'
  if (!isObject(s.miss) || !(['fog', 'darkness', 'illusion'] as const).every((k) => finite((s.miss as Record<string, unknown>)[k], 0, 1))) return 'status.miss 须给出 fog／darkness／illusion 的 miss 概率'
  if (!finite(s.exposed, 0, 100)) return 'status.exposed 须为 0–100 的数'
  if (!finite(s.damageTakenMax, 0, 1e9)) return 'status.damageTakenMax 须为数'
  const crit = s.crit
  if (!isObject(crit) || only(crit, ['multiply', 'add'], 'status.crit') || !finite(crit.multiply, 1, 100) || !finite(crit.add, 0, 100)) return 'status.crit 须给出 multiply（不小于 1）与 add'
  return undefined
}
