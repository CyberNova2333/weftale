// 在同一个宿主上重放两组前台帧，再经实际舞台、剧本、战斗与槽位服务比较结果。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { ENCOUNTER, RULESET, UNITS } from '../helpers/battle-pack'
import type { PerformanceTier } from '../../src/shared/perf-tier'
import type { ImplSlot } from '../../src/shared/slots'
import type { CameraService, ComposeService, StageCompositor, StageScene, StageScenes } from '../../src/core/stage'
import type { VmService } from '../../src/core/scriptplay'
import type { BattleHost, BattleState } from '../../src/core/battle'
import type { SaveSlotsService } from '../../src/core/save'
import type { SaveBackend } from '../../src/core/save/data'

const hasPage = typeof document !== 'undefined'
let kernel: Harness | undefined
let surface: HTMLElement
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await kernel?.dispose()
  kernel = undefined
  surface?.remove()
})

async function start(game = false) {
  surface = document.createElement('div')
  document.body.append(surface)
  kernel = await startKernel({ surface, stage: true, text: game, save: game, battle: game })
  return kernel.root
}

// 只替换浏览器的帧入口，Platform 仍通过 boot:settled 开始采样并自行判档。
function frameSource() {
  let id = 0
  const callbacks = new Map<number, FrameRequestCallback>()
  const request = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { callbacks.set(++id, cb); return id })
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(key => { callbacks.delete(key) })
  return {
    callbacks,
    at(time: number) {
      for (const [key, cb] of [...callbacks]) {
        if (callbacks.delete(key)) cb(time)
      }
    },
    restore() { request.mockRestore(); cancel.mockRestore() },
  }
}

function observe(intervals: number[]) {
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const frames = frameSource()
  try {
    kernel!.root.emit('boot:settled')
    let time = 0
    frames.at(time)
    for (const ms of intervals) frames.at(time += ms)
    expect(frames.callbacks.size).toBe(0)
  } finally {
    frames.restore()
    visible.mockRestore()
  }
}

it('缺少动画帧时保持未知，当前档位供扩展公开读取', async () => {
  kernel = await startKernel()
  if (hasPage) vi.stubGlobal('requestAnimationFrame', undefined)
  kernel.root.emit('boot:settled')
  const service = kernel.root.get('perf:tier') as PerformanceTier
  expect(service.current()).toBe('unknown')
  const files = await makeUnit({ ...baseManifest, id: 'demo.read-tier', kind: 'plugin', entry: 'code/index.js', budget: {} }, {
    'code/index.js': `export const inject = ['perf:tier']
      export function apply(ctx) {
        const service = ctx['perf:tier']
        if (service.current() !== 'unknown') throw new Error('帧能力缺失时应返回未知')
        if (Reflect.set(service, 'current', () => 'low')) throw new Error('当前档位只允许读取')
      }`,
  }, await newKeyPair())
  const outcome = await kernel.control.load({ form: 'builtin', source: { files } })
  expect(outcome, JSON.stringify({ outcome, report: kernel.control.report() })).toMatchObject([{ status: 'loaded' }])
})

