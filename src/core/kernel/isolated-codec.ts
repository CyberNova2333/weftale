// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import workerSource from './codec-worker.js?raw'
import { IsolationError, runIsolatedProtocol, TRANSLATE_BUDGET, type IsolationBudget } from '../../shared/isolated-realm'
import { canonicalize, type JsonValue } from '../../shared/jcs'
import { codecPathSafe, PACK_LIMIT_MESSAGES, prepareCodecOutput, type CodecOutput } from './codec-output'
import { DEFAULT_BUDGET } from './guard/judge'
export type { CodecOutput } from './codec-output'

interface CodecFile { path: string; size: number }
interface CodecOptions { path: string; format: string; rule: JsonValue; files: CodecFile[] }

/**
 * 隔离翻译器的读请求（漏洞审计报告 P2-20，2026-10-17 开发者裁定）：同时至多 64 个；每次读取至少按 4 KiB 计入
 * 输入预算，零字节文件也不能被无限次读取。
 */
export const MAX_OUTSTANDING_READS = 64
export const MIN_READ_CHARGE = 4096

function invalid(message: string): never { throw new IsolationError('worker', message) }
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const jsonCopy = (value: unknown): JsonValue => JSON.parse(canonicalize(value)) as JsonValue

export async function runIsolatedCodec(options: {
  source: string
  /** 清单声明的格式名（附录 D Q52）；给出时须与 Worker 导出一致，否则以 invalid 失败。 */
  formats?: readonly string[]
  options: CodecOptions
  /** stage：decode 为翻译器经读取桥请求的输入，copy 为整理产物时按 copyFrom 原样复制（供进度区分工序，Q52）。 */
  read(path: string, stage: 'decode' | 'copy'): Promise<Uint8Array>
  budget?: IsolationBudget
  signal?: AbortSignal
}): Promise<CodecOutput> {
  const directory = new Map<string, number>()
  for (const file of options.options.files) {
    if (!codecPathSafe(file.path) || !Number.isSafeInteger(file.size) || file.size < 0 || directory.has(file.path)) invalid('翻译输入目录不合法或含有重名项')
    directory.set(file.path, file.size)
  }
  const request: CodecOptions = {
    path: options.options.path, format: options.options.format, rule: jsonCopy(options.options.rule),
    files: [...directory].map(([path, size]) => ({ path, size })),
  }
  if (!directory.has(request.path) || typeof request.format !== 'string' || !request.format.trim()) invalid('翻译入口不在获准目录内或格式名为空')
  const read = options.read
  const requests = new Set<number>()
  let consumed = 0
  let outstanding = 0
  let finalizing = false
  // Worker 交出结果前先按这些上限核对（附录 D Q79）
  const limits = {
    outputBytes: (options.budget ?? TRANSLATE_BUDGET).outputBytes,
    fileCount: DEFAULT_BUDGET.fileCount, fileBytes: DEFAULT_BUDGET.fileBytes, packBytes: DEFAULT_BUDGET.archiveBytes,
  }
  return runIsolatedProtocol<CodecOutput>({
    source: workerSource, payload: { source: options.source, options: request, limits, ...(options.formats ? { formats: [...options.formats] } : {}) }, budget: options.budget, signal: options.signal,
    async receive(value, channel) {
      if (finalizing) invalid('翻译器在提交产物后继续发送消息')
      if (!record(value)) invalid('翻译器消息不合法')
      const readFile = async (path: string, stage: 'decode' | 'copy' = 'decode'): Promise<Uint8Array<ArrayBuffer>> => {
        channel.ensureActive()
        const size = directory.get(path)
        if (size === undefined) invalid('翻译器请求了未获准的输入')
        const charge = Math.max(size, MIN_READ_CHARGE)
        if (charge > channel.budget.inputBytes - consumed) throw new IsolationError('budget', '翻译累计输入超过预算', { metric: 'inputBytes', used: consumed + charge })
        consumed += charge
        const bytes = await read(path, stage)
        channel.ensureActive()
        if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer) || bytes.byteLength !== size) invalid('翻译输入内容长度与获准目录不一致')
        return bytes.slice()
      }
      if (value.kind === 'read') {
        if (!Number.isSafeInteger(value.id) || (value.id as number) < 1 || requests.has(value.id as number)
          || typeof value.path !== 'string' || !directory.has(value.path)) invalid('翻译器请求了未获准的输入或重复请求编号')
        requests.add(value.id as number)
        if (outstanding >= MAX_OUTSTANDING_READS) invalid('翻译器同时发出的读请求过多')
        const path = value.path as string
        outstanding++
        let bytes: Uint8Array<ArrayBuffer>
        try {
          bytes = await readFile(path)
        } finally {
          outstanding--
        }
        if (!finalizing) channel.send({ kind: 'file', id: value.id, bytes }, [bytes.buffer])
        return
      }
      if (value.kind === 'mismatch') throw new IsolationError('invalid', '翻译器导出的 formats 与清单声明不一致')
      // Worker 交出前的核对（Q79）：只认固定的原因，说法与主页面复核相同；用量须确实超出预算，否则按刚超出计
      if (value.kind === 'refused') invalid(Object.hasOwn(PACK_LIMIT_MESSAGES, value.code as string) ? PACK_LIMIT_MESSAGES[value.code as keyof typeof PACK_LIMIT_MESSAGES] : '翻译产物超出单元包上限')
      if (value.kind === 'over') {
        const used = Number.isSafeInteger(value.used) && (value.used as number) > channel.budget.outputBytes ? value.used as number : channel.budget.outputBytes + 1
        throw new IsolationError('budget', '翻译累计输出超过预算', { metric: 'outputBytes', used })
      }
      if (value.kind === 'failed') invalid(`隔离翻译执行失败：${typeof value.message === 'string' ? value.message.slice(0, 256) : '未知错误'}`)
      if (value.kind !== 'result') invalid('翻译器返回了未知消息')
      finalizing = true
      channel.finish(await prepareCodecOutput(value.value, directory, (path) => readFile(path, 'copy'), channel.budget.outputBytes, channel.ensureActive))
    },
  })
}
