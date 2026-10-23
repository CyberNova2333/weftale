// 内置战斗包的效果词表（设计文稿附录 D Q99、Q100；依外部作品中文 Wiki「技能和状态效果列表」「状态异常」「伤害公式」
// 「技能触发机制」「MP计算公式」页）：S2 的增减益与异常状态，S3 的强化状态与辅助效果。外部作品专有叫法按 Q96 改名对照换成中性标识，
// 毒、眩晕、反击、屏障等通用说法照用。这里只有词表与形状校验（纯函数）；数值的叠加与结算在 status.ts 与 engine.ts。

import type { CardKind } from './data'

/** 增益与减益的数值项（增益 19 种、减益 16 种，同种代数叠加）。 */
export const STATS = [
  'atk', 'def',
  /** 造成伤害。 */
  'damage',
  /** 秘技伤害、化身技伤害。 */
  'finisher-damage', 'avatar-damage',
  /** 异常耐性（异常判定的概率减去它）。 */
  'resist',
  /** 聚能 MP、MP 获得量、MP 达到秘技消耗以上时的 MP 获得量。 */
  'gather-mp', 'mp-gain', 'mp-gain-high',
  /** 蓄势后伤害、贯穿伤害、蓄势卡伤害。 */
  'built-damage', 'pierce-damage', 'build-card-damage',
  /** 各属性攻击（只对该属性的单位生效，不设上下限）。 */
  'atk-fire', 'atk-water', 'atk-wood', 'atk-light', 'atk-dark',
  /** 濒死时攻击、防御（不设上下限，在同种上下限之后再加）。 */
  'dying-atk', 'dying-def',
  /** 受击方的弱体：贯穿被伤害上升、蓄势后被伤害上升、水／光／暗／木属性耐性下降（Wiki 只有这四种；不设上下限，计算时另有区间）。 */
  'pierce-taken', 'built-taken',
  'resist-water', 'resist-light', 'resist-dark', 'resist-wood',
  /** 受伤害上升：每次受到异常以外的伤害时另加的固定值（值为整数）。 */
  'damage-taken',
] as const
export type Stat = typeof STATS[number]

/** 只能作为增益出现的项。蓄势卡伤害的减益在 Wiki 里是未使用项，不收。 */
const BUFF_ONLY: readonly Stat[] = ['build-card-damage', 'mp-gain-high', 'avatar-damage', 'atk-fire', 'atk-water', 'atk-wood', 'atk-light', 'atk-dark', 'dying-atk', 'dying-def']
/** 只能作为减益出现的项：受击方的弱体与受伤害上升。叠加时取减益值之和（正数＝更容易受伤）。 */
export const WEAKNESSES: readonly Stat[] = ['pierce-taken', 'built-taken', 'resist-water', 'resist-light', 'resist-dark', 'resist-wood', 'damage-taken']
/** 同种叠加后限定在规则表 status.cap 区间内的 12 类（「伤害公式」页「Buff 和 Debuff 的叠加规则」）。 */
export const CAPPED: readonly Stat[] = ['atk', 'def', 'damage', 'gather-mp', 'pierce-damage', 'built-damage', 'finisher-damage', 'resist', 'mp-gain', 'build-card-damage', 'mp-gain-high', 'avatar-damage']

const isStat = (s: string): s is Stat => (STATS as readonly string[]).includes(s)
export const isBuffStat = (s: string): s is Stat => isStat(s) && !WEAKNESSES.includes(s)
export const isDebuffStat = (s: string): s is Stat => isStat(s) && !BUFF_ONLY.includes(s)

/** 异常状态 14 种（「状态异常」页）。 */
export const AILMENTS = [
  /** 毒系：回合结算时按最大 HP 比例掉血。 */
  'poison', 'burn', 'curse',
  /** 控制系：不能行动。 */
  'charm', 'stun', 'bind',
  /** 雾系：普通攻击按概率 miss。 */
  'fog', 'darkness', 'illusion',
  /** 封印：技能封印（随 S4 生效）、秘技封印（秘技与化身技都放不出）。 */
  'skill-seal', 'finisher-seal',
  /** 虚弱：持有的异常种类越多受到的伤害越高（取其中效果值最大者）。 */
  'weak',
  /** 回复禁止（MP 回复禁止不影响攻击时的 MP）。 */
  'no-hp-recovery', 'no-mp-recovery',
] as const
export type Ailment = typeof AILMENTS[number]

