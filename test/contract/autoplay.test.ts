// 已读、自动与快进（设计文稿附录 D Q55 F2、Q56、Q58、Q64、Q65，doc-v1.55.0）：两端各跑一遍；内置对话框的部分只在网页端跑。
import { standardInputRoute } from '../../src/shared/input-route'
import { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { AutoplayPolicy, VmService } from '../../src/core/scriptplay/index'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'
import { builtinRenderers } from '../../src/core/scriptplay/renderers'
import type { ImplSlot } from '../../src/shared/slots'
import type { IrText, ScriptGraph } from '../../src/shared/ir'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

interface Probe { lines: unknown[]; fast: boolean[] }
const probe = () => (globalThis as unknown as { __ap: Probe }).__ap
beforeEach(() => { (globalThis as unknown as { __ap: Probe }).__ap = { lines: [], fast: [] } })

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const keys = newKeyPair()
const say = (text: string) => ({ op: 'core:say', args: { text } })

const graph: ScriptGraph = {
  ir: '1.0', id: 'demo:read', entry: 'start',
  nodes: {
    start: { body: [say('一'), { op: 'core:bg', args: { asset: null } }, say('二'), { op: 'core:choice', args: { options: [{ text: '走', edge: 'go' }] } }] },
    end: { body: [say('三')] },
  },
  edges: [{ id: 'go', from: 'start', to: 'end' }],
}

async function setup() {
  h = await startKernel({ save: true })
  // 真实宿主会保留已读记录；每次装载用独立图 ID，同一用例的两遍播放仍共用它。
  const graphId = `demo:read-${crypto.randomUUID()}`
  const story = await makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
    [`data/script/graphs/${graphId.replace(':', '/')}.json`]: JSON.stringify({ value: { ...graph, id: graphId } }),
  })
  expect(status(await h.control.load(builtin(story)))).toEqual(['loaded:datapack'])
  const plugin = await makeUnit({
    ...baseManifest, id: 'demo.probe', kind: 'plugin', entry: 'code/index.js', budget: {},
    registers: [{ slot: 'dialog:renderer@1', name: 'test' }, { slot: 'choice:renderer@1', name: 'test' }, { slot: 'script:presentation@1', name: 'core:bg' }],
  }, {
    'code/index.js': `export const inject = ['dialog:renderer@1', 'choice:renderer@1', 'script:presentation@1']
export function apply(ctx) {
  ctx['dialog:renderer@1'].register('test', { say: async (line) => { globalThis.__ap.lines.push(line.text) } })
  ctx['choice:renderer@1'].register('test', { choose: async () => 0 })
  ctx['script:presentation@1'].register('core:bg', { run: async (args, c) => { globalThis.__ap.fast.push(c.fast) } })
}`,
  }, await keys)
  expect(status(await h.control.load(builtin(plugin)))).toEqual(['loaded:plugin'])
  ;(h.root.get('dialog:renderer@1') as ImplSlot<unknown>).select('test')
  ;(h.root.get('choice:renderer@1') as ImplSlot<unknown>).select('test')
  return { graphId, vm: h.root.get('script:vm') as VmService, policy: h.root.get('autoplay:policy@1') as unknown as { current(): { impl: AutoplayPolicy } } }
}

