// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Battle 根插件（设计文稿 §18 Battle、§27 Phase 3，附录 D Q71、Q72、Q93、Q94、Q95、Q96，doc-v1.86.0）。
// 框架通用层：battle:host 分步提供 start／dispatch／settle／stop，battle:state 返回只读快照；运行载荷与状态机在 runtime.ts；
// 遭遇／序列 registry、剧本指令（结果写旗标）与 battle:ai@1。内置战斗包（pack/）作为盘策略与 AI 的默认条目，
// 内置战斗包使用通用机制与中性名称，数值在数据包（Q96、§11）。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type CallerCtx, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl, MechanismSlotDecl, RegistryDecl } from '../../shared/contract-decl'
import { Registry, type EntryPolicy, type LayerEntry } from '../../shared/registry'
import type { RulePipeline } from '../../shared/rule-pipeline'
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
import { validateFormation, validateRuleset, validateUnit, type FormationData, type Ruleset, type UnitData } from './pack/data'
import { createPipeline, setupBattle, type PackDeps } from './pack/policy'
import { resolveSequence } from './pack/sequence'
import { searchAi } from './pack/ai'
import type { Ai, AiInput } from './pack/engine'
import { encounterCommandSet, validateEncounter, type Encounter } from './command'
import { sequenceCommandSet, validateSequence, type SequenceContext, type SequencePlan, type BattleSequence } from './sequence'
import { battleScreen, waitFor } from './pack/screen'
import { createRewards, validateReward, type RewardEntry, type RewardGrant, type RewardItem } from './rewards'
import { resolveGrowthUnits, validateGrowthLink, type GrowthLink, type GrowthReader, type GrowthSkillReader } from './pack/growth'
import { createDamageResolver, type DamagePipeline } from './damage'
import { defaultFormula } from './pack/defaults'
import { binary32Basic } from './pack/binary32-basic'

export { contract }
export type { BattleAction, BattleData, BattleFrame, BattleResult, BattleSnapshot, BattleSpec, Encounter, BattleSequence, SequencePlan, SequenceContext }
export type { RewardEntry, RewardGrant, RewardItem } from './rewards'
export type { GrowthLink } from './pack/growth'
export type { DamageInput, DamagePipeline } from './damage'

export interface BattleHost {
  start(spec: BattleSpec): Promise<void>
  dispatch(action: BattleAction): Promise<void>
  settle(): Promise<BattleResult>
  stop(): Promise<void>
}

export interface BattleState {
  snapshot(): BattleSnapshot
}

/** battle:disc-policy@1 条目：一个游戏的整套战斗规则（Q96）。 */
export interface DiscPolicy {
  create(): RulePipeline<BattleFrame, BattleAction, BattleData>
  /** 开局：由遭遇、种子与同指令的续接上下文得出初始状态（Q111）。 */
  setup?(data: unknown, seed: number, context?: SequenceContext): { data: BattleData; seed: number }
  /** 把序列 data 解析为只含数据的逐步计划；不支持时保持缺省并明确报错。 */
  sequence?(data: unknown): SequencePlan
}

