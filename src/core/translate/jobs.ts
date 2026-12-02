// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 翻译作业（设计文稿 §10.3 离线翻译、附录 D Q34／Q48／Q52／Q53，doc-v1.37.0）：
// 识别核验 → 经 translate:resolve-pipeline 选翻译器 → 隔离运行（主 realm 代该单元读取本次输入）→ 逐包写出。
// 产物写出后不自动装载；失败一律发 translate:on-failed，超预算附 TRANSLATE_BUDGET_EXCEEDED 与三项实际值、上限。
// 写出失败时保留尚未写出的包，拒绝值带 retryEmit()／discard()；同一时间只保留一份（Q53）。

import { TRANSLATE_DEFAULT_BUDGET, TRANSLATE_MAX_BUDGET, type CodecBudget, type CodecFailure, type CodecOutput, type CodecProxy } from '../../shared/codec-types'
import { LISTING_LIMIT, ListingLimitError, type DirectorySource, type PackFile } from '../../shared/pack-source'
import type { JsonValue } from '../../shared/jcs'
import { inputPathSafe, type TranslateRule } from './rules'
import { MemoryBudgetError } from './memory'

/** 默认预算与上限定义在 shared/codec-types.ts，外壳与本插件共用。 */
export const DEFAULT_BUDGET = TRANSLATE_DEFAULT_BUDGET
export const MAX_BUDGET = TRANSLATE_MAX_BUDGET

export type FailReason = 'budget' | 'unavailable' | 'worker' | 'invalid' | 'cancelled'
export type Stage = 'detect' | 'decode' | 'copy' | 'emit'

export interface TranslateInput {
  source: DirectorySource
  label?: string
}

export interface TranslateJob {
  input: TranslateInput
  rule: string
  codec?: string
  budget?: Partial<CodecBudget>
  signal?: AbortSignal
}

export interface JobResult {
  job: string
  packs: Array<{ id: string; kind: string; source: DirectorySource }>
}

export interface ProgressPayload { job: string; stage: Stage; done: number; total: number }
export interface FailedPayload {
  job: string
  reason: FailReason
  code?: 'TRANSLATE_BUDGET_EXCEEDED'
  message: string
  usage: CodecBudget
  budget: CodecBudget
}

/** 作业失败。stage 为失败所在工序；写出失败时 retryEmit／discard 可用（Q53）。 */
export class TranslateError extends Error {
  constructor(
    readonly reason: FailReason,
    message: string,
    readonly payload?: FailedPayload,
    readonly stage?: Stage,
    readonly retryEmit?: () => Promise<JobResult>,
    readonly discard?: () => void,
  ) {
    super(message)
    this.name = 'TranslateError'
  }
}

type Emitter = { emit(files: Record<string, Uint8Array>): Promise<DirectorySource> }

export interface JobDeps {
  rule(id: string): TranslateRule | undefined
  codecs(): Array<[string, CodecProxy]>
  /** translate:resolve-pipeline：输入候选，输出所用实现名。 */
  pickCodec(query: { format: string; candidates: string[] }, preferred: string | undefined): string | undefined
  /** translate:resolve-rule：输出交给 codec 的规则 JSON。 */
  resolveRule(query: { rule: TranslateRule; format: string; files: PackFile[] }): JsonValue
  /** translate:emitter@1 的当前条目；不可用返回 undefined。 */
  emitter(): Emitter | undefined
  progress(payload: ProgressPayload): void
  failed(payload: FailedPayload): void
  newId(): string
  now(): number
  /** 写出失败后暂留的结果（同一时间只保留一份）：发起新作业时由这里释放旧的。 */
  /** 暂留的写出失败结果（Q53）：current 为当前暂留者，latest 为最近一次发起的作业；只有最新作业能暂留或释放（复核审计报告 P2-04）。 */
  held: { current?: object; latest?: object }
  /** 内置在线控制面在此接管已冻结的计划；离线作业不经过暂停门。 */
  beforeRun?(plan: { jobId: string; codecName: string; codec: CodecProxy; budget: Readonly<CodecBudget> }): Promise<void>
}

/** 读取本地输入所需的能力（方案 B）：T3 字节通道 + 对应来源的 T2 读取能力。 */
const REQUIRED_CAPS = ['caps:raw-bytes', 'caps:fs-read'] as const

export function resolveBudget(requested: Partial<CodecBudget> | undefined): CodecBudget {
  const out = { ...DEFAULT_BUDGET }
  for (const key of Object.keys(DEFAULT_BUDGET) as Array<keyof CodecBudget>) {
    const value = requested?.[key]
    if (value === undefined) continue
    if (!Number.isSafeInteger(value) || value < DEFAULT_BUDGET[key] || value > MAX_BUDGET[key]) {
      throw new TranslateError('invalid', '预算超出可调范围：墙钟 30–240 分钟，输入与输出各 1–8 GiB')
    }
    out[key] = value
  }
  return out
}

