// 剧情界面 core:story（设计文稿附录 D Q74、Q89，doc-v1.79.0）：参数只收两种，render 按参数启动播放，结果只广播事实，撤销即停播。
import { describe, expect, it } from 'vitest'
import { storyParams, storyScreen, type FlowEnd, type StoryDeps } from '../../src/core/scriptplay/story'
import type { VmResult } from '../../src/core/scriptplay/vm'

const at = { graph: 'demo:g', node: 'n', pc: 0 }
const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function setup() {
  const calls: string[] = []
  const events: FlowEnd[] = []
  let pending = deferred<{ result: VmResult; chapter?: string }>()
  const deps: StoryDeps = {
    flow: {
      play: (id, seed) => { calls.push(`play:${id}:${seed}`); return pending.promise as Promise<{ result: VmResult; chapter: string }> },
      resume: () => { calls.push('resume'); return pending.promise },
    },
    stop: async () => { calls.push('stop') },
    emit: (payload) => void events.push(payload),
    seed: () => 7,
  }
  const screen = storyScreen(deps)
  const open = (params: Record<string, unknown>) => screen.render({}, { params })
  return { calls, events, open, settle: () => pending, renew: () => { pending = deferred() } }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('core:story 的参数', () => {
  it('只收 { chapter } 或 { resume: true }；都不给、同时给、多带字段、类型不对一律报错', () => {
    expect(storyParams({ chapter: 'demo:ch1' })).toEqual({ chapter: 'demo:ch1' })
    expect(storyParams({ resume: true })).toEqual({ resume: true })
    for (const bad of [{}, { chapter: 'a', resume: true }, { chapter: 'a', extra: 1 }, { chapter: '' }, { chapter: 1 }, { resume: false }, { resume: 'yes' }]) {
      expect(() => storyParams(bad)).toThrow('core:story 的参数')
    }
  })
  it('参数不对时 render 直接抛错，不启动播放', () => {
    const t = setup()
    expect(() => t.open({ chapter: 'a', resume: true })).toThrow()
    expect(t.calls).toEqual([])
  })
})

describe('core:story 的播放与结果', () => {
  it('{ chapter } 以随机种子播放该章；播完广播 ended 并带停下时的章节', async () => {
    const t = setup()
    t.open({ chapter: 'demo:ch1' })
    expect(t.calls).toEqual(['play:demo:ch1:7'])
    t.settle().resolve({ result: { status: 'ended', at }, chapter: 'demo:ch2' })
    await tick()
    expect(t.events).toEqual([{ status: 'ended', at, chapter: 'demo:ch2' }])
  })
  it('{ resume: true } 从读入的存档继续；停止与出错照样广播，主动停播不广播', async () => {
    const t = setup()
    t.open({ resume: true })
    expect(t.calls).toEqual(['resume'])
    t.settle().resolve({ result: { status: 'halted', code: 'SCRIPT_UNKNOWN_COMMAND', op: 'demo:x', at } })
    await tick()
    t.renew()
    t.open({ resume: true })
    t.settle().resolve({ result: { status: 'stopped', at }, chapter: 'demo:ch1' })
    await tick()
    t.renew()
    t.open({ chapter: 'demo:none' })
    t.settle().reject(new Error('没有这个章节：demo:none'))
    await tick()
    expect(t.events).toEqual([
      { status: 'halted', code: 'SCRIPT_UNKNOWN_COMMAND', op: 'demo:x', at },
      { status: 'error', detail: '没有这个章节：demo:none', chapter: 'demo:none' },
    ])
  })
  it('撤销即停播；撤销之后才到的结果不再广播', async () => {
    const t = setup()
    const dispose = t.open({ chapter: 'demo:ch1' })
    dispose()
    expect(t.calls).toEqual(['play:demo:ch1:7', 'stop'])
    t.settle().resolve({ result: { status: 'ended', at }, chapter: 'demo:ch1' })
    await tick()
    expect(t.events).toEqual([])
  })
})
