// Battle 根插件（设计文稿 §18 Battle、§27 Phase 3，附录 D Q71、Q72、Q93、Q94，doc-v1.84.0）。
// battle:host 分步提供 start／dispatch／settle／stop，battle:state 返回只读快照；运行载荷与状态机在 runtime.ts，
// 这里只持有本场实例并按 Q93 广播通知。默认盘策略仍只建通用规则管线的阶段骨架，不含具体玩法规则。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl, MechanismSlotDecl } from '../../shared/contract-decl'
import { RulePipeline } from '../../shared/rule-pipeline'
import { notify } from '../../shared/notify'
import type { FormulaInput, FormulaOutput, TargetingInput, TargetingOutput, TurnOrderInput, TurnOrderOutput } from './mechanisms'
import {
  dispatch as dispatchRuntime,
  readSpec,
  settle as settleRuntime,
  snapshot as snapshotRuntime,
  type BattleAction,
  type BattleData,
  type BattleFrame,
  type BattleResult,
  type BattleRuntime,
  type BattleSnapshot,
  type BattleSpec,
} from './runtime'

export { contract }
export type { BattleAction, BattleData, BattleFrame, BattleResult, BattleSnapshot, BattleSpec }

export interface BattleHost {
  start(spec: BattleSpec): Promise<void>
  dispatch(action: BattleAction): Promise<void>
  settle(): Promise<BattleResult>
  stop(): Promise<void>
}

export interface BattleState {
  snapshot(): BattleSnapshot
}

export interface DiscPolicy {
  create(): RulePipeline<BattleFrame, BattleAction, BattleData>
}

declare module 'cordis' {
  interface Events {
    'battle:on-turn'(payload: BattleSnapshot): void
    'battle:on-action'(payload: BattleAction): void
    'battle:on-settle'(payload: BattleResult): void
  }
}

const implDecl = (name: string): ImplSlotDecl => {
  const d = contract.implSlots.find((s) => s.name === name)
  if (!d) throw new Error(`契约未登记实现位：${name}`)
  return d
}

const mechDecl = (name: string): MechanismSlotDecl => {
  const d = contract.mechanismSlots.find((s) => s.name === name)
  if (!d) throw new Error(`契约未登记机制插槽：${name}`)
  return d
}

const PIPELINE_PHASES = ['validate', 'resolve', 'settle'] as const

const builtinDiscPolicy: DiscPolicy = Object.freeze({
  create: () => new RulePipeline<BattleFrame, BattleAction, BattleData>(PIPELINE_PHASES),
})

export const name = 'battle'
export const inject = ['kernel:loader']

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const policies = new ImplSlot<DiscPolicy>(implDecl('battle:disc-policy@1'), auth)
  policies.registerBuiltin('builtin', builtinDiscPolicy)
  const ai = new ImplSlot<BattleData>(implDecl('battle:ai@1'), auth)
  const damage = new ImplSlot<BattleData>(implDecl('battle:damage-pipeline@1'), auth)
  // 三个机制插槽的输入输出见 mechanisms.ts：输入给只读的 BattleFrame，输出只报顺序／目标／结算事件（Q94）
  const resolveFormula = new MechanismSlot<FormulaInput, FormulaOutput>(mechDecl('battle:resolve-formula'), auth)
  const resolveTurnOrder = new MechanismSlot<TurnOrderInput, TurnOrderOutput>(mechDecl('battle:resolve-turn-order'), auth)
  const resolveTargeting = new MechanismSlot<TargetingInput, TargetingOutput>(mechDecl('battle:resolve-targeting'), auth)
  let runtime: BattleRuntime | undefined
  let pipeline: RulePipeline<BattleFrame, BattleAction, BattleData> | undefined

  const snapshot = (): BattleSnapshot => snapshotRuntime(runtime)

  const host: BattleHost = Object.freeze({
    async start(spec: BattleSpec) {
      if (runtime) throw new Error('Battle 已经开始，须先 stop')
      const policy = policies.current()?.impl
      if (!policy) throw new Error('Battle 没有可用的盘策略实现')
      runtime = readSpec(spec)
      pipeline = policy.create()
    },
    async dispatch(action: BattleAction) {
      if (!runtime) throw new Error('Battle 尚未开始')
      if (!pipeline) throw new Error('Battle 没有可用的盘策略实现')
      const next = dispatchRuntime(runtime, action, pipeline)
      runtime = next.runtime
      notify(ctx, 'battle:on-action', next.action)
      notify(ctx, 'battle:on-turn', snapshot())
    },
    async settle() {
      if (!runtime) throw new Error('Battle 尚未开始')
      const next = settleRuntime(runtime)
      runtime = next.runtime
      if (next.first) notify(ctx, 'battle:on-settle', next.result)
      return next.result
    },
    async stop() {
      runtime = undefined
      pipeline = undefined
    },
  })
  const state: BattleState = Object.freeze({ snapshot })

  ctx.provide('battle:host', host)
  ctx.provide('battle:state', state)
  ctx.provide('battle:disc-policy@1', policies)
  ctx.provide('battle:ai@1', ai)
  ctx.provide('battle:damage-pipeline@1', damage)
  ctx.provide('battle:resolve-formula', resolveFormula)
  ctx.provide('battle:resolve-turn-order', resolveTurnOrder)
  ctx.provide('battle:resolve-targeting', resolveTargeting)
}
