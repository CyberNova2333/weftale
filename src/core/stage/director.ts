// Stage 的调度器（设计文稿附录 D Q56／Q61／Q62／Q63，doc-v1.53.0）：舞台状态、资源句柄、图层次序、过渡与镜头。
// 只依赖条目形状（types.ts），不碰 DOM；内置 canvas／pixi 后端与单元测试的假后端都走同一套逻辑。
import { isSafeRelativePath } from '../../shared/paths'
import { animate } from './motion'
import {
  backendMatches, positionX, STAGE_HEIGHT, STAGE_WIDTH, type BgOptions, type CameraCommand, type CameraState, type CastCommand,
  type CompositionItem, type EffectQuery, type StageBackgroundRenderer, type StageCastRenderer, type StageCompositor, type StageEffect,
  type StageHandle, type StageLayerKind, type StagePosition, type StageScene, type StageSnapshot, type StageTransitionRenderer,
} from './types'

interface Mechanism<I, O> {
  run(input: I, impl: (input: I) => O): O
}

export interface DirectorDeps {
  /** 舞台根节点（platform:host.surface() 里的那个元素）；没有播放区时为 undefined。 */
  root(): unknown
  compositor(): StageCompositor | undefined
  /** 已按 Q62 排好：插件条目按登记先后在前，内置条目在后。 */
  bgRenderers(): readonly StageBackgroundRenderer[]
  castRenderers(): readonly StageCastRenderer[]
  transition(name: string): StageTransitionRenderer | undefined
  /** 以 as: 'texture' 取用。 */
  acquire(vpath: string): Promise<{ value: unknown; release(): void }>
  resolveEffect: Mechanism<EffectQuery, StageEffect | undefined>
  resolveComposition: Mechanism<readonly CompositionItem[], readonly CompositionItem[]>
  onTransition(payload: { readonly kind: 'bg' | 'cast' | 'screen'; readonly name: string; readonly state: 'start' | 'end' }): void
  onCastChange(payload: { readonly id: string; readonly action: CastCommand['action'] }): void
  warn(message: string): void
}

export type StageErrorReason = 'invalid' | 'unsupported' | 'unavailable' | 'not-found'

export class StageError extends Error {
  constructor(readonly reason: StageErrorReason, message: string) {
    super(message)
    this.name = 'StageError'
  }
}

/** 一个在场的图（背景或立绘）。 */
interface Shown {
  asset: string
  kind: string
  texture: unknown
  release: (() => void) | undefined
  bgRenderer?: StageBackgroundRenderer
  castRenderer?: StageCastRenderer
  handle: StageHandle | undefined
  order: number
  /** 资源失效后重新取用的代次：只有最新一次取回的纹理才提交（漏洞审计报告 P2-24）。 */
  refetch?: number
}

interface Actor extends Shown {
  id: string
  position: StagePosition
  layer: number
  seq: number
  params: Readonly<Record<string, unknown>> | undefined
}

interface Mounted {
  compositor: StageCompositor
  scene: StageScene
}

const KIND_RANK: Record<StageLayerKind, number> = { bg: 0, cast: 1, effect: 2 }
const DEFAULT_TRANSITION_MS = 500

const isVpath = (v: unknown): v is string => typeof v === 'string' && v.startsWith('assets/') && v.split('/').length >= 4 && isSafeRelativePath(v)
const isMs = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0)
const isName = (v: unknown): v is string => typeof v === 'string' && /^[^:\s]+:[^:\s]+$/.test(v)
const isUnit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
const isPosition = (v: unknown): v is StagePosition => v === 'left' || v === 'center' || v === 'right' || isUnit(v)
/** 资产类别取 VPath 的「类型」段（Q61）。 */
const kindOf = (vpath: string) => vpath.split('/')[2]!
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** 立绘参数（Q68）：复制一份冻结，渲染器与快照拿到的都不与调用方共享。 */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}
const copyParams = (params: Readonly<Record<string, unknown>> | undefined) => (params === undefined ? undefined : deepFreeze(structuredClone(params) as Record<string, unknown>))