export const CONTROL: readonly Ailment[] = ['charm', 'stun', 'bind']
export const POISONS: readonly Ailment[] = ['poison', 'burn', 'curse']
export const FOGS: readonly Ailment[] = ['fog', 'darkness', 'illusion']
/** 中高级异常：来自不利属性的伤害上升。 */
export const EXPOSING: readonly Ailment[] = ['burn', 'curse', 'stun', 'bind', 'darkness', 'illusion']
/** 期间不能回复 HP 的异常（拘束、诅咒、幻惑是高级异常，另有 HP 回复禁止）。 */
export const NO_HEAL: readonly Ailment[] = ['curse', 'bind', 'illusion', 'no-hp-recovery']
/** 「攻击时按概率附加」能附加的 10 种（「技能和状态效果列表」§状态强化）。 */
export const INFLICTABLE: readonly Ailment[] = ['charm', 'stun', 'bind', 'poison', 'burn', 'curse', 'fog', 'darkness', 'illusion', 'skill-seal']
/** 「某异常无效」的 12 种。 */
export const IMMUNIZABLE: readonly Ailment[] = ['charm', 'stun', 'bind', 'poison', 'burn', 'curse', 'fog', 'darkness', 'illusion', 'skill-seal', 'finisher-seal', 'no-hp-recovery']

/**
 * 强化状态（Q100；Wiki 黄色图标那一类，未使用项不收）与各自的叠加规则（「技能触发机制」页「技能参数」）：
 * linear 线性叠加（效果值相加；非必定的逐一判定后再相加）、independent 独立判定、max 取最大概率判定一次、sum 概率求和判定一次、other 另有规则。
 * value 的单位：ratio 比例或倍率，mp 为 MP 点数，int 为整数（屏障血量、蓄势层数）；times 为可用次数（一次性）。
 */
