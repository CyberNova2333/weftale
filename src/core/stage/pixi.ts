// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置合成器 pixi（设计文稿附录 D Q55 D2、Q61，doc-v1.52.0；npm 包 pixi.js 8.22.0）。
// 默认合成器是 canvas，PixiJS 只在用户选了 pixi 并首次挂载时才按需载入；mount 因此是异步的（Q61）。
// 主页面 CSP 不放行 unsafe-eval：先载入 pixi.js/unsafe-eval，让 PixiJS 不生成动态代码。
import type * as Pixi from 'pixi.js'
import type { ReducedMotion } from '../../shared/reduced-motion'
import { animateCamera } from './motion'
import { positionX, STAGE_HEIGHT, STAGE_WIDTH, type CameraState, type StageBackgroundRenderer, type StageCast, type StageCastRenderer, type StageCompositor, type StageHandle, type StageLayerKind, type StageScene } from './types'

type PixiModule = typeof Pixi

const RANK: Record<StageLayerKind, number> = { bg: 0, cast: 1, effect: 2 }

let loading: Promise<PixiModule> | undefined
function load(): Promise<PixiModule> {
  loading ??= (async () => {
    const pixi = await import('pixi.js')
    await import('pixi.js/unsafe-eval')
    return pixi
  })().catch((error) => {
    loading = undefined
    throw error
  })
  return loading
}

function element(value: unknown): HTMLElement {
  if (!value || typeof value !== 'object' || !('ownerDocument' in value)) throw new Error('pixi 合成器需要一个 DOM 元素作为舞台根节点')
  return value as HTMLElement
}

class PixiScene implements StageScene {
  readonly #layers = new Map<string, Pixi.Container>()
  #state: CameraState = { zoom: 1, x: 0.5, y: 0.5 }
  #offset = { x: 0, y: 0 }

  constructor(
    readonly pixi: PixiModule, readonly app: Pixi.Application, readonly root: HTMLElement,
    readonly view: Pixi.Container, readonly black: Pixi.Graphics, private readonly motion: ReducedMotion,
  ) {}

  layer(kind: StageLayerKind, order: number): Pixi.Container {
    const key = `${kind}:${order}`
    let layer = this.#layers.get(key)
    if (layer) return layer
    layer = new this.pixi.Container()
    layer.zIndex = RANK[kind] * 1_000_000 + order
    this.view.addChild(layer)
    this.#layers.set(key, layer)
    scenes.set(layer, this.pixi)
    return layer
  }

  #apply(): void {
    const { zoom, x, y } = this.#state
    this.view.scale.set(zoom)
    this.view.position.set(STAGE_WIDTH / 2 - x * STAGE_WIDTH * zoom + this.#offset.x, STAGE_HEIGHT / 2 - y * STAGE_HEIGHT * zoom + this.#offset.y)
  }

  async camera(state: CameraState, { ms, signal }: { ms: number; signal: AbortSignal }): Promise<void> {
    await animateCamera(this.#state, state, ms, signal, this.motion, (camera, offset) => {
      this.#state = camera
      this.#offset = offset
      this.#apply()
    })
  }

  screen(opacity: number): void {
    this.black.alpha = Math.max(0, Math.min(1, opacity))
  }

  dispose(): void {
    this.#layers.clear()
    // app.destroy 会同步将 renderer 置空，此后访问 getter app.canvas 会抛 TypeError；须提前取引用，且绝不清空 root
    const canvas = this.app.renderer ? this.app.canvas : undefined
    this.app.destroy({ removeView: true }, { children: true })
    canvas?.remove()
  }
}

/** 场景所在的 PixiJS 模块：渲染器拿到的图层是该模块的 Container，从图层反查即可。 */
const scenes = new WeakMap<Pixi.Container, PixiModule>()

interface PixiHandle extends StageHandle {
  readonly sprite: Pixi.Sprite
  source: unknown
}

function moduleOf(layer: unknown): PixiModule {
  const pixi = scenes.get(layer as Pixi.Container)
  if (!pixi) throw new Error('pixi 渲染器只能挂到 pixi 合成器的图层上')
  return pixi
}

function textureOf(pixi: PixiModule, resource: unknown): Pixi.Texture {
  const t = resource as { width?: unknown; height?: unknown } | null
  if (!(Number(t?.width) > 0) || !(Number(t?.height) > 0)) throw new Error('纹理没有有效尺寸')
  return new pixi.Texture({ source: new pixi.ImageSource({ resource: resource as ImageBitmap }) })
}

