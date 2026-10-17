// Battle 根插件的最小生命周期外壳（设计文稿 §18 Battle、§27，附录 D Q71／Q72，doc-v1.61.0）。
// battle:host 分步提供 start／dispatch／settle／stop，battle:state 返回只读快照；四类数据暂为可结构化克隆的不透明对象，复制后冻结。
// 确定性随机状态（Q71）与三个机制插槽的输入输出待接口登记后接入；默认盘策略只建通用规则管线的阶段骨架，不含具体玩法规则（Q72）。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl, MechanismSlotDecl } from '../../shared/contract-decl'
import { RulePipeline } from '../../shared/rule-pipeline'

export { contract }

export type BattleOpaque = Readonly<Record<string, unknown>>
export type BattleSpec = BattleOpaque
export type BattleAction = BattleOpaque
export type BattleResult = BattleOpaque
export type BattleSnapshot = BattleOpaque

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
  create(): RulePipeline<BattleOpaque, BattleOpaque, BattleOpaque>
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

const freezeDeep = <T>(value: T, seen = new WeakSet<object>()): T => {
  if (typeof value !== 'object' || value === null || seen.has(value)) return value
  seen.add(value)
  for (const child of Object.values(value as Record<string, unknown>)) freezeDeep(child, seen)
  return Object.freeze(value)
}

const cloneOpaque = (value: BattleOpaque, label: string): BattleOpaque => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} 必须是对象`)
  }
  try {
    return freezeDeep(structuredClone(value)) as BattleOpaque
  } catch (error) {
    throw new Error(`${label} 必须是可结构化克隆的不透明对象：${String(error)}`)
  }
}

const EMPTY_SNAPSHOT = Object.freeze({}) as BattleSnapshot
const PIPELINE_PHASES = ['validate', 'resolve', 'settle'] as const

const builtinDiscPolicy: DiscPolicy = Object.freeze({
  create: () => new RulePipeline<BattleOpaque, BattleOpaque, BattleOpaque>(PIPELINE_PHASES),
})

export const name = 'battle'
export const inject = ['kernel:loader']

interface Runtime {
  pipeline: RulePipeline<BattleOpaque, BattleOpaque, BattleOpaque>
  state: BattleOpaque
  settled: boolean
}

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const policies = new ImplSlot<DiscPolicy>(implDecl('battle:disc-policy@1'), auth)
  policies.registerBuiltin('builtin', builtinDiscPolicy)
  const ai = new ImplSlot<BattleOpaque>(implDecl('battle:ai@1'), auth)
  const damage = new ImplSlot<BattleOpaque>(implDecl('battle:damage-pipeline@1'), auth)
  const resolveFormula = new MechanismSlot<BattleOpaque, BattleOpaque>(mechDecl('battle:resolve-formula'), auth)
  const resolveTurnOrder = new MechanismSlot<BattleOpaque, BattleOpaque>(mechDecl('battle:resolve-turn-order'), auth)
  const resolveTargeting = new MechanismSlot<BattleOpaque, BattleOpaque>(mechDecl('battle:resolve-targeting'), auth)
  let runtime: Runtime | undefined

  const host: BattleHost = Object.freeze({
    async start(spec: BattleSpec) {
      if (runtime) throw new Error('Battle 已经开始，须先 stop')
      const policy = policies.current()?.impl
      if (!policy) throw new Error('Battle 没有可用的盘策略实现')
      runtime = { pipeline: policy.create(), state: cloneOpaque(spec, 'BattleSpec'), settled: false }
    },
    async dispatch(action: BattleAction) {
      if (!runtime) throw new Error('Battle 尚未开始')
      if (runtime.settled) throw new Error('Battle 已结算，不可提交行动')
      const input = cloneOpaque(action, 'BattleAction')
      const output = runtime.pipeline.run({ state: runtime.state, action: input })
      runtime.state = cloneOpaque(output.state, 'Battle 状态')
      const actionSnapshot = cloneOpaque(output.action, 'BattleAction')
      ctx.emit('battle:on-action', actionSnapshot)
      ctx.emit('battle:on-turn', cloneOpaque(runtime.state, 'Battle 快照'))
    },
    async settle() {
      if (!runtime) throw new Error('Battle 尚未开始')
      runtime.settled = true
      const result = cloneOpaque(runtime.state, 'BattleResult')
      ctx.emit('battle:on-settle', result)
      return result
    },
    async stop() {
      runtime = undefined
    },
  })
  const state: BattleState = Object.freeze({
    snapshot: () => runtime ? cloneOpaque(runtime.state, 'BattleSnapshot') : EMPTY_SNAPSHOT,
  })

  ctx.provide('battle:host', host)
  ctx.provide('battle:state', state)
  ctx.provide('battle:disc-policy@1', policies)
  ctx.provide('battle:ai@1', ai)
  ctx.provide('battle:damage-pipeline@1', damage)
  ctx.provide('battle:resolve-formula', resolveFormula)
  ctx.provide('battle:resolve-turn-order', resolveTurnOrder)
  ctx.provide('battle:resolve-targeting', resolveTargeting)
}
