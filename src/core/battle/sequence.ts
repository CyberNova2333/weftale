// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 会话内连续遭遇（Q111）：registry、规则解析、逐步生命周期与最终旗标；通用层不解释具体单位状态。
import type { BattleData, BattleResult } from './runtime'
import { validateEncounter, withEncounterReward, type Encounter } from './command'

export type SequenceCarry = 'none' | 'unit' | 'pool'
export type SequenceParticipation = 'none' | 'downed' | 'used'
export type BattleSequence = Encounter

export interface SequencePlan {
  readonly steps: readonly { readonly data: unknown; readonly stage?: string }[]
  readonly carry: SequenceCarry
  readonly participation: SequenceParticipation
}

export interface SequenceContext {
  /** 第一步没有结果；后续结果只能来自同一指令的上一步。 */
  readonly result?: BattleResult
  readonly carry: SequenceCarry
  readonly participation: SequenceParticipation
  readonly stage?: string
}

interface Policy {
  setup?(data: unknown, seed: number, context?: SequenceContext): { data: BattleData; seed: number }
  sequence?(data: unknown): SequencePlan
}

interface Navigator {
  open(name: string, params?: Record<string, unknown>): void
  back(): boolean
  current(): { readonly name: string } | undefined
  subscribe(listener: () => void): () => void
}

interface Vm {
  readonly signal: AbortSignal
  readonly flags: { apply(op: { flag: string; op: 'set'; value: string }): void }
}

export interface SequenceCommandDeps {
  readonly host: {
    start(spec: { seed: number; data: BattleData }): Promise<void>
    stop(): Promise<void>
  }
  readonly navigator: () => Navigator | undefined
  readonly sequence: (id: string) => BattleSequence | undefined
  readonly policy: () => { name: string; impl: Policy } | undefined
  readonly seed: () => number
  readonly onSettle: (listener: (result: BattleResult) => void) => () => void
}

const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const FLAG = /^[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/
const STAGE = /^[a-z0-9][a-z0-9_.-]{0,63}$/

export const validateSequence = (value: unknown): string | undefined => validateEncounter(value)

function readPlan(value: unknown): SequencePlan {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('序列计划须为对象')
  const plan = value as SequencePlan
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) throw new Error('序列至少需要一个遭遇')
  if (!['none', 'unit', 'pool'].includes(plan.carry)) throw new Error('序列 carry 不合法')
  if (!['none', 'downed', 'used'].includes(plan.participation)) throw new Error('序列 participation 不合法')
  for (const [index, step] of plan.steps.entries()) {
    if (typeof step !== 'object' || step === null || Array.isArray(step)) throw new Error(`序列第 ${index + 1} 步须为对象`)
    if (step.stage !== undefined && (typeof step.stage !== 'string' || !STAGE.test(step.stage))) throw new Error(`序列第 ${index + 1} 步 stage 不合法`)
    if (plan.participation === 'used' && step.stage === undefined) throw new Error('限出场序列的每一步都必须有 stage')
  }
  return plan
}

export function sequenceCommandSet(deps: SequenceCommandDeps) {
  async function sequence(args: Record<string, unknown>, vm: Vm): Promise<void> {
    for (const key of Object.keys(args)) if (key !== 'sequence' && key !== 'result') throw new Error(`battle:sequence 不认识的参数：${key}`)
    const id = args.sequence
    const flag = args.result
    if (typeof id !== 'string' || !REF.test(id)) throw new Error('battle:sequence 的 sequence 须为 <ns>:<名>')
    if (typeof flag !== 'string' || !FLAG.test(flag)) throw new Error('battle:sequence 的 result 须为旗标名')
    const entry = deps.sequence(id)
    if (!entry) throw new Error(`序列不存在：${id}`)
    const current = deps.policy()
    if (!current) throw new Error('Battle 没有可用的盘策略实现')
    if (entry.policy !== undefined && entry.policy !== current.name) throw new Error(`序列 ${id} 指定的规则 ${entry.policy} 未生效（当前为 ${current.name}）`)
    if (!current.impl.sequence || !current.impl.setup) throw new Error(`规则 ${current.name} 不支持连续遭遇`)
    const plan = readPlan(current.impl.sequence(entry.data))
    const nav = deps.navigator()
    if (!nav) throw new Error('导航服务不可用，不能打开战斗界面')
    let previous: BattleResult | undefined
    for (const step of plan.steps) {
      const spec = current.impl.setup(step.data, deps.seed(), { ...(previous !== undefined ? { result: previous } : {}), carry: plan.carry, participation: plan.participation, ...(step.stage !== undefined ? { stage: step.stage } : {}) })
      let result: BattleResult | undefined
      const offSettle = deps.onSettle((value) => { result = value })
      try {
        await deps.host.start(withEncounterReward(spec, step.data))
        const below = nav.current()
        nav.open('core:battle', { sequence: id })
        const opened = nav.current()
        if (!opened || opened === below) throw new Error('战斗界面未能打开')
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
        if (!result) throw new Error('战斗未结算即离开序列')
        previous = result
      } finally {
        offSettle()
        await deps.host.stop()
      }
    }
    const outcome = previous?.outcome
    if (outcome !== 'win' && outcome !== 'lose' && outcome !== 'complete') throw new Error('序列结果须为 win、lose 或 complete')
    vm.flags.apply({ flag, op: 'set', value: outcome })
  }
  return Object.freeze({ ns: 'battle', commands: Object.freeze({ sequence }) })
}
