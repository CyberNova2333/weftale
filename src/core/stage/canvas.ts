// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置合成器 canvas（设计文稿附录 D Q55 D2、Q61，doc-v1.52.0）：DOM 元素分层 + Canvas 2D 绘制 ImageBitmap。
// 逻辑画面 1280×720 按根节点尺寸等比缩放、居中留黑边；镜头作用在画面层上，黑幕不随镜头移动。
import type { ReducedMotion } from '../../shared/reduced-motion'
import { animateCamera } from './motion'
import { positionX, STAGE_HEIGHT, STAGE_WIDTH, type CameraState, type StageBackgroundRenderer, type StageCast, type StageCastRenderer, type StageCompositor, type StageHandle, type StageLayerKind, type StageScene } from './types'

const RANK: Record<StageLayerKind, number> = { bg: 0, cast: 1, effect: 2 }

function element(value: unknown): HTMLElement {
  if (!value || typeof value !== 'object' || !('ownerDocument' in value)) throw new Error('canvas 合成器需要一个 DOM 元素作为舞台根节点')
  return value as HTMLElement
}

class CanvasScene implements StageScene {
  readonly #root: HTMLElement
  readonly #view: HTMLDivElement
  readonly #camera: HTMLDivElement
  readonly #screen: HTMLDivElement
  readonly #layers = new Map<string, HTMLDivElement>()
  readonly #resize: ResizeObserver | undefined
  #state: CameraState = { zoom: 1, x: 0.5, y: 0.5 }
  #offset = { x: 0, y: 0 }

  constructor(root: HTMLElement, private readonly motion: ReducedMotion) {
    const doc = root.ownerDocument
    this.#root = root
    root.replaceChildren()
    Object.assign(root.style, { position: 'relative', overflow: 'hidden', background: '#000' })
    this.#view = doc.createElement('div')
    Object.assign(this.#view.style, { position: 'absolute', left: '0', top: '0', width: `${STAGE_WIDTH}px`, height: `${STAGE_HEIGHT}px`, transformOrigin: '0 0', overflow: 'hidden' })
    this.#camera = doc.createElement('div')
    Object.assign(this.#camera.style, { position: 'absolute', left: '0', top: '0', width: `${STAGE_WIDTH}px`, height: `${STAGE_HEIGHT}px`, transformOrigin: '0 0' })
    this.#screen = doc.createElement('div')
    Object.assign(this.#screen.style, { position: 'absolute', inset: '0', background: '#000', opacity: '0', pointerEvents: 'none' })
    this.#view.append(this.#camera, this.#screen)
    root.append(this.#view)
    this.#fit()
    const RO = doc.defaultView?.ResizeObserver
    this.#resize = RO ? new RO(() => this.#fit()) : undefined
    this.#resize?.observe(root)
  }

  /** 等比缩放到根节点、居中留黑边（Q55 E1）。 */
  #fit(): void {
    const w = this.#root.clientWidth || STAGE_WIDTH
    const h = this.#root.clientHeight || STAGE_HEIGHT
    const scale = Math.min(w / STAGE_WIDTH, h / STAGE_HEIGHT)
    this.#view.style.transform = `translate(${(w - STAGE_WIDTH * scale) / 2}px, ${(h - STAGE_HEIGHT * scale) / 2}px) scale(${scale})`
  }

  layer(kind: StageLayerKind, order: number): HTMLDivElement {
    const key = `${kind}:${order}`
    let layer = this.#layers.get(key)
    if (layer) return layer
    layer = this.#root.ownerDocument.createElement('div')
    Object.assign(layer.style, { position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: String(RANK[kind] * 1_000_000 + order) })
    this.#camera.append(layer)
    this.#layers.set(key, layer)
    return layer
  }

  #apply(): void {
    const { zoom, x, y } = this.#state
    const tx = STAGE_WIDTH / 2 - x * STAGE_WIDTH * zoom + this.#offset.x
    const ty = STAGE_HEIGHT / 2 - y * STAGE_HEIGHT * zoom + this.#offset.y
    this.#camera.style.transform = `translate(${tx}px, ${ty}px) scale(${zoom})`
  }

  async camera(state: CameraState, { ms, signal }: { ms: number; signal: AbortSignal }): Promise<void> {
    await animateCamera(this.#state, state, ms, signal, this.motion, (camera, offset) => {
      this.#state = camera
      this.#offset = offset
      this.#apply()
    })
  }

  screen(opacity: number): void {
    this.#screen.style.opacity = String(Math.max(0, Math.min(1, opacity)))
  }

  dispose(): void {
    this.#resize?.disconnect()
    this.#view.remove()
    this.#layers.clear()
  }
}

interface CanvasHandle extends StageHandle {
  readonly node: HTMLCanvasElement
}

function size(texture: unknown): { width: number; height: number } {
  const t = texture as { width?: unknown; height?: unknown } | null
  const width = Number(t?.width)
  const height = Number(t?.height)
  if (!(width > 0) || !(height > 0)) throw new Error('纹理没有有效尺寸')
  return { width, height }
}

function handleFor(node: HTMLCanvasElement): CanvasHandle {
  return {
    node,
    get opacity() { return node.style.opacity === '' ? 1 : Number(node.style.opacity) },
    set opacity(v: number) { node.style.opacity = String(Math.max(0, Math.min(1, v))) },
  }
}

/** 背景：等比放大到铺满 1280×720、多出部分裁掉（Q61）。 */
function drawBg(node: HTMLCanvasElement, texture: unknown): void {
  const { width, height } = size(texture)
  const scale = Math.max(STAGE_WIDTH / width, STAGE_HEIGHT / height)
  const ctx = node.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D 不可用')
  ctx.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT)
  ctx.drawImage(texture as CanvasImageSource, (STAGE_WIDTH - width * scale) / 2, (STAGE_HEIGHT - height * scale) / 2, width * scale, height * scale)
}

