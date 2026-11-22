import { afterEach, describe, expect, it, vi } from 'vitest'
import { frameSource } from '../helpers/animation-frames'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import type { ReducedMotion } from '../../src/shared/reduced-motion'
import type { ImplSlot } from '../../src/shared/slots'
import type { CameraCommand, CameraService, StageCompositor, StageScene, StageScenes } from '../../src/core/stage'

let kernel: Harness | undefined
let surface: HTMLElement | undefined
afterEach(async () => {
  await kernel?.dispose()
  kernel = undefined
  surface?.remove()
  surface = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('减少动态效果', () => {
  it.each([
    { reason: '没有查询方法', query: undefined },
    { reason: '宿主拒绝查询', query: () => { throw new Error('无法查询') } },
  ])('$reason 时仍能启动并按未请求处理', async ({ query }) => {
    vi.stubGlobal('matchMedia', query)
    kernel = await startKernel()
    expect((kernel.root.get('a11y:reduced-motion') as ReducedMotion).current()).toBe(false)
  })

  it('读取系统当前偏好，扩展可读且无法替换读取方法', async () => {
    const preference = { matches: false }
    const query = vi.fn(() => preference)
    vi.stubGlobal('matchMedia', query)
    kernel = await startKernel()
    const motion = kernel.root.get('a11y:reduced-motion') as ReducedMotion
    expect(motion.current()).toBe(false)
    preference.matches = true
    expect(motion.current()).toBe(true)
    expect(query).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
    const files = await makeUnit({ ...baseManifest, id: 'demo.motion', kind: 'plugin', entry: 'code/index.js', budget: {} }, {
      'code/index.js': `export const inject = ['a11y:reduced-motion']
        export function apply(ctx) {
          const preference = ctx['a11y:reduced-motion']
          if (!preference.current()) throw new Error('读不到系统偏好')
          if (Reflect.set(preference, 'current', () => false)) throw new Error('偏好只能读取')
        }`,
    }, await newKeyPair())
    expect(await kernel.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
  })

  it.skipIf(typeof document === 'undefined').each([
    { backend: 'canvas', stage: '剧情' }, { backend: 'pixi', stage: '独立战斗' },
  ])('$stage 舞台的 $backend 镜头随系统切换抖动，指令按原时长完成', async ({ backend, stage }) => {
    const preference = { matches: false }
    vi.stubGlobal('matchMedia', () => preference)
    surface = document.body.appendChild(document.createElement('div'))
    kernel = await startKernel({ surface, stage: true })
    const { root } = kernel
    const compositors = root.get('stage:compositor@1') as ImplSlot<StageCompositor>
    const compositor = compositors.get(backend)!
    const mount = compositor.mount.bind(compositor)
    let scene: StageScene
    vi.spyOn(compositor, 'mount').mockImplementation(async (element, size) => (scene = await mount(element, size)))
    compositors.select(backend)
    const independent = stage === '独立战斗' ? (root.get('stage:scenes') as StageScenes).create(surface) : undefined
    const apply = (cmd: CameraCommand) => independent ? independent.camera(cmd) : (root.get('stage:camera') as CameraService).apply(cmd)
    await apply({ action: 'zoom', params: { scale: 1.5, x: 0.75, y: 0.25 } })
    // 直接观察渲染层的镜头位置，避免把本就不含震动的逻辑快照误当画面。
    const layer = scene!.layer('bg', 0)
    const position = backend === 'canvas' ? () => (layer as HTMLElement).parentElement!.style.transform
      : () => (layer as { parent: { x: number } }).parent.x
    const base = position()
    let time = 0
    const frames = frameSource()
    vi.spyOn(performance, 'now').mockImplementation(() => time)
    vi.spyOn(Math, 'random').mockReturnValue(0.75)
    const tick = () => new Promise(resolve => setTimeout(resolve, 0))
    const shake = { action: 'shake', ms: 100 } as const
    let done = false
    const moving = apply(shake).then(() => { done = true })
    await tick()
    frames.at(time = 25)
    expect(position()).not.toBe(base)
    preference.matches = true
    frames.at(time = 50)
    expect(position()).toBe(base)
    preference.matches = false
    frames.at(time = 75)
    expect(position()).not.toBe(base)
    preference.matches = true
    frames.at(time = 99)
    await tick()
    expect(position()).toBe(base)
    expect(done).toBe(false)
    frames.at(time = 100)
    await moving
    expect(position()).toBe(base)
    const next = apply(shake)
    await tick()
    frames.at(time = 130)
    expect(position()).toBe(base)
    await apply({ action: 'reset' })
    await next
    expect(position()).not.toBe(base)
    independent?.dispose()
  })
})
