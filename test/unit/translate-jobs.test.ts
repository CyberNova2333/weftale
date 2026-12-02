// 翻译作业的失败映射与预算范围（附录 D Q34／Q52，doc-v1.36.1）：用伪造的代理条目，不起隔离环境。
import { describe, expect, it, vi } from 'vitest'
import { runJob, resolveBudget, DEFAULT_BUDGET, MAX_BUDGET, TranslateError, type FailedPayload, type JobDeps } from '../../src/core/translate/jobs'
import type { CodecFailure, CodecProxy } from '../../src/shared/codec-types'
import { DIRECTORY_LIMIT_MESSAGE, LISTING_LIMIT, ListingLimitError, type DirectorySource } from '../../src/shared/pack-source'
import { DEFAULT_BUDGET as PACK_BUDGET } from '../../src/core/kernel/guard/judge'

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
    held: {},
  }
}

describe('翻译作业', () => {
  it('在线准备后规则机制留存的目录和规则引用不能改写已冻结请求', async () => {
    const failed: FailedPayload[] = []
    let resume!: () => void
    let ready!: () => void
    const gate = new Promise<void>(resolve => { resume = resolve })
    const prepared = new Promise<void>(resolve => { ready = resolve })
    let retained: Parameters<JobDeps['resolveRule']>[0] | undefined
    const returnedRule = { nested: { value: '准备时' } }
    const run = vi.fn<CodecProxy['run']>(async () => ({ packs: [] }))
    const d = deps(run, failed)
    d.resolveRule = query => { retained = query; return returnedRule }
    d.beforeRun = async () => { ready(); await gate }
    const pending = runJob(d, { input: { source }, rule: 'demo:basic' })
    await prepared
    expect(run).not.toHaveBeenCalled()
    retained!.files[0]!.path = 'changed.json'
    retained!.files[0]!.size = 999
    retained!.files.push({ path: 'late.json', size: 1000 })
    returnedRule.nested.value = '迟到修改'
    resume()
    await pending
    expect(run.mock.calls[0]![0]).toEqual({
      path: 'story.json', format: 'demo-json',
      files: [{ path: 'story.json', size: 10 }, { path: 'media.bin', size: 5 }],
      rule: { nested: { value: '准备时' } },
    })
    expect(Object.isFrozen(run.mock.calls[0]![0].files)).toBe(true)
    expect(Object.isFrozen(run.mock.calls[0]![0].files[0])).toBe(true)
  })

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
  it('写出失败只补写尚未写出的包；放弃或发起新作业即释放暂留结果（Q53）', async () => {
    const failed: FailedPayload[] = []
    const pack = (id: string) => ({ manifest: { id, kind: 'resourcepack' }, files: [{ path: `assets/demo/x/${id}.bin`, bytes: new Uint8Array(3) }] })
    const run: CodecProxy['run'] = async () => ({ packs: [pack('a'), pack('b')] })
    const written: string[] = []
    let breakB = true
    const d = deps(run, failed)
    d.emitter = () => ({
      emit: async (files) => {
        const name = Object.keys(files)[0]!
        if (name.endsWith('b.bin') && breakB) throw new Error('磁盘已满')
        written.push(name)
        return source
      },
    })
    const error = await runJob(d, { input: { source }, rule: 'demo:basic' }).catch((e: unknown) => e) as TranslateError
    expect([error.reason, error.stage, written]).toEqual(['unavailable', 'emit', ['assets/demo/x/a.bin']])
    expect(failed.map((f) => f.reason)).toEqual(['unavailable'])
    breakB = false
    const result = await error.retryEmit!()
    expect(result.packs.map((p) => p.id)).toEqual(['a', 'b'])
    expect(written).toEqual(['assets/demo/x/a.bin', 'assets/demo/x/b.bin'])
    await expect(error.retryEmit!()).rejects.toThrow('已释放')

    breakB = true
    const again = await runJob(d, { input: { source }, rule: 'demo:basic' }).catch((e: unknown) => e) as TranslateError
    again.discard!()
    await expect(again.retryEmit!()).rejects.toThrow('已释放')
    const third = await runJob(d, { input: { source }, rule: 'demo:basic' }).catch((e: unknown) => e) as TranslateError
    await runJob(d, { input: { source }, rule: 'demo:basic' }).catch(() => undefined)
    await expect(third.retryEmit!()).rejects.toThrow('已释放')
  })

  it('写出途中取消即停，不再写下一个包；重试同时只能有一个（漏洞审计报告 P2-05／P2-26）', async () => {
    const failed: FailedPayload[] = []
    const pack = (id: string) => ({ manifest: { id, kind: 'resourcepack' }, files: [{ path: `assets/demo/x/${id}.bin`, bytes: new Uint8Array(3) }] })
    const run: CodecProxy['run'] = async () => ({ packs: [pack('a'), pack('b'), pack('c')] })
    const written: string[] = []
    const controller = new AbortController()
    const d = deps(run, failed)
    d.emitter = () => ({
      emit: async (files) => {
        written.push(Object.keys(files)[0]!)
        controller.abort()
        return source
      },
    })
    const cancelled = await runJob(d, { input: { source }, rule: 'demo:basic', signal: controller.signal }).catch((e: unknown) => e) as TranslateError
    expect([cancelled.reason, written]).toEqual(['cancelled', ['assets/demo/x/a.bin']])

    // 写出失败后连点两次重试：第二次被拒，同一个包不会写两遍
    let fails = true
    let release!: () => void
    const slow = new Promise<void>((r) => { release = r })
    written.length = 0
    d.emitter = () => ({
      emit: async (files) => {
        if (fails) { fails = false; throw new Error('磁盘已满') }
        await slow
        written.push(Object.keys(files)[0]!)
        return source
      },
    })
    const error = await runJob(d, { input: { source }, rule: 'demo:basic' }).catch((e: unknown) => e) as TranslateError
    const first = error.retryEmit!()
    await expect(error.retryEmit!()).rejects.toThrow('写出正在进行')
    release()
    expect((await first).packs.map((p) => p.id)).toEqual(['a', 'b', 'c'])
    expect(written).toEqual(['assets/demo/x/a.bin', 'assets/demo/x/b.bin', 'assets/demo/x/c.bin'])
  })
})

