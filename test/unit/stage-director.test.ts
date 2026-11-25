// Stage 调度器（设计文稿附录 D Q61／Q62／Q63，doc-v1.53.0）：用假后端直接驱动，不起 Kernel、不碰 DOM。
import { describe, expect, it } from 'vitest'
import { StageDirector, type DirectorDeps } from '../../src/core/stage/director'
import { BUILTIN_TRANSITIONS } from '../../src/core/stage/transitions'
import type { CameraState, CompositionItem, StageBackgroundRenderer, StageCastRenderer, StageCompositor, StageHandle, StageScene, StageTransitionRenderer } from '../../src/core/stage/types'

interface FakeHandle extends StageHandle { layer: string; view: { asset: string; position?: unknown; texture?: unknown; params?: object }; alive: boolean }

class FakeScene implements StageScene {
  readonly layers = new Map<string, FakeHandle[]>()
  readonly cameras: CameraState[] = []
  screens: number[] = []
  disposed = false
  layer(kind: string, order: number) {
    const key = `${kind}:${order}`
    if (!this.layers.has(key)) this.layers.set(key, [])
    return key
  }
  async camera(state: CameraState) { this.cameras.push(state) }
  screen(o: number) { this.screens.push(o) }
  dispose() { this.disposed = true }
  /** 当前在场句柄，按图层次序与挂载先后。 */
  shown() {
    return [...this.layers.entries()].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })).flatMap(([, hs]) => hs.filter((h) => h.alive))
  }
}

function backend(name: string) {
  const scenes: FakeScene[] = []
  const compositor: StageCompositor = { backend: name, mount: async () => { const s = new FakeScene(); scenes.push(s); return s } }
  const renderer = <V extends { asset: string }>(): StageBackgroundRenderer & StageCastRenderer => ({
    backend: name,
    kinds: ['image'],
    mount(layer: unknown, view: V) {
      const scene = scenes.at(-1)!
      const h: FakeHandle = { opacity: 1, layer: layer as string, view: { ...view }, alive: true }
      scene.layers.get(layer as string)!.push(h)
      return h
    },
    update(h: StageHandle, view: V) { (h as FakeHandle).view = { ...view } },
    unmount(h: StageHandle) { (h as FakeHandle).alive = false },
  } as never)
  return { compositor, bg: renderer(), cast: renderer(), scenes }
}

const BG = (n: string) => `assets/demo/image/bg-${n}.png`
const CH = (n: string) => `assets/demo/image/ch-${n}.png`

function setup(options: { composition?: (items: readonly CompositionItem[], impl: (i: readonly CompositionItem[]) => readonly CompositionItem[]) => readonly CompositionItem[]; transition?: StageTransitionRenderer } = {}) {
  const a = backend('canvas')
  let current = a
  const acquired: string[] = []
  const released: string[] = []
  const gates = new Map<string, Promise<void>>()
  const transitions: string[] = []
  const changes: string[] = []
  const warnings: string[] = []
  let n = 0
  let root: unknown = 'root'
  const deps: DirectorDeps = {
    reduceShake: () => false,
    root: () => root,
    compositor: () => current.compositor,
    bgRenderers: () => [current.bg],
    castRenderers: () => [current.cast],
    transition: (name) => options.transition && name === 'demo:wait' ? options.transition : (BUILTIN_TRANSITIONS as unknown as Record<string, never>)[name],
    acquire: async (vpath) => {
      acquired.push(vpath)
      await gates.get(vpath)
      const id = ++n
      return { value: { vpath, id }, release: () => void released.push(`${vpath}#${id}`) }
    },
    resolveEffect: { run: (q, impl) => impl(q) },
    resolveComposition: { run: (items, impl) => (options.composition ? options.composition(items, impl) : impl(items)) },
    onTransition: (p) => void transitions.push(`${p.kind}:${p.name}:${p.state}`),
    onCastChange: (p) => void changes.push(`${p.action}:${p.id}`),
    warn: (m) => void warnings.push(m),
  }
  const director = new StageDirector(deps)
  const scene = () => current.scenes.at(-1)!
  return { director, acquired, released, gates, transitions, changes, warnings, scene, switchTo: (b: ReturnType<typeof backend>) => { current = b }, a, setRoot: (next: unknown) => { root = next } }
}

