// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Stage 的条目形状与指令形状（设计文稿附录 D Q56／Q61／Q62，doc-v1.52.0）。
// Stage 不引用 Asset、Platform、ScriptPlay 的模块，运行时只经 Cordis 取得这些服务（L2、L3）。

export const STAGE_WIDTH = 1280
export const STAGE_HEIGHT = 720

export type StagePosition = 'left' | 'center' | 'right' | number
export type StageLayerKind = 'bg' | 'cast' | 'effect'

/** 镜头状态：以逻辑画面上 (x, y)（0–1）为画面中心、按 zoom 缩放；shake 为本次抖动幅度（逻辑像素，不进状态）。 */
export interface CameraState {
  readonly zoom: number
  readonly x: number
  readonly y: number
  readonly shake?: number
}

/** stage:compositor@1 交付的场景（Q61）。 */
export interface StageScene {
  layer(kind: StageLayerKind, order: number): unknown
  camera(state: CameraState, options: { ms: number; signal: AbortSignal }): Promise<void>
  /** 整屏黑幕的不透明度 0–1。 */
  screen(opacity: number): void
  dispose(): void
}

/** stage:compositor@1 条目（Q61：mount 可返回 Promise）。 */
export interface StageCompositor {
  readonly backend: string
  mount(root: unknown, size: { readonly width: number; readonly height: number; readonly signal?: AbortSignal }): StageScene | Promise<StageScene>
}

/** 渲染器句柄（Q61：须提供可读写的 opacity，内置过渡据此淡化）。 */
export interface StageHandle {
  opacity: number
}

export interface StageBackground {
  readonly asset: string
  readonly texture: unknown
}

export interface StageCast {
  readonly id: string
  readonly asset: string
  readonly texture?: unknown
  readonly position: StagePosition
  /** 立绘底边在逻辑画面上的高度比例 0–1，缺省 1（贴画面底边，Q97）。 */
  readonly y?: number
  /** 缩放倍数（大于 0、不超过 8），缺省 1（Q97）。 */
  readonly scale?: number
  readonly layer: number
  /** 剧本给立绘渲染器的参数（Q68），框架不解释；image 渲染器忽略。 */
  readonly params?: Readonly<Record<string, unknown>>
}

/** stage:bg-renderer@1 条目。 */
export interface StageBackgroundRenderer {
  readonly backend: string
  readonly kinds: readonly string[]
  mount(layer: unknown, bg: StageBackground): StageHandle
  update(handle: StageHandle, bg: StageBackground): void
  /** 仅变更合成图层序号时原地切换父图层，避免销毁重传 GPU 纹理或重绘画布（可选，缺失时回退 unmount + mount，H-18）。 */
  reparent?(handle: StageHandle, layer: unknown): void
  unmount(handle: StageHandle): void
}

/** stage:cast-renderer@1 条目（Q56）。 */
export interface StageCastRenderer {
  readonly backend: string
  readonly kinds: readonly string[]
  mount(layer: unknown, cast: StageCast): StageHandle
  update(handle: StageHandle, cast: StageCast): void
  /** 仅变更合成图层序号时原地切换父图层，避免销毁重传 GPU 纹理或重绘画布（可选，缺失时回退 unmount + mount，H-18）。 */
  reparent?(handle: StageHandle, layer: unknown): void
  unmount(handle: StageHandle): void
}

/** stage:transition-renderer@1 条目（Q61：backend 可为一个或多个）。 */
export interface StageTransitionRenderer {
  readonly backend: string | readonly string[]
  run(scene: StageScene, input: {
    readonly target: 'bg' | 'cast' | 'screen'
    readonly from?: StageHandle
    readonly to?: StageHandle
    readonly ms: number
    readonly signal: AbortSignal
  }): Promise<void>
}

/** stage:resolve-effect 输出的效果执行者（Q61）。 */
export interface StageEffect {
  run(scene: StageScene, input: { readonly target: string; readonly params: unknown; readonly ms: number; readonly signal: AbortSignal }): Promise<void>
}

export interface EffectQuery {
  readonly name: string
  readonly target: string
  readonly params: unknown
}

/** stage:resolve-composition 的列表项（Q61）。 */
export interface CompositionItem {
  readonly kind: StageLayerKind
  readonly id?: string
  readonly layer: number
  readonly seq: number
}

export interface StageSnapshot {
  readonly bg: string | null
  readonly cast: ReadonlyArray<{ readonly id: string; readonly asset: string; readonly position: StagePosition; readonly y?: number; readonly scale?: number; readonly layer: number; readonly params?: Readonly<Record<string, unknown>> }>
  readonly camera: { readonly zoom: number; readonly x: number; readonly y: number }
}

export interface BgOptions {
  readonly transition?: string
  readonly ms?: number
}

export interface CastCommand {
  readonly id: string
  readonly action: 'show' | 'hide' | 'change' | 'move'
  readonly asset?: string
  readonly position?: StagePosition
  /** 底边高度比例 0–1（Q97）。 */
  readonly y?: number
  /** 缩放倍数（Q97）。 */
  readonly scale?: number
  readonly layer?: number
  readonly params?: Readonly<Record<string, unknown>>
  readonly transition?: string
  readonly ms?: number
}

export interface CameraCommand {
  readonly action: 'shake' | 'zoom' | 'pan' | 'reset'
  readonly params?: Record<string, unknown>
  readonly ms?: number
}

/** 站位换算（Q61）：left／center／right 为 0.25／0.5／0.75，数字为 0–1 比例。 */
export function positionX(position: StagePosition): number {
  if (position === 'left') return 0.25
  if (position === 'center') return 0.5
  if (position === 'right') return 0.75
  return position
}

export function backendMatches(value: string | readonly string[], backend: string): boolean {
  return typeof value === 'string' ? value === backend : value.includes(backend)
}
