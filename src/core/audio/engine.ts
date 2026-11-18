// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Audio 的播放引擎（设计文稿 §18 Audio，附录 D Q55／Q56／Q58／Q59，doc-v1.48.0）。
// 只依赖 Web Audio 的最小结构子集，单元测试可用假上下文驱动。
// 最终音量按 audio:resolve-mix 的结果落在每个曲目自己的增益节点上（Q59：该插槽输入带 vpath，只能按曲目算）。

import { isSafeRelativePath } from '../../shared/paths'

export type Channel = 'bgm' | 'se' | 'voice' | 'ambient'
export const CHANNELS: readonly Channel[] = ['bgm', 'se', 'voice', 'ambient']
export type VolumeTarget = Channel | 'master'
export type Volumes = Readonly<Record<VolumeTarget, number>>

export interface PlayOptions {
  loop?: boolean
  volume?: number
  fadeMs?: number
}

export interface StopOptions {
  fadeMs?: number
}

/** Asset 的 stream 交付物（Q56）；本插件不 import Asset，按其形状在此声明（L2、L3）。 */
export interface Pcm {
  readonly sampleRate: number
  readonly channels: readonly Float32Array[]
  readonly loop?: { readonly start: number; readonly end: number }
}

// —— Web Audio 的最小结构子集 ——

export interface ParamLike {
  value: number
  setValueAtTime(value: number, time: number): unknown
  linearRampToValueAtTime(value: number, time: number): unknown
  cancelScheduledValues(time: number): unknown
}
export interface NodeLike {
  connect(destination: never): unknown
  disconnect(): void
}
export interface GainLike extends NodeLike {
  readonly gain: ParamLike
}
export interface BufferLike {
  copyToChannel(source: Float32Array<ArrayBuffer>, channel: number): void
}
export interface SourceLike extends NodeLike {
  buffer: BufferLike | null
  loop: boolean
  loopStart: number
  loopEnd: number
  onended: ((...args: never[]) => unknown) | null
  start(when?: number): void
  stop(when?: number): void
}
/** 语音音量用的分析节点（Q68）；没有它的环境 voiceLevel() 恒为 0。 */
export interface AnalyserLike extends NodeLike {
  fftSize: number
  getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void
}
export interface ContextLike {
  readonly currentTime: number
  readonly destination: NodeLike
  createGain(): GainLike
  createAnalyser?(): AnalyserLike
  createBuffer(channels: number, length: number, sampleRate: number): BufferLike
  createBufferSource(): SourceLike
  addEventListener(type: 'statechange', listener: () => void): void
  removeEventListener(type: 'statechange', listener: () => void): void
}

/** audio:output@1 条目（Q59）。 */
export interface AudioOutput {
  context(): ContextLike
  unlocked(): boolean
}

/** audio:bus@1 条目（Q59）。 */
export interface AudioBus {
  build(context: ContextLike, destination: NodeLike): BusGraph
}
export interface BusGraph {
  input(channel: Channel): NodeLike
  dispose(): void
}

/** audio:resolve-mix 的输入（Q56、Q59）；输出为最终增益。 */
export interface MixQuery {
  readonly channel: Channel
  readonly vpath: string
  readonly volume: number
  readonly master: number
}

export interface EngineDeps {
  output(): AudioOutput | undefined
  bus(): AudioBus | undefined
  /** 以 as: 'stream' 取用；建好 AudioBuffer 后即 release（Q59）。 */
  acquire(vpath: string): Promise<{ value: Pcm; release(): void }>
  mix: { run(input: MixQuery, impl: (input: MixQuery) => number): number }
  onVoice(payload: { readonly vpath: string; readonly state: 'start' | 'end' }): void
  onTrackEnd(payload: { readonly channel: Channel; readonly vpath: string }): void
  warn(message: string): void
}

export class AudioError extends Error {
  constructor(readonly reason: 'invalid' | 'unavailable', message: string) {
    super(message)
    this.name = 'AudioError'
  }
}

