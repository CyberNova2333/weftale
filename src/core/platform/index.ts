// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Platform 根插件入口（设计文稿 §18 Platform、§22.3 R1–R6）。
// 不 import cordis（D5）；不判断运行环境（R1、R4）：宿主后端由 boot 选定后经配置交入。
import type { Context } from 'cordis'
import type { FrameTier, PerformanceTier } from '../../shared/perf-tier'
import type { ReducedMotion } from '../../shared/reduced-motion'
import { sampleFrameIntervals } from './performance'
import type { StoryKeys } from '../../shared/story-keys'
import { createInputRoute, createSchemeInputRoute, standardInputRoute } from '../../shared/input-route'
import type { HostBackend, HostFonts, HostTier } from '../../shared/host-types'
import type { CapDescriptor } from '../../shared/guard-types'
import { ImplSlot, MechanismSlot, SlotError, type WriteAuthorizer } from '../../shared/slots'
import { Registry } from '../../shared/registry'
import { validateSkinEntry, type SkinEntry } from '../../shared/skin'
import contract from './contract'
import { InputSchemeSlot } from './input-scheme'
import { Navigator, ScreenDefaults, ScreenSlot, validateScreenDefault, type ScreenDefault, type ScreenEntry } from './screens'
import { notify as broadcast } from '../../shared/notify'

export { contract, InputSchemeSlot }
export type { InputScheme, InputSchemeCandidate } from './input-scheme'
export type { ScreenEntry, ScreenState, NavigatorService } from './screens'
export type { SkinEntry } from '../../shared/skin'

declare module 'cordis' {
  interface Events {
    'platform:on-capability-change'(info: PlatformHostInfo): void
    'platform:on-ui-request'(request: { view: 'save' | 'menu' | 'history' | 'settings' }): void
    /** 无载荷：platform:resolve-asset-url 的钩子登记、撤销或生效宿主后端切换（§18 Platform 契约 ⑤）。 */
    'platform:on-asset-url-change'(): void
    /** 导航栈变化（Q74）：只广播事实。 */
    'ui:on-navigate'(payload: { readonly from?: string; readonly to: string }): void
  }
}

export interface PlatformConfig {
  host: HostBackend
  storyKeys?: () => StoryKeys
  /** 内置外壳提供的播放区（附录 D Q46）；核心层不依赖 DOM 类型，只当不透明句柄转交给渲染器。 */
  surface?: unknown
  /**
   * 内置界面（附录 D Q74、Q86）：core:home、core:settings 由 Platform 以内置条目登记，画法由内置外壳提供（画界面归外壳）；
   * 实现名即界面名。
   */
  screens?: ReadonlyArray<{ readonly name: string; readonly entry: ScreenEntry }>
}

export interface PlatformHostInfo {
  backend: string
  tier: HostTier
  capabilities: readonly CapDescriptor[]
}

/** platform:host：宿主信息与实现选择（R2：平台差异只能经 caps:*、host:backend@1 或宿主绑定暴露）。 */
export interface PlatformHostService {
  info(): PlatformHostInfo
  /** 用户切换宿主后端（TBD 6 第 ① 优先级）；切换后广播 platform:on-capability-change。 */
  select(name: string | undefined): void
  /** 播放区（附录 D Q46）：渲染器只在其中绘制；外壳未提供时为 undefined。 */
  surface(): unknown
  /** 当前宿主后端报告的界面语言（附录 D Q51、Q83）；取不到即 'und'。 */
  language(): string
  /** 当前宿主后端的字体安装（Q83）；不支持时为 undefined。 */
  fonts(): HostFonts | undefined
  /**
   * 包内逻辑地址重定向（§18 Platform 契约 ②）：执行 platform:resolve-asset-url，默认原样返回来源。
   * 只做形状检查；目标是否在本次解析快照内由 Asset 核对（契约 ③）。
   */
  resolveAssetUrl(query: AssetUrlQuery): PackSource
}

/** 包内来源（与 Asset 的候选来源同形；Platform 不 import Asset）。 */
export interface PackSource {
  readonly scheme: 'pack'
  readonly unit: string
  readonly version: string
  readonly path: string
}

export interface AssetUrlQuery {
  readonly vpath: string
  readonly as: string
  readonly source: PackSource
}

