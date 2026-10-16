// 翻译作业的失败映射与预算范围（附录 D Q34／Q52，doc-v1.36.1）：用伪造的代理条目，不起隔离环境。
import { describe, expect, it } from 'vitest'
import { runJob, resolveBudget, DEFAULT_BUDGET, MAX_BUDGET, type FailedPayload, type JobDeps } from '../../src/core/translate/jobs'
import type { CodecFailure, CodecProxy } from '../../src/shared/codec-types'

/** 与 Kernel 的 IsolationError 同形：Translate 只按字段识别，不 import Kernel。 */
const isolationError = (reason: CodecFailure['reason'], message: string, exceeded?: CodecFailure['exceeded']) =>
  Object.assign(new Error(message), { name: 'IsolationError', reason, ...(exceeded ? { exceeded } : {}) })

const files = { 'story.json': new Uint8Array(10), 'media.bin': new Uint8Array(5) }
const source = {
  list: async () => Object.entries(files).map(([path, b]) => ({ path, size: b.byteLength })),
  read: async (path: string) => files[path as keyof typeof files]!.slice(),
}
const rule = { format: 'demo-json', entry: 'story.json', detect: { paths: ['story.json'] }, rule: {} }

function deps(run: CodecProxy['run'], failed: FailedPayload[]): JobDeps {
  const proxy: CodecProxy = { unit: { id: 'demo.codec', version: '1.0.0' }, formats: ['demo-json'], caps: ['caps:raw-bytes', 'caps:fs-read'], run }
  let clock = 0
  return {
    rule: (id) => (id === 'demo:basic' ? rule : undefined),
    codecs: () => [['demo', proxy]],
    pickCodec: (q, preferred) => preferred ?? q.candidates[0],
    resolveRule: (q) => q.rule.rule,
    emitter: () => ({ emit: async () => source }),
    progress: () => undefined,
    failed: (p) => void failed.push(p),
    newId: () => 'job-1',
    now: () => (clock += 1000),
  }
}

describe('翻译作业', () => {
  it('超预算 → budget + TRANSLATE_BUDGET_EXCEEDED，并给出超限项的实际用量与三项上限', async () => {
    const failed: FailedPayload[] = []
    const run: CodecProxy['run'] = async (_req, read) => {
      await read('story.json', 'decode')
      throw isolationError('budget', '翻译累计输入超过预算', { metric: 'inputBytes', used: 2 * 1024 ** 3 })
    }
    await expect(runJob(deps(run, failed), { input: { source }, rule: 'demo:basic', budget: { inputBytes: 2 * 1024 ** 3 - 1 } }))
      .rejects.toMatchObject({ reason: 'budget' })
    expect(failed).toEqual([{
      job: 'job-1', reason: 'budget', code: 'TRANSLATE_BUDGET_EXCEEDED', message: '翻译累计输入超过预算',
      usage: { milliseconds: expect.any(Number), inputBytes: 2 * 1024 ** 3, outputBytes: 0 },
      budget: { ...DEFAULT_BUDGET, inputBytes: 2 * 1024 ** 3 - 1 },
    }])
  })
  it('隔离环境不可用 → unavailable；取消 → cancelled；其他错误 → worker', async () => {
    const cases: Array<[unknown, string]> = [
      [isolationError('unavailable', '当前宿主不支持隔离翻译'), 'unavailable'],
      [new DOMException('翻译已取消', 'AbortError'), 'cancelled'],
      [new Error('未知'), 'worker'],
    ]
    for (const [error, reason] of cases) {
      const failed: FailedPayload[] = []
      await expect(runJob(deps(async () => { throw error }, failed), { input: { source }, rule: 'demo:basic' })).rejects.toMatchObject({ reason })
      expect(failed.map((f) => [f.reason, f.code])).toEqual([[reason, undefined]])
    }
  })
  it('预算只能在默认值与上限之间调整（墙钟 30–240 分钟，输入与输出各 1–8 GiB）', () => {
    expect(resolveBudget(undefined)).toEqual(DEFAULT_BUDGET)
    expect(resolveBudget(MAX_BUDGET)).toEqual(MAX_BUDGET)
    expect(resolveBudget({ milliseconds: 60 * 60 * 1000 })).toEqual({ ...DEFAULT_BUDGET, milliseconds: 60 * 60 * 1000 })
    for (const bad of [{ milliseconds: 241 * 60 * 1000 }, { outputBytes: 1024 ** 3 - 1 }, { inputBytes: 1.5 }]) {
      expect(() => resolveBudget(bad)).toThrow('预算超出可调范围')
    }
  })
})
