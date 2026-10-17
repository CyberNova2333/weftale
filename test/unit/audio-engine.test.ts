// Audio 播放引擎（设计文稿附录 D Q56／Q58／Q59，doc-v1.48.0）：用假的 Web Audio 上下文直接驱动，不起 Kernel。
import { describe, expect, it } from 'vitest'
import { AudioEngine, builtinBus, type Channel, type ContextLike, type EngineDeps, type MixQuery, type Pcm } from '../../src/core/audio/engine'

class FakeParam {
  value = 1
  readonly log: string[] = []
  setValueAtTime(v: number, t: number) { this.value = v; this.log.push(`set ${v}@${t}`) }
  linearRampToValueAtTime(v: number, t: number) { this.value = v; this.log.push(`ramp ${v}@${t}`) }
  cancelScheduledValues() {}
}
class FakeNode {
  connected: unknown[] = []
  connect(d: unknown) { this.connected.push(d); return d }
  disconnect() { this.connected = [] }
}
class FakeGain extends FakeNode { readonly gain = new FakeParam() }
class FakeBuffer {
  readonly data: Float32Array[]
  constructor(readonly channels: number, readonly length: number, readonly sampleRate: number) { this.data = Array.from({ length: channels }, () => new Float32Array(length)) }
  copyToChannel(src: Float32Array, i: number) { this.data[i]!.set(src) }
}
class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null
  loop = false
  loopStart = 0
  loopEnd = 0
  onended: (() => void) | null = null
  started = false
  stoppedAt: number | undefined
  start() { this.started = true }
  stop(when?: number) { this.stoppedAt = when ?? 0 }
}
class FakeContext {
  currentTime = 0
  state = 'suspended'
  readonly destination = new FakeNode()
  readonly sources: FakeSource[] = []
  readonly gains: FakeGain[] = []
  readonly #listeners = new Set<() => void>()
  createGain() { const g = new FakeGain(); this.gains.push(g); return g }
  createBuffer(c: number, l: number, r: number) { return new FakeBuffer(c, l, r) }
  createBufferSource() { const s = new FakeSource(); this.sources.push(s); return s }
  addEventListener(_t: 'statechange', f: () => void) { this.#listeners.add(f) }
  removeEventListener(_t: 'statechange', f: () => void) { this.#listeners.delete(f) }
  unlock() { this.state = 'running'; for (const f of this.#listeners) f() }
}

const pcm = (length = 8, loop?: { start: number; end: number }): Pcm => ({ sampleRate: 8000, channels: [new Float32Array(length).fill(0.5)], ...(loop ? { loop } : {}) })
const tick = () => new Promise((r) => setTimeout(r, 0))
const A = 'assets/demo/sound/a.ogg'
const B = 'assets/demo/sound/b.ogg'
const C = 'assets/demo/sound/c.ogg'

function setup(options: { unlocked?: boolean; mix?: (q: MixQuery) => number; files?: Record<string, Pcm> } = {}) {
  const ctx = new FakeContext()
  if (options.unlocked !== false) ctx.state = 'running'
  const files: Record<string, Pcm> = options.files ?? { [A]: pcm(), [B]: pcm(), [C]: pcm() }
  const acquired: string[] = []
  const released: string[] = []
  const gates = new Map<string, Promise<void>>()
  const voice: string[] = []
  const ended: string[] = []
  const warnings: string[] = []
  // 条目对象须稳定：引擎按身份判断生效的输出是否被更换（被更换即拆图重建）
  const output = { context: () => ctx as unknown as ContextLike, unlocked: () => ctx.state === 'running' }
  const deps: EngineDeps = {
    output: () => output,
    bus: () => builtinBus,
    acquire: async (vpath) => {
      acquired.push(vpath)
      await gates.get(vpath)
      return { value: files[vpath]!, release: () => void released.push(vpath) }
    },
    mix: { run: (q, impl) => (options.mix ?? impl)(q) },
    onVoice: (p) => void voice.push(`${p.state}:${p.vpath}`),
    onTrackEnd: (p) => void ended.push(`${p.channel}:${p.vpath}`),
    warn: (m) => void warnings.push(m),
  }
  const engine = new AudioEngine(deps)
  /** 某个曲目对应的源：按取用顺序找到 buffer 里的数据不可靠，故按创建顺序取。 */
  const gainOf = (s: FakeSource) => s.connected[0] as FakeGain
  return { ctx, engine, acquired, released, gates, voice, ended, warnings, gainOf }
}

describe('解锁前的指令（Q59）', () => {
  it('bgm 与 ambient 各记下最近一次、解锁后播放；se 与 voice 丢弃', async () => {
    const t = setup({ unlocked: false })
    await t.engine.play('bgm', A)
    await t.engine.play('bgm', B)
    await t.engine.play('ambient', C)
    await t.engine.play('se', A)
    await t.engine.play('voice', A)
    expect(t.engine.unlocked()).toBe(false)
    expect(t.ctx.sources).toHaveLength(0)
    t.ctx.unlock()
    await tick()
    expect(t.acquired).toEqual([B, C])
    expect(t.ctx.sources.map((s) => s.started)).toEqual([true, true])
    expect(t.voice).toEqual([])
  })
  it('stop 清掉解锁前记下的该通道指令', async () => {
    const t = setup({ unlocked: false })
    await t.engine.play('bgm', A)
    t.engine.stop('bgm')
    t.ctx.unlock()
    await tick()
    expect(t.acquired).toEqual([])
  })
})

describe('播放语义（Q59）', () => {
  it('bgm 换曲：旧曲按 fadeMs 淡出、新曲淡入；同曲不重播只调音量；循环点按采样位置换算', async () => {
    const t = setup({ files: { [A]: pcm(16, { start: 4, end: 12 }), [B]: pcm() } })
    await t.engine.play('bgm', A, { fadeMs: 1000 })
    const [a] = t.ctx.sources
    expect([a!.loop, a!.loopStart, a!.loopEnd]).toEqual([true, 4 / 8000, 12 / 8000])
    await t.engine.play('bgm', B, { fadeMs: 500 })
    const b = t.ctx.sources[1]!
    expect(a!.stoppedAt).toBe(0.5)
    expect(t.gainOf(a!).gain.log.at(-1)).toBe('ramp 0@0.5')
    expect(t.gainOf(b).gain.log).toEqual(['set 0@0', 'ramp 1@0.5'])
    await t.engine.play('bgm', B, { volume: 0.5 })
    expect(t.ctx.sources).toHaveLength(2)
    expect(t.gainOf(b).gain.value).toBe(0.5)
    expect(t.released).toEqual([A, B])
  })
  it('se 可叠加、缺省不循环；stop 全停且不发 on-track-end', async () => {
    const t = setup()
    await t.engine.play('se', A)
    await t.engine.play('se', A)
    expect(t.ctx.sources.map((s) => [s.started, s.loop])).toEqual([[true, false], [true, false]])
    t.engine.stop('se', { fadeMs: 200 })
    expect(t.ctx.sources.map((s) => s.stoppedAt)).toEqual([0.2, 0.2])
    for (const s of t.ctx.sources) s.onended?.()
    expect(t.ended).toEqual([])
  })
  it('语音先停当前再播；开始与结束各发一次；自然播完另发 on-track-end', async () => {
    const t = setup()
    await t.engine.play('voice', A)
    await t.engine.play('voice', B)
    expect(t.voice).toEqual([`start:${A}`, `end:${A}`, `start:${B}`])
    t.ctx.sources[1]!.onended?.()
    expect(t.voice).toEqual([`start:${A}`, `end:${A}`, `start:${B}`, `end:${B}`])
    expect(t.ended).toEqual([`voice:${B}`])
  })
  it('循环的曲目不发 on-track-end；被新曲替换也不发', async () => {
    const t = setup()
    await t.engine.play('ambient', A)
    await t.engine.play('ambient', B)
    for (const s of t.ctx.sources) s.onended?.()
    expect(t.ended).toEqual([])
  })
  it('取用期间被更新的指令取代或被停：本次不出声', async () => {
    const t = setup()
    let open!: () => void
    t.gates.set(A, new Promise<void>((r) => { open = r }))
    const first = t.engine.play('bgm', A)
    await t.engine.play('bgm', B)
    open()
    await first
    expect(t.ctx.sources).toHaveLength(1)
    t.gates.set(C, new Promise<void>((r) => { open = r }))
    const third = t.engine.play('se', C)
    t.engine.stop('se')
    open()
    await third
    expect(t.ctx.sources).toHaveLength(1)
    expect(t.released).toEqual([B, A, C])
  })
})

describe('音量与 audio:resolve-mix（Q58、Q59）', () => {
  it('缺省全为 1 且冻结；越界报错；通道音量 × 播放音量 × 总音量', async () => {
    const t = setup()
    const v = t.engine.volumes()
    expect(v).toEqual({ master: 1, bgm: 1, se: 1, voice: 1, ambient: 1 })
    expect(Object.isFrozen(v)).toBe(true)
    expect(() => t.engine.setVolume('bgm', 1.5)).toThrow()
    expect(() => t.engine.setVolume('music' as Channel, 0.5)).toThrow()
    await t.engine.play('bgm', A, { volume: 0.5 })
    t.engine.setVolume('bgm', 0.5)
    t.engine.setVolume('master', 0.5)
    expect(t.gainOf(t.ctx.sources[0]!).gain.value).toBe(0.125)
  })
  it('插槽结果不是 0–1 的有限数：按默认结果处理并留告警', async () => {
    const t = setup({ mix: () => 2 })
    await t.engine.play('se', A, { volume: 0.4 })
    expect(t.gainOf(t.ctx.sources[0]!).gain.value).toBe(0.4)
    expect(t.warnings).toHaveLength(1)
  })
  it('非法参数明确报错', async () => {
    const t = setup()
    await expect(t.engine.play('music' as Channel, A)).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.engine.play('se', 'data/x.ogg')).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.engine.play('se', A, { volume: -1 })).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.engine.play('se', A, { fadeMs: Number.NaN })).rejects.toMatchObject({ reason: 'invalid' })
    expect(() => t.engine.stop('se', { fadeMs: -1 })).toThrow()
  })
})

describe('语音音量 voiceLevel（Q68）', () => {
  class FakeAnalyser extends FakeNode {
    fftSize = 2048
    level = 0
    getFloatTimeDomainData(a: Float32Array) { a.fill(this.level) }
  }
  it('没有分析节点的环境与没有语音在播时为 0', async () => {
    const t = setup()
    expect(t.engine.voiceLevel()).toBe(0)
    await t.engine.play('voice', A)
    expect(t.engine.voiceLevel()).toBe(0)
  })
  it('取调节之前的信号：分析节点从源接出、不接输出；语音调成 0 仍有音量；语音结束即回到 0', async () => {
    const t = setup()
    const analysers: FakeAnalyser[] = []
    Object.assign(t.ctx, { createAnalyser: () => { const a = new FakeAnalyser(); analysers.push(a); return a } })
    await t.engine.play('se', B)
    expect(analysers).toHaveLength(0)
    await t.engine.play('voice', A)
    const source = t.ctx.sources[1]!
    const analyser = analysers[0]!
    expect(source.connected).toContain(analyser)
    expect(analyser.connected).toEqual([])
    analyser.level = 0.5
    expect(t.engine.voiceLevel()).toBeCloseTo(0.5)
    t.engine.setVolume('voice', 0)
    t.engine.setVolume('master', 0)
    expect(t.engine.voiceLevel()).toBeCloseTo(0.5)
    analyser.level = -3
    expect(t.engine.voiceLevel()).toBe(1)
    source.onended!()
    expect(t.engine.voiceLevel()).toBe(0)
  })
})
