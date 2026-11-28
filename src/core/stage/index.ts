// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Stage 根插件入口（设计文稿 §18 Stage，附录 D Q55／Q56／Q58／Q61／Q62／Q63，doc-v1.53.0）。
// 不 import cordis（D5）；纹理经 Asset 的服务以 as: 'texture' 取用，播放区经 platform:host.surface() 取得（只经 Cordis）。
// 演出指令 core:bg／core:cast／core:effect／core:transition／core:camera 的执行者登记到 script:presentation@1（Q56）。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl, MechanismSlotDecl } from '../../shared/contract-decl'
import { canvasBgRenderer, canvasCastRenderer, createCanvasCompositor } from './canvas'
import { pixiBgRenderer, pixiCastRenderer, createPixiCompositor } from './pixi'
import { BUILTIN_TRANSITIONS } from './transitions'
import { StageDirector, StageError, type DirectorDeps } from './director'
import type {
  BgOptions, CameraCommand, CastCommand, CompositionItem, EffectQuery, StageBackgroundRenderer, StageCastRenderer, StageCompositor,
  StageEffect, StageSnapshot, StageTransitionRenderer,
} from './types'
import type { ReducedMotion } from '../../shared/reduced-motion'
import type { PerformanceTier } from '../../shared/perf-tier'
import { notify } from '../../shared/notify'

export { contract }
export { StageError } from './director'
export { STAGE_HEIGHT, STAGE_WIDTH, positionX } from './types'
export type * from './types'

declare module 'cordis' {
  interface Events {
    'stage:on-transition'(payload: { readonly kind: 'bg' | 'cast' | 'screen'; readonly name: string; readonly state: 'start' | 'end' }): void
    'stage:on-cast-change'(payload: { readonly id: string; readonly action: 'show' | 'hide' | 'change' | 'move' }): void
  }
}

/** 四个服务（Q56）。 */
export interface BgService { set(asset: string | null, opts?: BgOptions): Promise<void> }
export interface CastService { apply(cmd: CastCommand): Promise<void> }
export interface CameraService { apply(cmd: CameraCommand): Promise<void> }
export interface ComposeService { snapshot(): StageSnapshot }
/** 独立场景（附录 D Q97）：命令形状与上面三个服务相同，状态与剧情舞台各自独立，不进存档。 */
export interface IndependentScene {
  bg(asset: string | null, options?: BgOptions): Promise<void>
  cast(cmd: CastCommand): Promise<void>
  camera(cmd: CameraCommand): Promise<void>
  snapshot(): StageSnapshot
  dispose(): void
}
export interface StageScenes { create(container: unknown): IndependentScene }

/** 本插件用到的 Asset 与 Platform 服务形状（只经 Cordis 取得，L2、L3）。 */
interface TextureHandle { readonly value: unknown }
type Acquire = (vpath: string, opts: { as: 'texture' }) => Promise<TextureHandle>
type Release = (handle: TextureHandle) => void
interface PlatformHost { surface(): unknown }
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

/** 内置渲染器的条目名；Q62：插件条目在前，内置在后。 */
const BUILTIN_BG = { 'canvas-image': canvasBgRenderer, 'pixi-image': pixiBgRenderer }
const BUILTIN_CAST = { 'canvas-image': canvasCastRenderer, 'pixi-image': pixiCastRenderer }

function ordered<T>(slot: ImplSlot<T>, builtins: Record<string, T>): T[] {
  const names = slot.names()
  return [...names.filter((n) => !Object.hasOwn(builtins, n)), ...names.filter((n) => Object.hasOwn(builtins, n))].map((n) => slot.get(n)!).filter(Boolean)
}

export const name = 'stage'
export const inject = ['kernel:loader', 'asset:acquire', 'asset:release', 'perf:tier', 'a11y:reduced-motion']