describe('播放区节点与立绘令牌（复核审计报告 P2-37、P2-45）', () => {
  it('播放区节点换了：下一条指令在新节点上整台重建，旧场景销毁，在场的图照样挂上', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    await t.director.applyCast({ id: 'x', action: 'show', asset: CH('x') })
    const first = t.scene()
    t.setRoot('root-2')
    await t.director.applyCast({ id: 'y', action: 'show', asset: CH('y') })
    const second = t.scene()
    expect(second).not.toBe(first)
    expect(first.disposed).toBe(true)
    expect(second.shown().map((h) => h.view.asset).sort()).toEqual([BG('a'), CH('x'), CH('y')].sort())
  })
  it('没有播放区即报 unavailable，不复用挂在旧节点上的场景', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    t.setRoot(undefined)
    await expect(t.director.setBg(BG('b'))).rejects.toMatchObject({ reason: 'unavailable' })
  })
  it('失败的立绘指令不留下状态：同一 id 之后照常显示', async () => {
    const t = setup()
    await expect(t.director.applyCast({ id: 'x', action: 'show', asset: 'assets/demo/l2d/x.model3.json' })).rejects.toMatchObject({ reason: 'unsupported' })
    await t.director.applyCast({ id: 'x', action: 'show', asset: CH('x') })
    expect(t.scene().shown().map((h) => h.view.asset)).toEqual([CH('x')])
    expect(t.changes).toEqual(['show:x'])
  })
})

describe('过渡的句柄代理（附录 D Q83，复核审计报告 P2-26）', () => {
  it('无视中止信号的过渡渲染器在结束后再写句柄：一律无效，告警一次', async () => {
    let late: (() => void) | undefined
    const stubborn: StageTransitionRenderer = {
      backend: 'canvas',
      run: async (_scene, { from }) => {
        // 不理会 signal：结束后还想继续改旧背景
        late = () => { if (from) { from.opacity = 0.25; from.opacity = 0.5 } }
      },
    }
    const t = setup({ transition: stubborn })
    await t.director.setBg(BG('a'))
    const old = t.scene().shown().find((h) => h.view.asset === BG('a'))!
    await t.director.setBg(BG('b'), { transition: 'demo:wait', ms: 0 })
    const before = old.opacity
    late!()
    expect(old.opacity).toBe(before)
    expect(t.warnings.filter((w) => w.includes('仍在改写句柄'))).toHaveLength(1)
  })
})

describe('背景（Q61）', () => {
  it('换背景释放旧纹理；null 清空；过渡结束时旧图退场、新图不透明', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    await t.director.setBg(BG('b'), { transition: 'core:fade', ms: 0 })
    expect(t.scene().shown().map((h) => [h.view.asset, h.opacity])).toEqual([[BG('b'), 1]])
    expect(t.released).toEqual([`${BG('a')}#1`])
    expect(t.transitions).toEqual(['bg:core:fade:start', 'bg:core:fade:end'])
    await t.director.setBg(null)
    expect(t.scene().shown()).toEqual([])
    expect(t.released).toEqual([`${BG('a')}#1`, `${BG('b')}#2`])
  })
  it('没有该过渡或参数不合法：明确报错，舞台不变', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    await expect(t.director.setBg(BG('b'), { transition: 'demo:wipe' })).rejects.toMatchObject({ reason: 'unsupported' })
    await expect(t.director.setBg('data/x.png')).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.director.setBg(BG('b'), { ms: -1 })).rejects.toMatchObject({ reason: 'invalid' })
    expect(t.director.snapshot().bg).toBe(BG('a'))
  })
  it('取用期间被更新的指令取代：旧的纹理随即释放、不上台', async () => {
    const t = setup()
    let open!: () => void
    t.gates.set(BG('a'), new Promise<void>((r) => { open = r }))
    const first = t.director.setBg(BG('a'))
    await t.director.setBg(BG('b'))
    open()
    await first
    expect(t.scene().shown().map((h) => h.view.asset)).toEqual([BG('b')])
    expect(t.released).toEqual([`${BG('a')}#2`])
  })
})