function invalid(message: string): never {
  throw new StageError('invalid', message)
}

export class StageDirector {
  #mounted: Mounted | undefined
  #mounting: { compositor: StageCompositor; promise: Promise<Mounted>; token: object } | undefined
  /** dispose 一次加一：挂载返回时代次已变即作废，不把舞台挂回已卸载的播放区（漏洞审计报告 P1-06）。 */
  #epoch = 0
  #bg: Shown | undefined
  readonly #cast = new Map<string, Actor>()
  #camera: CameraState = { zoom: 1, x: 0.5, y: 0.5 }
  #screen = 0
  #seq = 0
  #bgToken = 0
  readonly #castToken = new Map<string, number>()
  /** 每个目标正在进行的过渡：新指令到来即中止，画面停在其终态（Q61 E2）。 */
  readonly #busy = new Map<string, AbortController>()

  constructor(private readonly deps: DirectorDeps) {}

  // —— stage:bg ——

  async setBg(asset: string | null, opts: BgOptions = {}): Promise<void> {
    if (asset !== null && !isVpath(asset)) invalid(`背景须为虚拟路径或 null：${String(asset)}`)
    this.#checkOptions(opts)
    const { scene, compositor } = await this.#scene()
    const transition = this.#transitionFor(opts.transition, compositor)
    const token = ++this.#bgToken
    this.#interrupt('bg')
    let next: Shown | undefined
    if (asset !== null) {
      const kind = kindOf(asset)
      const renderer = this.#pick(this.deps.bgRenderers(), compositor.backend, kind)
      if (!renderer) throw new StageError('unsupported', `没有 ${compositor.backend} 后端、${kind} 类别的背景渲染器：${asset}`)
      const texture = await this.deps.acquire(asset)
      if (token !== this.#bgToken || this.#mounted?.scene !== scene) return texture.release()
      next = { asset, kind, texture: texture.value, release: () => texture.release(), bgRenderer: renderer, handle: undefined, order: 0 }
    }
    const prev = this.#bg
    this.#bg = next
    this.#arrange(scene)
    if (next) {
      next.handle = next.bgRenderer!.mount(scene.layer('bg', next.order), { asset: next.asset, texture: next.texture })
      if (transition) next.handle.opacity = 0
    }
    if (transition && (prev?.handle || next?.handle)) await this.#run(transition, opts.transition!, 'bg', 'bg', scene, prev?.handle, next?.handle, opts.ms ?? DEFAULT_TRANSITION_MS)
    if (next?.handle && this.#bg === next) next.handle.opacity = 1
    if (prev) this.#retire(prev)
  }

  // —— stage:cast ——

  async applyCast(cmd: CastCommand): Promise<void> {
    if (typeof cmd !== 'object' || cmd === null) invalid('立绘指令须为对象')
    const { id } = cmd
    if (typeof id !== 'string' || id === '') invalid('立绘指令须给出 id')
    if (!['show', 'hide', 'change', 'move'].includes(cmd.action)) invalid(`未知的立绘动作：${String(cmd.action)}`)
    if (cmd.asset !== undefined && !isVpath(cmd.asset)) invalid(`立绘须为虚拟路径：${String(cmd.asset)}`)
    if (cmd.position !== undefined && !isPosition(cmd.position)) invalid(`站位须为 left／center／right 或 0–1：${String(cmd.position)}`)
    if (cmd.layer !== undefined && !Number.isInteger(cmd.layer)) invalid('layer 须为整数')
    if (cmd.params !== undefined && !isPlainObject(cmd.params)) invalid('立绘 params 须为对象')
    if (cmd.params !== undefined && (cmd.action === 'hide' || cmd.action === 'move')) invalid(`${cmd.action} 不带 params`)
    this.#checkOptions(cmd)
    const existing = this.#cast.get(id)
    // Q61：show 对已在场的视同 change；Q63：change 对不在场的视同 show，move 对不在场的报错
    let action = cmd.action
    if (action === 'show' && existing) action = 'change'
    else if (action === 'change' && !existing) action = 'show'
    // Q68：在场立绘的 change 可不写 asset（保留现模型），但 asset 与 params 至少一个
    if (action === 'show' && cmd.asset === undefined) invalid(`${cmd.action} 须给出 asset`)
    if (action === 'change' && cmd.asset === undefined && cmd.params === undefined) invalid('change 须给出 asset 或 params')
    if (action === 'move' && !existing) throw new StageError('not-found', `立绘不在场，无法移动：${id}`)
    if (action === 'hide' && !existing) return
    const { scene, compositor } = await this.#scene()
    // 等舞台挂载期间，同一立绘可能已被别的指令换掉或撤下：按当前状态重新处理这条指令（P2-12）
    if (this.#cast.get(id) !== existing) return this.applyCast(cmd)
    const transition = this.#transitionFor(cmd.transition, compositor)
    const ms = cmd.ms ?? (transition ? DEFAULT_TRANSITION_MS : 0)
    const token = (this.#castToken.get(id) ?? 0) + 1
    this.#castToken.set(id, token)
    this.#interrupt(`cast:${id}`)

    if (action === 'hide') {
      this.#cast.delete(id)
      this.#arrange(scene)
      if (transition && existing!.handle) await this.#run(transition, cmd.transition!, 'cast', `cast:${id}`, scene, existing!.handle, undefined, ms)
      this.#retire(existing!)
      return this.deps.onCastChange(Object.freeze({ id, action: 'hide' }))
    }

    if (action === 'move') {
      const actor = existing!
      const from = positionX(actor.position)
      const to = cmd.position ?? actor.position
      if (cmd.layer !== undefined && cmd.layer !== actor.layer) {
        actor.layer = cmd.layer
        this.#arrange(scene)
      }
      const target = positionX(to)
      const ctl = this.#track(`cast:${id}`)
      try {
        await animate(ms, ctl.signal, (p) => {
          if (actor.handle) actor.castRenderer!.update(actor.handle, this.#view(actor, from + (target - from) * p))
        })
      } finally {
        this.#untrack(`cast:${id}`, ctl)
      }
      // 移动期间有更新的指令接手了这个立绘：终态归它，这里不再落位、不再通知（P2-12）
      if (this.#castToken.get(id) !== token || this.#cast.get(id) !== actor) return
      actor.position = to
      if (actor.handle) actor.castRenderer!.update(actor.handle, this.#view(actor))
      return this.deps.onCastChange(Object.freeze({ id, action: 'move' }))
    }

    // Q68：模型不变的 change 只把新参数交给渲染器 update（不重挂、不过渡），站位与层随指令即时生效
    const asset = cmd.asset ?? existing!.asset
    if (existing && asset === existing.asset) {
      existing.params = copyParams(cmd.params)
      if (cmd.position !== undefined) existing.position = cmd.position
      if (cmd.layer !== undefined && cmd.layer !== existing.layer) {
        existing.layer = cmd.layer
        this.#arrange(scene)
      }
      if (existing.handle) existing.castRenderer!.update(existing.handle, this.#view(existing))
      return this.deps.onCastChange(Object.freeze({ id, action }))
    }

    // show／换模型的 change：取图、挂新句柄，与旧图（若有）过渡
    const kind = kindOf(asset)
    const renderer = this.#pick(this.deps.castRenderers(), compositor.backend, kind)
    if (!renderer) throw new StageError('unsupported', `没有 ${compositor.backend} 后端、${kind} 类别的立绘渲染器：${asset}`)
    // image 类由 Stage 取纹理（Q61）；其他类别（如 l2d）由渲染器自取
    const texture = kind === 'image' ? await this.deps.acquire(asset) : undefined
    if (this.#castToken.get(id) !== token || this.#mounted?.scene !== scene) return texture?.release()
    const actor: Actor = {
      id, asset, kind, texture: texture?.value, release: texture ? () => texture.release() : undefined, castRenderer: renderer, handle: undefined, order: 0,
      position: cmd.position ?? existing?.position ?? 'center',
      layer: cmd.layer ?? existing?.layer ?? 0,
      seq: existing?.seq ?? ++this.#seq,
      params: copyParams(cmd.params),
    }
    this.#cast.set(id, actor)
    this.#arrange(scene)
    actor.handle = renderer.mount(scene.layer('cast', actor.order), this.#view(actor))
    if (transition) actor.handle.opacity = 0
    if (transition) await this.#run(transition, cmd.transition!, 'cast', `cast:${id}`, scene, existing?.handle, actor.handle, ms)
    if (this.#cast.get(id) === actor) actor.handle.opacity = 1
    if (existing) this.#retire(existing)
    this.deps.onCastChange(Object.freeze({ id, action }))
  }

  // —— stage:camera ——

  async applyCamera(cmd: CameraCommand): Promise<void> {
    if (typeof cmd !== 'object' || cmd === null) invalid('镜头指令须为对象')
    this.#checkOptions(cmd)
    const params = (cmd.params ?? {}) as Record<string, unknown>
    if (typeof params !== 'object' || params === null) invalid('镜头 params 须为对象')
    let next: CameraState
    switch (cmd.action) {
      case 'shake': {
        const amplitude = params.amplitude ?? 12
        if (typeof amplitude !== 'number' || !Number.isFinite(amplitude) || amplitude < 0) invalid('shake 的 amplitude 须为非负的逻辑像素')
        next = { ...this.#camera, shake: amplitude }
        break
      }
      case 'zoom': {
        const { scale, x = 0.5, y = 0.5 } = params
        if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) invalid('zoom 的 scale 须为正数')
        if (!isUnit(x) || !isUnit(y)) invalid('zoom 的 x／y 须为 0–1')
        next = { zoom: scale, x, y }
        break
      }
      case 'pan': {
        const { x, y } = params
        if (!isUnit(x) || !isUnit(y)) invalid('pan 须给出 0–1 的 x 与 y')
        next = { zoom: this.#camera.zoom, x, y }
        break
      }
      case 'reset':
        next = { zoom: 1, x: 0.5, y: 0.5 }
        break
      default:
        invalid(`未知的镜头动作：${String((cmd as { action?: unknown }).action)}`)
    }
    const { scene } = await this.#scene()
    this.#interrupt('camera')
    this.#camera = { zoom: next.zoom, x: next.x, y: next.y }
    const ctl = this.#track('camera')
    try {
      await scene.camera(next, { ms: cmd.ms ?? 0, signal: ctl.signal })
    } finally {
      this.#untrack('camera', ctl)
    }
  }

  // —— 演出派发用（core:transition／core:effect，经 script:presentation@1 接入） ——

  async screenTransition(name: string, ms?: number): Promise<void> {
    if (!isName(name)) invalid(`过渡名须写作 <ns>:<名>：${String(name)}`)
    if (!isMs(ms)) invalid('ms 须为非负数')
    const { scene, compositor } = await this.#scene()
    const transition = this.#transitionFor(name, compositor)!
    this.#interrupt('screen')
    await this.#run(transition, name, 'screen', 'screen', scene, undefined, undefined, ms ?? DEFAULT_TRANSITION_MS)
  }

  async effect(name: string, target: string | undefined, params: unknown, ms?: number): Promise<void> {
    if (!isName(name)) invalid(`效果名须写作 <ns>:<名>：${String(name)}`)
    if (!isMs(ms)) invalid('ms 须为非负数')
    const query: EffectQuery = Object.freeze({ name, target: target ?? 'screen', params: params ?? {} })
    const effect = this.deps.resolveEffect.run(query, () => undefined)
    if (!effect) throw new StageError('unsupported', `没有效果执行者：${name}`)
    const { scene } = await this.#scene()
    const ctl = this.#track(`effect:${name}`)
    try {
      await effect.run(this.#proxy(scene), { target: query.target, params: query.params, ms: ms ?? 0, signal: ctl.signal })
    } finally {
      this.#untrack(`effect:${name}`, ctl)
    }
  }

  // —— stage:compose ——

  snapshot(): StageSnapshot {
    const cast = [...this.#cast.values()].sort((a, b) => a.seq - b.seq).map((a) => Object.freeze({ id: a.id, asset: a.asset, position: a.position, layer: a.layer, ...(a.params !== undefined ? { params: a.params } : {}) }))
    return Object.freeze({ bg: this.#bg?.asset ?? null, cast: Object.freeze(cast), camera: Object.freeze({ zoom: this.#camera.zoom, x: this.#camera.x, y: this.#camera.y }) })
  }

  /** asset:on-invalidate 命中在场资源：重新取用并重画（Q61 E4、§19.5）。 */
  invalidate(vpaths: readonly string[]): void {
    const hit = new Set(vpaths)
    const shown: Shown[] = [...(this.#bg ? [this.#bg] : []), ...this.#cast.values()]
    for (const s of shown) {
      if (!hit.has(s.asset) || s.release === undefined) continue
      const generation = (s.refetch = (s.refetch ?? 0) + 1)
      this.deps.acquire(s.asset).then((texture) => {
        const alive = s === this.#bg || [...this.#cast.values()].includes(s as Actor)
        // 连着两次失效时，先发的那次可能后取回：过期的纹理直接释放，不盖掉更新的
        if (!alive || !s.handle || s.refetch !== generation) return texture.release()
        const old = s.release
        s.texture = texture.value
        s.release = () => texture.release()
        if (s.bgRenderer) s.bgRenderer.update(s.handle, { asset: s.asset, texture: s.texture })
        else s.castRenderer!.update(s.handle, this.#view(s as Actor))
        old?.()
      }, (error) => this.deps.warn(`资源失效后重新取用失败：${s.asset}（${String((error as Error)?.message ?? error)}）`))
    }
  }

  dispose(): void {
    this.#epoch++
    for (const ctl of this.#busy.values()) ctl.abort()
    this.#busy.clear()
    const mounted = this.#mounted
    for (const s of [...(this.#bg ? [this.#bg] : []), ...this.#cast.values()]) this.#retire(s)
    this.#bg = undefined
    this.#cast.clear()
    this.#mounted = undefined
    this.#mounting = undefined
    mounted?.scene.dispose()
  }

  // —— 内部 ——

  #checkOptions(opts: { transition?: unknown; ms?: unknown }): void {
    if (typeof opts !== 'object' || opts === null) invalid('选项须为对象')
    if (opts.transition !== undefined && !isName(opts.transition)) invalid(`过渡名须写作 <ns>:<名>：${String(opts.transition)}`)
    if (!isMs(opts.ms)) invalid('ms 须为非负数')
  }

  #transitionFor(name: string | undefined, compositor: StageCompositor): StageTransitionRenderer | undefined {
    if (name === undefined) return undefined
    const t = this.deps.transition(name)
    if (!t || !backendMatches(t.backend, compositor.backend)) throw new StageError('unsupported', `没有适用于 ${compositor.backend} 后端的过渡：${name}`)
    return t
  }

  #pick<R extends { backend: string; kinds: readonly string[] }>(list: readonly R[], backend: string, kind: string): R | undefined {
    return list.find((r) => r.backend === backend && r.kinds.includes(kind))
  }

  #view(actor: Actor, x?: number) {
    return Object.freeze({
      id: actor.id, asset: actor.asset, ...(actor.texture !== undefined ? { texture: actor.texture } : {}), position: x ?? actor.position, layer: actor.layer,
      ...(actor.params !== undefined ? { params: actor.params } : {}),
    })
  }

  /** 交给过渡与效果的场景：记下整屏黑幕的不透明度，换合成器重建时照样还原。 */
  #proxy(scene: StageScene): StageScene {
    return {
      layer: (kind, order) => scene.layer(kind, order),
      camera: (state, opts) => scene.camera(state, opts),
      screen: (opacity) => {
        this.#screen = opacity
        scene.screen(opacity)
      },
      dispose: () => {},
    }
  }

  async #run(t: StageTransitionRenderer, name: string, kind: 'bg' | 'cast' | 'screen', key: string, scene: StageScene, from: StageHandle | undefined, to: StageHandle | undefined, ms: number): Promise<void> {
    const ctl = this.#track(key)
    this.deps.onTransition(Object.freeze({ kind, name, state: 'start' }))
    try {
      await t.run(this.#proxy(scene), Object.freeze({ target: kind, ...(from ? { from } : {}), ...(to ? { to } : {}), ms, signal: ctl.signal }))
    } finally {
      this.#untrack(key, ctl)
      this.deps.onTransition(Object.freeze({ kind, name, state: 'end' }))
    }
  }

  #track(key: string): AbortController {
    this.#busy.get(key)?.abort()
    const ctl = new AbortController()
    this.#busy.set(key, ctl)
    return ctl
  }

  #untrack(key: string, ctl: AbortController): void {
    if (this.#busy.get(key) === ctl) this.#busy.delete(key)
  }

  #interrupt(key: string): void {
    this.#busy.get(key)?.abort()
  }

  /** 退场：卸下句柄并释放纹理。 */
  #retire(s: Shown): void {
    if (s.handle) {
      if (s.bgRenderer) s.bgRenderer.unmount(s.handle)
      else s.castRenderer!.unmount(s.handle)
      s.handle = undefined
    }
    const release = s.release
    s.release = undefined
    release?.()
  }

  /**
   * 按 stage:resolve-composition 排定次序（Q61 A3：背景 → 立绘按 layer、同层按登场先后 → 特效）。
   * 次序变了的在场图换到新图层重新挂载。正在退场的旧图留在原图层；换图时新图挂进同一图层、排在其后，自然盖在上面。
   */
  #arrange(scene: StageScene): void {
    const items: CompositionItem[] = [
      ...(this.#bg ? [{ kind: 'bg' as const, layer: 0, seq: 0 }] : []),
      ...[...this.#cast.values()].map((a) => ({ kind: 'cast' as const, id: a.id, layer: a.layer, seq: a.seq })),
    ]
    const byDefault = (list: readonly CompositionItem[]) => [...list].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.layer - b.layer || a.seq - b.seq)
    let sorted: readonly CompositionItem[]
    try {
      sorted = this.deps.resolveComposition.run(Object.freeze(items.map((i) => Object.freeze(i))), byDefault)
    } catch (error) {
      this.deps.warn(`stage:resolve-composition 出错，按默认次序排列：${String((error as Error)?.message ?? error)}`)
      sorted = byDefault(items)
    }
    if (!Array.isArray(sorted) || sorted.length !== items.length) sorted = byDefault(items)
    sorted.forEach((item, index) => {
      const shown = item.kind === 'bg' ? this.#bg : item.id !== undefined ? this.#cast.get(item.id) : undefined
      if (!shown) return
      const order = index
      if (shown.order === order && shown.handle) return
      shown.order = order
      if (!shown.handle) return
      const opacity = shown.handle.opacity
      if (shown.bgRenderer) {
        shown.bgRenderer.unmount(shown.handle)
        shown.handle = shown.bgRenderer.mount(scene.layer('bg', order), { asset: shown.asset, texture: shown.texture })
      } else {
        shown.castRenderer!.unmount(shown.handle)
        shown.handle = shown.castRenderer!.mount(scene.layer('cast', order), this.#view(shown as Actor))
      }
      shown.handle.opacity = opacity
    })
  }

  /** 当前合成器的场景；合成器换了即按当前舞台状态整台重建（Q61 E5）。 */
  async #scene(): Promise<Mounted> {
    const compositor = this.deps.compositor()
    if (!compositor) throw new StageError('unavailable', '没有可用的合成器')
    if (this.#mounted?.compositor === compositor) return this.#mounted
    if (this.#mounting?.compositor === compositor) return this.#mounting.promise
    const root = this.deps.root()
    if (!root) throw new StageError('unavailable', '没有播放区，舞台无法挂载')
    const epoch = this.#epoch
    const token = {}
    const promise = (async (): Promise<Mounted> => {
      const old = this.#mounted
      this.#mounted = undefined
      for (const ctl of this.#busy.values()) ctl.abort()
      for (const s of [...(this.#bg ? [this.#bg] : []), ...this.#cast.values()]) {
        if (s.handle) {
          if (s.bgRenderer) s.bgRenderer.unmount(s.handle)
          else s.castRenderer!.unmount(s.handle)
          s.handle = undefined
        }
      }
      old?.scene.dispose()
      const scene = await compositor.mount(root, { width: STAGE_WIDTH, height: STAGE_HEIGHT })
      // 挂载期间舞台已卸载：这份场景作废，不挂回去（P1-06）
      if (epoch !== this.#epoch) {
        scene.dispose()
        throw new StageError('unavailable', '舞台已卸载')
      }
      // 挂载期间合成器又换了：这份场景作废，改等当前合成器的挂载，免得旧场景盖掉新场景
      if (this.#mounting?.token !== token) {
        scene.dispose()
        return this.#scene()
      }
      const mounted = { compositor, scene }
      this.#mounted = mounted
      this.#rebuild(mounted)
      return mounted
    })()
    this.#mounting = { compositor, promise, token }
    try {
      return await promise
    } finally {
      if (this.#mounting?.promise === promise) this.#mounting = undefined
    }
  }

  /** 重建：按新后端重新挑渲染器挂上在场的图，还原镜头与黑幕；新后端没有对应渲染器的图留告警、不显示。 */
  #rebuild({ compositor, scene }: Mounted): void {
    const backend = compositor.backend
    if (this.#bg) {
      const renderer = this.#pick(this.deps.bgRenderers(), backend, this.#bg.kind)
      if (renderer) this.#bg.bgRenderer = renderer
      else this.deps.warn(`${backend} 后端没有 ${this.#bg.kind} 类别的背景渲染器，背景暂不显示：${this.#bg.asset}`)
    }
    for (const a of this.#cast.values()) {
      const renderer = this.#pick(this.deps.castRenderers(), backend, a.kind)
      if (renderer) a.castRenderer = renderer
      else this.deps.warn(`${backend} 后端没有 ${a.kind} 类别的立绘渲染器，立绘暂不显示：${a.asset}`)
    }
    this.#arrange(scene)
    const shown: Shown[] = [...(this.#bg ? [this.#bg] : []), ...this.#cast.values()]
    for (const s of shown) {
      if (s.handle) continue
      if (s.bgRenderer?.backend === backend) s.handle = s.bgRenderer.mount(scene.layer('bg', s.order), { asset: s.asset, texture: s.texture })
      else if (s.castRenderer?.backend === backend) s.handle = s.castRenderer.mount(scene.layer('cast', s.order), this.#view(s as Actor))
    }
    scene.camera(this.#camera, { ms: 0, signal: new AbortController().signal }).catch((error: unknown) =>
      this.deps.warn(`重建后还原镜头失败：${String((error as Error)?.message ?? error)}`))
    scene.screen(this.#screen)
  }
}
