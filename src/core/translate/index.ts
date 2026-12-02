// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Translate 根插件入口（设计文稿 §10、§18 Translate，附录 D Q34／Q48／Q52，doc-v1.36.1）。
// 不 import cordis（D5）、不 import 其他根插件：codec 代理条目由装载器登记，宿主写出经 host:backend@1 取得（L2、L3）。
// 框架自身不识别任何游戏格式（§10）：格式名、识别特征与映射全部来自 translate:rules 条目与 codec 单元。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, SlotError, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl, MechanismSlotDecl } from '../../shared/contract-decl'
import { Registry } from '../../shared/registry'
import { callableService } from '../../shared/callable'
import type { CodecBudget, CodecProxy } from '../../shared/codec-types'
import type { HostBackend, HostTier } from '../../shared/host-types'
import { LISTING_LIMIT, ListingLimitError, type DirectorySource, type PackFile } from '../../shared/pack-source'
import type { RandomAccess } from '../../shared/zip'
import type { JsonValue } from '../../shared/jcs'
import { detectRules, validateRule, type DetectResult, type TranslateRule } from './rules'
import { runJob, TranslateError, type FailedPayload, type JobDeps, type JobResult, type ProgressPayload, type TranslateInput, type TranslateJob } from './jobs'
import { openZipArchive, type ArchiveSession } from './archive'
import { writePackDirectory } from '../../shared/pack-output'
import { notify } from '../../shared/notify'
import { createMemoryOutput, memoryEmitter } from './memory'
import { abortable } from '../../shared/abortable'

export { contract }
export type { DetectResult, TranslateRule } from './rules'
export type { FailedPayload, JobResult, ProgressPayload, TranslateInput, TranslateJob } from './jobs'
export { DEFAULT_BUDGET, MAX_BUDGET, TranslateError } from './jobs'
export type { ArchiveSession } from './archive'

declare module 'cordis' {
  interface Events {
    'translate:on-progress'(payload: ProgressPayload): void
    'translate:on-failed'(payload: FailedPayload): void
  }
}

/** translate:emitter@1 条目（Q52）。 */
export interface Emitter {
  emit(files: Record<string, Uint8Array>): Promise<DirectorySource>
}

/** 仅交 boot 与内置外壳，不能通过扩展服务取得。 */
export interface PreparedOnlineTranslation {
  readonly jobId: string
  readonly codecName: string
  readonly codec: CodecProxy
  readonly budget: Readonly<CodecBudget>
  run(signal: AbortSignal): Promise<JobResult>
  /** 所有者会话 closed 后调用，先撤销使用再释放字节。 */
  release(): void
}

export interface TranslateControl {
  prepareOnline(job: TranslateJob): Promise<PreparedOnlineTranslation>
}

export interface TranslateConfig {
  onControl?(control: TranslateControl): void
}

export type DetectService = (input: TranslateInput) => Promise<DetectResult[]>
export type RunService = (job: TranslateJob) => Promise<JobResult>
export type ArchiveService = (input: { source: RandomAccess; label?: string }, options?: { budget?: { milliseconds: number; inputBytes: number; outputBytes: number }; signal?: AbortSignal }) => Promise<ArchiveSession>

/** 本插件用到的 Platform 服务形状（只经 Cordis 取得）。 */
interface PlatformHost { info(): { tier: HostTier } }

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

export const name = 'translate'
export const inject = ['kernel:loader', 'platform:host', 'host:backend@1']

class EmitterSlot extends ImplSlot<Emitter> {
  override select(name: string | undefined): void {
    if (name === 'memory') throw new SlotError('内存写出器只绑定本次在线会话，不能全局选用')
    super.select(name)
  }
}

