// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Stage 的调度器（设计文稿附录 D Q56／Q61／Q62／Q63，doc-v1.53.0）：舞台状态、资源句柄、图层次序、过渡与镜头。
// 只依赖条目形状（types.ts），不碰 DOM；内置 canvas／pixi 后端与单元测试的假后端都走同一套逻辑。
import { isVpath } from '../../shared/paths'
import { deepFreeze } from '../../shared/freeze'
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
  reduceShake(compositor: StageCompositor): boolean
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
  /** 可选演出超时保底上限（毫秒，M-10）；未提供时自动按请求时长推导上限（最长 30 秒）。 */
  readonly maxTransitionWaitMs?: number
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
  /** 底边高度比例与缩放（Q97）；undefined 即缺省（贴底、原大）。 */
  y: number | undefined
  scale: number | undefined
  layer: number
  seq: number
  params: Readonly<Record<string, unknown>> | undefined
}

interface Mounted {
  compositor: StageCompositor
  scene: StageScene
  /** 挂载时的播放区节点：节点换了即整台重建，不复用挂在旧节点上的场景（复核审计报告 P2-37）。 */
  root: unknown
}

const KIND_RANK: Record<StageLayerKind, number> = { bg: 0, cast: 1, effect: 2 }
const DEFAULT_TRANSITION_MS = 500

const isMs = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0)
const isName = (v: unknown): v is string => typeof v === 'string' && /^[^:\s]+:[^:\s]+$/.test(v)
const isUnit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
const isPosition = (v: unknown): v is StagePosition => v === 'left' || v === 'center' || v === 'right' || isUnit(v)
const isScale = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 8
/** 资产类别取 VPath 的「类型」段（Q61）。 */
const kindOf = (vpath: string) => vpath.split('/')[2]!
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** 立绘参数（Q68）：复制一份冻结，渲染器与快照拿到的都不与调用方共享。 */
const copyParams = (params: Readonly<Record<string, unknown>> | undefined) => (params === undefined ? undefined : deepFreeze(structuredClone(params) as Record<string, unknown>))
/** 带元素的 typed array 冻结不了：参数里含有时，交给渲染器与快照的都是各自的副本，改动传不回导演与存档（审计 P2-38）。 */
function handOut(params: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const stack: unknown[] = [params]
  while (stack.length > 0) {
    const v = stack.pop()
    if (typeof v !== 'object' || v === null) continue
    if (ArrayBuffer.isView(v)) return copyParams(params)!
    stack.push(...Object.values(v))
  }
  return params
}

function invalid(message: string): never {
  throw new StageError('invalid', message)
}