/** battle:ai@1 条目（Q96、Q111）：按 side 从敌方单次或 AUTO 整组候选里选一个；用了随机数就交回状态。 */
export interface BattleAi {
  decide(input: AiInput): unknown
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

const registryDecl = (name: string): RegistryDecl => {
  const d = contract.registries.find((r) => r.name === name)
  if (!d) throw new Error(`契约未登记 registry：${name}`)
  return d
}

export interface BattleRewards {
  claim(reward: string, result: BattleResult): RewardGrant
}

const TRACKER = Symbol.for('cordis.tracker')
class RewardService {
  declare ctx: CallerCtx
  readonly [TRACKER] = { property: 'ctx' }
  constructor(private readonly registry: Registry<RewardEntry>, private readonly service: BattleRewards) {}
  get name(): string { return this.registry.name }
  get(id: string): RewardEntry | undefined { return this.registry.get(id) }
  ids(): string[] { return this.registry.ids() }
  policyOf(id: string): EntryPolicy | undefined { return this.registry.policyOf(id) }
  subscribe(listener: (changed: readonly string[]) => void): () => void { return this.registry.subscribe(listener) }
  private forward(action: (registry: Registry<RewardEntry>) => void): void {
    const self = ((this as unknown as Record<symbol, unknown>)[Symbol.for('cordis.original')] as RewardService | undefined) ?? this
    const previous = self.registry.ctx
    try {
      self.registry.ctx = this.ctx
      action(self.registry)
    } finally {
      self.registry.ctx = previous
    }
  }
  mountLayer(unitId: string, entries: readonly LayerEntry[]): void { this.forward((registry) => registry.mountLayer(unitId, entries)) }
  removeLayer(unitId: string): void { this.forward((registry) => registry.removeLayer(unitId)) }
  claim = (reward: string, result: BattleResult): RewardGrant => this.service.claim(reward, result)
}

export const name = 'battle'
export const inject = ['kernel:loader']

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const policies = new ImplSlot<DiscPolicy>(implDecl('battle:disc-policy@1'), auth)
  const ai = new ImplSlot<BattleAi>(implDecl('battle:ai@1'), auth)
  let damageResolver: ReturnType<typeof createDamageResolver> | undefined
  const damage = new ImplSlot<DamagePipeline>(implDecl('battle:damage-pipeline@1'), auth, () => damageResolver?.changed())
  // 三个机制插槽的输入输出见 mechanisms.ts：输入给只读的 BattleFrame，输出只报顺序／目标／结算事件（Q94）
  let formulaReplaced = false
  let replacementRevision = 0
  const resolveFormula: MechanismSlot<FormulaInput, FormulaOutput> = new MechanismSlot(mechDecl('battle:resolve-formula'), auth, () => {
    if (formulaReplaced !== resolveFormula.replaced) {
      formulaReplaced = resolveFormula.replaced
      replacementRevision++
    }
  })
  const resolveTurnOrder = new MechanismSlot<TurnOrderInput, TurnOrderOutput>(mechDecl('battle:resolve-turn-order'), auth)
  const resolveTargeting = new MechanismSlot<TargetingInput, TargetingOutput>(mechDecl('battle:resolve-targeting'), auth)
  const formulas = damageResolver = createDamageResolver(() => damage.current(), (input, impl, checkInput) =>
    resolveFormula.run(input, impl, checkInput && {
      input(value) { checkInput(value); return value },
      output(value) { return value },
    }))
  damage.registerBuiltin('builtin', Object.freeze({ resolve: (input: import('./damage').DamageInput) => defaultFormula(input, input.expected) }))
  damage.registerBuiltin('binary32-basic', binary32Basic)
  const encounters = new Registry<Encounter>(registryDecl('battle:encounters'), auth, { validate: validateEncounter })
  const sequences = new Registry<BattleSequence>(registryDecl('battle:sequences'), auth, { validate: validateSequence })
  const units = new Registry<UnitData>(registryDecl('battle:units'), auth, { validate: validateUnit })
  const rulesets = new Registry<Ruleset>(registryDecl('battle:rulesets'), auth, { validate: validateRuleset })
  const formations = new Registry<FormationData>(registryDecl('battle:formations'), auth, { validate: validateFormation })
  const rewardEntries = new Registry<RewardEntry>(registryDecl('battle:rewards'), auth, { validate: validateReward })
  const growthLinks = new Registry<GrowthLink>(registryDecl('battle:growth-links'), auth, { validate: validateGrowthLink })
  const resolveReward = new MechanismSlot<{ reward: string; result: BattleResult; items: readonly RewardItem[] }, { items: readonly RewardItem[] }>(mechDecl('battle:resolve-reward'), auth)
  const rewards = new RewardService(rewardEntries, createRewards({
    get: (id) => rewardEntries.get(id),
    flags: () => ctx.get('state:flags') as { get(name: string): import('../../shared/ir').FlagValue | undefined; apply(op: import('../../shared/ir').FlagOp): void } | undefined,
    owners: () => new Set((ctx.get('kernel:loader') as { units(): Array<{ flagNamespaces?: readonly string[] }> }).units().flatMap((unit) => unit.flagNamespaces ?? [])),
    resolve: (input) => resolveReward.run(input, (value) => ({ items: structuredClone(value.items) })),
  }))

  // 内置战斗包：盘策略与 AI 的默认条目（Q96）。插槽的输出由规则项整份校验，这里只把调用接到 MechanismSlot.run
  const pack: PackDeps = {
    lookup: { unit: (id) => units.get(id), ruleset: (id) => rulesets.get(id), formation: (id) => formations.get(id) },
    encounter: (id) => encounters.get(id),
    growth: (encounter) => resolveGrowthUnits(encounter, growthLinks, ctx.get('growth:stats') as GrowthReader | undefined, (id) => units.get(id), ctx.get('growth:skill-ups') as GrowthSkillReader | undefined),
    slots: {
      turnOrder: (input, impl) => resolveTurnOrder.run(input, impl as (i: TurnOrderInput) => TurnOrderOutput),
      targeting: (input, impl) => resolveTargeting.run(input, impl as (i: TargetingInput) => TargetingOutput),
      formula: (input, impl) => resolveFormula.run(input, impl as (i: FormulaInput) => FormulaOutput),
      damage: formulas.resolve,
      binary32Route: () => {
        if (formulas.selected()?.impl !== binary32Basic) return undefined
        const revision = replacementRevision
        return { replaced: formulaReplaced, check() {
          if (revision !== replacementRevision) throw new Error('伤害公式替换项在本击取样期间发生变更')
        } }
      },
    },
    ai: (input: AiInput, impl: Ai) => {
      const entry = ai.current()?.impl
      return entry ? entry.decide(input) : impl(input)
    },
    defaultAi: searchAi,
  }
  policies.registerBuiltin('builtin', Object.freeze({
    create: () => createPipeline(pack),
    setup: (data: unknown, seed: number, context?: SequenceContext) => setupBattle(data, seed, pack, context),
    sequence: (data: unknown) => resolveSequence(data, pack),
  }))
  ai.registerBuiltin('builtin', Object.freeze({ decide: searchAi }))