export function apply(ctx: Context, config: TranslateConfig = {}): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const codecs = new ImplSlot<CodecProxy>(implDecl('translate:codec@1'), auth)
  const emitters = new EmitterSlot(implDecl('translate:emitter@1'), auth)
  // 默认写出器：经宿主的 createPack() 写标准目录树；宿主不支持即明确报不支持（Q48／Q52）
  const host = (): HostBackend | undefined => {
    const tier = (ctx.get('platform:host') as PlatformHost | undefined)?.info().tier
    return (ctx.get('host:backend@1') as ImplSlot<HostBackend> | undefined)?.current(tier)?.impl
  }
  // 一次作业内各包写到同一个后端（复核审计报告 P2-03）：作业开始时取一次当前后端并绑定，写出途中切换后端只影响之后的作业
  const directoryEmitter = (backend: HostBackend | undefined): Emitter => ({
    async emit(files) {
      if (!backend?.createPack) throw new Error('当前宿主不支持写出产物')
      return writePackDirectory(await backend.createPack(), files)
    },
  })
  const builtinEmitter: Emitter = { emit: (files) => directoryEmitter(host()).emit(files) }
  emitters.registerBuiltin('directory', builtinEmitter)
  emitters.registerBuiltin('memory', memoryEmitter)

  const resolveRule = new MechanismSlot<{ rule: TranslateRule; format: string; files: PackFile[] }, JsonValue>(mechDecl('translate:resolve-rule'), auth)
  const resolvePipeline = new MechanismSlot<{ format: string; candidates: string[] }, string | undefined>(mechDecl('translate:resolve-pipeline'), auth)
  const rules = new Registry<TranslateRule>(contract.registries[0]!, auth, { validate: validateRule })

  ctx.provide('translate:codec@1', codecs)
  ctx.provide('translate:emitter@1', emitters)
  ctx.provide('translate:resolve-rule', resolveRule)
  ctx.provide('translate:resolve-pipeline', resolvePipeline)
  ctx.provide('translate:rules', rules)

  const detect: DetectService = async (input) => {
    const listed = await input.source.list()
    if (listed.length > LISTING_LIMIT) throw new ListingLimitError(`输入目录的文件数超出上限（${LISTING_LIMIT.toLocaleString('en-US')}）`)
    const paths = new Set(listed.map((f) => f.path))
    return detectRules(paths, rules.ids().map((id) => [id, rules.get(id)!]))
  }
  const held: { current?: object } = {}
  const jobDeps = (): JobDeps => ({
    held,
    rule: (id) => rules.get(id),
    codecs: () => codecs.names().map((n) => [n, codecs.get(n)!]),
    pickCodec: (query, preferred) => resolvePipeline.run(Object.freeze({ ...query, candidates: [...query.candidates] }), (q) =>
      preferred !== undefined && q.candidates.includes(preferred) ? preferred : q.candidates[0]),
    resolveRule: (query) => resolveRule.run(query, (q) => structuredClone(q.rule.rule)),
    emitter: () => {
      const impl = emitters.current()?.impl
      return impl === builtinEmitter ? directoryEmitter(host()) : impl
    },
    progress: (payload) => notify(ctx, 'translate:on-progress', Object.freeze(payload)),
    failed: (payload) => notify(ctx, 'translate:on-failed', Object.freeze(payload)),
    newId: () => crypto.randomUUID(),
    now: () => performance.now(),
  })
  const run: RunService = (job) => runJob(jobDeps(), job)

  const preparing = new Set<AbortController>()
  ctx.effect(() => () => {
    // 来源释放由 boot 等 Kernel 的 closed 后完成；这里仅终止本插件仍在进行的作业。
    for (const controller of preparing) controller.abort()
    preparing.clear()
  })
  const prepareOnline: TranslateControl['prepareOnline'] = (job) => {
    const controller = new AbortController()
    preparing.add(controller)
    const forwardAbort = () => controller.abort()
    job.signal?.addEventListener('abort', forwardAbort, { once: true })
    if (job.signal?.aborted) controller.abort()
    let budget: Readonly<CodecBudget> | undefined
    const memory = createMemoryOutput(() => budget?.outputBytes ?? 0)
    const localHeld: JobDeps['held'] = {}
    let resume!: () => void
    const gate = new Promise<void>((resolve) => { resume = resolve })
    controller.signal.addEventListener('abort', resume, { once: true })
    let started = false
    let released = false
    let ownerSignal: AbortSignal | undefined
    const release = () => {
      if (released) return
      released = true
      controller.abort()
      resume()
      localHeld.current = undefined
      localHeld.latest = undefined
      memory.release()
    }
    let ready!: (value: PreparedOnlineTranslation) => void
    let rejectReady!: (reason: unknown) => void
    const prepared = new Promise<PreparedOnlineTranslation>((resolve, reject) => { ready = resolve; rejectReady = reject })
    const source = job.input.source
    const list = source.list.bind(source)
    const read = source.read.bind(source)
    // 保留本次来源的方法与调用参数；目录清单和规则由 runJob 在暂停前完成快照。
    const snapshot: TranslateJob = {
      ...job, input: { ...job.input, source: { list: () => abortable(list, controller.signal), read } },
      ...(job.budget ? { budget: { ...job.budget } } : {}), signal: controller.signal,
    }
    const result = runJob({
      ...jobDeps(), held: localHeld, emitter: () => memory,
      beforeRun: async (plan) => {
        budget = plan.budget
        if (controller.signal.aborted) throw new DOMException('翻译已取消', 'AbortError')
        ready(Object.freeze({
          ...plan,
          run(signal: AbortSignal) {
            if (released || started) return Promise.reject(new TranslateError('invalid', released ? '在线会话已结束' : '在线作业只能运行一次'))
            started = true
            ownerSignal = signal
            signal.addEventListener('abort', forwardAbort, { once: true })
            if (signal.aborted) controller.abort()
            resume()
            return result
          },
          release,
        }))
        await gate
      },
    }, snapshot)
    // prepare 返回之前的失败和之后尚未被调用者等待的取消都有明确接收方。
    void result.then(() => undefined, (error: unknown) => {
      rejectReady(error)
      if (!started) release()
    }).finally(() => {
      preparing.delete(controller)
      job.signal?.removeEventListener('abort', forwardAbort)
      ownerSignal?.removeEventListener('abort', forwardAbort)
      controller.signal.removeEventListener('abort', resume)
    })
    return prepared
  }
  config.onControl?.(Object.freeze({ prepareOnline }))
  const archive: ArchiveService = (input, options = {}) => openZipArchive(input.source, options)

  ctx.provide('translate:detect', callableService((_caller, input: TranslateInput) => detect(input)))
  ctx.provide('translate:run', callableService((_caller, job: TranslateJob) => run(job)))
  ctx.provide('translate:archive', callableService((_caller, input: Parameters<ArchiveService>[0], options?: Parameters<ArchiveService>[1]) => archive(input, options)))
}