describe('立绘（Q61／Q63）', () => {
  it('show 缺省站 center、层 0；对已在场的视同 change；change 对不在场的视同 show；hide 不在场不报错；move 不在场报错', async () => {
    const t = setup()
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a') })
    expect(t.director.snapshot().cast).toEqual([{ id: 'a', asset: CH('a'), position: 'center', layer: 0 }])
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a2'), position: 'left' })
    await t.director.applyCast({ id: 'b', action: 'change', asset: CH('b') })
    await t.director.applyCast({ id: 'z', action: 'hide' })
    await expect(t.director.applyCast({ id: 'z', action: 'move', position: 'right' })).rejects.toMatchObject({ reason: 'not-found' })
    await expect(t.director.applyCast({ id: 'c', action: 'show' })).rejects.toMatchObject({ reason: 'invalid' })
    expect(t.changes).toEqual(['show:a', 'change:a', 'show:b'])
    expect(t.director.snapshot().cast.map((c) => [c.id, c.asset, c.position])).toEqual([['a', CH('a2'), 'left'], ['b', CH('b'), 'center']])
    expect(t.released).toEqual([`${CH('a')}#1`])
  })
  it('层次：按 layer 从小到大、同层按登场先后；Mod 经 stage:resolve-composition 可改次序', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a'), layer: 1 })
    await t.director.applyCast({ id: 'b', action: 'show', asset: CH('b') })
    await t.director.applyCast({ id: 'c', action: 'show', asset: CH('c') })
    expect(t.scene().shown().map((h) => h.view.asset)).toEqual([BG('a'), CH('b'), CH('c'), CH('a')])
    const r = setup({ composition: (items) => [...items].reverse() })
    await r.director.applyCast({ id: 'b', action: 'show', asset: CH('b') })
    await r.director.applyCast({ id: 'c', action: 'show', asset: CH('c') })
    expect(r.scene().shown().map((h) => h.view.asset)).toEqual([CH('c'), CH('b')])
  })
  it('move 只改站位与层；hide 过渡后退场并释放', async () => {
    const t = setup()
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a') })
    await t.director.applyCast({ id: 'a', action: 'move', position: 0.8, ms: 0 })
    expect(t.scene().shown()[0]!.view.position).toBe(0.8)
    await t.director.applyCast({ id: 'a', action: 'hide', transition: 'core:fade', ms: 0 })
    expect(t.scene().shown()).toEqual([])
    expect(t.changes).toEqual(['show:a', 'move:a', 'hide:a'])
    expect(t.released).toEqual([`${CH('a')}#1`])
  })

  it('隐藏重排挂载失败时恢复逻辑状态，不丢失旧句柄与纹理', async () => {
    const t = setup()
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a') })
    await t.director.applyCast({ id: 'b', action: 'show', asset: CH('b') })
    const mount = t.a.cast.mount
    let fail = true
    t.a.cast.mount = ((layer: unknown, view: never) => {
      if (fail) { fail = false; throw new Error('mount failed') }
      return mount(layer, view)
    }) as typeof t.a.cast.mount
    await expect(t.director.applyCast({ id: 'a', action: 'hide' })).rejects.toThrow('mount failed')
    expect(t.director.snapshot().cast.map((a) => a.id)).toEqual(['a', 'b'])
    expect(t.scene().shown().map((h) => h.view.asset)).toEqual([CH('a'), CH('b')])
    expect(t.released).toEqual([])
  })

  it('同模型 update 失败时回滚参数、站位与层', async () => {
    const t = setup()
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a'), position: 'left', params: { face: 'old' } })
    const update = t.a.cast.update
    let fail = true
    t.a.cast.update = ((handle: StageHandle, view: never) => {
      if (fail) { fail = false; throw new Error('update failed') }
      return update(handle, view)
    }) as typeof t.a.cast.update
    await expect(t.director.applyCast({ id: 'a', action: 'change', params: { face: 'new' }, position: 'right', layer: 3 })).rejects.toThrow('update failed')
    expect(t.director.snapshot().cast).toEqual([{ id: 'a', asset: CH('a'), position: 'left', layer: 0, params: { face: 'old' } }])
  })

  it('新立绘参数不可结构化复制时释放已取纹理', async () => {
    const t = setup()
    await expect(t.director.applyCast({ id: 'a', action: 'show', asset: CH('a'), params: { callback: () => {} } })).rejects.toThrow()
    expect(t.released).toEqual([`${CH('a')}#1`])
    expect(t.director.snapshot().cast).toEqual([])
  })
})