export const ENHANCES = {
  // —— 线性叠加 ——
  /** 伤害上升、伤害削减（通用加伤里相加减）。 */
  'damage-up': { rule: 'linear', value: 'ratio' },
  'damage-cut': { rule: 'linear', value: 'ratio' },
  /** 敌方处于异常时伤害上升。 */
  'damage-up-ailing': { rule: 'linear', value: 'ratio' },
  /** 对带某标签的敌人伤害上升（外部作品的「对敌方单位伤害上升」，Q100 做成按标签）。 */
  'damage-up-tag': { rule: 'linear', value: 'ratio', tag: true },
  /** 受到聚能、贯穿、必杀（秘技与化身技）的伤害削减。 */
  'cut-gather': { rule: 'linear', value: 'ratio' },
  'cut-pierce': { rule: 'linear', value: 'ratio' },
  'cut-finisher': { rule: 'linear', value: 'ratio' },
  /** 受到某属性的伤害削减（按攻击方原本的属性，无属性一项 Wiki 未使用）。 */
  'cut-fire': { rule: 'linear', value: 'ratio' },
  'cut-water': { rule: 'linear', value: 'ratio' },
  'cut-wood': { rule: 'linear', value: 'ratio' },
  'cut-light': { rule: 'linear', value: 'ratio' },
  'cut-dark': { rule: 'linear', value: 'ratio' },
  /** 回合结算时自动回复 HP（最大 HP 的比例）、MP（点数）。 */
  'regen-hp': { rule: 'linear', value: 'ratio' },
  'regen-mp': { rule: 'linear', value: 'mp' },
  /** 被弱点属性攻击时、被攻击时另得的 MP；贯穿攻击时按打出伤害的格子数另得的 MP。 */
  'weak-hit-mp': { rule: 'linear', value: 'mp' },
  'hit-mp': { rule: 'linear', value: 'mp' },
  'pierce-mp': { rule: 'linear', value: 'mp' },
  // —— 独立判定 ——
  'ignore-def': { rule: 'independent' },
  /** 反击、追击：value 为系数（多条同时通过取最大）。 */
  'counter': { rule: 'independent', value: 'ratio' },
  'chase': { rule: 'independent', value: 'ratio' },
  /** 每次成功都让持有者的全部技能冷却额外减一，不另设效果值。 */
  'cooldown-haste': { rule: 'independent' },
  'provoke': { rule: 'independent' },
  /** 保护：普通、只保护濒死的、保护指定单位（ward 为单位条目名，不必判定）。 */
  'protect': { rule: 'independent' },
  'protect-dying': { rule: 'independent' },
  'protect-ward': { rule: 'independent', ward: true },
  /** 忍耐：致命伤时留 1 HP（一次性）。 */
  'endure': { rule: 'independent', times: true },
  /** 回避无效、反击无效、无视挑衅。 */
  'sure-hit': { rule: 'independent' },
  'counter-block': { rule: 'independent' },
  'provoke-ignore': { rule: 'independent' },
  /** 攻击时按概率附加异常（ailment 为附加的种类、lasts 为附加上去的回合数；value 同 S2 的毒系比例与虚弱）。 */
  'inflict': { rule: 'independent', ailment: 'inflict' },
  /** 某异常无效。 */
  'immune': { rule: 'independent', ailment: 'immune' },
  /** 状态异常无效、暴击无效、减益无效（一次性）。 */
  'ailment-guard': { rule: 'independent', times: true },
  'crit-guard': { rule: 'independent', times: true },
  'debuff-guard': { rule: 'independent', times: true },
  /** 蓄势三连时另加的层数。 */
  'trio-build-plus': { rule: 'independent', value: 'int' },
  /** 全属性有利：基础克制系数按克制计。 */
  'variable': { rule: 'independent' },
  // —— 最大概率 ——
  'crit': { rule: 'max' },
  'evade': { rule: 'max' },
  'ignore-cut': { rule: 'max' },
  // —— 概率求和 ——
  /** 蓄势不消耗：聚能、贯穿时不用掉蓄势层数。 */
  'build-keep': { rule: 'sum' },
  // —— 其他 ——
  /** 屏障：先扣屏障的血量（不叠加，只接受更高的）。 */
  'barrier': { rule: 'other', value: 'int' },
  /** 减益反射：减益改落到施加方身上。 */
  'debuff-reflect': { rule: 'other' },
  /** 生存：受到致命伤时锁 1 HP，回合结算时按 value（最大 HP 的比例）回血后消失（图标为绿色）。 */
  'survive': { rule: 'other', value: 'ratio' },
} as const
export type Enhance = keyof typeof ENHANCES
interface EnhanceSpec { readonly rule: 'linear' | 'independent' | 'max' | 'sum' | 'other'; readonly value?: 'ratio' | 'mp' | 'int'; readonly times?: true; readonly tag?: true; readonly ward?: true; readonly ailment?: 'inflict' | 'immune' }
export const enhanceSpec = (kind: string): EnhanceSpec | undefined => (ENHANCES as Readonly<Record<string, EnhanceSpec>>)[kind]
export const ENHANCE_KINDS = Object.keys(ENHANCES) as Enhance[]

/** 辅助效果（Q100；即时生效，不留状态）。 */
export const SUPPORTS = [
  /** 回复 HP（最大 HP 的比例）、回复 MP（点数）。 */
  'heal', 'restore-mp',
  /** 复活一名倒下的己方单位（HP 为最大 HP 的比例）。 */
  'revive',
  /** 解除增益／减益／强化状态／异常（what）。 */
  'cleanse',
  /** 延长身上增益或减益的回合（what；value 为回合数）。 */
  'extend',
  /** 对自己伤害（当前 HP 的比例，不会因此倒下，不经屏障）。 */
  'self-damage',
  /** 我方主动技能重抽手牌；不留状态。 */
  'redraw',
] as const
export type Support = typeof SUPPORTS[number]
export const CLEANSE_WHAT = ['buff', 'debuff', 'enhance', 'ailment'] as const

/** 搜索式 AI 给状态估值时的分组（权重在规则表 ai.status）。 */
export const AI_GROUPS = ['buff', 'debuff', 'control', 'poison', 'fog', 'seal', 'weak', 'other', 'enhance'] as const
export type AiGroup = typeof AI_GROUPS[number]
export function aiGroup(status: { readonly effect: Status['effect']; readonly key: string }): AiGroup {
  if (status.effect !== 'ailment') return status.effect
  const kind = status.key as Ailment
  if (CONTROL.includes(kind)) return 'control'
  if (POISONS.includes(kind)) return 'poison'
  if (FOGS.includes(kind)) return 'fog'
  if (kind === 'skill-seal' || kind === 'finisher-seal') return 'seal'
  return kind === 'weak' ? 'weak' : 'other'
}

