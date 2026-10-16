// Audio 根插件入口（设计文稿 §18 Audio，附录 D Q55／Q56／Q58／Q59／Q60，doc-v1.48.0）。
// 不 import cordis（D5）；音频经 Asset 的服务以 as: 'stream' 取用（只经 Cordis，不 import Asset）。
// 演出指令 core:bgm／core:se 的执行者在「演出派发接线」一步登记（Q55 A2 顺序）。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl, MechanismSlotDecl } from '../../shared/contract-decl'
import { AudioEngine, builtinBus, type AudioBus, type AudioOutput, type Channel, type MixQuery, type Pcm, type PlayOptions, type StopOptions, type VolumeTarget, type Volumes } from './engine'
import { webAudioOutput } from './webaudio'

export { contract }
export { AudioError, CHANNELS } from './engine'
export type { AudioBus, AudioOutput, BusGraph, Channel, MixQuery, Pcm, PlayOptions, StopOptions, VolumeTarget, Volumes } from './engine'

declare module 'cordis' {
  interface Events {
    'audio:on-voice'(payload: { readonly vpath: string; readonly state: 'start' | 'end' }): void
    'audio:on-track-end'(payload: { readonly channel: Channel; readonly vpath: string }): void
  }
}

/** audio:channel（Q56）。 */
export interface ChannelService {
  play(channel: Channel, vpath: string, opts?: PlayOptions): Promise<void>
  stop(channel: Channel, opts?: StopOptions): void
  playVoice(vpath: string): Promise<void>
}

/** audio:mixer（Q56）。 */
export interface MixerService {
  volumes(): Volumes
  setVolume(target: VolumeTarget, value: number): void
  unlocked(): boolean
}

/** 本插件用到的 Asset 服务形状（只经 Cordis 取得，L2、L3）。 */
interface StreamHandle { readonly value: unknown }
type Acquire = (vpath: string, opts: { as: 'stream' }) => Promise<StreamHandle>
type Release = (handle: StreamHandle) => void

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

export const name = 'audio'
export const inject = ['kernel:loader', 'asset:acquire', 'asset:release']

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const outputs = new ImplSlot<AudioOutput>(implDecl('audio:output@1'), auth)
  const webaudio = webAudioOutput()
  outputs.registerBuiltin('webaudio', webaudio)
  const buses = new ImplSlot<AudioBus>(implDecl('audio:bus@1'), auth)
  buses.registerBuiltin('builtin', builtinBus)
  const resolveMix = new MechanismSlot<MixQuery, number>(mechDecl('audio:resolve-mix'), auth)

  const engine = new AudioEngine({
    output: () => outputs.current()?.impl,
    bus: () => buses.current()?.impl,
    acquire: async (vpath) => {
      const handle = await (ctx.get('asset:acquire') as Acquire)(vpath, { as: 'stream' })
      return { value: handle.value as Pcm, release: () => (ctx.get('asset:release') as Release)(handle) }
    },
    mix: resolveMix,
    onVoice: (payload) => ctx.emit('audio:on-voice', payload),
    onTrackEnd: (payload) => ctx.emit('audio:on-track-end', payload),
    warn: (message) => console.warn(`[audio] ${message}`),
  })
  ctx.effect(() => () => {
    engine.dispose()
    webaudio.dispose()
  })

  ctx.provide('audio:output@1', outputs)
  ctx.provide('audio:bus@1', buses)
  ctx.provide('audio:resolve-mix', resolveMix)

  const channel: ChannelService = Object.freeze({
    play: (c: Channel, vpath: string, opts?: PlayOptions) => engine.play(c, vpath, opts),
    stop: (c: Channel, opts?: StopOptions) => engine.stop(c, opts),
    playVoice: (vpath: string) => engine.play('voice', vpath, {}),
  })
  const mixer: MixerService = Object.freeze({
    volumes: () => engine.volumes(),
    setVolume: (target: VolumeTarget, value: number) => engine.setVolume(target, value),
    unlocked: () => engine.unlocked(),
  })
  ctx.provide('audio:channel', channel)
  ctx.provide('audio:mixer', mixer)
}