const isCodecFailure = (e: unknown): e is CodecFailure =>
  typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'IsolationError' && typeof (e as { reason?: unknown }).reason === 'string'
const isAbort = (e: unknown) => typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError'
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function runJob(deps: JobDeps, job: TranslateJob): Promise<JobResult> {
  deps.held.current = undefined // 发起新作业即释放上一份暂留结果（Q53）
  const epoch = {}
  deps.held.latest = epoch
  /** 本作业是否仍是最近一次发起的：旧作业稍后写出失败，不能把暂留结果写回、覆盖新作业的（P2-04）。 */
  const latest = () => deps.held.latest === epoch
  const release = () => { if (latest()) deps.held.current = undefined }
  const id = deps.newId()
  const started = deps.now()
  const usage: CodecBudget = { milliseconds: 0, inputBytes: 0, outputBytes: 0 }
  let budget = { ...DEFAULT_BUDGET }
  let stage: Stage = 'detect'
  const report = (reason: FailReason, text: string, code?: 'TRANSLATE_BUDGET_EXCEEDED'): FailedPayload => {
    usage.milliseconds = Math.max(usage.milliseconds, Math.round(deps.now() - started))
    const payload: FailedPayload = { job: id, reason, ...(code ? { code } : {}), message: text, usage: { ...usage }, budget: { ...budget } }
    deps.failed(payload)
    return payload
  }
  const fail = (reason: FailReason, text: string, code?: 'TRANSLATE_BUDGET_EXCEEDED'): never => {
    throw new TranslateError(reason, text, report(reason, text, code), stage)
  }
  try {
    budget = resolveBudget(job.budget)
    if (job.signal?.aborted) fail('cancelled', '翻译已取消')
    // ① 识别核验：规则存在、入口在输入内
    const rule = deps.rule(job.rule)
    if (!rule) return fail('invalid', `没有这条翻译规则：${job.rule}`)
    let files: PackFile[]
    try {
      files = (await job.input.source.list()).map((f) => ({ path: f.path, size: f.size }))
    } catch (error) {
      if (job.signal?.aborted || isAbort(error)) return fail('cancelled', '翻译已取消')
      // 来源在列举阶段就判定超限（附录 D Q79，如宿主的目录数上限）：明确报超限，不按读不到处理
      if (error instanceof ListingLimitError) return fail('invalid', `输入目录的${error.message}`)
      return fail('unavailable', `无法读取输入：${message(error)}`)
    }
    // 目录输入的文件数上限（附录 D Q77）：来源列到 LISTING_LIMIT + 1 即停，这里明确报超限，不按截断后的目录继续
    if (files.length > LISTING_LIMIT) return fail('invalid', `输入目录的文件数超出上限（${LISTING_LIMIT.toLocaleString('en-US')}）`)
    if (!files.every((f) => inputPathSafe(f.path) && Number.isSafeInteger(f.size) && f.size >= 0)) return fail('invalid', '输入中含有不合法的路径或大小')
    if (!files.some((f) => f.path === rule.entry)) return fail('invalid', `输入中没有规则指定的入口：${rule.entry}`)
    const total = files.reduce((n, f) => n + f.size, 0)

    // 选翻译器：只在清单声明支持该格式的候选中选（Q52）
    const all = new Map(deps.codecs())
    const candidates = [...all].filter(([, p]) => p.formats.includes(rule.format)).map(([n]) => n)
    const chosen = deps.pickCodec({ format: rule.format, candidates }, job.codec)
    const proxy = chosen !== undefined && candidates.includes(chosen) ? all.get(chosen) : undefined
    if (!proxy) return fail('unavailable', `没有可处理格式「${rule.format}」的翻译器`)
    const missing = REQUIRED_CAPS.filter((c) => !proxy.caps.includes(c))
    if (missing.length > 0) return fail('unavailable', `翻译器未获准所需能力：${missing.join('、')}`)
    const emitter = deps.emitter()
    if (!emitter) return fail('unavailable', '没有可用的产物写出器')
    deps.progress({ job: id, stage: 'detect', done: 1, total: 1 })

    // ② 隔离运行：主 realm 代该单元读取，仅限本次输入；读入与复制分别计进度
    stage = 'decode'
    let copied = 0
    const read = async (path: string, kind: 'decode' | 'copy') => {
      const bytes = await job.input.source.read(path)
      usage.inputBytes += bytes.byteLength
      if (kind === 'copy') {
        stage = 'copy'
        copied += bytes.byteLength
        deps.progress({ job: id, stage: 'copy', done: copied, total })
      } else deps.progress({ job: id, stage: 'decode', done: usage.inputBytes - copied, total })
      return bytes
    }
    // 在线目录在交给规则机制前独立封存，机制保留其输入引用也不能改写暂停后的请求。
    const requestFiles = deps.beforeRun ? files.map(file => Object.freeze({ path: file.path, size: file.size })) : files
    if (deps.beforeRun) Object.freeze(requestFiles)
    const request = { path: rule.entry, format: rule.format, rule: deps.resolveRule({ rule, format: rule.format, files }), files: requestFiles }
    let output: CodecOutput
    try {
      if (deps.beforeRun) {
        // 控制面接管前复制规则，之后机制提供方的对象变化不能改写本次选择。
        request.rule = structuredClone(request.rule)
        await deps.beforeRun({ jobId: id, codecName: chosen!, codec: proxy, budget: Object.freeze({ ...budget }) })
      }
      if (job.signal?.aborted) throw new DOMException('翻译已取消', 'AbortError')
      output = await proxy.run(request, read, { budget, ...(job.signal ? { signal: job.signal } : {}) })
    } catch (error) {
      if (isAbort(error)) return fail('cancelled', '翻译已取消')
      if (isCodecFailure(error)) {
        if (error.exceeded) usage[error.exceeded.metric] = error.exceeded.used
        return fail(error.reason, error.message, error.reason === 'budget' ? 'TRANSLATE_BUDGET_EXCEEDED' : undefined)
      }
      return fail('worker', message(error))
    }

    // ③ 逐包写出：单包提交，不含跨包事务（Q48）；写出不授予信任、不自动装载
    stage = 'emit'
    usage.milliseconds = Math.round(deps.now() - started)
    const outTotal = output.packs.reduce((n, p) => n + p.files.reduce((m, f) => m + f.bytes.byteLength, 0), 0)
    const done: JobResult['packs'] = []
    const remaining = [...output.packs]
    // 写出与重试同时只有一个在进行：重复或并发的重试不会同时消费剩余的包（漏洞审计报告 P2-26）
    let emitting = false
    const emitOnce = async (): Promise<JobResult> => {
      if (emitting) throw new TranslateError('invalid', '写出正在进行，请等它结束', undefined, 'emit')
      emitting = true
      try {
        return await emitRemaining()
      } finally {
        emitting = false
      }
    }
    const emitRemaining = async (): Promise<JobResult> => {
      while (remaining.length > 0) {
        // 每写一个包之前都查一次取消，取消后不再写下一个（P2-05）
        if (job.signal?.aborted) {
          release()
          return fail('cancelled', '翻译已取消')
        }
        const pack = remaining[0]!
        const packFiles: Record<string, Uint8Array> = {}
        for (const f of pack.files) packFiles[f.path] = f.bytes
        let source: DirectorySource
        try {
          source = await emitter.emit(packFiles)
        } catch (error) {
          if (job.signal?.aborted || isAbort(error)) {
            release()
            return fail('cancelled', '翻译已取消')
          }
          if (error instanceof MemoryBudgetError) {
            usage.outputBytes = error.used
            release()
            return fail('budget', error.message, 'TRANSLATE_BUDGET_EXCEEDED')
          }
          // 写出失败：保留尚未写出的包，交出只补写剩余包的入口（Q53）
          const text = `产物写出失败：${message(error)}`
          const token = {}
          if (latest()) deps.held.current = token
          const live = () => deps.held.current === token
          const retryEmit = async (): Promise<JobResult> => {
            if (!live()) throw new TranslateError('invalid', '暂留的翻译结果已释放，请重新发起作业', undefined, 'emit')
            return emitOnce()
          }
          const discard = () => { if (live()) deps.held.current = undefined }
          throw new TranslateError('unavailable', text, report('unavailable', text), 'emit', retryEmit, discard)
        }
        if (job.signal?.aborted) {
          release()
          return fail('cancelled', '翻译已取消')
        }
        remaining.shift()
        usage.outputBytes += pack.files.reduce((m, f) => m + f.bytes.byteLength, 0)
        deps.progress({ job: id, stage: 'emit', done: usage.outputBytes, total: outTotal })
        done.push({ id: String(pack.manifest.id), kind: String(pack.manifest.kind), source })
      }
      release()
      return { job: id, packs: [...done] }
    }
    if (job.signal?.aborted) return fail('cancelled', '翻译已取消')
    return await emitOnce()
  } catch (error) {
    if (error instanceof TranslateError) {
      if (error.payload) throw error
      return fail(error.reason, error.message)
    }
    return fail('worker', message(error))
  }
}