const isPackSource = (v: unknown): v is PackSource => {
  const r = v as Record<string, unknown> | null
  return typeof r === 'object' && r !== null && r.scheme === 'pack' && typeof r.unit === 'string' && typeof r.version === 'string' && typeof r.path === 'string'
}

/**
 * platform:resolve-asset-url（契约 ②⑤）：钩子随调用方 effect 登记与撤销；在同一调用方上再挂一个 effect，
 * 登记与撤销时都发 platform:on-asset-url-change，Asset 据此清空可能已过时的缓存。
 */
class AssetUrlSlot extends MechanismSlot<AssetUrlQuery, PackSource> {
  readonly #changed: () => void
  constructor(decl: ConstructorParameters<typeof MechanismSlot>[0], authorizer: () => WriteAuthorizer | undefined, changed: () => void) {
    super(decl, authorizer)
    this.#changed = changed
  }

  override hook(phase: 'before', fn: (input: AssetUrlQuery) => AssetUrlQuery): () => void
  override hook(phase: 'after', fn: (output: PackSource, input: AssetUrlQuery) => PackSource): () => void
  override hook(phase: 'replace', fn: (input: AssetUrlQuery) => PackSource): () => void
  override hook(phase: 'before' | 'after' | 'replace', fn: (...args: never[]) => unknown): () => void {
    const caller = this.ctx
    // 经 Cordis 追踪代理调用时 this 是 Proxy，读不到 #私有字段；先取回原实例
    const self = ((this as unknown as Record<symbol, AssetUrlSlot | undefined>)[Symbol.for('cordis.original')]) ?? this
    const changed = self.#changed
    const revoke = (super.hook as (p: typeof phase, f: typeof fn) => () => void).call(this, phase, fn)
    const dispose = caller.effect(() => {
      changed()
      return () => changed()
    }, 'platform:asset-url-change') as () => unknown
    return () => {
      revoke()
      void dispose()
    }
  }
}

export const name = 'platform'
export const inject = ['kernel:loader']