/** 内置总线 builtin（Q59）：四条通道各一个增益节点，汇入总线增益节点再接输出。 */
export const builtinBus: AudioBus = {
  build(context, destination) {
    const master = context.createGain()
    master.connect(destination as never)
    const inputs = new Map<Channel, GainLike>()
    for (const c of CHANNELS) {
      const g = context.createGain()
      g.connect(master as never)
      inputs.set(c, g)
    }
    return {
      input: (c) => inputs.get(c)!,
      dispose() {
        for (const g of inputs.values()) g.disconnect()
        master.disconnect()
      },
    }
  },
}

const EXCLUSIVE = new Set<Channel>(['bgm', 'ambient', 'voice'])
const REMEMBERED = new Set<Channel>(['bgm', 'ambient'])

interface Track {
  channel: Channel
  vpath: string
  volume: number
  loop: boolean
  source: SourceLike
  gain: GainLike
  /** 语音曲目在增益之前接出的分析节点（Q68）。 */
  analyser?: AnalyserLike
  done: boolean
}

interface Graph {
  output: AudioOutput
  bus: AudioBus
  context: ContextLike
  graph: BusGraph
  onState: () => void
}

const isChannel = (c: unknown): c is Channel => CHANNELS.includes(c as Channel)
const unit = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
const fade = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0)

function checkPlay(channel: unknown, vpath: unknown, opts: unknown): PlayOptions {
  if (!isChannel(channel)) throw new AudioError('invalid', `通道须为 bgm／se／voice／ambient：${String(channel)}`)
  if (typeof vpath !== 'string' || !vpath.startsWith('assets/') || !isSafeRelativePath(vpath)) throw new AudioError('invalid', `不是合法的虚拟路径：${String(vpath)}`)
  if (opts === undefined) return {}
  if (typeof opts !== 'object' || opts === null) throw new AudioError('invalid', '播放选项须为对象')
  const o = opts as PlayOptions
  if (o.loop !== undefined && typeof o.loop !== 'boolean') throw new AudioError('invalid', 'loop 须为布尔')
  if (o.volume !== undefined && !unit(o.volume)) throw new AudioError('invalid', 'volume 须为 0–1 的有限数')
  if (!fade(o.fadeMs)) throw new AudioError('invalid', 'fadeMs 须为非负的有限数')
  return { ...(o.loop !== undefined ? { loop: o.loop } : {}), ...(o.volume !== undefined ? { volume: o.volume } : {}), ...(o.fadeMs !== undefined ? { fadeMs: o.fadeMs } : {}) }
}

export class AudioEngine {
  readonly #volumes: Record<VolumeTarget, number> = { master: 1, bgm: 1, se: 1, voice: 1, ambient: 1 }
  #tracks: Track[] = []
  /** 解锁前记下的 bgm／ambient 指令（Q59）。 */
  readonly #pending = new Map<Channel, { vpath: string; opts: PlayOptions }>()
  /** stop 计数：取用期间被停的指令不再出声。 */
  readonly #stopGen: Record<Channel, number> = { bgm: 0, se: 0, voice: 0, ambient: 0 }
  /** 独占通道的最新指令：取用期间被更新的指令取代的不再出声。 */
  readonly #latest: Record<Channel, number> = { bgm: 0, se: 0, voice: 0, ambient: 0 }
  #graph: Graph | undefined

  constructor(private readonly deps: EngineDeps) {}

  // —— audio:mixer ——

