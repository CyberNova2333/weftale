// 内置战斗包的效果词表（设计文稿附录 D Q99，S2：增减益与异常状态；依外部作品中文 Wiki「技能和状态效果列表」「状态异常」
// 「伤害公式」「技能触发机制」页）。外部作品专有叫法按 Q96 改名对照换成中性标识；毒、眩晕等通用说法照用。
// 这里只有词表与形状校验（纯函数）；数值的叠加与结算在 status.ts 与 engine.ts。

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
  /** 回复禁止（随 S3 的回复生效；MP 回复禁止不影响攻击时的 MP）。 */
  'no-hp-recovery', 'no-mp-recovery',
] as const
export type Ailment = typeof AILMENTS[number]

export const CONTROL: readonly Ailment[] = ['charm', 'stun', 'bind']
export const POISONS: readonly Ailment[] = ['poison', 'burn', 'curse']
export const FOGS: readonly Ailment[] = ['fog', 'darkness', 'illusion']
/** 中高级异常：来自不利属性的伤害上升。 */
export const EXPOSING: readonly Ailment[] = ['burn', 'curse', 'stun', 'bind', 'darkness', 'illusion']
/** 期间不能回复 HP 的异常（随 S3 的回复生效）。 */
export const NO_HEAL: readonly Ailment[] = ['curse', 'bind', 'illusion', 'no-hp-recovery']

/** 搜索式 AI 给状态估值时的分组（权重在规则表 ai.status）。 */
export const AI_GROUPS = ['buff', 'debuff', 'control', 'poison', 'fog', 'seal', 'weak', 'other'] as const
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

export type Effect =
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

/** 单位身上的一条状态。 */
export interface Status {
  readonly effect: 'buff' | 'debuff' | 'ailment'
  /** 增减益的项，或异常的种类。 */
  readonly key: string
  /** 增减益为正数的幅度；虚弱与毒系为比例；其余异常为 0。 */
  readonly value: number
  /** 施加方：按施加方的回合计数到期（「技能触发机制」页「回合结算」）。 */
  readonly by: 'ally' | 'enemy'
  /** 施加方的回合计数到达此值时消失。 */
  readonly expires: number
  /** 只在推演里出现：带概率的异常按命中概率折算（Q99 期望值）。 */
  readonly weight?: number
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const fraction = (v: unknown, max: number) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max

/** 一组效果的校验：source 为 relay 时只接受接力能用的对象、不接受 when。 */
export function validateEffects(value: unknown, label: string, source: 'finisher' | 'relay'): string | undefined {
  if (!Array.isArray(value) || value.length > 16) return `${label} 须为至多 16 条的数组`
  for (const [i, e] of value.entries()) {
    const at = `${label}[${i}]`
    if (!isObject(e)) return `${at} 须为对象`
    if (!RECIPIENTS.includes(e.to as Recipient)) return `${at}.to 只取 ${RECIPIENTS.join('／')}`
    if (source === 'relay' && !RELAY_RECIPIENTS.includes(e.to as Recipient)) return `${at}.to：接力效果在出卡之前生效，只取 ${RELAY_RECIPIENTS.join('／')}`
    if (source === 'finisher' && e.to === 'receiver') return `${at}.to 的 receiver 只用于接力效果`
    if (e.when !== undefined && (source === 'relay' || (e.when !== 'before' && e.when !== 'after'))) {
      return source === 'relay' ? `${at}.when 只用于秘技与化身技` : `${at}.when 只取 before／after`
    }
    if (!Number.isInteger(e.turns) || (e.turns as number) < 1 || (e.turns as number) > 99) return `${at}.turns 须为 1–99 的整数`
    if (e.effect === 'buff' || e.effect === 'debuff') {
      for (const k of Object.keys(e)) if (!['effect', 'stat', 'value', 'turns', 'to', 'when'].includes(k)) return `${at} 不认识的字段：${k}`
      const ok = e.effect === 'buff' ? isBuffStat(String(e.stat)) : isDebuffStat(String(e.stat))
      if (!ok) return `${at}.stat 不是可用的${e.effect === 'buff' ? '增益' : '减益'}项：${String(e.stat)}`
      if (e.stat === 'damage-taken') {
        if (!Number.isInteger(e.value) || (e.value as number) < 1 || (e.value as number) > 1_000_000) return `${at}.value 须为 1–1000000 的整数（受伤害上升是固定值）`
      } else if (!fraction(e.value, 10)) {
        return `${at}.value 须为大于 0、不超过 10 的数`
      }
    } else if (e.effect === 'ailment') {
      for (const k of Object.keys(e)) if (!['effect', 'kind', 'chance', 'value', 'turns', 'to', 'when'].includes(k)) return `${at} 不认识的字段：${k}`
      if (!AILMENTS.includes(e.kind as Ailment)) return `${at}.kind 只取 ${AILMENTS.join('／')}`
      if (e.chance !== undefined && !fraction(e.chance, 2)) return `${at}.chance 须为大于 0、不超过 2 的数`
      const kind = e.kind as Ailment
      if (kind === 'weak' && !fraction(e.value, 10)) return `${at}.value：虚弱须给出每种异常的加伤比例（大于 0、不超过 10）`
      if (POISONS.includes(kind) && e.value !== undefined && !fraction(e.value, 1)) return `${at}.value：毒系的掉血比例须大于 0、不超过 1`
      if (kind !== 'weak' && !POISONS.includes(kind) && e.value !== undefined) return `${at}.value 只用于虚弱与毒系`
    } else {
      return `${at}.effect 只取 buff／debuff／ailment`
    }
  }
  return undefined
}