function sprite(layer: unknown, resource: unknown): PixiHandle {
  const pixi = moduleOf(layer)
  const node = new pixi.Sprite(textureOf(pixi, resource))
  ;(layer as Pixi.Container).addChild(node)
  return {
    sprite: node,
    source: resource,
    get opacity() { return node.alpha },
    set opacity(v: number) { node.alpha = Math.max(0, Math.min(1, v)) },
  }
}

function retexture(handle: PixiHandle, resource: unknown): void {
  if (handle.source === resource) return
  const old = handle.sprite.texture
  handle.sprite.texture = textureOf(moduleOf(handle.sprite.parent), resource)
  handle.source = resource
  old.destroy(true)
}

/** 背景：等比放大到铺满、多出部分裁掉（Q61）。 */
function placeBg(handle: PixiHandle): void {
  const { width, height } = handle.sprite.texture
  handle.sprite.anchor.set(0.5)
  handle.sprite.scale.set(Math.max(STAGE_WIDTH / width, STAGE_HEIGHT / height))
  handle.sprite.position.set(STAGE_WIDTH / 2, STAGE_HEIGHT / 2)
}

/** 立绘：原像素尺寸乘缩放，水平中心落在站位，底边落在 y（缺省贴画面底边，Q61、Q97）。 */
function placeCast(handle: PixiHandle, cast: StageCast): void {
  handle.sprite.anchor.set(0.5, 1)
  handle.sprite.scale.set(cast.scale ?? 1)
  handle.sprite.position.set(positionX(cast.position) * STAGE_WIDTH, (cast.y ?? 1) * STAGE_HEIGHT)
}

export const pixiBgRenderer: StageBackgroundRenderer = {
  backend: 'pixi',
  kinds: ['image'],
  mount(layer, bg) {
    const h = sprite(layer, bg.texture)
    placeBg(h)
    return h
  },
  update(handle, bg) {
    retexture(handle as PixiHandle, bg.texture)
    placeBg(handle as PixiHandle)
  },
  reparent(handle, layer) {
    moduleOf(layer)
    ;(layer as Pixi.Container).addChild((handle as PixiHandle).sprite)
  },
  unmount: (handle) => (handle as PixiHandle).sprite.destroy({ texture: true }),
}

export const pixiCastRenderer: StageCastRenderer = {
  backend: 'pixi',
  kinds: ['image'],
  mount(layer, cast) {
    const h = sprite(layer, cast.texture)
    placeCast(h, cast)
    return h
  },
  update(handle, cast) {
    retexture(handle as PixiHandle, cast.texture)
    placeCast(handle as PixiHandle, cast)
  },
  reparent(handle, layer) {
    moduleOf(layer)
    ;(layer as Pixi.Container).addChild((handle as PixiHandle).sprite)
  },
  unmount: (handle) => (handle as PixiHandle).sprite.destroy({ texture: true }),
}

export const createPixiCompositor = (motion: ReducedMotion): StageCompositor => ({
  backend: 'pixi',
  async mount(root, options = { width: STAGE_WIDTH, height: STAGE_HEIGHT }) {
    const host = element(root)
    const signal = options.signal
    if (signal?.aborted) throw new Error('舞台挂载已取消')
    const pixi = await load()
    if (signal?.aborted) throw new Error('舞台挂载已取消')
    const app = new pixi.Application()
    try {
      await app.init({ width: STAGE_WIDTH, height: STAGE_HEIGHT, backgroundAlpha: 0, antialias: true, preference: 'webgl' })
      if (signal?.aborted) throw new Error('舞台挂载已取消')
      host.replaceChildren()
      Object.assign(host.style, { position: 'relative', overflow: 'hidden', background: '#000' })
      // 画布是替换元素：object-fit: contain 即等比缩放、居中留黑边（Q55 E1）
      Object.assign(app.canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'contain' })
      host.append(app.canvas)
      app.stage.sortableChildren = true
      const view = new pixi.Container()
      view.sortableChildren = true
      view.zIndex = 0
      const black = new pixi.Graphics().rect(0, 0, STAGE_WIDTH, STAGE_HEIGHT).fill(0x000000)
      black.alpha = 0
      black.zIndex = 1
      app.stage.addChild(view, black)
      return new PixiScene(pixi, app, host, view, black, motion)
    } catch (error) {
      // init 失败前 Pixi 可能已建好渲染器（如 WebGL 不可用）：销毁它，免得 Stage 重试时泄漏 GPU 上下文与游离的画布
      try { app.destroy({ removeView: true }, { children: true }) } catch { /* best effort */ }
      throw error
    }
  },
})
