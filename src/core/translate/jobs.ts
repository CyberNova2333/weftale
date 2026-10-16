// 翻译作业（设计文稿 §10.3 离线翻译、附录 D Q34／Q48／Q52，doc-v1.36.1）：
// 识别核验 → 经 translate:resolve-pipeline 选翻译器 → 隔离运行（主 realm 代该单元读取本次输入）→ 逐包写出。
// 产物写出后不自动装载；失败一律发 translate:on-failed，超预算附 TRANSLATE_BUDGET_EXCEEDED 与三项实际值、上限。

import type { CodecBudget, CodecFailure, CodecOutput, CodecProxy } from '../../shared/codec-types'
import type { DirectorySource, PackFile } from '../../shared/pack-source'
import type { JsonValue } from '../../shared/jcs'
import { inputPathSafe, type TranslateRule } from './rules'

const MINUTE = 60 * 1000
const GIB = 1024 * 1024 * 1024
/** 默认预算（Q34）；重试时可调高到上限（Q52：墙钟 30–240 分钟、输入与输出各 1–8 GiB）。 */
export const DEFAULT_BUDGET: Readonly<CodecBudget> = Object.freeze({ milliseconds: 30 * MINUTE, inputBytes: GIB, outputBytes: GIB })
export const MAX_BUDGET: Readonly<CodecBudget> = Object.freeze({ milliseconds: 240 * MINUTE, inputBytes: 8 * GIB, outputBytes: 8 * GIB })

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

export class TranslateError extends Error {
  constructor(readonly reason: FailReason, message: string, readonly payload?: FailedPayload) {
    super(message)
    this.name = 'TranslateError'
  }
}

export interface JobDeps {
  rule(id: string): TranslateRule | undefined
  codecs(): Array<[string, CodecProxy]>
  /** translate:resolve-pipeline：输入候选，输出所用实现名。 */
  pickCodec(query: { format: string; candidates: string[] }, preferred: string | undefined): string | undefined
  /** translate:resolve-rule：输出交给 codec 的规则 JSON。 */
  resolveRule(query: { rule: TranslateRule; format: string; files: PackFile[] }): JsonValue
  /** translate:emitter@1 的当前条目；不可用返回 undefined。 */
  emitter(): { emit(files: Record<string, Uint8Array>): Promise<DirectorySource> } | undefined
  progress(payload: ProgressPayload): void
  failed(payload: FailedPayload): void
  newId(): string
  now(): number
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

export async function runJob(deps: JobDeps, job: TranslateJob): Promise<JobResult> {
  const id = deps.newId()
  const started = deps.now()
  const usage: CodecBudget = { milliseconds: 0, inputBytes: 0, outputBytes: 0 }
  let budget = { ...DEFAULT_BUDGET }
  const fail = (reason: FailReason, message: string, code?: 'TRANSLATE_BUDGET_EXCEEDED'): never => {
    usage.milliseconds = Math.max(usage.milliseconds, Math.round(deps.now() - started))
    const payload: FailedPayload = { job: id, reason, ...(code ? { code } : {}), message, usage: { ...usage }, budget: { ...budget } }
    deps.failed(payload)
    throw new TranslateError(reason, message, payload)
  }
  try {
    budget = resolveBudget(job.budget)
    if (job.signal?.aborted) fail('cancelled', '翻译已取消')
    // ① 识别核验：规则存在、入口在输入内
    const rule = deps.rule(job.rule)
    if (!rule) return fail('invalid', `没有这条翻译规则：${job.rule}`)
    const files = (await job.input.source.list()).map((f) => ({ path: f.path, size: f.size }))
    if (!files.every((f) => inputPathSafe(f.path) && Number.isSafeInteger(f.size) && f.size >= 0)) return fail('invalid', '输入中含有不合法的路径或大小')
    if (!files.some((f) => f.path === rule.entry)) return fail('invalid', `输入中没有规则指定的入口：${rule.entry}`)
    const total = files.reduce((n, f) => n + f.size, 0)
    deps.progress({ job: id, stage: 'detect', done: 1, total: 1 })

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

    // ② 隔离运行：主 realm 代该单元读取，仅限本次输入；读入与复制分别计进度
    let copied = 0
    const read = async (path: string, stage: 'decode' | 'copy') => {
      const bytes = await job.input.source.read(path)
      usage.inputBytes += bytes.byteLength
      if (stage === 'copy') {
        copied += bytes.byteLength
        deps.progress({ job: id, stage: 'copy', done: copied, total })
      } else deps.progress({ job: id, stage: 'decode', done: usage.inputBytes - copied, total })
      return bytes
    }
    const request = { path: rule.entry, format: rule.format, rule: deps.resolveRule({ rule, format: rule.format, files }), files }
    let output: CodecOutput
    try {
      output = await proxy.run(request, read, { budget, ...(job.signal ? { signal: job.signal } : {}) })
    } catch (error) {
      if (isAbort(error)) return fail('cancelled', '翻译已取消')
      if (isCodecFailure(error)) {
        if (error.exceeded) usage[error.exceeded.metric] = error.exceeded.used
        return fail(error.reason, error.message, error.reason === 'budget' ? 'TRANSLATE_BUDGET_EXCEEDED' : undefined)
      }
      return fail('worker', error instanceof Error ? error.message : '翻译器执行失败')
    }

    // ③ 逐包写出：单包提交，不含跨包事务（Q48）；写出不授予信任、不自动装载
    const outTotal = output.packs.reduce((n, p) => n + p.files.reduce((m, f) => m + f.bytes.byteLength, 0), 0)
    const packs: JobResult['packs'] = []
    for (const pack of output.packs) {
      if (job.signal?.aborted) return fail('cancelled', '翻译已取消')
      const files: Record<string, Uint8Array> = {}
      for (const f of pack.files) files[f.path] = f.bytes
      let source: DirectorySource
      try {
        source = await emitter.emit(files)
      } catch (error) {
        return fail('unavailable', `产物写出失败：${error instanceof Error ? error.message : String(error)}`)
      }
      usage.outputBytes += pack.files.reduce((m, f) => m + f.bytes.byteLength, 0)
      deps.progress({ job: id, stage: 'emit', done: usage.outputBytes, total: outTotal })
      packs.push({ id: String(pack.manifest.id), kind: String(pack.manifest.kind), source })
    }
    return { job: id, packs }
  } catch (error) {
    if (error instanceof TranslateError) {
      if (error.payload) throw error
      return fail(error.reason, error.message)
    }
    return fail('worker', error instanceof Error ? error.message : '翻译作业失败')
  }
}
