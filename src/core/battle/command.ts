// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 遭遇与剧本指令 battle:encounter（设计文稿附录 D Q96）：框架通用层，不依赖任何具体规则。
// 指令执行时：按当前生效的盘策略开局 → 经导航打开 core:battle（剧情界面被盖住、不撤下）→ 等规则给出结果并结算 →
// 玩家点「继续」退回剧情 → 把 win／lose／complete 写进指令指定的旗标、收掉这场战斗，剧本按出边分支。
// 剧本被停下（读档、回主页）时同样收掉战斗并退回剧情之下。战斗中不能存档（存档只在剧情界面可用）。
import type { BattleData, BattleResult, BattleSpec } from './runtime'

/** registry battle:encounters 的条目：policy 写所用规则的实现名（缺省即当前生效的那一个），data 由该规则校验。 */
export interface Encounter {
  readonly policy?: string
  readonly data: Readonly<Record<string, unknown>>
}

const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const IMPL = /^[a-z0-9][a-z0-9._:-]{0,127}$/
const FLAG = /^[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/

export function validateEncounter(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return '遭遇须为对象'
  const v = value as Record<string, unknown>
  for (const k of Object.keys(v)) if (k !== 'policy' && k !== 'data') return `遭遇不认识的字段：${k}`
  if (v.policy !== undefined && !(typeof v.policy === 'string' && IMPL.test(v.policy))) return 'policy 须为实现名'
  if (typeof v.data !== 'object' || v.data === null || Array.isArray(v.data)) return 'data 须为对象'
  return undefined
}

interface ScreenState { readonly name: string }
interface Navigator {
  open(name: string, params?: Record<string, unknown>): void
  back(): boolean
  current(): ScreenState | undefined
  subscribe(listener: () => void): () => void
}
interface Policy {
  setup?(data: unknown, seed: number): { data: BattleData; seed: number }
}
interface Host {
  start(spec: BattleSpec): Promise<void>
  stop(): Promise<void>
}
/** ScriptPlay 交给指令的上下文里用到的部分（不 import ScriptPlay）。 */
interface Vm {
  readonly signal: AbortSignal
  readonly flags: { apply(op: { flag: string; op: 'set'; value: string }): void }
}

export interface CommandDeps {
  host: Host
  navigator(): Navigator | undefined
  encounter(id: string): Encounter | undefined
  policy(): { name: string; impl: Policy } | undefined
  seed(): number
  onSettle(listener: (result: BattleResult) => void): () => void
}

/** 遭遇的开局：按当前生效的盘策略校验并建初始状态（遭遇指定了别的规则即报错）。 */
export function encounterSpec(deps: Pick<CommandDeps, 'encounter' | 'policy' | 'seed'>, id: string): BattleSpec {
  const encounter = deps.encounter(id)
  if (!encounter) throw new Error(`遭遇不存在：${id}`)
  const current = deps.policy()
  if (!current) throw new Error('Battle 没有可用的盘策略实现')
  if (encounter.policy !== undefined && encounter.policy !== current.name) throw new Error(`遭遇 ${id} 指定的规则 ${encounter.policy} 未生效（当前为 ${current.name}）`)
  if (!current.impl.setup) throw new Error(`规则 ${current.name} 不支持按遭遇开局`)
  return withEncounterReward(current.impl.setup(encounter.data, deps.seed()), encounter.data)
}

/** 把遭遇声明的可选奖励交给通用结算层；不写进单位或规则表。 */
export function withEncounterReward(spec: BattleSpec, data: unknown): BattleSpec {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return spec
  const reward = (data as Record<string, unknown>).reward
  return typeof reward === 'string' ? { ...spec, reward } : spec
}

export function encounterCommandSet(deps: CommandDeps) {
  async function encounter(args: Record<string, unknown>, vm: Vm): Promise<void> {
    const id = args.encounter
    const flag = args.result
    for (const k of Object.keys(args)) if (k !== 'encounter' && k !== 'result') throw new Error(`battle:encounter 不认识的参数：${k}`)
    if (typeof id !== 'string' || !REF.test(id)) throw new Error('battle:encounter 的 encounter 须为 <ns>:<名>')
    if (typeof flag !== 'string' || !FLAG.test(flag)) throw new Error('battle:encounter 的 result 须为旗标名')
    const nav = deps.navigator()
    if (!nav) throw new Error('导航服务不可用，不能打开战斗界面')
    await deps.host.start(encounterSpec(deps, id))
    const below = nav.current()
    let result: BattleResult | undefined
    const offSettle = deps.onSettle((r) => { result = r })
    try {
      nav.open('core:battle', { encounter: id })
      const opened = nav.current()
      if (!opened || opened === below) throw new Error('战斗界面未能打开')
      // 等战斗界面退栈（回到它之下的那个界面）；剧本被停下时收掉战斗
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          off()
          vm.signal.removeEventListener('abort', aborted)
        }
        const off = nav.subscribe(() => {
          if (nav.current() !== below) return
          done()
          resolve()
        })
        const aborted = () => {
          done()
          for (let i = 0; i < 8 && nav.current() !== below && nav.current() !== undefined; i++) if (!nav.back()) break
          reject(vm.signal.reason ?? new Error('剧本已停止'))
        }
        if (vm.signal.aborted) aborted()
        else vm.signal.addEventListener('abort', aborted, { once: true })
      })
      if (!result) throw new Error('战斗未结算即离开')
      const outcome = (result as { outcome?: unknown }).outcome
      if (outcome !== 'win' && outcome !== 'lose' && outcome !== 'complete') throw new Error('战斗结果须为 win、lose 或 complete')
      vm.flags.apply({ flag, op: 'set', value: outcome })
    } finally {
      offSettle()
      await deps.host.stop()
    }
  }
  return Object.freeze({ ns: 'battle', commands: Object.freeze({ encounter }) })
}