/** 每个画布当前画着的纹理：只换站位时不重画（move 补间逐帧调用 update）。 */
const drawn = new WeakMap<HTMLCanvasElement, unknown>()

/** 立绘：原像素尺寸乘缩放，水平中心落在站位，底边落在 y（缺省贴画面底边，Q61、Q97）。 */
function drawCast(node: HTMLCanvasElement, cast: StageCast): void {
  const { width, height } = size(cast.texture)
  if (drawn.get(node) !== cast.texture) {
    node.width = width
    node.height = height
    const ctx = node.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D 不可用')
    ctx.drawImage(cast.texture as CanvasImageSource, 0, 0)
    drawn.set(node, cast.texture)
  }
  const scale = cast.scale ?? 1
  const w = width * scale
  const h = height * scale
  Object.assign(node.style, {
    left: `${positionX(cast.position) * STAGE_WIDTH - w / 2}px`, top: `${(cast.y ?? 1) * STAGE_HEIGHT - h}px`,
    width: `${w}px`, height: `${h}px`,
  })
}

export const canvasBgRenderer: StageBackgroundRenderer = {
  backend: 'canvas',
  kinds: ['image'],
  mount(layer, bg) {
    const node = element(layer).ownerDocument.createElement('canvas')
    node.width = STAGE_WIDTH
    node.height = STAGE_HEIGHT
    Object.assign(node.style, { position: 'absolute', left: '0', top: '0' })
    drawBg(node, bg.texture)
    element(layer).append(node)
    return handleFor(node)
  },
  update: (handle, bg) => drawBg((handle as CanvasHandle).node, bg.texture),
  reparent: (handle, layer) => { element(layer).append((handle as CanvasHandle).node) },
  unmount: (handle) => (handle as CanvasHandle).node.remove(),
}

export const canvasCastRenderer: StageCastRenderer = {
  backend: 'canvas',
  kinds: ['image'],
  mount(layer, cast) {
    const node = element(layer).ownerDocument.createElement('canvas')
    node.style.position = 'absolute'
    drawCast(node, cast)
    element(layer).append(node)
    return handleFor(node)
  },
  update: (handle, cast) => drawCast((handle as CanvasHandle).node, cast),
  reparent: (handle, layer) => { element(layer).append((handle as CanvasHandle).node) },
  unmount: (handle) => (handle as CanvasHandle).node.remove(),
}

export const createCanvasCompositor = (motion: ReducedMotion): StageCompositor => ({
  backend: 'canvas',
  mount: (root, size) => {
    if (size?.signal?.aborted) throw new Error('舞台挂载已取消')
    return new CanvasScene(element(root), motion)
  },
})