/**
 * 效果的对象：出手者、指定目标、这一击打到的全部目标、我方全体、敌方全体、接力接收方。
 * 接力效果在接力成立时、出卡之前生效：其中 self 指发起方，且没有 target／targets。
 */
export const RECIPIENTS = ['self', 'target', 'targets', 'allies', 'enemies', 'receiver'] as const
export type Recipient = typeof RECIPIENTS[number]
const RELAY_RECIPIENTS: readonly Recipient[] = ['self', 'receiver', 'allies', 'enemies']

/** 秘技、化身技的效果相对这一击伤害的先后（缺省 after）。 */
export type When = 'before' | 'after'

/** 重抽只改变施法方的手牌，卡型筛选与施法者筛选不叠加。 */
export type RedrawEffect = { readonly effect: 'support'; readonly kind: 'redraw'; readonly to: 'self' } & (
  | { readonly mode: 'random' | 'self' }
  | { readonly mode: 'kind'; readonly card: CardKind }
)

export type Effect =
  | RedrawEffect
  | { readonly effect: 'buff' | 'debuff'; readonly stat: Stat; readonly value: number; readonly turns: number; readonly to: Recipient; readonly when?: When }
  | {
    readonly effect: 'ailment'
    readonly kind: Ailment
    /** 缺省 1（必定）；判定时减去目标的异常耐性，可超过 1（Wiki 有 130%、200% 的例子）。 */
    readonly chance?: number
    /** 虚弱：每种异常的加伤比例（必填）；毒系：掉血比例（可选，缺省取规则表，即「强化毒」一类）。 */
    readonly value?: number
    readonly turns: number
    readonly to: Recipient
    readonly when?: When
  }
  | {
    readonly effect: 'enhance'
    readonly kind: Enhance
    /** 触发概率（缺省 1）。 */
    readonly chance?: number
    readonly value?: number
    /** 一次性的可用次数。 */
    readonly times?: number
    readonly tag?: string
    readonly ward?: string
    readonly ailment?: Ailment
    readonly lasts?: number
    /** 与「解除强化状态」比大小的附加参数（Wiki；缺省：屏障、减益无效、减益反射为 1，其余为 0）。 */
    readonly parameter?: number
    readonly turns: number
    readonly to: Recipient
    readonly when?: When
  }
  | {
    readonly effect: 'support'
    readonly kind: Exclude<Support, 'redraw'>
    readonly value?: number
    readonly what?: typeof CLEANSE_WHAT[number]
    /** 解除强化状态时的附加参数（缺省 0）。 */
    readonly parameter?: number
    readonly to: Recipient
  }

export const isRedraw = (effect: Effect): effect is RedrawEffect => effect.effect === 'support' && effect.kind === 'redraw'

/** 状态的来源：秘技与化身技为主动，接力为接力，S4 的被动能力为被动；被控制时只触发被动与接力来源的强化状态。 */
export type Origin = 'active' | 'relay' | 'passive'

