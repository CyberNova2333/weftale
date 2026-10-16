// Stage（设计文稿 §18 Stage，附录 D Q56／Q61／Q62／Q63，doc-v1.53.0）：两端各跑一遍；
// 真实的 canvas 与 pixi 后端需要 DOM，只在网页端跑。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { BgService, CameraService, CastService, ComposeService } from '../../src/core/stage/index'

let h: Harness | undefined
let surface: HTMLElement | undefined
afterEach(async () => {
  await h?.dispose()
  h = undefined
  surface?.remove()
  surface = undefined
})

const dom = typeof document !== 'undefined' && typeof OffscreenCanvas === 'function'
const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const keys = newKeyPair()
const code = async (manifest: Record<string, unknown>, body: string) =>
  makeUnit({ ...baseManifest, kind: 'plugin', entry: 'code/index.js', budget: {}, ...manifest }, { 'code/index.js': body }, await keys)

async function png(w: number, h: number, color: string): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = color
  ctx.fillRect(0, 0, w, h)
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
}

async function setup() {
  if (dom) {
    surface = document.createElement('div')
    Object.assign(surface.style, { width: '640px', height: '360px', position: 'relative' })
    document.body.append(surface)
  }
  h = await startKernel({ stage: true, ...(surface ? { surface } : {}) })
  return {
    h,
    bg: h.root.get('stage:bg') as BgService,
    cast: h.root.get('stage:cast') as CastService,
    camera: h.root.get('stage:camera') as CameraService,
    compose: h.root.get('stage:compose') as ComposeService,
  }
}

const BG = 'assets/demo/image/bg.png'
const BG2 = 'assets/demo/image/bg2.png'
const CH = 'assets/demo/image/ch.png'

describe('Stage', () => {
  it('四个服务就位；四个实现位为 public、合成器默认 canvas；初始快照为空', async () => {
    const s = await setup()
    expect(s.compose.snapshot()).toEqual({ bg: null, cast: [], camera: { zoom: 1, x: 0.5, y: 0.5 } })
    const compositor = s.h.root.get('stage:compositor@1') as { current(): { name: string } | undefined; names(): string[] }
    expect(compositor.current()?.name).toBe('canvas')
    expect(compositor.names()).toEqual(['canvas', 'pixi'])
    const transitions = s.h.root.get('stage:transition-renderer@1') as { names(): string[] }
    expect(transitions.names()).toEqual(['core:fade', 'core:fade-out', 'core:fade-in'])
    await expect(s.cast.apply({ id: 'x', action: 'move' })).rejects.toMatchObject({ reason: 'not-found' })
  })

  it.skipIf(!dom)('canvas 后端：背景铺满、立绘上台，根节点放在播放区最前；快照记下站位与层', async () => {
    const s = await setup()
    await s.h.control.load(builtin(await makeUnit({ ...baseManifest, id: 'demo.art', kind: 'resourcepack', ir: '^1' }, {
      [BG]: await png(64, 36, '#246'), [CH]: await png(20, 40, '#c33'),
    })))
    await s.bg.set(BG)
    await s.cast.apply({ id: 'hero', action: 'show', asset: CH, position: 'left', transition: 'core:fade', ms: 0 })
    const root = surface!.firstElementChild as HTMLElement
    expect(root.className).toBe('mr-stage')
    const canvases = [...root.querySelectorAll('canvas')]
    expect(canvases.map((c) => [c.width, c.height])).toEqual([[1280, 720], [20, 40]])
    expect(canvases[1]!.style.left).toBe(`${0.25 * 1280 - 10}px`)
    expect(canvases[1]!.style.top).toBe(`${720 - 40}px`)
    expect(s.compose.snapshot()).toEqual({ bg: BG, cast: [{ id: 'hero', asset: CH, position: 'left', layer: 0 }], camera: { zoom: 1, x: 0.5, y: 0.5 } })
  })

  it.skipIf(!dom)('插件立绘渲染器优先于内置条目（Q62），卸载后回到内置', async () => {
    const s = await setup()
    await s.h.control.load(builtin(await makeUnit({ ...baseManifest, id: 'demo.art', kind: 'resourcepack', ir: '^1' }, { [CH]: await png(8, 8, '#000') })))
    const plugin = await code({ id: 'demo.cast', registers: [{ slot: 'stage:cast-renderer@1', name: 'demo-image' }] }, `export const inject = ['stage:cast-renderer@1']
export function apply(ctx) {
  ctx['stage:cast-renderer@1'].register('demo-image', {
    backend: 'canvas', kinds: ['image'],
    mount(layer, cast) { const d = layer.ownerDocument.createElement('div'); d.dataset.demo = cast.id; layer.append(d); return { node: d, opacity: 1 } },
    update() {}, unmount(h) { h.node.remove() },
  })
}`)
    expect(status(await s.h.control.load(builtin(plugin)))).toEqual(['loaded:plugin'])
    await s.cast.apply({ id: 'a', action: 'show', asset: CH })
    expect(surface!.querySelector('[data-demo="a"]')).not.toBeNull()
    await s.h.control.unload('demo.cast')
    await s.cast.apply({ id: 'b', action: 'show', asset: CH })
    expect(surface!.querySelector('[data-demo="b"]')).toBeNull()
    expect(surface!.querySelectorAll('canvas')).toHaveLength(1)
  })

  it.skipIf(!dom)('选 pixi 后按当前舞台整台重建：只剩一张 PixiJS 画布，舞台状态不变', async () => {
    const s = await setup()
    await s.h.control.load(builtin(await makeUnit({ ...baseManifest, id: 'demo.art', kind: 'resourcepack', ir: '^1' }, {
      [BG]: await png(64, 36, '#246'), [BG2]: await png(64, 36, '#642'), [CH]: await png(20, 40, '#c33'),
    })))
    await s.bg.set(BG)
    await s.cast.apply({ id: 'hero', action: 'show', asset: CH })
    ;(s.h.root.get('stage:compositor@1') as { select(name: string): void }).select('pixi')
    await s.camera.apply({ action: 'zoom', params: { scale: 1.2 } })
    await s.bg.set(BG2, { transition: 'core:fade', ms: 0 })
    const root = surface!.firstElementChild as HTMLElement
    expect(root.querySelectorAll('canvas')).toHaveLength(1)
    expect(s.compose.snapshot()).toEqual({ bg: BG2, cast: [{ id: 'hero', asset: CH, position: 'center', layer: 0 }], camera: { zoom: 1.2, x: 0.5, y: 0.5 } })
  })
})