  let runtime: BattleRuntime | undefined
  let pipeline: RulePipeline<BattleFrame, BattleAction, BattleData> | undefined
  let lastRewardError: string | undefined

  const snapshot = (): BattleSnapshot => snapshotRuntime(runtime)

  const host: BattleHost = Object.freeze({
    async start(spec: BattleSpec) {
      if (runtime) throw new Error('Battle 已经开始，须先 stop')
      const policy = policies.current()?.impl
      if (!policy) throw new Error('Battle 没有可用的盘策略实现')
      runtime = readSpec(spec)
      pipeline = policy.create()
      lastRewardError = undefined
    },
    async dispatch(action: BattleAction) {
      if (!runtime) throw new Error('Battle 尚未开始')
      if (!pipeline) throw new Error('Battle 没有可用的盘策略实现')
      const next = formulas.dispatch(() => dispatchRuntime(runtime!, action, pipeline!))
      runtime = next.runtime
      notify(ctx, 'battle:on-action', next.action)
      notify(ctx, 'battle:on-turn', snapshot())
    },
    async settle() {
      if (!runtime) throw new Error('Battle 尚未开始')
      const next = settleRuntime(runtime)
      runtime = next.runtime
      let result = next.result
      lastRewardError = undefined
      if (runtime.reward !== undefined) {
        try {
          result = { ...result, reward: rewards.claim(runtime.reward, result) }
        } catch (error) {
          lastRewardError = String((error as Error)?.message ?? error)
          console.warn(`[battle] 奖励处理失败：${lastRewardError}`)
        }
      }
      if (next.first) notify(ctx, 'battle:on-settle', result)
      return result
    },
    async stop() {
      runtime = undefined
      pipeline = undefined
      lastRewardError = undefined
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
  ctx.provide('battle:encounters', encounters)
  ctx.provide('battle:sequences', sequences)
  ctx.provide('battle:units', units)
  ctx.provide('battle:rulesets', rulesets)
  ctx.provide('battle:formations', formations)
  ctx.provide('battle:rewards', rewards)
  ctx.provide('battle:growth-links', growthLinks)
  ctx.provide('battle:resolve-reward', resolveReward)

  // 战斗界面 core:battle 跟着内置战斗包走（Q96）：经 ui:screen@1 登记，战场用舞台的独立场景（Q97）
  ctx.inject(['ui:screen@1'], (sub) => {
    const slot = sub.get('ui:screen@1') as { register(name: string, entry: unknown): () => void }
    slot.register('core:battle', battleScreen({
      host,
      state,
      scenes: () => ctx.get('stage:scenes') as never,
      delay: waitFor,
      warn: (message) => console.warn(`[battle] ${message}`),
      reward: (encounter, result) => {
        if (result.reward !== undefined) return result.reward
        if (lastRewardError !== undefined) throw new Error(lastRewardError)
        const id = encounters.get(encounter)?.data.reward
        return typeof id === 'string' ? rewards.claim(id, result) : undefined
      },
      // 状态图标（Q99）：经 Asset 按 bytes 取出 PNG，界面撤下时收回 blob 地址
      icon: async (vpath) => {
        const acquire = ctx.get('asset:acquire') as ((vpath: string, opts: { as: 'bytes' }) => Promise<{ value: unknown }>) | undefined
        if (!acquire) return undefined
        const handle = await acquire(vpath, { as: 'bytes' })
        try {
          const url = URL.createObjectURL(new Blob([handle.value as ArrayBuffer], { type: 'image/png' }))
          return { url, dispose: () => URL.revokeObjectURL(url) }
        } finally {
          (ctx.get('asset:release') as ((handle: unknown) => void) | undefined)?.(handle)
        }
      },
    }))
  })

  // battle 指令集同时包含单场与会话内序列（Q96、Q111）；不 import ScriptPlay。
  ctx.inject(['script:command-set@1', 'ui:navigator'], (sub) => {
    const slot = sub.get('script:command-set@1') as { register(name: string, entry: unknown): () => void }
    const deps = {
      host,
      navigator: () => sub.get('ui:navigator') as never,
      encounter: (id: string) => encounters.get(id),
      sequence: (id: string) => sequences.get(id),
      policy: () => policies.current(),
      seed: () => crypto.getRandomValues(new Uint32Array(1))[0]!,
      onSettle: (listener: (result: BattleResult) => void) => ctx.on('battle:on-settle', listener),
    }
    const commands = { ...encounterCommandSet(deps).commands, ...sequenceCommandSet(deps).commands }
    slot.register('battle', Object.freeze({ ns: 'battle', commands: Object.freeze(commands) }))
  })
}