/** 单位身上的一条状态。 */
export interface Status {
  readonly effect: 'buff' | 'debuff' | 'ailment' | 'enhance'
  /** 增减益的项、异常的种类，或强化状态的种类。 */
  readonly key: string
  /** 增减益为正数的幅度；虚弱与毒系为比例；强化状态按种类（屏障为剩余血量）；其余为 0。 */
  readonly value: number
  /** 施加方：按施加方的回合计数到期（「技能触发机制」页「回合结算」）。 */
  readonly by: 'ally' | 'enemy'
  /** 施加方的回合计数到达此值时消失。 */
  readonly expires: number
  /** 只在推演里出现：带概率的结果按概率折算（Q99 期望值）。 */
  readonly weight?: number
  /** 来源（缺省 active）。 */
  readonly origin?: Origin
  /** 强化状态的触发概率（缺省 1）。 */
  readonly chance?: number
  /** 一次性状态的剩余次数（用完即失效，攻击结束后撤下）。 */
  readonly times?: number
  readonly tag?: string
  readonly ward?: string
  readonly ailment?: Ailment
  readonly lasts?: number
  readonly parameter?: number
  /** 生存已激活（致命伤后锁 1 HP，回合结算回血后消失；图标不再显示）。 */
  readonly activated?: boolean
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const fraction = (v: unknown, max: number) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max
const integer = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max
const NAME = /^[a-z][a-z0-9-]{0,31}$/
const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const only = (e: Record<string, unknown>, keys: readonly string[], at: string) => {
  for (const k of Object.keys(e)) if (!keys.includes(k)) return `${at} 不认识的字段：${k}`
  return undefined
}

function validateEnhance(e: Record<string, unknown>, at: string): string | undefined {
  const spec = enhanceSpec(String(e.kind))
  if (!spec) return `${at}.kind 不是可用的强化状态：${String(e.kind)}`
  const keys = ['effect', 'kind', 'chance', 'turns', 'to', 'when', 'parameter']
  if (spec.value) keys.push('value')
  if (spec.times) keys.push('times')
  if (spec.tag) keys.push('tag')
  if (spec.ward) keys.push('ward')
  if (spec.ailment) keys.push('ailment')
  if (spec.ailment === 'inflict') keys.push('lasts', 'value')
  const extra = only(e, keys, at)
  if (extra) return extra
  if (e.chance !== undefined && !fraction(e.chance, 1)) return `${at}.chance 须为大于 0、不超过 1 的数`
  if (e.parameter !== undefined && !integer(e.parameter, 0, 99)) return `${at}.parameter 须为 0–99 的整数`
  if (spec.value === 'ratio' && !fraction(e.value, 10)) return `${at}.value 须为大于 0、不超过 10 的数`
  if (spec.value === 'mp' && !fraction(e.value, 1000)) return `${at}.value 须为大于 0、不超过 1000 的 MP`
  if (spec.value === 'int' && !integer(e.value, 1, 99_999_999)) return `${at}.value 须为正整数`
  if (spec.times && !integer(e.times, 1, 99)) return `${at}.times 须为 1–99 的整数（一次性状态的次数）`
  if (spec.tag && !(typeof e.tag === 'string' && NAME.test(e.tag))) return `${at}.tag 须为小写标识`
  if (spec.ward && !(typeof e.ward === 'string' && REF.test(e.ward))) return `${at}.ward 须为单位条目名 <ns>:<名>`
  if (spec.ailment === 'inflict') {
    if (!INFLICTABLE.includes(e.ailment as Ailment)) return `${at}.ailment 只取 ${INFLICTABLE.join('／')}`
    if (!integer(e.lasts, 1, 99)) return `${at}.lasts 须为 1–99 的整数（附加上去的异常持续几回合）`
    if (e.value !== undefined && !(POISONS.includes(e.ailment as Ailment) && fraction(e.value, 1))) return `${at}.value 只用于毒系的掉血比例`
  }
  if (spec.ailment === 'immune' && !IMMUNIZABLE.includes(e.ailment as Ailment)) return `${at}.ailment 只取 ${IMMUNIZABLE.join('／')}`
  return undefined
}

function validateSupport(e: Record<string, unknown>, at: string): string | undefined {
  if (!SUPPORTS.includes(e.kind as Support)) return `${at}.kind 只取 ${SUPPORTS.join('／')}`
  if (e.kind === 'redraw') {
    const extra = only(e, ['effect', 'kind', 'to', 'mode', ...(e.mode === 'kind' ? ['card'] : [])], at)
    if (extra) return extra
    if (e.to !== 'self') return `${at}.to：重抽只取 self`
    if (e.mode !== 'random' && e.mode !== 'kind' && e.mode !== 'self') return `${at}.mode 只取 random／kind／self`
    if (e.mode === 'kind' && !['gather', 'pierce', 'build'].includes(String(e.card))) return `${at}.card 只取 gather／pierce／build`
    return undefined
  }
  const kind = e.kind as Support
  const keys = ['effect', 'kind', 'to']
  if (kind !== 'cleanse') keys.push('value')
  if (kind === 'cleanse' || kind === 'extend') keys.push('what')
  if (kind === 'cleanse') keys.push('parameter')
  const extra = only(e, keys, at)
  if (extra) return extra
  if (kind === 'heal' || kind === 'revive' || kind === 'self-damage') {
    if (!fraction(e.value, 1)) return `${at}.value 须为大于 0、不超过 1 的比例`
  }
  if (kind === 'restore-mp' && !fraction(e.value, 1000)) return `${at}.value 须为大于 0、不超过 1000 的 MP`
  if (kind === 'extend' && !integer(e.value, 1, 99)) return `${at}.value 须为 1–99 的回合数`
  if (kind === 'cleanse' && !CLEANSE_WHAT.includes(e.what as typeof CLEANSE_WHAT[number])) return `${at}.what 只取 ${CLEANSE_WHAT.join('／')}`
  if (kind === 'extend' && e.what !== 'buff' && e.what !== 'debuff') return `${at}.what 只取 buff／debuff`
  if (kind === 'cleanse' && e.parameter !== undefined && !integer(e.parameter, 0, 99)) return `${at}.parameter 须为 0–99 的整数`
  if (kind === 'revive' && e.to !== 'allies') return `${at}.to：复活只对己方（allies）`
  if (kind === 'self-damage' && e.to !== 'self') return `${at}.to：对自己伤害只对 self`
  return undefined
}

/** 一组效果的校验：只有秘技／化身技允许 when，接力、主动技能与被动能力都在独立时机执行。 */
export function validateEffects(value: unknown, label: string, source: 'finisher' | 'relay' | 'skill' | 'passive'): string | undefined {
  if (!Array.isArray(value) || value.length > 16) return `${label} 须为至多 16 条的数组`
  for (const [i, e] of value.entries()) {
    const at = `${label}[${i}]`
    if (!isObject(e)) return `${at} 须为对象`
    if (!RECIPIENTS.includes(e.to as Recipient)) return `${at}.to 只取 ${RECIPIENTS.join('／')}`
    if (source === 'relay' && !RELAY_RECIPIENTS.includes(e.to as Recipient)) return `${at}.to：接力效果在出卡之前生效，只取 ${RELAY_RECIPIENTS.join('／')}`
    if (source !== 'relay' && e.to === 'receiver') return `${at}.to 的 receiver 只用于接力效果`
    if (e.when !== undefined && source !== 'finisher') {
      return `${at}.when 只用于秘技与化身技`
    }
    if (e.when !== undefined && e.when !== 'before' && e.when !== 'after') {
      return `${at}.when 只取 before／after`
    }
    if (e.effect !== 'support' && !integer(e.turns, 1, 99)) return `${at}.turns 须为 1–99 的整数`
    if (e.effect === 'buff' || e.effect === 'debuff') {
      const extra = only(e, ['effect', 'stat', 'value', 'turns', 'to', 'when'], at)
      if (extra) return extra
      const ok = e.effect === 'buff' ? isBuffStat(String(e.stat)) : isDebuffStat(String(e.stat))
      if (!ok) return `${at}.stat 不是可用的${e.effect === 'buff' ? '增益' : '减益'}项：${String(e.stat)}`
      if (e.stat === 'damage-taken') {
        if (!integer(e.value, 1, 1_000_000)) return `${at}.value 须为 1–1000000 的整数（受伤害上升是固定值）`
      } else if (!fraction(e.value, 10)) {
        return `${at}.value 须为大于 0、不超过 10 的数`
      }
    } else if (e.effect === 'ailment') {
      const extra = only(e, ['effect', 'kind', 'chance', 'value', 'turns', 'to', 'when'], at)
      if (extra) return extra
      if (!AILMENTS.includes(e.kind as Ailment)) return `${at}.kind 只取 ${AILMENTS.join('／')}`
      if (e.chance !== undefined && !fraction(e.chance, 2)) return `${at}.chance 须为大于 0、不超过 2 的数`
      const kind = e.kind as Ailment
      if (kind === 'weak' && !fraction(e.value, 10)) return `${at}.value：虚弱须给出每种异常的加伤比例（大于 0、不超过 10）`
      if (POISONS.includes(kind) && e.value !== undefined && !fraction(e.value, 1)) return `${at}.value：毒系的掉血比例须大于 0、不超过 1`
      if (kind !== 'weak' && !POISONS.includes(kind) && e.value !== undefined) return `${at}.value 只用于虚弱与毒系`
    } else if (e.effect === 'enhance') {
      const p = validateEnhance(e, at)
      if (p) return p
    } else if (e.effect === 'support') {
      if (e.kind === 'redraw' && source !== 'skill') return `${at}：重抽只用于主动技能`
      const p = validateSupport(e, at)
      if (p) return p
    } else {
      return `${at}.effect 只取 buff／debuff／ailment／enhance／support`
    }
  }
  return undefined
}