export class StageDirector {
  #mounted: Mounted | undefined
  #mounting: { compositor: StageCompositor; root: unknown; promise: Promise<Mounted>; token: object; abort: AbortController } | undefined
  /** dispose 一次加一：挂载返回时代次已变即作废，不把舞台挂回已卸载的播放区（漏洞审计报告 P1-06）。 */
  #epoch = 0
  #bg: Shown | undefined
  readonly #cast = new Map<string, Actor>()
  #camera: CameraState = { zoom: 1, x: 0.5, y: 0.5 }
  #screen = 0
  #seq = 0
  #bgToken = 0
  /** 立绘令牌全局递增，不按 id 重新数起：清掉某个 id 的令牌后，旧指令也不会撞上新发的同号令牌（P2-45）。 */
  #castSeq = 0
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
      if (token !== this.#bgToken || this.#mounted?.scene !== scene) {
        this.#safeRelease(texture.release, `过期背景纹理：${asset}`)
        return
      }
      next = { asset, kind, texture: texture.value, release: () => texture.release(), bgRenderer: renderer, handle: undefined, order: 0 }
    }
    const prev = this.#bg
    this.#bg = next
    try {
      this.#arrange(scene)
      if (next) {
        next.handle = next.bgRenderer!.mount(scene.layer('bg', next.order), { asset: next.asset, texture: next.texture })
        if (transition) next.handle.opacity = 0
      }
    } catch (error) {
      this.#bg = prev
      if (next) this.#retire(next)
      try { this.#arrange(scene); this.#mountMissing(scene) } catch (restoreError) { this.deps.warn(`背景挂载失败后恢复舞台也失败：${String((restoreError as Error)?.message ?? restoreError)}`) }
      throw error
    }
    try {
      if (transition && (prev?.handle || next?.handle)) await this.#run(transition, opts.transition!, 'bg', 'bg', scene, prev?.handle, next?.handle, opts.ms ?? DEFAULT_TRANSITION_MS)
      if (next?.handle && this.#bg === next) next.handle.opacity = 1
    } finally {
      // 过渡被下一条指令中止或渲染器拒绝时，也必须回收已被替换的旧背景。
      if (next?.handle && this.#bg === next) next.handle.opacity = 1
      if (prev && this.#bg !== prev) this.#retire(prev)
    }
  }

  // —— stage:cast ——

  async applyCast(cmd: CastCommand): Promise<void> {
    if (typeof cmd !== 'object' || cmd === null) invalid('立绘指令须为对象')
    const { id } = cmd
    if (typeof id !== 'string' || id === '') invalid('立绘指令须给出 id')
    if (!['show', 'hide', 'change', 'move'].includes(cmd.action)) invalid(`未知的立绘动作：${String(cmd.action)}`)
    if (cmd.asset !== undefined && !isVpath(cmd.asset)) invalid(`立绘须为虚拟路径：${String(cmd.asset)}`)
    if (cmd.position !== undefined && !isPosition(cmd.position)) invalid(`站位须为 left／center／right 或 0–1：${String(cmd.position)}`)
    if (cmd.y !== undefined && !isUnit(cmd.y)) invalid(`y 须为 0–1：${String(cmd.y)}`)
    if (cmd.scale !== undefined && !isScale(cmd.scale)) invalid(`scale 须大于 0、不超过 8：${String(cmd.scale)}`)
    if (cmd.action === 'hide' && (cmd.y !== undefined || cmd.scale !== undefined)) invalid('hide 不带 y／scale')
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
    const token = ++this.#castSeq
    this.#castToken.set(id, token)
    try {
      return await this.#castWith(cmd, id, action, existing, scene, compositor, transition, ms, token)
    } finally {
      // 本次结束时这个 id 已不在场、令牌仍是本次的：失败或已撤下，令牌一并清掉，
      // 大量唯一 id 的失败指令不会让令牌表一直增长（复核审计报告 P2-45）
      if (!this.#cast.has(id) && this.#castToken.get(id) === token) this.#castToken.delete(id)
    }
  }

  async #castWith(
    cmd: CastCommand, id: string, action: CastCommand['action'], existing: Actor | undefined,
    scene: StageScene, compositor: StageCompositor, transition: StageTransitionRenderer | undefined, ms: number, token: number,
  ): Promise<void> {
    this.#interrupt(`cast:${id}`)

    if (action === 'hide') {
      this.#cast.delete(id)
      try {
        this.#arrange(scene)
      } catch (error) {
        // 重排其余立绘时第三方渲染器出错：撤回这次逻辑删除，否则旧立绘仍挂着却已不在 #cast 里，纹理就泄漏了
        this.#cast.set(id, existing!)
        try {
          this.#arrange(scene)
          this.#mountMissing(scene)
        } catch (restoreError) {
          this.deps.warn(`隐藏立绘失败后恢复舞台也失败：${String((restoreError as Error)?.message ?? restoreError)}`)
        }
        throw error
      }
      try {
        if (transition && existing!.handle) await this.#run(transition, cmd.transition!, 'cast', `cast:${id}`, scene, existing!.handle, undefined, ms)
      } finally {
        if (this.#cast.get(id) !== existing) this.#retire(existing!)
      }
      return this.deps.onCastChange(Object.freeze({ id, action: 'hide' }))
    }

    if (action === 'move') {
      const actor = existing!
      const from = positionX(actor.position)
      const to = cmd.position ?? actor.position
      if (cmd.layer !== undefined && cmd.layer !== actor.layer) {
        const previousLayer = actor.layer
        actor.layer = cmd.layer
        try {
          this.#arrange(scene)
        } catch (error) {
          actor.layer = previousLayer
          try {
            this.#arrange(scene)
            this.#mountMissing(scene)
          } catch (restoreError) {
            this.deps.warn(`移动立绘失败后恢复舞台也失败：${String((restoreError as Error)?.message ?? restoreError)}`)
          }
          throw error
        }
      }
      const target = positionX(to)
      const fromY = actor.y ?? 1
      const toY = cmd.y ?? fromY
      const fromScale = actor.scale ?? 1
      const toScale = cmd.scale ?? fromScale
      const ctl = this.#track(`cast:${id}`)
      try {
        await animate(ms, ctl.signal, (p) => {
          if (actor.handle) actor.castRenderer!.update(actor.handle, this.#view(actor, from + (target - from) * p, fromY + (toY - fromY) * p, fromScale + (toScale - fromScale) * p))
        })
      } finally {
        this.#untrack(`cast:${id}`, ctl)
      }
      // 移动期间有更新的指令接手了这个立绘：终态归它，这里不再落位、不再通知（P2-12）
      if (this.#castToken.get(id) !== token || this.#cast.get(id) !== actor) return
      actor.position = to
      if (cmd.y !== undefined) actor.y = cmd.y
      if (cmd.scale !== undefined) actor.scale = cmd.scale
      if (actor.handle) actor.castRenderer!.update(actor.handle, this.#view(actor))
      return this.deps.onCastChange(Object.freeze({ id, action: 'move' }))
    }

    // Q68：模型不变的 change 只把新参数交给渲染器 update（不重挂、不过渡），站位与层随指令即时生效
    const asset = cmd.asset ?? existing!.asset
    if (existing && asset === existing.asset) {
      const previous = { params: existing.params, position: existing.position, y: existing.y, scale: existing.scale, layer: existing.layer }
      try {
        existing.params = copyParams(cmd.params)
        if (cmd.position !== undefined) existing.position = cmd.position
        if (cmd.y !== undefined) existing.y = cmd.y
        if (cmd.scale !== undefined) existing.scale = cmd.scale
        if (cmd.layer !== undefined && cmd.layer !== existing.layer) {
          existing.layer = cmd.layer
          this.#arrange(scene)
        }
        if (existing.handle) existing.castRenderer!.update(existing.handle, this.#view(existing))
      } catch (error) {
        existing.params = previous.params
        existing.position = previous.position
        existing.y = previous.y
        existing.scale = previous.scale
        existing.layer = previous.layer
        try {
          this.#arrange(scene)
          this.#mountMissing(scene)
          if (existing.handle) existing.castRenderer!.update(existing.handle, this.#view(existing))
        } catch (restoreError) {
          this.deps.warn(`更新立绘失败后恢复舞台也失败：${String((restoreError as Error)?.message ?? restoreError)}`)
        }
        throw error
      }
      return this.deps.onCastChange(Object.freeze({ id, action }))
    }

    // show／换模型的 change：取图、挂新句柄，与旧图（若有）过渡
    const kind = kindOf(asset)
    const renderer = this.#pick(this.deps.castRenderers(), compositor.backend, kind)
    if (!renderer) throw new StageError('unsupported', `没有 ${compositor.backend} 后端、${kind} 类别的立绘渲染器：${asset}`)
    // image 类由 Stage 取纹理（Q61）；其他类别（如 l2d）由渲染器自取
    const texture = kind === 'image' ? await this.deps.acquire(asset) : undefined
    if (this.#castToken.get(id) !== token || this.#mounted?.scene !== scene) {
      this.#safeRelease(texture?.release, `过期立绘纹理：${asset}`)
      return
    }
    let params: Readonly<Record<string, unknown>> | undefined
    try {
      params = copyParams(cmd.params)
    } catch (error) {
      // 纹理先于参数复制取得：调用方给的参数不能结构化克隆（如带环）时，也不能把这份纹理漏掉
      this.#safeRelease(texture?.release, `立绘参数复制失败后的纹理：${asset}`)
      throw error
    }
    const actor: Actor = {
      id, asset, kind, texture: texture?.value, release: texture ? () => texture.release() : undefined, castRenderer: renderer, handle: undefined, order: 0,
      position: cmd.position ?? existing?.position ?? 'center',
      y: cmd.y ?? existing?.y,
      scale: cmd.scale ?? existing?.scale,
      layer: cmd.layer ?? existing?.layer ?? 0,
      seq: existing?.seq ?? ++this.#seq,
      params,
    }
    this.#cast.set(id, actor)
    try {
      this.#arrange(scene)
      actor.handle = renderer.mount(scene.layer('cast', actor.order), this.#view(actor))
      if (transition) actor.handle.opacity = 0
    } catch (error) {
      if (existing) this.#cast.set(id, existing)
      else this.#cast.delete(id)
      this.#retire(actor)
      try { this.#arrange(scene); this.#mountMissing(scene) } catch (restoreError) { this.deps.warn(`立绘挂载失败后恢复舞台也失败：${String((restoreError as Error)?.message ?? restoreError)}`) }
      throw error
    }
    try {
      if (transition) await this.#run(transition, cmd.transition!, 'cast', `cast:${id}`, scene, existing?.handle, actor.handle, ms)
      if (this.#cast.get(id) === actor) actor.handle.opacity = 1
    } finally {
      if (this.#cast.get(id) === actor) actor.handle.opacity = 1
      if (existing && this.#cast.get(id) !== existing) this.#retire(existing)
    }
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
    const { scene, compositor } = await this.#scene()
    this.#interrupt('camera')
    this.#camera = { zoom: next.zoom, x: next.x, y: next.y }
    const ctl = this.#track('camera')
    try {
      if (cmd.action === 'shake' && this.deps.reduceShake(compositor)) next = { ...next, shake: 0 }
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
    const duration = ms ?? 0
    try {
      await this.#awaitWithTimeout(
        effect.run(this.#proxy(scene), { target: query.target, params: query.params, ms: duration, signal: ctl.signal }),
        ctl,
        `效果 ${name}`,
        duration,
      )
    } finally {
      this.#untrack(`effect:${name}`, ctl)
    }
  }

  // —— stage:compose ——

  snapshot(): StageSnapshot {
    const cast = [...this.#cast.values()].sort((a, b) => a.seq - b.seq).map((a) => Object.freeze({ id: a.id, asset: a.asset, position: a.position, ...(a.y !== undefined ? { y: a.y } : {}), ...(a.scale !== undefined ? { scale: a.scale } : {}), layer: a.layer, ...(a.params !== undefined ? { params: handOut(a.params) } : {}) }))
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
        if (!alive || s.refetch !== generation) return this.#safeRelease(texture.release, `资源失效后的过期纹理：${s.asset}`)
        const old = s.release
        const oldValue = s.texture
        const freshRelease = () => texture.release()
        s.texture = texture.value
        s.release = freshRelease
        let committed = false
        try {
          if (s.handle) {
            if (s.bgRenderer) s.bgRenderer.update(s.handle, { asset: s.asset, texture: s.texture })
            else s.castRenderer!.update(s.handle, this.#view(s as Actor))
          }
          committed = true
        } catch (updateError) {
          // 渲染器可能在改动句柄前后任一时刻出错：保住旧资源、恢复逻辑状态并尽力重画，再释放新纹理
          s.texture = oldValue
          s.release = old
          try {
            if (s.handle) {
              if (s.bgRenderer) s.bgRenderer.update(s.handle, { asset: s.asset, texture: oldValue })
              else s.castRenderer!.update(s.handle, this.#view(s as Actor))
            }
          } catch (restoreError) {
            this.deps.warn(`资源失效后恢复旧画面失败：${s.asset}（${String((restoreError as Error)?.message ?? restoreError)}）`)
          }
          this.deps.warn(`资源失效后重画失败：${s.asset}（${String((updateError as Error)?.message ?? updateError)}）`)
          this.#safeRelease(freshRelease, `资源失效后的新纹理：${s.asset}`)
        }
        if (committed) {
          this.#safeRelease(old, `资源失效后的旧纹理：${s.asset}`)
        }
      }, (error) => this.deps.warn(`资源失效后重新取用失败：${s.asset}（${String((error as Error)?.message ?? error)}）`))
    }
  }

  dispose(): void {
    this.#epoch++
    for (const ctl of this.#busy.values()) ctl.abort()
    this.#busy.clear()
    this.#mounting?.abort.abort()
    const mounted = this.#mounted
    for (const s of [...(this.#bg ? [this.#bg] : []), ...this.#cast.values()]) this.#retire(s)
    this.#bg = undefined
    this.#cast.clear()
    this.#castToken.clear()
    this.#mounted = undefined
    this.#mounting = undefined
    if (mounted) this.#disposeScene(mounted.scene, '舞台销毁')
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

  #view(actor: Actor, x?: number, y?: number, scale?: number) {
    const yy = y ?? actor.y
    const ss = scale ?? actor.scale
    return Object.freeze({
      id: actor.id, asset: actor.asset, ...(actor.texture !== undefined ? { texture: actor.texture } : {}), position: x ?? actor.position, layer: actor.layer,
      ...(yy !== undefined ? { y: yy } : {}), ...(ss !== undefined ? { scale: ss } : {}),
      ...(actor.params !== undefined ? { params: handOut(actor.params) } : {}),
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
    // 交给渲染器的是句柄代理（附录 D Q83，复核审计报告 P2-26）：过渡结束或中止后再写一律无效并告警一次，
    // 无视中止信号的渲染器也碰不到已回收的旧背景／立绘
    let ended = false
    let warned = false
    const live = () => {
      if (!ended && !ctl.signal.aborted) return true
      if (!warned) this.deps.warn(`过渡 ${name} 在结束或中止后仍在改写句柄，已忽略`)
      warned = true
      return false
    }
    const proxy = (handle: StageHandle): StageHandle => ({
      get opacity() { return handle.opacity },
      set opacity(value: number) { if (live()) handle.opacity = value },
    })
    try {
      // 开始通知本身也放进清理范围：观察者抛错时，这个目标的 AbortController 也不能一直留着
      this.deps.onTransition(Object.freeze({ kind, name, state: 'start' }))
      await this.#awaitWithTimeout(
        t.run(this.#proxy(scene), Object.freeze({ target: kind, ...(from ? { from: proxy(from) } : {}), ...(to ? { to: proxy(to) } : {}), ms, signal: ctl.signal })),
        ctl,
        `过渡 ${name}`,
        ms,
      )
    } finally {
      ended = true
      this.#untrack(key, ctl)
      this.deps.onTransition(Object.freeze({ kind, name, state: 'end' }))
    }
  }

  #deadlineMs(ms: number): number {
    const cap = this.deps.maxTransitionWaitMs
    if (typeof cap === 'number' && Number.isFinite(cap) && cap > 0) return cap
    return ms === 0 ? 1_000 : Math.min(30_000, Math.max(5_000, ms + 5_000))
  }

  /** 为第三方过渡／效果加有界超时保底，防止悬空 Promise 永久阻塞脚本 VM（M-10）。 */
  async #awaitWithTimeout(task: Promise<void>, ctl: AbortController, label: string, ms: number): Promise<void> {
    const limit = this.#deadlineMs(ms)
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        ctl.abort()
        this.deps.warn(`${label} 超过 ${limit}ms 超时上限，已强制中止并放行脚本推进`)
        resolve()
      }, limit)
    })
    try {
      await Promise.race([task, timeout])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (timedOut) void task.catch(() => {})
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
    this.#unmount(s)
    const release = s.release
    s.release = undefined
    try { release?.() } catch (error) { this.deps.warn(`释放舞台资源失败：${String((error as Error)?.message ?? error)}`) }
  }

  #safeRelease(release: (() => void) | undefined, context: string): void {
    try { release?.() } catch (error) {
      this.deps.warn(`${context}释放失败：${String((error as Error)?.message ?? error)}`)
    }
  }

  /** 卸下句柄时先清除逻辑引用；第三方 renderer 抛错也不能阻断场景清理。 */
  #unmount(s: Shown): void {
    const handle = s.handle
    s.handle = undefined
    if (!handle) return
    try {
      if (s.bgRenderer) s.bgRenderer.unmount(handle)
      else s.castRenderer!.unmount(handle)
    } catch (error) {
      this.deps.warn(`卸载舞台句柄失败：${String((error as Error)?.message ?? error)}`)
    }
  }

  #disposeScene(scene: StageScene, context: string): void {
    try { scene.dispose() } catch (error) {
      this.deps.warn(`${context}时释放场景失败：${String((error as Error)?.message ?? error)}`)
    }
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
    const keyOf = (item: CompositionItem): string | undefined => {
      if (item.kind === 'bg') return item.id === undefined ? 'bg' : undefined
      if (item.kind === 'cast' && typeof item.id === 'string') return `cast:${item.id}`
      return undefined
    }
    const expected = new Set(items.map((item) => keyOf(item)!))
    const valid = Array.isArray(sorted) && sorted.length === items.length && (() => {
      const seen = new Set<string>()
      for (const item of sorted) {
        if (typeof item !== 'object' || item === null) return false
        const key = keyOf(item)
        if (key === undefined || seen.has(key) || !expected.has(key)) return false
        seen.add(key)
      }
      return seen.size === expected.size
    })()
    if (!valid) {
      this.deps.warn('stage:resolve-composition 返回了与在场图不一致的集合，按默认次序排列')
      sorted = byDefault(items)
    }
    sorted.forEach((item, index) => {
      const shown = item.kind === 'bg' ? this.#bg : item.id !== undefined ? this.#cast.get(item.id) : undefined
      if (!shown) return
      const order = index
      if (shown.order === order && shown.handle) return
      shown.order = order
      if (!shown.handle) return
      const oldHandle = shown.handle
      const opacity = oldHandle.opacity
      shown.handle = undefined
      try {
        if (shown.bgRenderer) {
          if (typeof shown.bgRenderer.reparent === 'function') {
            try {
              shown.bgRenderer.reparent(oldHandle, scene.layer('bg', order))
            } catch (err) {
              this.#unmount({ ...shown, handle: oldHandle })
              throw err
            }
            shown.handle = oldHandle
          } else {
            this.#unmount({ ...shown, handle: oldHandle })
            shown.handle = shown.bgRenderer.mount(scene.layer('bg', order), { asset: shown.asset, texture: shown.texture })
          }
        } else {
          if (typeof shown.castRenderer!.reparent === 'function') {
            try {
              shown.castRenderer!.reparent(oldHandle, scene.layer('cast', order))
            } catch (err) {
              this.#unmount({ ...shown, handle: oldHandle })
              throw err
            }
            shown.handle = oldHandle
          } else {
            this.#unmount({ ...shown, handle: oldHandle })
            shown.handle = shown.castRenderer!.mount(scene.layer('cast', order), this.#view(shown as Actor))
          }
        }
        shown.handle.opacity = opacity
      } catch (error) {
        // 不留已卸下句柄的引用；由调用方恢复逻辑状态后重排，或整台重建
        shown.handle = undefined
        throw error
      }
    })
  }

  /** 挂载失败后 #arrange 可能让原有条目没有句柄：回滚时把它们重新挂上，免得后续指令把挂不上的纹理当成在场的图。 */
  #mountMissing(scene: StageScene): void {
    const backend = this.#mounted?.compositor.backend
    if (!backend) return
    const shown: Shown[] = [...(this.#bg ? [this.#bg] : []), ...this.#cast.values()]
    for (const s of shown) {
      if (s.handle) continue
      if (s.bgRenderer?.backend === backend) {
        s.handle = s.bgRenderer.mount(scene.layer('bg', s.order), { asset: s.asset, texture: s.texture })
      } else if (s.castRenderer?.backend === backend) {
        s.handle = s.castRenderer.mount(scene.layer('cast', s.order), this.#view(s as Actor))
      }
    }
  }

  /** 当前合成器的场景；合成器换了即按当前舞台状态整台重建（Q61 E5）。 */
  async #scene(): Promise<Mounted> {
    const compositor = this.deps.compositor()
    if (!compositor) throw new StageError('unavailable', '没有可用的合成器')
    const root = this.deps.root()
    if (!root) throw new StageError('unavailable', '没有播放区，舞台无法挂载')
    if (this.#mounted?.compositor === compositor && this.#mounted.root === root) return this.#mounted
    if (this.#mounting?.compositor === compositor && this.#mounting.root === root) return this.#mounting.promise
    this.#mounting?.abort.abort()
    const epoch = this.#epoch
    const token = {}
    const abort = new AbortController()
    const promise = (async (): Promise<Mounted> => {
      const old = this.#mounted
      this.#mounted = undefined
      for (const ctl of this.#busy.values()) ctl.abort()
      for (const s of [...(this.#bg ? [this.#bg] : []), ...this.#cast.values()]) this.#unmount(s)
      if (old) this.#disposeScene(old.scene, '切换合成器')
      const scene = await compositor.mount(root, { width: STAGE_WIDTH, height: STAGE_HEIGHT, signal: abort.signal })
      // 挂载期间舞台已卸载：这份场景作废，不挂回去（P1-06）
      if (epoch !== this.#epoch) {
        this.#disposeScene(scene, '舞台卸载后的场景清理')
        throw new StageError('unavailable', '舞台已卸载')
      }
      // 挂载期间合成器又换了：这份场景作废，改等当前合成器的挂载，免得旧场景盖掉新场景
      if (this.#mounting?.token !== token) {
        this.#disposeScene(scene, '过期合成器场景清理')
        return this.#scene()
      }
      const mounted = { compositor, scene, root }
      try {
        this.#rebuild(mounted)
      } catch (error) {
        // 第三方渲染器可能在重建中途出错：销毁场景前先让各条目忘掉属于它的句柄，否则下次重试会把旧句柄当成在场而跳过重挂
        for (const s of [...(this.#bg ? [this.#bg] : []), ...this.#cast.values()]) this.#unmount(s)
        this.#disposeScene(scene, '舞台重建失败后')
        throw error
      }
      this.#mounted = mounted
      return mounted
    })()
    this.#mounting = { compositor, root, promise, token, abort }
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