describe('镜头、黑场与快照（Q61）', () => {
  it('zoom／pan／reset 改镜头状态并随快照保存；shake 不进状态；参数不合法报错', async () => {
    const t = setup()
    await t.director.applyCamera({ action: 'zoom', params: { scale: 2, x: 0.25 } })
    await t.director.applyCamera({ action: 'pan', params: { x: 0.6, y: 0.4 } })
    await t.director.applyCamera({ action: 'shake' })
    expect(t.scene().cameras.at(-1)).toEqual({ zoom: 2, x: 0.6, y: 0.4, shake: 12 })
    expect(t.director.snapshot().camera).toEqual({ zoom: 2, x: 0.6, y: 0.4 })
    await t.director.applyCamera({ action: 'reset' })
    expect(t.director.snapshot().camera).toEqual({ zoom: 1, x: 0.5, y: 0.5 })
    await expect(t.director.applyCamera({ action: 'zoom', params: { scale: 0 } })).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.director.applyCamera({ action: 'pan', params: { x: 2, y: 0 } })).rejects.toMatchObject({ reason: 'invalid' })
  })
  it('整屏 fade-out 后保持黑幕；没有效果执行者即报 unsupported', async () => {
    const t = setup()
    await t.director.screenTransition('core:fade-out', 0)
    expect(t.scene().screens.at(-1)).toBe(1)
    await t.director.screenTransition('core:fade-in', 0)
    expect(t.scene().screens.at(-1)).toBe(0)
    await expect(t.director.effect('demo:flash', undefined, {})).rejects.toMatchObject({ reason: 'unsupported' })
  })
})

describe('切换合成器与资源失效（Q61 E4／E5）', () => {
  it('换合成器即按当前状态整台重建：沿用已取的纹理，还原镜头与黑幕', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a'), position: 'right' })
    await t.director.applyCamera({ action: 'zoom', params: { scale: 1.5 } })
    await t.director.screenTransition('core:fade-out', 0)
    const old = t.scene()
    const b = backend('pixi')
    t.switchTo(b)
    await t.director.applyCast({ id: 'a', action: 'move', position: 'left' })
    expect(old.disposed).toBe(true)
    expect(b.scenes).toHaveLength(1)
    expect(t.scene().shown().map((h) => [h.view.asset, h.view.position])).toEqual([[BG('a'), undefined], [CH('a'), 'left']])
    expect(t.scene().cameras[0]).toEqual({ zoom: 1.5, x: 0.5, y: 0.5 })
    expect(t.scene().screens).toEqual([1])
    expect(t.acquired).toEqual([BG('a'), CH('a')])
  })
  it('asset:on-invalidate 命中在场资源：重新取用、更新渲染并释放旧纹理', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    t.director.invalidate([BG('a')])
    await new Promise((r) => setTimeout(r, 0))
    expect(t.acquired).toEqual([BG('a'), BG('a')])
    expect((t.scene().shown()[0]!.view.texture as { id: number }).id).toBe(2)
    expect(t.released).toEqual([`${BG('a')}#1`])
  })

  it('失效重画失败时保留旧纹理，避免 Pixi 等后端引用已释放资源', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    const update = t.a.bg.update
    let fail = true
    t.a.bg.update = ((handle: StageHandle, value: never) => {
      if (fail) { fail = false; throw new Error('redraw failed') }
      return update(handle, value)
    }) as typeof t.a.bg.update
    t.director.invalidate([BG('a')])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((t.scene().shown()[0]!.view.texture as { id: number }).id).toBe(1)
    expect(t.released).toEqual([`${BG('a')}#2`])
  })
})

