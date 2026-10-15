// Platform 根插件入口（设计文稿 §18 Platform、§22.3 R1–R6）。
// 不 import cordis（D5）；不判断运行环境（R1、R4）：宿主后端由 boot 选定后经配置交入。
import type { Context } from 'cordis'
import type { HostBackend, HostTier } from '../../shared/host-types'
import type { CapDescriptor } from '../../shared/guard-types'
import { ImplSlot, type WriteAuthorizer } from '../../shared/slots'
import contract from './contract'

export { contract }

declare module 'cordis' {
  interface Events {
    'platform:on-capability-change'(info: PlatformHostInfo): void
  }
}

export interface PlatformConfig {
  host: HostBackend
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
}

export const name = 'platform'
export const inject = ['kernel:loader']

export function apply(ctx: Context, config: PlatformConfig): void {
  const decl = contract.implSlots[0]!
  const backends = new ImplSlot<HostBackend>(decl, () => ctx.get('kernel:loader') as WriteAuthorizer | undefined)
  backends.registerBuiltin('builtin', config.host)
  ctx.provide('host:backend@1', backends)

  const info = (): PlatformHostInfo => {
    const cur = backends.current(config.host.tier)
    const host = cur?.impl ?? config.host
    return { backend: cur?.name ?? 'builtin', tier: host.tier, capabilities: host.capabilities().map(cap => ({ ...cap })) }
  }
  const service: PlatformHostService = {
    info,
    select(name) {
      const before = info().backend
      backends.select(name)
      const after = info()
      if (after.backend !== before) ctx.emit('platform:on-capability-change', after)
    },
  }
  ctx.provide('platform:host', service)
}
