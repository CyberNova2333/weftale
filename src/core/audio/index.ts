// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Audio 根插件入口（设计文稿 §18 Audio，附录 D Q55／Q56／Q58／Q59／Q60，doc-v1.48.0）。
// 不 import cordis（D5）；音频经 Asset 的服务以 as: 'stream' 取用（只经 Cordis，不 import Asset）。
// 演出指令 core:bgm／core:se 的执行者登记到 script:presentation@1（Q56）。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl, MechanismSlotDecl } from '../../shared/contract-decl'
import { AudioEngine, builtinBus, type AudioBus, type AudioOutput, type Channel, type MixQuery, type Pcm, type PlayOptions, type StopOptions, type VolumeTarget, type Volumes } from './engine'
import { webAudioOutput } from './webaudio'
import { notify } from '../../shared/notify'

export { contract }
export { AudioError, CHANNELS } from './engine'
export type { AudioBus, AudioOutput, BusGraph, Channel, MixQuery, Pcm, PlayOptions, StopOptions, VolumeTarget, Volumes } from './engine'

declare module 'cordis' {
  interface Events {
    'audio:on-voice'(payload: { readonly vpath: string; readonly state: 'start' | 'end' }): void
    'audio:on-track-end'(payload: { readonly channel: Channel; readonly vpath: string }): void
  }
}

/** audio:channel（Q56、Q68）。 */
export interface ChannelService {
  play(channel: Channel, vpath: string, opts?: PlayOptions): Promise<void>
  stop(channel: Channel, opts?: StopOptions): void
  playVoice(vpath: string): Promise<void>
  /** 当前语音的实时音量（0–1），取调节之前的信号；没有语音在播时为 0。 */
  voiceLevel(): number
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
/** ScriptPlay 的 script:presentation@1 形状（Q56；只经 Cordis 取得）。 */
interface PresentationCtx { readonly signal: AbortSignal; readonly fast: boolean }
interface PresentationSlot { register(name: string, entry: { run(args: Record<string, unknown>, ctx: PresentationCtx): Promise<void> }): () => void }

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

export function apply(ctx: Context, config: { output?: AudioOutput } = {}): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const outputs = new ImplSlot<AudioOutput>(implDecl('audio:output@1'), auth)
  const webaudio = config.output ? undefined : webAudioOutput()
  outputs.registerBuiltin('webaudio', config.output ?? webaudio!)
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
    onVoice: (payload) => notify(ctx, 'audio:on-voice', payload),
    onTrackEnd: (payload) => notify(ctx, 'audio:on-track-end', payload),
    warn: (message) => console.warn(`[audio] ${message}`),
  })
  ctx.effect(() => () => {
    engine.dispose()
    webaudio?.dispose()
  })

  ctx.provide('audio:output@1', outputs)
  ctx.provide('audio:bus@1', buses)
  ctx.provide('audio:resolve-mix', resolveMix)

  const channel: ChannelService = Object.freeze({
    play: (c: Channel, vpath: string, opts?: PlayOptions) => engine.play(c, vpath, opts),
    stop: (c: Channel, opts?: StopOptions) => engine.stop(c, opts),
    playVoice: (vpath: string) => engine.play('voice', vpath, {}),
    voiceLevel: () => engine.voiceLevel(),
  })
  const mixer: MixerService = Object.freeze({
    volumes: () => engine.volumes(),
    setVolume: (target: VolumeTarget, value: number) => engine.setVolume(target, value),
    unlocked: () => engine.unlocked(),
  })
  ctx.provide('audio:channel', channel)
  ctx.provide('audio:mixer', mixer)

  // 演出派发（Q55 B1、Q56）：向 ScriptPlay 的 script:presentation@1 登记 core:bgm／core:se 的执行者。
  // 快进中 BGM 照常、音效省略（Q58）。ScriptPlay 排在 Audio 之后装载，故按服务就位再登记。
  ctx.inject(['script:presentation@1'], (sub) => {
    const slot = sub.get('script:presentation@1') as PresentationSlot
    slot.register('core:bgm', {
      async run(a) {
        if (a.action === 'stop') return engine.stop('bgm', a.fadeMs !== undefined ? { fadeMs: a.fadeMs as number } : {})
        await engine.play('bgm', a.asset as string, {
          loop: (a.loop as boolean | undefined) ?? true,
          ...(a.volume !== undefined ? { volume: a.volume as number } : {}),
          ...(a.fadeMs !== undefined ? { fadeMs: a.fadeMs as number } : {}),
        })
      },
    })
    slot.register('core:se', {
      async run(a, c) {
        if (c.fast) return
        await engine.play('se', a.asset as string, a.volume !== undefined ? { volume: a.volume as number } : {})
      },
    })
  })
}
