// 演出派发接线（设计文稿附录 D Q55 B1、Q56、Q58，doc-v1.54.0）：Stage 与 Audio 向 script:presentation@1 登记执行者，
// VM 逐条等待；执行者报错即留降级记录、照常推进。两端各跑一遍：Node 没有播放区，Stage 的执行者报错；网页端真实上台。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { VmService } from '../../src/core/scriptplay/index'
import type { ComposeService } from '../../src/core/stage/index'
import type { ScriptGraph } from '../../src/shared/ir'
import { wav } from '../helpers/wav'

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
// 音频是否已解锁取决于浏览器的用户激活状态：两段音频都真实可解码，解锁与否结果都一样，不会因缺文件记下降级
const SOUND_BGM = 'assets/demo/sound/theme.wav'
const SOUND_SE = 'assets/demo/sound/click.wav'

const graph: ScriptGraph = {
  ir: '1.0', id: 'demo:show', entry: 'start',
  nodes: {
    start: {
      body: [
        { op: 'core:bg', args: { asset: BG } },
        { op: 'core:cast', args: { id: 'hero', action: 'show', asset: CH, position: 'left', transition: 'core:fade', ms: 0 } },
        { op: 'core:bgm', args: { action: 'play', asset: SOUND_BGM } },
        { op: 'core:se', args: { asset: SOUND_SE } },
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

const hold: ScriptGraph = {
  ir: '1.0', id: 'demo:hold', entry: 'start',
  nodes: { start: { body: [
    { op: 'core:bg', args: { asset: BG } },
    { op: 'core:cast', args: { id: 'hero', action: 'show', asset: CH, position: 'left' } },
    { op: 'core:wait', args: { ms: 60000 } },
  ] } },
  edges: [],
}

async function setup(options: { save?: boolean } = {}) {
  if (dom) {
    surface = document.createElement('div')
    Object.assign(surface.style, { width: '640px', height: '360px', position: 'relative' })
    document.body.append(surface)
  }
  h = await startKernel({ scriptplay: true, stage: true, audio: true, ...(options.save ? { save: true } : {}), ...(surface ? { surface } : {}) })
  const story = await makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
    'data/script/graphs/demo/show.json': JSON.stringify({ value: graph }),
    'data/script/graphs/demo/hold.json': JSON.stringify({ value: hold }),
  })
  expect(status(await h.control.load(builtin(story)))).toEqual(['loaded:datapack'])
  if (dom) await h.control.load(builtin(await makeUnit({ ...baseManifest, id: 'demo.art', kind: 'resourcepack', ir: '^1' }, { [BG]: await png(64, 36), [CH]: await png(20, 40), [SOUND_BGM]: wav(8000, 800), [SOUND_SE]: wav(8000, 400) })))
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

  it.skipIf(!dom)('存档带舞台快照；改动舞台后读档，舞台依快照还原（Q61）', async () => {
    const { vm, compose } = await setup({ save: true })
    const BG2 = 'assets/demo/image/bg2.png'
    await h!.control.load(builtin(await makeUnit({ ...baseManifest, id: 'demo.art2', kind: 'resourcepack', ir: '^1' }, { [BG2]: await png(64, 36) })))
    vm.start('demo:hold', 1)
    const playing = vm.play()
    await vi.waitFor(() => expect(compose.snapshot().cast).toHaveLength(1))
    const slots = h!.root.get('save:slots') as { save(slot: string): Promise<unknown>; load(slot: string): Promise<unknown> }
    await slots.save('s1')
    const saved = compose.snapshot()
    const bg = h!.root.get('stage:bg') as { set(a: string | null, o?: object): Promise<void> }
    const cast = h!.root.get('stage:cast') as { apply(c: object): Promise<void> }
    await bg.set(BG2)
    await cast.apply({ id: 'hero', action: 'hide' })
    await cast.apply({ id: 'rival', action: 'show', asset: CH, position: 'right' })
    await slots.load('s1')
    await playing.catch(() => undefined)
    expect(compose.snapshot()).toEqual(saved)
  })

  it.skipIf(!dom)('有播放区：背景、立绘、黑场、镜头真实执行，只有没有执行者的效果降级', async () => {
    const { vm, compose } = await setup()
    vm.start('demo:show', 1)
    expect((await vm.play()).status).toBe('ended')
    expect(vm.notices().map((n) => n.op)).toEqual(['core:effect'])
    expect(compose.snapshot()).toEqual({ bg: BG, cast: [{ id: 'hero', asset: CH, position: 'left', layer: 0 }], camera: { zoom: 1.5, x: 0.5, y: 0.5 } })
    expect(surface!.querySelectorAll('.adv-stage canvas')).toHaveLength(2)
  })
})