describe('已读与快进（Q65）', () => {
  it.each([1, 2])('快进只跳已读（独立运行 %i）：未读台词即切回 off（unread）；遇到选项切回 off（choice）；推进通知带台词', async () => {
    const { graphId, vm, policy } = await setup()
    const p = policy.current().impl
    const reasons: string[] = []
    p.subscribe((s, reason) => void reasons.push(`${s.mode}:${reason}`))
    const advances: unknown[] = []
    h!.root.on('script:on-advance', (payload) => void advances.push((payload as { line: unknown }).line))

    p.set({ mode: 'fast' })
    vm.start(graphId, 1)
    expect((await vm.play()).status).toBe('ended')
    expect(reasons).toEqual(['fast:user', 'off:unread'])
    expect(advances).toEqual([{ text: '一' }, { text: '二' }, { text: '三' }])

    // 第二遍：三句都已读，快进一路走到选项才停；演出指令拿到 fast
    reasons.length = 0
    probe().fast.length = 0
    p.set({ mode: 'fast' })
    vm.start(graphId, 1)
    expect((await vm.play()).status).toBe('ended')
    expect(reasons).toEqual(['fast:user', 'off:choice'])
    expect(probe().fast).toEqual([true])
  })

  it('跳未读打开时快进不因未读停下；自动遇到选项保持', async () => {
    const { graphId, vm, policy } = await setup()
    const p = policy.current().impl
    const reasons: string[] = []
    p.subscribe((s, reason) => void reasons.push(`${s.mode}:${reason}`))
    p.set({ mode: 'fast', fastUnread: true })
    vm.start(graphId, 2)
    await vm.play()
    expect(reasons).toEqual(['fast:user', 'off:choice'])
    reasons.length = 0
    p.set({ mode: 'auto' })
    vm.start(graphId, 3)
    await vm.play()
    expect(reasons).toEqual(['auto:user'])
    expect(p.get().mode).toBe('auto')
  })
})

describe.skipIf(typeof document === 'undefined')('内置对话框的自动与快进（Q56／Q58／Q64）', () => {
  const roots: HTMLElement[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) root.remove()
    vi.useRealTimers()
  })

  function harness(policy: AutoplayPolicy, unlocked = true) {
    vi.useFakeTimers()
    const surface = document.createElement('section')
    document.body.append(surface)
    roots.push(surface)
    const ctx = new Context()
    const voices: string[] = []
    ctx.provide('input:route', standardInputRoute)
    ctx.provide('platform:host', { surface: () => surface })
    ctx.provide('text:view', { render: async (text: IrText, target: Element) => { target.textContent = String(text) } })
    ctx.provide('i18n:runtime', { subscribe: () => () => {} })
    ctx.provide('audio:channel', { playVoice: async (v: string) => void voices.push(`play:${v}`), stop: (c: string) => void voices.push(`stop:${c}`) })
    ctx.provide('audio:mixer', { unlocked: () => unlocked })
    return { ctx, voices, renderers: builtinRenderers(ctx, { autoplay: () => policy }) }
  }

  it('自动：语音结束后等 delayMs 推进；推进时语音即停', async () => {
    const policy = builtinAutoplay()
    policy.set({ mode: 'auto', delayMs: 1000 })
    const t = harness(policy)
    let done = false
    const pending = t.renderers.dialog.say({ text: '台词', voice: 'assets/demo/voice/a.ogg' }).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(2000)
    expect(done).toBe(false)
    t.ctx.emit('audio:on-voice', { vpath: 'assets/demo/voice/a.ogg', state: 'end' })
    await vi.advanceTimersByTimeAsync(999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    await pending
    expect(t.voices).toEqual(['play:assets/demo/voice/a.ogg', 'stop:voice'])
  })

  it('自动：音频未解锁时语音被丢弃（Q59），这一句按没有语音处理，等 delayMs 照常推进', async () => {
    const policy = builtinAutoplay()
    policy.set({ mode: 'auto', delayMs: 1000 })
    const t = harness(policy, false)
    let done = false
    const pending = t.renderers.dialog.say({ text: '台词', voice: 'assets/demo/voice/a.ogg' }).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    await pending
    // 仍交给 Audio 一次：引擎借此先拿到上下文，解锁后才收得到状态变化；没有在播的语音，推进时不必停
    expect(t.voices).toEqual(['play:assets/demo/voice/a.ogg'])
  })

  it('快进：不播语音、文字画好即推进；中途切到 off 即停止自动推进', async () => {
    const policy = builtinAutoplay()
    policy.set({ mode: 'fast' })
    const t = harness(policy)
    await t.renderers.dialog.say({ text: '台词', voice: 'assets/demo/voice/a.ogg' })
    expect(t.voices).toEqual([])
    policy.set({ mode: 'auto', delayMs: 500 })
    let done = false
    void t.renderers.dialog.say({ text: '下一句' }).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(100)
    policy.set({ mode: 'off' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(done).toBe(false)
  })
})
