// Platform 根插件入口（设计文稿 §18 Platform、§22.3 R1–R6）。
// 不 import cordis（D5）；不判断运行环境（R1、R4）：宿主后端由 boot 选定后经配置交入。
import type { Context } from 'cordis'
import type { HostBackend, HostTier } from '../../shared/host-types'
import type { CapDescriptor } from '../../shared/guard-types'
import { ImplSlot, SlotError, type WriteAuthorizer } from '../../shared/slots'
import contract from './contract'

export { contract }

declare module 'cordis' {
  interface Events {
    'platform:on-capability-change'(info: PlatformHostInfo): void
    'platform:on-ui-request'(request: { view: 'save' | 'menu' }): void
  }
}

export interface PlatformConfig {
  host: HostBackend
  /** 内置外壳提供的播放区（附录 D Q46）；核心层不依赖 DOM 类型，只当不透明句柄转交给渲染器。 */
  surface?: unknown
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
    ctx.emit('platform:on-capability-change', info())
  }
  const service: PlatformHostService = {
    info,
    select: name => backends.select(name),
    surface: () => config.surface,
  }
  ctx.provide('platform:host', service)
}