describe('立绘参数 params（Q68，doc-v1.57.0）', () => {
  it('show 以 params 挂载并进快照；模型不变的 change 只 update、整体取代参数；换模型才重挂', async () => {
    const t = setup()
    const first = { motion: 1, face: 'smile' }
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a'), params: first })
    first.face = '被调用方改掉'
    const [handle] = t.scene().shown() as FakeHandle[]
    expect(handle!.view).toMatchObject({ asset: CH('a'), params: { motion: 1, face: 'smile' } })
    expect(Object.isFrozen(handle!.view.params)).toBe(true)
    expect(t.director.snapshot().cast).toEqual([{ id: 'a', asset: CH('a'), position: 'center', layer: 0, params: { motion: 1, face: 'smile' } }])

    // 不写 asset：保留现模型，不重新取图、不重挂；参数整体取代（face 不再保留）
    await t.director.applyCast({ id: 'a', action: 'change', params: { motion: 2 }, position: 'left' })
    // 同一模型、同样的参数再来一次也要 update（「再播一次同一动作」）
    let updates = 0
    const update = t.a.cast.update.bind(t.a.cast)
    t.a.cast.update = (h: StageHandle, v: never) => { updates++; update(h, v) }
    await t.director.applyCast({ id: 'a', action: 'change', asset: CH('a'), params: { motion: 2 } })
    expect(updates).toBe(1)
    expect(t.scene().shown()).toEqual([handle])
    expect(handle!.view).toMatchObject({ asset: CH('a'), position: 'left', params: { motion: 2 } })
    expect(handle!.view.params).not.toHaveProperty('face')
    expect(t.acquired).toEqual([CH('a')])

    // 换模型：重新取图、挂新句柄，参数取本条
    await t.director.applyCast({ id: 'a', action: 'change', asset: CH('b'), params: { motion: 3 } })
    const [next] = t.scene().shown() as FakeHandle[]
    expect(next).not.toBe(handle)
    expect(next!.view).toMatchObject({ asset: CH('b'), position: 'left', params: { motion: 3 } })
    expect(t.changes).toEqual(['show:a', 'change:a', 'change:a', 'change:a'])
  })
  it('不在场的 change 须给 asset；change 不给 asset 也不给 params、hide／move 带 params、params 不是对象：报错', async () => {
    const t = setup()
    await expect(t.director.applyCast({ id: 'a', action: 'change', params: { motion: 1 } })).rejects.toMatchObject({ reason: 'invalid' })
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a') })
    await expect(t.director.applyCast({ id: 'a', action: 'change' })).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.director.applyCast({ id: 'a', action: 'hide', params: {} })).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.director.applyCast({ id: 'a', action: 'move', position: 'right', params: {} })).rejects.toMatchObject({ reason: 'invalid' })
    await expect(t.director.applyCast({ id: 'a', action: 'change', params: [1] as never })).rejects.toMatchObject({ reason: 'invalid' })
    expect(t.director.snapshot().cast).toEqual([{ id: 'a', asset: CH('a'), position: 'center', layer: 0 }])
  })
  it('参数里的 typed array 冻结不了：渲染器改自己那份，快照与后来的挂载都不受影响（漏洞审计报告 P2-38）', async () => {
    const t = setup()
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a'), params: { weights: new Float32Array([1, 2]) } })
    const [handle] = t.scene().shown() as FakeHandle[]
    ;((handle!.view.params as { weights: Float32Array }).weights)[0] = 99
    const first = t.director.snapshot().cast[0]!.params as { weights: Float32Array }
    expect([...first.weights]).toEqual([1, 2])
    first.weights[1] = 77
    expect([...(t.director.snapshot().cast[0]!.params as { weights: Float32Array }).weights]).toEqual([1, 2])
  })
})