  volumes(): Volumes {
    return Object.freeze({ ...this.#volumes })
  }

  setVolume(target: VolumeTarget, value: number): void {
    if (target !== 'master' && !isChannel(target)) throw new AudioError('invalid', `音量目标须为通道或 master：${String(target)}`)
    if (!unit(value)) throw new AudioError('invalid', '音量须为 0–1 的有限数')
    this.#volumes[target] = value
    for (const t of this.#tracks) this.#applyGain(t, 0, false)
  }

  /** 当前语音的实时音量（RMS，0–1）：取通道音量与总音量调节之前的信号，没有语音在播时为 0（Q68）。 */
  voiceLevel(): number {
    const analyser = this.#tracks.find((t) => t.channel === 'voice')?.analyser
    if (!analyser) return 0
    const samples = new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(samples)
    let sum = 0
    for (const v of samples) sum += v * v
    const rms = Math.sqrt(sum / samples.length)
    return Number.isFinite(rms) ? Math.min(1, rms) : 0
  }

  unlocked(): boolean {
    try {
      return this.deps.output()?.unlocked() === true
    } catch {
      return false
    }
  }

  // —— audio:channel ——

  async play(channel: Channel, vpath: string, opts?: PlayOptions): Promise<void> {
    const o = checkPlay(channel, vpath, opts)
    if (!this.unlocked()) {
      // 先拿到上下文，解锁时才收得到 statechange；当前环境没有输出也照样记下
      this.#ensureGraph(true)
      if (REMEMBERED.has(channel)) this.#pending.set(channel, { vpath, opts: o })
      return
    }
    this.#flush()
    await this.#start(channel, vpath, o)
  }

  stop(channel: Channel, opts?: StopOptions): void {
    if (!isChannel(channel)) throw new AudioError('invalid', `通道须为 bgm／se／voice／ambient：${String(channel)}`)
    if (opts !== undefined && (typeof opts !== 'object' || opts === null || !fade(opts.fadeMs))) throw new AudioError('invalid', 'fadeMs 须为非负的有限数')
    this.#stopGen[channel]++
    this.#pending.delete(channel)
    for (const t of this.#tracks.filter((x) => x.channel === channel)) this.#end(t, opts?.fadeMs ?? 0)
  }

  dispose(): void {
    this.#pending.clear()
    this.#teardown()
  }

  // —— 内部 ——

  async #start(channel: Channel, vpath: string, o: PlayOptions): Promise<void> {
    const fadeMs = o.fadeMs ?? 0
    const exclusive = EXCLUSIVE.has(channel)
    // 同一首仍在播：不重播，只调音量（Q59）
    if (REMEMBERED.has(channel)) {
      const same = this.#tracks.find((t) => t.channel === channel && t.vpath === vpath)
      if (same) {
        this.#latest[channel]++
        same.volume = o.volume ?? 1
        this.#applyGain(same, fadeMs, false)
        return
      }
    }
    // 语音先停当前再播（Q59）
    if (channel === 'voice') for (const t of this.#tracks.filter((x) => x.channel === 'voice')) this.#end(t, 0)
    const stopGen = this.#stopGen[channel]
    const token = exclusive ? ++this.#latest[channel] : 0
    const g = this.#ensureGraph(false)!
    const handle = await this.deps.acquire(vpath)
    let buffer: BufferLike
    let pcm: Pcm
    try {
      pcm = handle.value
      buffer = g.context.createBuffer(pcm.channels.length, pcm.channels[0]!.length, pcm.sampleRate)
      pcm.channels.forEach((c, i) => buffer.copyToChannel(c as Float32Array<ArrayBuffer>, i))
    } finally {
      handle.release()
    }
    // 取用期间被停、被更新的指令取代，或输出已更换：本次不出声
    if (this.#stopGen[channel] !== stopGen || (exclusive && this.#latest[channel] !== token) || this.#graph !== g) return
    if (exclusive) for (const t of this.#tracks.filter((x) => x.channel === channel)) this.#end(t, fadeMs)
    const loop = o.loop ?? REMEMBERED.has(channel)
    const source = g.context.createBufferSource()
    source.buffer = buffer
    if (loop) {
      source.loop = true
      if (pcm.loop) {
        source.loopStart = pcm.loop.start / pcm.sampleRate
        source.loopEnd = pcm.loop.end / pcm.sampleRate
      }
    }
    const gain = g.context.createGain()
    source.connect(gain as never)
    gain.connect(g.graph.input(channel) as never)
    // 语音另接一个分析节点（不接到输出），供 voiceLevel 读取调节之前的音量（Q68）
    const analyser = channel === 'voice' ? g.context.createAnalyser?.() : undefined
    if (analyser) {
      analyser.fftSize = 1024
      source.connect(analyser as never)
    }
    const track: Track = { channel, vpath, volume: o.volume ?? 1, loop, source, gain, ...(analyser ? { analyser } : {}), done: false }
    this.#tracks.push(track)
    this.#applyGain(track, fadeMs, true)
    source.onended = () => {
      if (track.done) return
      track.done = true
      this.#tracks = this.#tracks.filter((x) => x !== track)
      source.disconnect()
      gain.disconnect()
      analyser?.disconnect()
      if (!loop) this.deps.onTrackEnd(Object.freeze({ channel, vpath }))
      if (channel === 'voice') this.deps.onVoice(Object.freeze({ vpath, state: 'end' }))
    }
    source.start()
    if (channel === 'voice') this.deps.onVoice(Object.freeze({ vpath, state: 'start' }))
  }

  /** 停止一个曲目（被停、被替换）：不发 on-track-end；语音照发 end（Q59）。 */
  #end(track: Track, fadeMs: number): void {
    if (track.done) return
    track.done = true
    this.#tracks = this.#tracks.filter((x) => x !== track)
    const ctx = this.#graph?.context
    const now = ctx?.currentTime ?? 0
    const param = track.gain.gain
    track.source.onended = () => {
      track.source.disconnect()
      track.gain.disconnect()
      track.analyser?.disconnect()
    }
    try {
      if (fadeMs > 0) {
        param.cancelScheduledValues(now)
        param.setValueAtTime(param.value, now)
        param.linearRampToValueAtTime(0, now + fadeMs / 1000)
        track.source.stop(now + fadeMs / 1000)
      } else {
        track.source.stop()
      }
    } catch {
      // 已停过的源再 stop 会抛错，忽略
    }
    if (track.channel === 'voice') this.deps.onVoice(Object.freeze({ vpath: track.vpath, state: 'end' }))
  }

  /** 按 audio:resolve-mix 求最终增益并落到曲目自己的增益节点上（Q59）。 */
  #applyGain(track: Track, fadeMs: number, fromZero: boolean): void {
    const query: MixQuery = Object.freeze({ channel: track.channel, vpath: track.vpath, volume: this.#volumes[track.channel] * track.volume, master: this.#volumes.master })
    const fallback = query.volume * query.master
    let value: unknown
    try {
      value = this.deps.mix.run(query, (q) => q.volume * q.master)
    } catch (error) {
      value = error
    }
    if (!unit(value)) {
      this.deps.warn(`audio:resolve-mix 的结果不是 0–1 的有限数，已按默认结果处理：${track.vpath}`)
      value = fallback
    }
    const now = this.#graph?.context.currentTime ?? 0
    const param = track.gain.gain
    param.cancelScheduledValues(now)
    if (fadeMs > 0) {
      param.setValueAtTime(fromZero ? 0 : param.value, now)
      param.linearRampToValueAtTime(value as number, now + fadeMs / 1000)
    } else {
      param.setValueAtTime(value as number, now)
    }
  }

  /** 解锁后补播记下的 bgm／ambient（Q59）。 */
  #flush(): void {
    if (this.#pending.size === 0 || !this.unlocked()) return
    const items = [...this.#pending]
    this.#pending.clear()
    for (const [channel, { vpath, opts }] of items) {
      this.#start(channel, vpath, opts).catch((error) => this.deps.warn(`解锁后补播失败：${vpath}（${String((error as Error)?.message ?? error)}）`))
    }
  }

  /** 取当前输出与总线建图；生效条目换了即拆掉旧图重建。soft 时取不到不报错。 */
  #ensureGraph(soft: boolean): Graph | undefined {
    const output = this.deps.output()
    const bus = this.deps.bus()
    if (this.#graph && this.#graph.output === output && this.#graph.bus === bus) return this.#graph
    this.#teardown()
    if (!output || !bus) {
      if (soft) return undefined
      throw new AudioError('unavailable', '没有可用的音频输出或总线')
    }
    let context: ContextLike
    try {
      context = output.context()
    } catch (error) {
      if (soft) return undefined
      throw new AudioError('unavailable', `音频输出不可用：${String((error as Error)?.message ?? error)}`)
    }
    const graph = bus.build(context, context.destination)
    const onState = () => this.#flush()
    context.addEventListener('statechange', onState)
    this.#graph = { output, bus, context, graph, onState }
    return this.#graph
  }

  #teardown(): void {
    const g = this.#graph
    if (!g) return
    for (const t of [...this.#tracks]) this.#end(t, 0)
    g.context.removeEventListener('statechange', g.onState)
    g.graph.dispose()
    this.#graph = undefined
  }
}