describe.skipIf(!hasPage)('前台帧与舞台画质', () => {
  it.each([
    { intervals: [...Array<number>(14).fill(16), 500], tier: 'standard' },
    { intervals: [...Array<number>(7).fill(16), ...Array<number>(8).fill(40)], tier: 'low' },
    { intervals: Array<number>(15).fill(39), tier: 'standard' },
  ])('前台帧间隔 $intervals 判为 $tier，随后停止采样', async ({ intervals, tier }) => {
    const root = await start()
    const service = root.get('perf:tier') as PerformanceTier
    expect(service.current()).toBe('unknown')
    observe(intervals)
    expect(service.current()).toBe(tier)
  })

  it('后台时间、未满的样本和倒退的时钟都不参与判定；卸载取消待执行帧', async () => {
    const root = await start()
    const service = root.get('perf:tier') as PerformanceTier
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const frames = frameSource()
    root.emit('boot:settled')
    expect(frames.callbacks.size).toBe(0)
    const show = (state: DocumentVisibilityState) => {
      visible.mockReturnValue(state)
      document.dispatchEvent(new Event('visibilitychange'))
    }
    show('visible')
    for (let i = 0; i <= 14; i++) frames.at(i * 100)
    show('hidden')
    expect(frames.callbacks.size).toBe(0)
    show('visible')
    frames.at(9000)
    frames.at(9100)
    for (let i = 0; i <= 14; i++) frames.at(i * 16)
    expect(service.current()).toBe('unknown')
    frames.at(240)
    expect(service.current()).toBe('standard')
    show('hidden'); show('visible')
    expect(frames.callbacks.size).toBe(0)
    await kernel!.dispose()
    kernel = undefined
    surface.remove()
    const next = await start()
    next.emit('boot:settled')
    expect(frames.callbacks.size).toBe(1)
    await kernel!.dispose()
    kernel = undefined
    expect(frames.callbacks.size).toBe(0)
  })

  it.each(['unknown', 'standard', 'low'] as const)('%s 档镜头保留时长、归位、中断与零时长行为', async tier => {
    const root = await start()
    if (tier !== 'unknown') observe(Array<number>(15).fill(tier === 'low' ? 50 : 16))
    const camera = root.get('stage:camera') as CameraService
    await camera.apply({ action: 'zoom', params: { scale: 2 } })
    const layer = surface.querySelector<HTMLElement>('.adv-stage > div > div')!
    const base = layer.style.transform
    const frames = frameSource()
    let time = 100
    vi.spyOn(performance, 'now').mockImplementation(() => time)
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.75)
    const shake = { action: 'shake', params: { amplitude: 24 }, ms: 100 } as const
    let done = false
    const moving = camera.apply(shake).then(() => { done = true })
    const tick = () => new Promise(resolve => setTimeout(resolve, 0))
    await tick()
    frames.at(time = 150)
    expect(done).toBe(false)
    expect(layer.style.transform === base).toBe(tier === 'low')
    expect(random.mock.calls.length > 0).toBe(tier !== 'low')
    frames.at(time = 199)
    await tick()
    expect(done).toBe(false)
    frames.at(time = 200)
    await moving
    expect(layer.style.transform).toBe(base)
    const interrupted = camera.apply(shake)
    await tick()
    frames.at(time = 250)
    await camera.apply({ action: 'pan', params: { x: 0.25, y: 0.75 } })
    await interrupted
    const panned = layer.style.transform
    expect(panned).not.toBe(base)
    await camera.apply({ ...shake, ms: 0 })
    expect(layer.style.transform).toBe(panned)
    expect(frames.callbacks.size).toBe(0)
  })

  it('效果移动过镜头时，低档在原时长内平滑归位', async () => {
    const root = await start()
    observe(Array<number>(15).fill(50))
    const builtin = (root.get('stage:compositor@1') as ImplSlot<StageCompositor>).get('canvas')!
    const mount = builtin.mount.bind(builtin)
    let scene: StageScene
    vi.spyOn(builtin, 'mount').mockImplementation(async (element, size) => (scene = await mount(element, size)))
    const camera = root.get('stage:camera') as CameraService
    await camera.apply({ action: 'reset' })
    const layer = surface.querySelector<HTMLElement>('.adv-stage > div > div')!
    const base = layer.style.transform
    // 效果或转场拿到的 scene.camera 可单独移动画面，不改剧情镜头的逻辑位置。
    await scene!.camera({ zoom: 2, x: 0.75, y: 0.5 }, { ms: 0, signal: new AbortController().signal })
    const startPosition = layer.style.transform
    let time = 0
    const frames = frameSource()
    vi.spyOn(performance, 'now').mockImplementation(() => time)
    const random = vi.spyOn(Math, 'random')
    const moving = camera.apply({ action: 'shake', ms: 100 })
    await new Promise(resolve => setTimeout(resolve, 0))
    frames.at(time = 50)
    expect(layer.style.transform).toContain('scale(1.5)')
    expect(layer.style.transform).not.toBe(startPosition)
    expect(random).not.toHaveBeenCalled()
    frames.at(time = 100)
    await moving
    expect(layer.style.transform).toBe(base)
  })

  it('低档对内置 Pixi 简化震动，声明相同后端的插件仍收到完整震动', async () => {
    const root = await start()
    observe(Array<number>(15).fill(50))
    const slot = root.get('stage:compositor@1') as ImplSlot<StageCompositor>
    const files = await makeUnit({ ...baseManifest, id: 'demo.compositor', kind: 'plugin', entry: 'code/index.js', budget: {},
      registers: [{ slot: 'stage:compositor@1', name: 'test-compositor' }] }, {
      'code/index.js': `export const inject = ['stage:compositor@1']
        export function apply(ctx) {
          ctx['stage:compositor@1'].register('test-compositor', { backend: 'pixi', mount() {
            return { layer() {}, screen() {}, async camera() {}, dispose() {} }
          } })
        }`,
    }, await newKeyPair())
    expect(await kernel!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
    const scenes = root.get('stage:scenes') as StageScenes
    for (const name of ['pixi', 'test-compositor']) {
      const compositor = slot.get(name)!
      const mount = compositor.mount.bind(compositor)
      const camera = vi.fn()
      vi.spyOn(compositor, 'mount').mockImplementation(async (element, size) => {
        const scene = await mount(element, size)
        const apply = scene.camera.bind(scene)
        vi.spyOn(scene, 'camera').mockImplementation((state, options) => {
          camera(state, options)
          return apply(state, options)
        })
        return scene
      })
      slot.select(name)
      const view = scenes.create(surface)
      await view.camera({ action: 'shake', params: { amplitude: 24 }, ms: 1 })
      const state = { x: 0.5, y: 0.5, zoom: 1 }
      expect(camera).toHaveBeenLastCalledWith({ ...state, shake: name === 'pixi' ? 0 : 24 },
        { ms: 1, signal: expect.anything() })
      view.dispose()
    }
  })
})