describe('暂留结果只认最近一次作业（复核审计报告 P2-04）', () => {
  it('旧作业稍后写出失败，不覆盖新作业的暂留结果；旧作业的重试即报已释放', async () => {
    const failed: FailedPayload[] = []
    const run = vi.fn<CodecProxy['run']>(async () => ({ packs: [{ manifest: { id: 'demo.out', kind: 'datapack' }, files: [] }] }))
    const held = {}
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const slow = { ...deps(run, failed), held, emitter: () => ({ emit: async () => { await gate; throw new Error('旧作业写出失败') } }) }
    const quick = { ...deps(run, failed), held, emitter: () => ({ emit: async (): Promise<DirectorySource> => { throw new Error('新作业写出失败') } }) }
    const old = runJob(slow, { input: { source }, rule: 'demo:basic' }).then(() => { throw new Error('旧作业不应成功') }, (e: unknown) => e as TranslateError)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const fresh = await runJob(quick, { input: { source }, rule: 'demo:basic' }).then(() => { throw new Error('新作业不应成功') }, (e: unknown) => e as TranslateError)
    release()
    const stale = await old
    expect([stale.message, fresh.message]).toEqual(['产物写出失败：旧作业写出失败', '产物写出失败：新作业写出失败'])
    await expect(stale.retryEmit!()).rejects.toThrow('已释放')
    // 新作业的暂留仍在：重试照常走到写出（这里写出器仍失败）
    await expect(fresh.retryEmit!()).rejects.toThrow('新作业写出失败')
  })
})

describe('目录输入的文件数上限（附录 D Q77）', () => {
  it('来源列到 100,001 个文件：作业明确报超限，不按截断后的目录继续', async () => {
    expect(LISTING_LIMIT).toBe(100_000)
    expect(PACK_BUDGET.fileCount).toBe(LISTING_LIMIT)
    const failed: FailedPayload[] = []
    const run = vi.fn<CodecProxy['run']>(async () => ({ packs: [] }))
    const crowd: DirectorySource = {
      list: async () => [{ path: 'story.json', size: 10 }, ...Array.from({ length: LISTING_LIMIT }, (_, i) => ({ path: `f/${i}.bin`, size: 0 }))],
      read: async () => new Uint8Array(0),
    }
    const error = await runJob(deps(run, failed), { input: { source: crowd }, rule: 'demo:basic' }).catch((e: unknown) => e) as TranslateError
    expect([error.reason, error.message]).toEqual(['invalid', '输入目录的文件数超出上限（100,000）'])
    expect(run).not.toHaveBeenCalled()
  })
  it('来源在列举时就报超限（宿主的目录数上限，附录 D Q79）：作业明确报超限，不按读不到处理', async () => {
    const failed: FailedPayload[] = []
    const run = vi.fn<CodecProxy['run']>(async () => ({ packs: [] }))
    const deep: DirectorySource = { list: async () => { throw new ListingLimitError(DIRECTORY_LIMIT_MESSAGE) }, read: async () => new Uint8Array(0) }
    const error = await runJob(deps(run, failed), { input: { source: deep }, rule: 'demo:basic' }).catch((e: unknown) => e) as TranslateError
    expect([error.reason, error.message]).toEqual(['invalid', '输入目录的目录数超出上限（100,000）'])
    expect(run).not.toHaveBeenCalled()
  })
})