describe('异步竞态（漏洞审计报告 P1-06／P2-12／P2-24）', () => {
  /** 合成器挂载要等闸门打开。 */
  const gated = (b: ReturnType<typeof backend>) => {
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    const mount = b.compositor.mount.bind(b.compositor)
    ;(b.compositor as { mount: StageCompositor['mount'] }).mount = async (root, size) => { await gate; return mount(root, size) }
    return () => open()
  }

  it('挂载期间 dispose：返回的场景作废并销毁，指令按舞台不可用失败', async () => {
    const t = setup()
    const open = gated(t.a)
    const pending = t.director.setBg(BG('a'))
    t.director.dispose()
    open()
    await expect(pending).rejects.toMatchObject({ reason: 'unavailable' })
    expect(t.a.scenes).toHaveLength(1)
    expect(t.a.scenes[0]!.disposed).toBe(true)
    expect(t.acquired).toEqual([])
  })

  it('挂载期间换了合成器：旧场景作废，先发的指令落到新合成器的场景上；旧挂载的 AbortSignal 同步中止', async () => {
    const t = setup()
    const b = backend('pixi')
    let slowSignal: AbortSignal | undefined
    const origMount = t.a.compositor.mount.bind(t.a.compositor)
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    ;(t.a.compositor as { mount: StageCompositor['mount'] }).mount = async (root, size) => {
      slowSignal = size.signal
      await gate
      return origMount(root, size)
    }
    const first = t.director.setBg(BG('a'))
    t.switchTo(b)
    await t.director.applyCast({ id: 'x', action: 'show', asset: CH('x') })
    expect(slowSignal?.aborted).toBe(true)
    open()
    await first
    expect(t.a.scenes[0]!.disposed).toBe(true)
    expect(b.scenes.map((s) => s.disposed)).toEqual([false])
    expect(b.scenes[0]!.shown().map((h) => h.view.asset)).toEqual([BG('a'), CH('x')])
  })

  it('移动途中被同一立绘的新指令接手：移动不再落位、不再发过期通知', async () => {
    const t = setup()
    await t.director.applyCast({ id: 'x', action: 'show', asset: CH('x'), position: 'left' })
    const moving = t.director.applyCast({ id: 'x', action: 'move', position: 'right', ms: 10_000 })
    await new Promise((r) => setTimeout(r, 20))
    await t.director.applyCast({ id: 'x', action: 'change', asset: CH('y') })
    await moving
    expect(t.changes).toEqual(['show:x', 'change:x'])
    expect(t.director.snapshot().cast).toEqual([{ id: 'x', asset: CH('y'), position: 'left', layer: 0 }])
  })

  it('连着两次失效、先发的后取回：只提交最新的纹理，过期的释放', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    let openFirst!: () => void
    t.gates.set(BG('a'), new Promise<void>((r) => { openFirst = r }))
    t.director.invalidate([BG('a')])
    t.gates.delete(BG('a'))
    t.director.invalidate([BG('a')])
    await new Promise((r) => setTimeout(r, 0))
    openFirst()
    await new Promise((r) => setTimeout(r, 0))
    // 取回顺序：第二次（编号 2）先到，第一次（编号 3）后到
    const [bg] = t.scene().shown()
    expect((bg!.view.texture as { id: number }).id).toBe(2)
    expect(t.released).toEqual([`${BG('a')}#1`, `${BG('a')}#3`])
  })

  it('合成器切换期间失效资源：场景尚未有句柄时也提交新纹理', async () => {
    const t = setup()
    await t.director.setBg(BG('a'))
    const b = backend('pixi')
    const openScene = gated(b)
    t.switchTo(b)
    const switched = t.director.applyCamera({ action: 'reset' })
    let openAsset!: () => void
    t.gates.set(BG('a'), new Promise<void>((resolve) => { openAsset = resolve }))
    t.director.invalidate([BG('a')])
    openScene()
    await switched
    openAsset()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((t.scene().shown()[0]!.view.texture as { id: number }).id).toBe(2)
  })

  it('过渡被下一条背景／立绘指令中止时，旧句柄仍会回收', async () => {
    let calls = 0
    const transition: StageTransitionRenderer = {
      backend: 'canvas',
      run: async (_scene, input) => {
        if (++calls % 2 === 1) {
          await new Promise<void>((_resolve, reject) => input.signal.addEventListener('abort', () => reject(new DOMException('中止', 'AbortError')), { once: true }))
        }
      },
    }
    const t = setup({ transition })
    await t.director.setBg(BG('a'))
    const bgOld = t.director.setBg(BG('b'), { transition: 'demo:wait' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await t.director.setBg(BG('c'), { transition: 'demo:wait' })
    await expect(bgOld).rejects.toMatchObject({ name: 'AbortError' })
    expect(t.released).toEqual([`${BG('a')}#1`, `${BG('b')}#2`])

    await t.director.applyCast({ id: 'x', action: 'show', asset: CH('a') })
    const castOld = t.director.applyCast({ id: 'x', action: 'change', asset: CH('b'), transition: 'demo:wait' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await t.director.applyCast({ id: 'x', action: 'change', asset: CH('c'), transition: 'demo:wait' })
    await expect(castOld).rejects.toMatchObject({ name: 'AbortError' })
    expect(t.released).toEqual([`${BG('a')}#1`, `${BG('b')}#2`, `${CH('a')}#4`, `${CH('b')}#5`])
  })
})

describe('立绘的纵向位置与缩放（Q97）', () => {
  it('show 交给渲染器、change 只改给出的项、move 补间到终值；hide 不带；越界报错', async () => {
    const t = setup()
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a'), y: 0.6, scale: 0.5 })
    const [handle] = t.scene().shown() as FakeHandle[]
    expect(handle!.view).toMatchObject({ y: 0.6, scale: 0.5 })
    await t.director.applyCast({ id: 'a', action: 'change', params: {}, scale: 2 })
    expect(handle!.view).toMatchObject({ y: 0.6, scale: 2 })
    await t.director.applyCast({ id: 'a', action: 'move', y: 1, ms: 0 })
    expect(handle!.view).toMatchObject({ y: 1, scale: 2 })
    expect(t.director.snapshot().cast).toEqual([{ id: 'a', asset: CH('a'), position: 'center', y: 1, scale: 2, layer: 0, params: {} }])
    for (const bad of [{ y: -0.1 }, { y: 1.5 }, { scale: 0 }, { scale: 9 }, { scale: Number.NaN }]) {
      await expect(t.director.applyCast({ id: 'a', action: 'change', params: {}, ...bad })).rejects.toMatchObject({ reason: 'invalid' })
    }
    await expect(t.director.applyCast({ id: 'a', action: 'hide', scale: 1 })).rejects.toMatchObject({ reason: 'invalid' })
  })
  it('不写即原样：视图与快照里都不出现 y、scale', async () => {
    const t = setup()
    await t.director.applyCast({ id: 'a', action: 'show', asset: CH('a') })
    const [handle] = t.scene().shown() as FakeHandle[]
    expect(handle!.view).not.toHaveProperty('y')
    expect(handle!.view).not.toHaveProperty('scale')
    expect(t.director.snapshot().cast).toEqual([{ id: 'a', asset: CH('a'), position: 'center', layer: 0 }])
  })
})