const value = (entry: unknown) => JSON.stringify({ value: entry })
const graph = {
  ir: '1.0', id: 'demo:journey', entry: 'start',
  nodes: {
    start: { body: [
      { op: 'core:camera', args: { action: 'zoom', params: { scale: 2 } } },
      { op: 'core:camera', args: { action: 'shake', ms: 50 } },
      { op: 'core:choice', args: { options: [{ text: '离开', edge: 'leave' }, { text: '迎战', edge: 'enter' }] } },
    ] },
    fight: { body: [{ op: 'battle:encounter', args: { encounter: 'demo:fight', result: 'demo:result' } }] },
    end: { body: [] }, leave: { body: [] },
  },
  edges: [{ id: 'leave', from: 'start', to: 'leave' }, { id: 'enter', from: 'start', to: 'fight', once: true },
    { from: 'fight', to: 'end', when: { flag: 'demo:result', op: 'eq', value: 'complete' } }],
}

async function runJourney(interval: number, slot: string) {
  const root = await start(true)
  observe(Array<number>(15).fill(interval))
  expect((root.get('perf:tier') as PerformanceTier).current()).toBe(interval >= 40 ? 'low' : 'standard')
  const files = await makeUnit({ ...baseManifest, id: 'demo.journey', kind: 'datapack', ir: '^1', persistence: 'closed', flagNamespaces: ['demo'] }, {
    'data/script/graphs/demo/journey.json': value(graph),
    'data/battle/rulesets/test/rules.json': value(RULESET),
    'data/battle/formations/test/wedge.json': value({ cells: { 4: { atk: 0.1 } } }),
    'data/battle/units/test/ember.json': value(UNITS['test:ember']),
    'data/battle/units/test/slime.json': value({ ...UNITS['test:slime'], hp: 300_000 }),
    'data/battle/encounters/demo/fight.json': value({ data: { ...ENCOUNTER, allies: [{ unit: 'test:ember', cell: 4 }],
      enemies: [{ unit: 'test:slime', cell: 4 }], turnLimit: 1, onTurnLimit: 'complete' } }),
  })
  expect(await kernel!.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
  const vm = root.get('script:vm') as VmService
  const nav = root.get('ui:navigator') as { open(name: string): void; back(): boolean; current(): { name: string } | undefined }
  const host = root.get('battle:host') as BattleHost
  const battle = root.get('battle:state') as BattleState
  const slots = root.get('save:slots') as SaveSlotsService
  const backend = (root.get('save:backend@1') as ImplSlot<SaveBackend>).current()!.impl
  const stage = root.get('stage:compose') as ComposeService
  nav.open('core:story')
  vm.start(graph.id, 123)
  const playing = vm.play()
  try {
    await vi.waitFor(() => expect(surface.querySelectorAll('.adv-choice-option')).toHaveLength(2))
    const choice = vm.snapshot()
    const realRandom = crypto.getRandomValues.bind(crypto)
    const seed = vi.spyOn(crypto, 'getRandomValues').mockImplementation(array => {
      if (array instanceof Uint32Array && array.length === 1) { array[0] = 37; return array }
      return realRandom(array)
    })
    await vi.waitFor(() => {
      surface.querySelectorAll<HTMLButtonElement>('.adv-choice-option')[1]?.click()
      expect(nav.current()?.name).toBe('core:battle')
    })
    seed.mockRestore()
    const field = document.createElement('div')
    surface.append(field)
    const scene = (root.get('stage:scenes') as StageScenes).create(field)
    await scene.camera({ action: 'shake', ms: 50 })
    scene.dispose()
    await host.dispatch({ kind: 'turn', actions: [0, 1, 2].map(hand => ({ hand, target: 'e0' })) })
    const frame = battle.snapshot()
    expect(frame).toMatchObject({ status: 'ended', frame: { random: { algorithm: 'mulberry32' } } })
    const result = await host.settle()
    expect(result.outcome).toBe('complete')
    nav.back()
    const end = await playing
    expect(end).toMatchObject({ status: 'ended', at: { node: 'end' } })
    expect(vm.notices()).toEqual([])
    const before = vm.snapshot()
    expect(before?.flags).toMatchObject({ 'demo:result': 'complete' })
    await slots.save(slot)
    const record = await backend.read(slot)
    expect(record?.stage?.camera.zoom).toBe(2)
    const { savedAt, ...gameData } = record!
    expect(savedAt).toBeGreaterThan(0)
    expect(Object.keys(gameData).sort()).toEqual(['cycle', 'flags', 'format', 'position', 'rng', 'slot', 'stage', 'units', 'visited'])
    vm.start(graph.id, 999)
    await (root.get('stage:camera') as CameraService).apply({ action: 'reset' })
    await slots.load(slot)
    expect(vm.snapshot()).toEqual(before)
    expect(stage.snapshot()).toEqual(record!.stage)
    return { choice, end, frame, result, gameData, restored: vm.snapshot() }
  } finally {
    await vm.stop()
    await slots.remove(slot)
    await kernel!.dispose()
    kernel = undefined
    surface.remove()
  }
}

it.skipIf(!hasPage || typeof indexedDB === 'undefined')('两档从相同选项进入战斗，结算、随机状态、分支与存档读回一致', async () => {
  const slot = crypto.randomUUID()
  const standard = await runJourney(16, slot)
  expect(await runJourney(50, slot)).toEqual(standard)
})
