// 演出派发接线（设计文稿附录 D Q55 B1、Q56、Q58，doc-v1.54.0）：Stage 与 Audio 向 script:presentation@1 登记执行者，
// VM 逐条等待；执行者报错即留降级记录、照常推进。两端各跑一遍：Node 没有播放区，Stage 的执行者报错；网页端真实上台。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { VmService } from '../../src/core/scriptplay/index'
import type { ComposeService } from '../../src/core/stage/index'
import type { ScriptGraph } from '../../src/shared/ir'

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

const BG = 'assets/demo/image/bg.png'
const CH = 'assets/demo/image/hero.png'
const graph: ScriptGraph = {
  ir: '1.0', id: 'demo:show', entry: 'start',
  nodes: {
    start: {
      body: [
        { op: 'core:bg', args: { asset: BG } },
        { op: 'core:cast', args: { id: 'hero', action: 'show', asset: CH, position: 'left', transition: 'core:fade', ms: 0 } },
        { op: 'core:bgm', args: { action: 'play', asset: 'assets/demo/sound/theme.ogg' } },
        { op: 'core:se', args: { asset: 'assets/demo/sound/click.ogg' } },
        { op: 'core:transition', args: { name: 'core:fade-out', ms: 0 } },
        { op: 'core:transition', args: { name: 'core:fade-in', ms: 0 } },
        { op: 'core:camera', args: { action: 'zoom', params: { scale: 1.5 } } },
        { op: 'core:effect', args: { name: 'demo:flash' } },
        { op: 'core:end', args: {} },
      ],
    },
  },
  edges: [],
}

async function png(w: number, h: number): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(w, h)
  canvas.getContext('2d')!.fillRect(0, 0, w, h)
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
}

async function setup() {
  if (dom) {
    surface = document.createElement('div')
    Object.assign(surface.style, { width: '640px', height: '360px', position: 'relative' })
    document.body.append(surface)
  }
  h = await startKernel({ scriptplay: true, stage: true, audio: true, ...(surface ? { surface } : {}) })
  const story = await makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
    'data/script/graphs/demo/show.json': JSON.stringify({ value: graph }),
  })
  expect(status(await h.control.load(builtin(story)))).toEqual(['loaded:datapack'])
  if (dom) await h.control.load(builtin(await makeUnit({ ...baseManifest, id: 'demo.art', kind: 'resourcepack', ir: '^1' }, { [BG]: await png(64, 36), [CH]: await png(20, 40) })))
  return { vm: h.root.get('script:vm') as VmService, compose: h.root.get('stage:compose') as ComposeService }
}

describe('演出派发', () => {
  it('Stage 与 Audio 登记了七条演出指令的执行者', async () => {
    await setup()
    const slot = h!.root.get('script:presentation@1') as { names(): string[] }
    expect(slot.names().sort()).toEqual(['core:bg', 'core:bgm', 'core:camera', 'core:cast', 'core:effect', 'core:se', 'core:transition'])
  })

  it.skipIf(dom)('没有播放区：Stage 的执行者报错即留降级记录、剧本照常播完；未解锁的 bgm 记下、音效丢弃，均不算降级', async () => {
    const { vm } = await setup()
    vm.start('demo:show', 1)
    expect((await vm.play()).status).toBe('ended')
    expect(vm.notices().map((n) => n.op)).toEqual(['core:bg', 'core:cast', 'core:transition', 'core:transition', 'core:camera', 'core:effect'])
  })

  it.skipIf(!dom)('有播放区：背景、立绘、黑场、镜头真实执行，只有没有执行者的效果降级', async () => {
    const { vm, compose } = await setup()
    vm.start('demo:show', 1)
    expect((await vm.play()).status).toBe('ended')
    expect(vm.notices().map((n) => n.op)).toEqual(['core:effect'])
    expect(compose.snapshot()).toEqual({ bg: BG, cast: [{ id: 'hero', asset: CH, position: 'left', layer: 0 }], camera: { zoom: 1.5, x: 0.5, y: 0.5 } })
    expect(surface!.querySelectorAll('.mr-stage canvas')).toHaveLength(2)
  })
})