export function apply(ctx: Context, config: PlatformConfig): void {
  const decl = contract.implSlots[0]!
  // 登记与撤销沿用调用方 effect；所有选择路径共用通知，避免直接操作实现位漏报。
  class BackendSlot extends ImplSlot<HostBackend> {
    override register(name: string, impl: HostBackend, options: { tiers?: readonly string[] } = {}): () => void {
      if (!this.ctx) throw new SlotError('只能经服务代理调用 register')
      const dispose = this.ctx.effect(() => {
        const revoke = super.register(name, impl, options)
        notify()
        return () => {
          revoke()
          // 已选条目卸载时固定回落内置后端，已有单元继续持有原来的能力对象。
          if (announced.name === name) backends.select('builtin')
          else notify()
        }
      }, `platform:backend#${name}`)
      return () => void (dispose as () => unknown)()
    }

    override select(name: string | undefined): void {
      super.select(name)
      notify()
    }
  }
  const backends = new BackendSlot(decl, () => ctx.get('kernel:loader') as WriteAuthorizer | undefined)
  backends.registerBuiltin('builtin', config.host)
  ctx.provide('host:backend@1', backends)

  const current = (): Partial<HostBackend> => backends.current(config.host.tier)?.impl ?? config.host
  const info = (): PlatformHostInfo => {
    const cur = backends.current(config.host.tier)
    const host = cur?.impl ?? config.host
    return { backend: cur?.name ?? 'builtin', tier: host.tier, capabilities: host.capabilities().map(cap => ({ ...cap })) }
  }
  let announced = { name: 'builtin', impl: config.host }
  const notify = () => {
    const current = backends.current(config.host.tier)!
    if (current.name === announced.name && current.impl === announced.impl) return
    announced = current
    broadcast(ctx, 'platform:on-capability-change', info())
    // 生效宿主后端切换也可能改变包内地址的解析结果（契约 ⑤）
    broadcast(ctx, 'platform:on-asset-url-change')
  }
  const assetUrl = new AssetUrlSlot(contract.mechanismSlots[0]!, () => ctx.get('kernel:loader') as WriteAuthorizer | undefined, () => broadcast(ctx, 'platform:on-asset-url-change'))
  ctx.provide('platform:resolve-asset-url', assetUrl)

  const service: PlatformHostService & { ctx?: unknown } = {
    // 经服务代理取得时 Cordis 把调用方上下文写进 this.ctx（与实现位同一做法）
    [Symbol.for('cordis.tracker')]: { property: 'ctx' },
    info,
    /** 代用户选择只属控制面（TBD 6 ①）：单元经服务代理调用交装载器核对，一律拒绝。 */
    select(name) {
      if (this.ctx) (ctx.get('kernel:loader') as WriteAuthorizer | undefined)?.authorize(this.ctx as never, { kind: 'select', slot: 'host:backend@1' })
      backends.select(name)
    },
    surface: () => config.surface,
    language() {
      // 第三方后端可能没实现或实现得不对：一律按取不到处理
      try {
        const tag = current().language?.()
        return typeof tag === 'string' && tag ? tag : 'und'
      } catch {
        return 'und'
      }
    },
    fonts: () => current().fonts,
    resolveAssetUrl(query) {
      const source = Object.freeze({ scheme: 'pack' as const, unit: query.source.unit, version: query.source.version, path: query.source.path })
      const out = assetUrl.run(Object.freeze({ vpath: query.vpath, as: query.as, source }), (q) => q.source)
      if (!isPackSource(out)) throw new SlotError('platform:resolve-asset-url 返回的不是包内来源')
      return Object.freeze({ scheme: 'pack', unit: out.unit, version: out.version, path: out.path })
    },
  }
  ctx.provide('platform:host', service)
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const builtinRoute = config.storyKeys ? createInputRoute(config.storyKeys) : standardInputRoute
  const schemes = new InputSchemeSlot(contract.implSlots.find((s) => s.name === 'input:scheme@1')!, auth)
  schemes.registerBuiltin('builtin', { label: '内置方案', resolve: (target, signal) => builtinRoute.resolve(target, signal) })
  ctx.provide('input:scheme@1', schemes)
  ctx.provide('input:route', createSchemeInputRoute(() => schemes.current(), builtinRoute))

  // matches 会随系统设置更新；保留同一个查询，播放期间无需反复创建或订阅。
  let motionQuery: MediaQueryList | undefined
  try {
    motionQuery = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
  } catch { /* 宿主无法查询偏好时按未请求处理。 */ }
  const reducedMotion = () => motionQuery?.matches === true
  ctx.provide('a11y:reduced-motion', Object.freeze<ReducedMotion>({ get current() { return reducedMotion } }))

  let tier: FrameTier = 'unknown'
  let stopSampling: (() => void) | undefined
  const currentTier = () => tier
  // 只读访问器允许权限代理包装方法，同时阻止扩展替换读取函数。
  ctx.provide('perf:tier', Object.freeze<PerformanceTier>({ get current() { return currentTier } }))
  ctx.on('boot:settled', () => {
    stopSampling ??= sampleFrameIntervals(globalThis.document, result => { tier = result })
  })
  ctx.effect(() => () => stopSampling?.())

  // 界面层（Q73／Q74）：界面条目以「注册＋选择」充当界面（L5），导航栈只记状态，画界面归外壳
  // 数据包声明（Q84）：registry 的层次只交给这里，用来按「最后装载者」取舍
  let screenDefaults: Registry<ScreenDefault> | undefined
  const declarations = new ScreenDefaults((id) => screenDefaults?.get(id))
  screenDefaults = new Registry<ScreenDefault>(contract.registries.find((r) => r.name === 'ui:screen-defaults')!, auth, { validate: validateScreenDefault, layers: declarations.layers })
  const screens = new ScreenSlot(contract.implSlots.find((s) => s.name === 'ui:screen@1')!, auth, (screen) => declarations.declared(screen))
  for (const { name, entry } of config.screens ?? []) screens.registerBuiltin(name, entry)
  ctx.provide('ui:screen@1', screens)
  ctx.provide('ui:navigator', new Navigator(screens, (payload) => broadcast(ctx, 'ui:on-navigate', payload)))
  ctx.provide('ui:skins', new Registry<SkinEntry>(contract.registries.find((r) => r.name === 'ui:skins')!, auth, { validate: validateSkinEntry }))
  ctx.provide('ui:screen-defaults', screenDefaults)
}