export function apply(ctx: Context, config: { compositor?: string } = {}): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const compositors = new ImplSlot<StageCompositor>(implDecl('stage:compositor@1'), auth)
  const motion = ctx.get('a11y:reduced-motion') as ReducedMotion
  const canvasCompositor = createCanvasCompositor(motion)
  const pixiCompositor = createPixiCompositor(motion)
  compositors.registerBuiltin('canvas', canvasCompositor)
  compositors.registerBuiltin('pixi', pixiCompositor)
  if (config.compositor && compositors.has(config.compositor)) compositors.select(config.compositor)
  const casts = new ImplSlot<StageCastRenderer>(implDecl('stage:cast-renderer@1'), auth)
  for (const [n, r] of Object.entries(BUILTIN_CAST)) casts.registerBuiltin(n, r)
  const bgs = new ImplSlot<StageBackgroundRenderer>(implDecl('stage:bg-renderer@1'), auth)
  for (const [n, r] of Object.entries(BUILTIN_BG)) bgs.registerBuiltin(n, r)
  const transitions = new ImplSlot<StageTransitionRenderer>(implDecl('stage:transition-renderer@1'), auth)
  for (const [n, t] of Object.entries(BUILTIN_TRANSITIONS)) transitions.registerBuiltin(n, t)
  const resolveEffect = new MechanismSlot<EffectQuery, StageEffect | undefined>(mechDecl('stage:resolve-effect'), auth)
  const resolveComposition = new MechanismSlot<readonly CompositionItem[], readonly CompositionItem[]>(mechDecl('stage:resolve-composition'), auth)

  // 舞台根节点：放在播放区最前（对话框之下），第一条演出指令到来时创建（Q61 A1）
  let root: HTMLElement | undefined
  const stageRoot = (): HTMLElement | undefined => {
    if (root?.isConnected) return root
    const surface = (ctx.get('platform:host') as PlatformHost | undefined)?.surface() as HTMLElement | undefined
    if (!surface?.ownerDocument) return undefined
    root = surface.ownerDocument.createElement('div')
    root.className = 'adv-stage'
    root.setAttribute('aria-hidden', 'true')
    surface.prepend(root)
    return root
  }

  const shared = {
    compositor: () => compositors.current()?.impl,
    reduceShake: (compositor) => (compositor === canvasCompositor || compositor === pixiCompositor)
      && (ctx.get('perf:tier') as PerformanceTier).current() === 'low',
    bgRenderers: () => ordered(bgs, BUILTIN_BG),
    castRenderers: () => ordered(casts, BUILTIN_CAST),
    transition: (n) => transitions.get(n),
    acquire: async (vpath) => {
      // 纹理要归还给取得它时的服务。舞台卸载后，其上下文已无法再查询服务。
      const release = ctx.get('asset:release') as Release
      const handle = await (ctx.get('asset:acquire') as Acquire)(vpath, { as: 'texture' })
      return { value: handle.value, release: () => release(handle) }
    },
    resolveEffect,
    resolveComposition,
    warn: (message: string) => console.warn(`[stage] ${message}`),
  } satisfies Omit<DirectorDeps, 'root' | 'onTransition' | 'onCastChange'>
  const director = new StageDirector({
    ...shared,
    root: stageRoot,
    onTransition: (payload) => notify(ctx, 'stage:on-transition', payload),
    onCastChange: (payload) => notify(ctx, 'stage:on-cast-change', payload),
  })
  // 独立场景（附录 D Q97）：与剧情舞台规则相同、状态各自独立；不广播 stage:on-*（那是剧情舞台的事实），不进存档
  const independent = new Set<StageDirector>()
  const scenes: StageScenes = Object.freeze({
    create(container: unknown): IndependentScene {
      if (typeof container !== 'object' || container === null || typeof (container as { append?: unknown }).append !== 'function') throw new StageError('invalid', '独立场景须给出容器元素')
      const d = new StageDirector({ ...shared, root: () => ((container as HTMLElement).isConnected ? container : undefined), onTransition: () => {}, onCastChange: () => {} })
      independent.add(d)
      return Object.freeze({
        bg: (asset: string | null, options?: BgOptions) => d.setBg(asset, options ?? {}),
        cast: (cmd: CastCommand) => d.applyCast(cmd),
        camera: (cmd: CameraCommand) => d.applyCamera(cmd),
        snapshot: () => d.snapshot(),
        dispose() {
          if (!independent.delete(d)) return
          d.dispose()
        },
      })
    },
  })
  ctx.on('asset:on-invalidate', (payload) => {
    director.invalidate(payload.vpaths)
    for (const d of independent) d.invalidate(payload.vpaths)
  })
  ctx.effect(() => () => {
    director.dispose()
    for (const d of independent) d.dispose()
    independent.clear()
    root?.remove()
  })

  ctx.provide('stage:compositor@1', compositors)
  ctx.provide('stage:cast-renderer@1', casts)
  ctx.provide('stage:bg-renderer@1', bgs)
  ctx.provide('stage:transition-renderer@1', transitions)
  ctx.provide('stage:resolve-effect', resolveEffect)
  ctx.provide('stage:resolve-composition', resolveComposition)

  // 演出派发（Q55 B1、Q56）：向 ScriptPlay 的 script:presentation@1 登记五条演出指令的执行者；快进中一律立即完成
  ctx.inject(['script:presentation@1'], (sub) => {
    const slot = sub.get('script:presentation@1') as PresentationSlot
    const instant = (c: PresentationCtx, ms: unknown) => (c.fast ? { ms: 0 } : ms !== undefined ? { ms: ms as number } : {})
    slot.register('core:bg', {
      run: (a, c) => director.setBg(a.asset as string | null, { ...(a.transition !== undefined ? { transition: a.transition as string } : {}), ...instant(c, a.ms) }),
    })
    slot.register('core:cast', { run: (a, c) => director.applyCast({ ...(a as unknown as CastCommand), ...instant(c, a.ms) }) })
    slot.register('core:camera', { run: (a, c) => director.applyCamera({ ...(a as unknown as CameraCommand), ...instant(c, a.ms) }) })
    slot.register('core:transition', { run: (a, c) => director.screenTransition(a.name as string, c.fast ? 0 : (a.ms as number | undefined)) })
    slot.register('core:effect', { run: (a, c) => director.effect(a.name as string, a.target as string | undefined, a.params, c.fast ? 0 : undefined) })
  })

  ctx.provide('stage:bg', Object.freeze<BgService>({ set: (asset, opts) => director.setBg(asset, opts) }))
  ctx.provide('stage:cast', Object.freeze<CastService>({ apply: (cmd) => director.applyCast(cmd) }))
  ctx.provide('stage:camera', Object.freeze<CameraService>({ apply: (cmd) => director.applyCamera(cmd) }))
  ctx.provide('stage:compose', Object.freeze<ComposeService>({ snapshot: () => director.snapshot() }))
  ctx.provide('stage:scenes', scenes)
}
