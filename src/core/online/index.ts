// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 根插件入口（设计文稿 §18 Online、§29 Phase 5 第 1–4 批、§32.2／§32.3、TBD 12／13，doc-v1.132.0）。
//
// - 不 import cordis（D5），不判断运行环境（R1、R4），不引入 src/host 或 src/boot；
// - 宿主持有凭据保险库由 boot 经配置注入（Tauri 为 Rust 侧保险库，网页为独立信任页源隔离保险库）；
//   缺失时如实退化为 ONLINE_VAULT_UNSUPPORTED（R2），绝不将敏感凭据写入主壳同源存储；
// - 对外暴露 account:auth、update:hotfix、liveops:schedule、liveops:mail、social:friends、social:profile、
//   gacha:pools、gacha:draw、payment:catalog、payment:orders 服务，
//   online:resolve-endpoint 与 gacha:resolve-pool 机制插槽，
//   account:on-login、update:on-progress、liveops:on-event、social:on-update、gacha:on-result、payment:on-order 通知型插槽，
//   与 net:transport@1、gacha:rng@1、payment:provider@1 实现位（trusted、single、fallback、default: builtin、selectPolicy: never）。

import type { Context } from 'cordis'
import { notify } from '../../shared/notify'
import { OnlineError, isOnlineErrorCode } from '../../shared/online-errors'
import {
  ONLINE_ENDPOINTS,
  assertWireSuccess,
  buildEndpointUrl,
  createOnlineNonce,
  executeWithRetry,
  parseRoutesResponse,
  sanitizeCustomHeaders,
  stripCredentialKeys,
  validateEndpointUrl,
  type OnlineEndpointId,
} from '../../shared/online-protocol'
import {
  ONLINE_PROTOCOL_VERSION,
  sanitizeAccountSessionSummary,
  sanitizeGachaPool,
  sanitizeRealnameStatus,
  type AccountLoginEvent,
  type AccountSessionSummary,
  type EndpointResolveInput,
  type EndpointResolvePatch,
  type GachaPoolEntry,
  type GachaResolvePoolInput,
  type GachaResolvePoolPatch,
  type GachaResultPayload,
  type HotfixPackageEntry,
  type HotfixProgressEvent,
  type LiveopsEventPayload,
  type LoginInput,
  type NetTransport,
  type OnlineDownloadProgress,
  type OnlineDownloadRequest,
  type OnlineHostVault,
  type OnlineRouteInfo,
  type OnlineRouteSnapshot,
  type OnlineWireRequest,
  type OnlineWireResponse,
  type PaymentChannelKind,
  type PaymentOrderEventPayload,
  type PaymentProvider,
  type RealnameStatus,
  type RealnameSubmitInput,
  type SocialUpdatePayload,
  type TransferIssueInput,
  type TransferIssueResult,
  type TransferRedeemInput,
} from '../../shared/online-types'
import type { ZipSource } from '../../shared/pack-source'
import type { Rpm } from '../../shared/rpm'
import { MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import contract from './contract'
import {
  createGachaManager,
  type GachaDrawService,
  type GachaPoolsService,
} from './gacha'
import {
  builtinGachaRng,
  GachaRngSlot,
  type GachaRngCandidate,
} from './gacha-rng-slot'
import {
  createHotfixManager,
  type HotfixApplyOptions,
  type HotfixCheckOptions,
  type HotfixInstallOutcome,
  type HotfixService,
} from './hotfix'
import {
  createLiveopsManager,
  type LiveopsMailService,
  type LiveopsScheduleService,
} from './liveops'
import {
  createPaymentManager,
  type PaymentCatalogService,
  type PaymentOrderCheckoutResult,
  type PaymentOrderVerifyResult,
  type PaymentOrdersService,
} from './payment'
import {
  PaymentProviderSlot,
  type PaymentProviderCandidate,
} from './payment-provider-slot'
import {
  createSocialManager,
  type SocialFriendsService,
  type SocialProfileService,
} from './social'
import { NetTransportSlot, type NetTransportCandidate } from './transport-slot'

export { contract, NetTransportSlot, GachaRngSlot, PaymentProviderSlot }
export type {
  NetTransportCandidate,
  GachaRngCandidate,
  PaymentProviderCandidate,
  HotfixApplyOptions,
  HotfixCheckOptions,
  HotfixInstallOutcome,
  HotfixService,
  LiveopsScheduleService,
  LiveopsMailService,
  SocialFriendsService,
  SocialProfileService,
  GachaPoolsService,
  GachaDrawService,
  PaymentCatalogService,
  PaymentOrderCheckoutResult,
  PaymentOrderVerifyResult,
  PaymentOrdersService,
}
export { OnlineError, ONLINE_ERROR_CODES, ONLINE_ERROR_REGISTRY } from '../../shared/online-errors'
export type { OnlineErrorCode } from '../../shared/online-errors'
export {
  ONLINE_ENDPOINTS,
  isAllowedAuthedVaultPath,
  isAllowedPaymentVaultPath,
  buildQueryPath,
  stripCredentialKeys,
  stripPaymentCredentialKeys,
} from '../../shared/online-protocol'
export type { OnlineEndpointId, OnlineEndpointSpec } from '../../shared/online-protocol'
export {
  HOTFIX_ALLOWED_KINDS,
  HOTFIX_RESERVED_IDS,
  assertHotfixArchiveSafe,
  isForbiddenHotfixPath,
  isForbiddenHotfixUnitId,
  parseHotfixManifest,
} from '../../shared/hotfix-guard'
export type { HotfixRejectedEntry, ParsedHotfixManifest } from '../../shared/hotfix-guard'
export type {
  AccountLoginEvent,
  AccountSessionSummary,
  EndpointResolveInput,
  EndpointResolvePatch,
  HotfixApplyResult,
  HotfixManifest,
  HotfixPackageEntry,
  HotfixProgressEvent,
  HotfixSigningSyncResult,
  HotfixStatusSnapshot,
  HotfixTaskSnapshot,
  HotfixTaskState,
  HotfixUnitKind,
  LiveopsAnnouncement,
  LiveopsEventItem,
  LiveopsEventPayload,
  LiveopsEventStatus,
  LiveopsMailItem,
  LiveopsMailSnapshot,
  LiveopsScheduleSnapshot,
  LoginInput,
  MailAttachment,
  MailClaimResult,
  NetTransport,
  OnlineDownloadPollReply,
  OnlineDownloadProgress,
  OnlineDownloadRequest,
  OnlineDownloadResult,
  OnlineHostVault,
  OnlineRouteInfo,
  OnlineRouteSnapshot,
  OnlineVaultIsolation,
  OnlineWireRequest,
  OnlineWireResponse,
  GachaDrawInput,
  GachaDrawResult,
  GachaExchangeInput,
  GachaExchangeItem,
  GachaExchangeResult,
  GachaHistoryEntry,
  GachaHistorySnapshot,
  GachaPitySummary,
  GachaPoolEntry,
  GachaPoolKind,
  GachaPoolsSnapshot,
  GachaPullItem,
  GachaRateEntry,
  GachaResolvePoolInput,
  GachaResolvePoolPatch,
  GachaResultPayload,
  GachaRng,
  GachaStepInfo,
  PaymentBalanceEntry,
  PaymentBalanceSnapshot,
  PaymentCallbackPollRequest,
  PaymentCallbackPollResult,
  PaymentCallbackStartRequest,
  PaymentCallbackStartResult,
  PaymentCatalogSnapshot,
  PaymentChannelKind,
  PaymentCheckoutInput,
  PaymentCreateOrderInput,
  PaymentOrderEventPayload,
  PaymentOrderStatus,
  PaymentOrderSummary,
  PaymentOrdersSnapshot,
  PaymentProduct,
  PaymentProvider,
  PaymentVerifyInput,
  RealnameState,
  RealnameStatus,
  RealnameSubmitInput,
  SocialBlockedEntry,
  SocialFriendEntry,
  SocialFriendRequest,
  SocialFriendsSnapshot,
  SocialProfile,
  SocialProfileUpdateInput,
  SocialSupportSlot,
  SocialUpdatePayload,
  TransferIssueInput,
  TransferIssueResult,
  TransferRedeemInput,
} from '../../shared/online-types'

declare module 'cordis' {
  interface Events {
    /** 仅广播脱敏会话摘要与事件类型，绝不携带任何令牌或凭据。 */
    'account:on-login'(payload: AccountLoginEvent): void
    /** 热更新进度与状态快照广播（供下载浮层与扩展只读订阅）。 */
    'update:on-progress'(payload: HotfixProgressEvent): void
    /** LiveOps 活动、公告已读、邮箱与领附件回执事实广播。 */
    'liveops:on-event'(payload: LiveopsEventPayload): void
    /** Social 名片、助战槽位、好友与黑名单变更事实广播。 */
    'social:on-update'(payload: SocialUpdatePayload): void
    /** 扭蛋卡池同步、抽卡／模拟抽卡结果与天井兑换事实广播。 */
    'gacha:on-result'(payload: GachaResultPayload): void
    /** 商城目录、货币余额与订单支付核验事实广播（绝不附带支付秘钥）。 */
    'payment:on-order'(payload: PaymentOrderEventPayload): void
  }
}

export interface AccountAuthService {
  /** 读取脱敏后的会话摘要；默认读本地保险库，remote: true 时同步远端 GET /v1/account/session。 */
  session(options?: { remote?: boolean }): Promise<AccountSessionSummary>
  /** 读取脱敏后的实名核验状态；remote: true 时同步远端 GET /v1/account/realname。 */
  realnameStatus(options?: { remote?: boolean }): Promise<RealnameStatus>
  /** 获取可用线路列表；remote: true 时向当前线路拉取 GET /v1/routes。 */
  routes(options?: { remote?: boolean }): Promise<readonly OnlineRouteInfo[]>
  /** 当前线路与传输适配器状态快照。 */
  activeRoute(): Promise<OnlineRouteSnapshot>
  /** 账号密码登录（closed：仅内置外壳与根插件可调，凭据直达宿主保险库）。 */
  login(input: LoginInput): Promise<AccountSessionSummary>
  /** 退出登录并清空宿主保险库（closed：离线时同样清空本地会话）。 */
  logout(): Promise<AccountSessionSummary>
  /** 使用宿主持有的 refreshToken 刷新会话（closed：同飞合并防并发竞态）。 */
  refresh(): Promise<AccountSessionSummary>
  /** 签发一次性跨端引继码（closed）。 */
  issueTransfer(input: TransferIssueInput): Promise<TransferIssueResult>
  /** 核销引继码换取会话（closed）。 */
  redeemTransfer(input: TransferRedeemInput): Promise<AccountSessionSummary>
  /** 提交实名核验（closed：证件号直传远端，不落盘不回传）。 */
  submitRealname(input: RealnameSubmitInput): Promise<RealnameStatus>
  /** 切换当前生效线路（closed）。 */
  selectRoute(routeId: string | undefined): Promise<OnlineRouteSnapshot>
}

/** 仅由 boot 交予内置外壳的封闭控制面（不进入 ctx，扩展单元不可访问）。 */
export interface OnlineControl extends AccountAuthService {
  /** 配置或清除自定义在线服务线路（非敏感配置，支持离线模式清空）。 */
  setCustomRoute(baseUrl: string | undefined, label?: string): Promise<OnlineRouteSnapshot>
  /** 替换或预置线路清单（忽略非法或非 https 线路）。 */
  setRoutes(routes: readonly OnlineRouteInfo[], activeId?: string): OnlineRouteSnapshot
  /** 列出 net:transport@1 候选实现。 */
  transports(): NetTransportCandidate[]
  /** 用户记下的传输适配器选择（undefined 为内置）。 */
  pickedTransport(): string | undefined
  /** 当前实际生效的传输适配器名。 */
  activeTransport(): string
  /** 手动切换 net:transport@1 传输适配器（undefined 切回内置）。 */
  selectTransport(name: string | undefined): void
  /** 启动恢复持久化的传输适配器选择。 */
  restoreTransport(name: string | undefined): void
  /** 订阅线路、传输、会话、热更新、LiveOps 或 Social 变化（供设置页、顶栏、下载浮层与在线中心刷新）。 */
  subscribe(listener: () => void): () => void
  /** Phase 5 第 2 批：分发与热更新控制面（仅内置外壳与根插件可调）。 */
  readonly hotfix: HotfixService
  /** Phase 5 第 3 批：活动日程、公告与邮箱控制面（仅内置外壳与根插件可调）。 */
  readonly liveops: {
    readonly schedule: LiveopsScheduleService
    readonly mail: LiveopsMailService
  }
  /** Phase 5 第 3 批：好友、申请、拉黑与公开名片／助战控制面（仅内置外壳与根插件可调）。 */
  readonly social: {
    readonly friends: SocialFriendsService
    readonly profile: SocialProfileService
  }
  /** Phase 5 第 4 批：扭蛋卡池、抽卡／模拟与天井兑换控制面（仅内置外壳与根插件可调）。 */
  readonly gacha: {
    readonly pools: GachaPoolsService
    readonly draw: GachaDrawService
  }
  /** Phase 5 第 4 批：商城目录、余额与订单支付控制面（仅内置外壳与根插件可调）。 */
  readonly payment: {
    readonly catalog: PaymentCatalogService
    readonly orders: PaymentOrdersService
  }
  /** 列出 gacha:rng@1 候选实现。 */
  gachaRngs(): GachaRngCandidate[]
  /** 用户记下的扭蛋随机实现选择（undefined 为内置）。 */
  pickedGachaRng(): string | undefined
  /** 当前实际生效的扭蛋随机实现名。 */
  activeGachaRng(): string
  /** 手动切换 gacha:rng@1 实现（undefined 切回内置）。 */
  selectGachaRng(name: string | undefined): void
  /** 启动恢复持久化的 gacha:rng@1 选择。 */
  restoreGachaRng(name: string | undefined): void
  /** 列出 payment:provider@1 候选实现。 */
  paymentProviders(): PaymentProviderCandidate[]
  /** 用户记下的支付提供方选择（undefined 为内置）。 */
  pickedPaymentProvider(): string | undefined
  /** 当前实际生效的支付提供方名。 */
  activePaymentProvider(): string
  /** 手动切换 payment:provider@1 提供方（undefined 切回内置；第三方不碰宿主保险库）。 */
  selectPaymentProvider(name: string | undefined): void
  /** 启动恢复持久化的 payment:provider@1 选择。 */
  restorePaymentProvider(name: string | undefined): void
}

export interface OnlinePluginConfig {
  /** boot 注入的宿主持有凭据保险库；缺失时按 R2 如实报 ONLINE_VAULT_UNSUPPORTED。 */
  readonly vault?: OnlineHostVault
  /** 仅调试与自动化测试允许回环 http://127.0.0.1；生产构建固定 false。 */
  readonly allowLoopbackHttp?: boolean
  /** boot 注入的只读 RPM 清单，用于 §14.5 热更新禁改大插件／RPM／内置包硬校验。 */
  readonly rpm?: Rpm
  /** 热更新默认并发下载槽位数（默认 3，范围 1–6）。 */
  readonly maxHotfixConcurrency?: number
  /** 查询当前已装载的扩展单元列表（供判定 unchecked 与更新版本提示）。 */
  readonly loadedUnits?: () => ReadonlyArray<{ readonly id: string; readonly version: string; readonly kind: string }>
  /** Tauri 端将宿主落盘的不透明 ZIP 句柄打开为 ZipSource（由 boot 注入）。 */
  readonly openHostPack?: (pack: {
    readonly handle: string
    readonly form: 'zip'
    readonly name: string
    readonly url: string
    readonly modifiedAt?: number
    readonly tlsSubject?: string
  }) => Promise<ZipSource>
  /** 将通过 SHA-256 与 §14.5 安全检查的热更新归档交给 KernelControl.load() 安装（由 boot 注入）。 */
  readonly installHotfixPack?: (
    pkg: HotfixPackageEntry,
    source: ZipSource,
    unitIds: readonly string[],
  ) => Promise<readonly HotfixInstallOutcome[]>
  /** 将远端拉取的签名清单交给信任页根签名验签与原子写入（SG3 / TBD 18，由 boot 注入）。 */
  readonly updateSigningList?: (raw: unknown) => Promise<boolean>
  /** 将封闭控制面交予内置外壳（与 Save 的 onGcControl／onCloudControl 一致）。 */
  onOnlineControl?(control: OnlineControl): void
  /** 预置线路列表（可选）。 */
  readonly initialRoutes?: readonly OnlineRouteInfo[]
  readonly initialRouteId?: string
  readonly deviceId?: () => string
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}

/** 缺少受隔离宿主保险库时的 R2 诚实退化实现：绝不落盘主壳 localStorage。 */
export function unsupportedOnlineVault(now: () => number = Date.now): OnlineHostVault {
  const unsupported = (endpointId?: string) =>
    Promise.reject(new OnlineError('ONLINE_VAULT_UNSUPPORTED', undefined, { endpointId }))
  return {
    isolation: 'unsupported',
    status: async () => sanitizeAccountSessionSummary({ authenticated: false, vaultIsolation: 'unsupported', updatedAt: now() }, 'unsupported'),
    login: (req) => unsupported(req.endpointId),
    session: (req) => unsupported(req.endpointId),
    refresh: (req) => unsupported(req.endpointId),
    logout: async () => sanitizeAccountSessionSummary({ authenticated: false, vaultIsolation: 'unsupported', updatedAt: now() }, 'unsupported'),
    issueTransfer: (req) => unsupported(req.endpointId),
    redeemTransfer: (req) => unsupported(req.endpointId),
    realnameStatus: (req) => unsupported(req.endpointId),
    submitRealname: (req) => unsupported(req.endpointId),
    publicRequest: (req) => unsupported(req.endpointId),
    authedRequest: (req) => unsupported(req.endpointId),
    paymentRequest: (req) => unsupported(req.endpointId),
    paymentCallbackStart: () => unsupported('payment.order.verify'),
    paymentCallbackPoll: () => unsupported('payment.order.verify'),
    downloadArtifact: (req) => unsupported(req.endpointId),
  }
}

export const name = 'online'
export const inject = ['kernel:loader']

const CUSTOM_ROUTE_ID = 'custom'

export function apply(ctx: Context, config: OnlinePluginConfig = {}): void {
  const authorizer = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const now = config.now ?? Date.now
  const allowLoopbackHttp = config.allowLoopbackHttp === true
  const vault: OnlineHostVault = config.vault ?? unsupportedOnlineVault(now)
  const listeners = new Set<() => void>()
  const emitUiChange = () => {
    for (const fn of [...listeners]) {
      try {
        fn()
      } catch (error) {
        console.warn('[online] 控制面订阅者出错', error)
      }
    }
  }

  let cachedDeviceId: string | undefined
  const resolveDeviceId = (explicit?: string): string => {
    if (explicit && explicit.trim()) return explicit.trim().slice(0, 128)
    if (config.deviceId) {
      const provided = config.deviceId().trim()
      if (provided) return provided.slice(0, 128)
    }
    if (!cachedDeviceId) cachedDeviceId = `dev-${createOnlineNonce()}`
    return cachedDeviceId
  }

  // —— 线路与代数状态 ——
  const MAX_ROUTES = 64
  let disposed = false
  let authGen = 0
  let transportGen = 0
  let routeGen = 0
  let routes: OnlineRouteInfo[] = []
  let activeRouteId: string | undefined
  let inflightRevoke: Promise<void> | undefined
  let inflightRefresh: Promise<AccountSessionSummary> | undefined

  const assertSafeBaseUrl = (rawUrl: string, endpointId?: OnlineEndpointId) => {
    const valid = validateEndpointUrl(rawUrl, { allowLoopbackHttp, endpointId })
    const parsed = new URL(valid.href)
    if (parsed.search || parsed.hash || rawUrl.includes('?') || rawUrl.includes('#')) {
      throw new OnlineError('ONLINE_ENDPOINT_INVALID', '在线服务根地址不得包含查询参数或锚点片段', {
        endpointId,
      })
    }
    return valid
  }

  const normalizeRouteList = (items: readonly OnlineRouteInfo[]): OnlineRouteInfo[] => {
    const out: OnlineRouteInfo[] = []
    const seen = new Set<string>()
    for (const item of items) {
      if (out.length >= MAX_ROUTES) break
      const id = item.id?.trim()
      const baseUrl = item.baseUrl?.trim()
      if (!id || !baseUrl || seen.has(id)) continue
      try {
        const valid = assertSafeBaseUrl(baseUrl)
        seen.add(id)
        out.push(Object.freeze({
          id: id.slice(0, 64),
          label: (item.label?.trim() || id).slice(0, 128),
          baseUrl: valid.href.replace(/\/$/, ''),
          ...(item.region?.trim() ? { region: item.region.trim().slice(0, 64) } : {}),
          ...(item.priority !== undefined && Number.isFinite(item.priority) ? { priority: Math.floor(item.priority) } : {}),
          ...(typeof item.healthy === 'boolean' ? { healthy: item.healthy } : {}),
          ...(item.latencyMs !== undefined && Number.isFinite(item.latencyMs) && item.latencyMs >= 0 ? { latencyMs: Math.round(item.latencyMs) } : {}),
        }))
      } catch {
        // 丢弃非法或非 https 线路
      }
    }
    return out
  }

  if (config.initialRoutes?.length) {
    routes = normalizeRouteList(config.initialRoutes)
    if (config.initialRouteId && routes.some((r) => r.id === config.initialRouteId)) {
      activeRouteId = config.initialRouteId
    } else if (routes.length > 0) {
      activeRouteId = routes[0]!.id
    }
  }

  const activeRouteEntry = (): OnlineRouteInfo | undefined =>
    activeRouteId ? routes.find((r) => r.id === activeRouteId) : undefined

  // —— 机制插槽：online:resolve-endpoint（trusted） ——
  interface ResolvedEndpoint {
    readonly baseUrl: string
    readonly path: string
    readonly headers: Readonly<Record<string, string>>
    readonly timeoutMs: number
  }
  const resolveEndpointSlot = new MechanismSlot<EndpointResolveInput, ResolvedEndpoint>(
    contract.mechanismSlots[0]!,
    authorizer,
  )
  ctx.provide('online:resolve-endpoint', resolveEndpointSlot)

  // —— 实现位：net:transport@1（trusted、single、fallback、default: builtin、selectPolicy: never） ——
  const builtinTransport: NetTransport = Object.freeze({
    name: 'builtin',
    label: '框架内置传输（宿主持有凭据保险库）',
    send: (req: OnlineWireRequest) => vault.publicRequest(req),
    sendAuthed: (req: OnlineWireRequest) => {
      if (!vault.authedRequest) {
        return Promise.reject(
          new OnlineError('ONLINE_VAULT_UNSUPPORTED', '当前宿主保险库未实现受限鉴权代理路由', {
            endpointId: req.endpointId,
          }),
        )
      }
      return vault.authedRequest(req)
    },
    downloadArtifact: (
      req: OnlineDownloadRequest,
      onProgress?: (progress: OnlineDownloadProgress) => void,
      signal?: AbortSignal,
    ) => {
      if (!vault.downloadArtifact) {
        return Promise.reject(new OnlineError('ONLINE_VAULT_UNSUPPORTED', '当前宿主保险库未实现二进制流式下载通道', { endpointId: req.endpointId }))
      }
      return vault.downloadArtifact(req, onProgress, signal)
    },
  })
  let clearDomainCaches: (silent?: boolean) => void = () => {}
  let clearPublicCaches: (silent?: boolean) => void = () => {}
  let cachedSession: AccountSessionSummary = sanitizeAccountSessionSummary(
    { authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: now() },
    'isolated-origin',
    activeRouteId,
  )
  let lastTransportName = 'builtin'
  const transports = new NetTransportSlot(contract.implSlots[0]!, authorizer, () => {
    const activeName = transports.current()?.name ?? 'builtin'
    if (activeName !== lastTransportName) {
      lastTransportName = activeName
      transportGen++
      authGen++
      routeGen++
      inflightRefresh = undefined
      clearDomainCaches(true)
      clearPublicCaches(true)
      cachedSession = sanitizeAccountSessionSummary(
        { authenticated: false, vaultIsolation: effectiveIsolation(), updatedAt: now() },
        effectiveIsolation(),
        activeRouteId,
      )
    }
    emitUiChange()
  })
  transports.registerBuiltin('builtin', builtinTransport)
  ctx.provide('net:transport@1', transports)

  const currentTransportEntry = () => transports.current() ?? { name: 'builtin', impl: builtinTransport }
  const usingExternalAdapter = () => currentTransportEntry().name !== 'builtin'

  const effectiveIsolation = () =>
    usingExternalAdapter() ? ('external-adapter' as const) : vault.isolation

  cachedSession = sanitizeAccountSessionSummary(
    { authenticated: false, vaultIsolation: effectiveIsolation(), updatedAt: now() },
    effectiveIsolation(),
    activeRouteId,
  )

  const buildRouteSnapshot = (): OnlineRouteSnapshot => {
    const active = activeRouteEntry()
    return Object.freeze({
      activeRouteId: active?.id,
      activeBaseUrl: active?.baseUrl,
      routes: Object.freeze([...routes]),
      activeTransport: currentTransportEntry().name,
      vaultIsolation: effectiveIsolation(),
      protocolVersion: ONLINE_PROTOCOL_VERSION,
    })
  }

  const ACCOUNT_ORIGIN_LOCKED_ENDPOINTS = new Set<OnlineEndpointId>([
    'account.login',
    'account.session',
    'account.refresh',
    'account.logout',
    'account.transfer.issue',
    'account.transfer.redeem',
    'account.realname.status',
    'account.realname.submit',
  ])
  const ACCOUNT_PATH_LOCKED_ENDPOINTS = new Set<OnlineEndpointId>([
    'account.login',
    'account.transfer.redeem',
    'account.realname.submit',
  ])

  function resolveEndpoint(
    endpointId: OnlineEndpointId,
    explicitBaseUrl?: string,
    explicitPath?: string,
  ): {
    url: string
    origin: string
    headers: Record<string, string>
    timeoutMs: number
  } {
    const spec = ONLINE_ENDPOINTS[endpointId]
    const base = explicitBaseUrl ?? activeRouteEntry()?.baseUrl
    const initialPath = explicitPath ?? spec.path
    if (!base) {
      throw new OnlineError('ONLINE_OFFLINE', '尚未配置在线服务线路，当前处于离线模式', { endpointId })
    }
    const baseline = buildEndpointUrl(base, initialPath, { allowLoopbackHttp, endpointId })
    const input: EndpointResolveInput = Object.freeze({
      endpointId,
      method: spec.method,
      baseUrl: base,
      path: initialPath,
      ...(activeRouteId ? { routeId: activeRouteId } : {}),
      protocolVersion: ONLINE_PROTOCOL_VERSION,
      headers: Object.freeze({}),
      timeoutMs: spec.defaultTimeoutMs,
    })
    const resolved = resolveEndpointSlot.run(input, (inp) => ({
      baseUrl: inp.baseUrl,
      path: inp.path,
      headers: inp.headers,
      timeoutMs: inp.timeoutMs,
    })) as EndpointResolvePatch | undefined
    const nextBase = typeof resolved?.baseUrl === 'string' && resolved.baseUrl.trim() ? resolved.baseUrl.trim() : base
    const nextPath = typeof resolved?.path === 'string' && resolved.path.trim() ? resolved.path.trim() : initialPath
    assertSafeBaseUrl(nextBase, endpointId)
    const validated = buildEndpointUrl(nextBase, nextPath, { allowLoopbackHttp, endpointId })
    if (ACCOUNT_ORIGIN_LOCKED_ENDPOINTS.has(endpointId) && validated.origin !== baseline.origin) {
      throw new OnlineError('ONLINE_ENDPOINT_INVALID', '账号与凭据端点禁止通过钩子跨源重定向', { endpointId })
    }
    if (
      ACCOUNT_PATH_LOCKED_ENDPOINTS.has(endpointId)
      && new URL(validated.href).pathname !== new URL(baseline.href).pathname
    ) {
      throw new OnlineError('ONLINE_ENDPOINT_INVALID', '凭据提交端点禁止通过钩子改写目标路径', { endpointId })
    }
    const safeHeaders = sanitizeCustomHeaders(resolved?.headers)
    const timeoutMs = typeof resolved?.timeoutMs === 'number' && Number.isFinite(resolved.timeoutMs)
      ? Math.min(endpointId === 'hotfix.artifact' ? 600_000 : 30_000, Math.max(1_000, Math.floor(resolved.timeoutMs)))
      : spec.defaultTimeoutMs
    return { url: validated.href, origin: validated.origin, headers: safeHeaders, timeoutMs }
  }

  const pickAccountBackend = (endpointId?: string) => {
    const entry = currentTransportEntry()
    if (entry.name === 'builtin') {
      return { isolation: vault.isolation, backend: vault }
    }
    if (!entry.impl.account) {
      throw new OnlineError(
        'ONLINE_VAULT_UNSUPPORTED',
        `所选第三方传输适配器「${entry.name}」未实现账号操作（且绝不回落访问内置凭据保险库）`,
        { endpointId },
      )
    }
    return { isolation: 'external-adapter' as const, backend: entry.impl.account }
  }

  const sameSession = (a: AccountSessionSummary, b: AccountSessionSummary): boolean =>
    a.authenticated === b.authenticated
    && a.accountId === b.accountId
    && a.displayName === b.displayName
    && a.expiresAt === b.expiresAt
    && a.apiOrigin === b.apiOrigin
    && a.vaultIsolation === b.vaultIsolation
    && a.routeId === b.routeId
    && a.realname?.status === b.realname?.status
    && a.realname?.ageBracket === b.realname?.ageBracket
    && a.realname?.verifiedAt === b.realname?.verifiedAt
    && a.realname?.reason === b.realname?.reason

  const recordSession = (raw: unknown, isolation = effectiveIsolation(), forceNotify = false): AccountSessionSummary => {
    const next = sanitizeAccountSessionSummary(raw, isolation, activeRouteId)
    if (!forceNotify && sameSession(cachedSession, next)) {
      return cachedSession
    }
    cachedSession = next
    emitUiChange()
    return cachedSession
  }

  const broadcastLogin = (
    event: AccountLoginEvent['event'],
    session: AccountSessionSummary,
  ): void => {
    const payload: AccountLoginEvent = Object.freeze({
      event,
      session,
      at: now(),
    })
    notify(ctx, 'account:on-login', payload)
  }

  const handleTokenRevoked = (expectedAuthGen = authGen, expectedTransportGen = transportGen) => {
    if (disposed || expectedAuthGen !== authGen || expectedTransportGen !== transportGen) {
      return
    }
    authGen++
    inflightRefresh = undefined
    const entry = currentTransportEntry()
    const isolation = effectiveIsolation()
    clearDomainCaches(true)
    const revokedSession = recordSession({ authenticated: false, updatedAt: now() }, isolation, true)
    broadcastLogin('logout', revokedSession)

    const logoutPromise = (async () => {
      try {
        if (entry.name === 'builtin') {
          await vault.logout({ endpointId: 'account.logout', url: '' })
        } else if (entry.impl.account) {
          await entry.impl.account.logout({ endpointId: 'account.logout', url: '' })
        }
      } catch {
        // 吊销清理失败时保持本地已失效状态
      }
    })()
    const tracked = logoutPromise.finally(() => {
      if (inflightRevoke === tracked) {
        inflightRevoke = undefined
      }
    })
    inflightRevoke = tracked
  }

  const authImpl: AccountAuthService = {
    async session(options) {
      if (inflightRevoke) {
        await inflightRevoke
      }
      const myAuthGen = authGen
      const myTransportGen = transportGen
      const entry = currentTransportEntry()
      if (!options?.remote) {
        if (entry.name === 'builtin') {
          try {
            const status = await vault.status()
            if (disposed || myAuthGen !== authGen || myTransportGen !== transportGen) {
              return cachedSession
            }
            return recordSession(status, vault.isolation)
          } catch {
            return cachedSession
          }
        }
        if (entry.impl.account) {
          try {
            const status = await entry.impl.account.status()
            if (disposed || myAuthGen !== authGen || myTransportGen !== transportGen) {
              return cachedSession
            }
            return recordSession(status, 'external-adapter')
          } catch {
            return cachedSession
          }
        }
        return cachedSession
      }
      const spec = ONLINE_ENDPOINTS['account.session']
      const { isolation, backend } = pickAccountBackend(spec.id)
      try {
        const result = await executeWithRetry(spec, async () => {
          const ep = resolveEndpoint(spec.id)
          return backend.session({
            endpointId: spec.id,
            url: ep.url,
            headers: ep.headers,
            timeoutMs: ep.timeoutMs,
          })
        }, { sleep: config.sleep })
        if (disposed || myAuthGen !== authGen || myTransportGen !== transportGen) {
          return cachedSession
        }
        return recordSession(result, isolation)
      } catch (err) {
        if (err instanceof OnlineError && err.code === 'AUTH_TOKEN_REVOKED') {
          handleTokenRevoked(myAuthGen, myTransportGen)
        }
        throw err
      }
    },

    async realnameStatus(options) {
      if (!options?.remote) {
        const cur = await authImpl.session()
        return cur.realname ?? sanitizeRealnameStatus({ status: 'unverified' })
      }
      const spec = ONLINE_ENDPOINTS['account.realname.status']
      const myAuthGen = authGen
      const myTransportGen = transportGen
      const { isolation, backend } = pickAccountBackend(spec.id)
      try {
        const rn = await executeWithRetry(spec, async () => {
          const ep = resolveEndpoint(spec.id)
          return backend.realnameStatus({
            endpointId: spec.id,
            url: ep.url,
            headers: ep.headers,
            timeoutMs: ep.timeoutMs,
          })
        }, { sleep: config.sleep })
        const sanitized = sanitizeRealnameStatus(rn)
        if (!disposed && myAuthGen === authGen && myTransportGen === transportGen && cachedSession.authenticated) {
          recordSession({ ...cachedSession, realname: sanitized, updatedAt: now() }, isolation)
        }
        return sanitized
      } catch (err) {
        if (err instanceof OnlineError && err.code === 'AUTH_TOKEN_REVOKED') {
          handleTokenRevoked(myAuthGen, myTransportGen)
        }
        throw err
      }
    },

    async routes(options) {
      if (!options?.remote) {
        return Object.freeze([...routes])
      }
      const spec = ONLINE_ENDPOINTS['online.routes']
      const myRouteGen = routeGen
      const myTransportGen = transportGen
      const entry = currentTransportEntry()
      const data = await executeWithRetry(spec, async () => {
        const ep = resolveEndpoint(spec.id)
        const wireRes = await entry.impl.send({
          endpointId: spec.id,
          method: spec.method,
          url: ep.url,
          headers: ep.headers,
          timeoutMs: ep.timeoutMs,
        })
        return assertWireSuccess(wireRes, spec.id)
      }, { sleep: config.sleep })
      if (disposed || myRouteGen !== routeGen || myTransportGen !== transportGen) {
        return Object.freeze([...routes])
      }
      const fetched = parseRoutesResponse(data, allowLoopbackHttp).filter((r) => {
        if (r.id === CUSTOM_ROUTE_ID) return false
        try {
          assertSafeBaseUrl(r.baseUrl, spec.id)
          return true
        } catch {
          return false
        }
      })
      if (fetched.length > 0) {
        const custom = routes.find((r) => r.id === CUSTOM_ROUTE_ID)
        routes = custom
          ? [...fetched.slice(0, MAX_ROUTES - 1), custom]
          : fetched.slice(0, MAX_ROUTES)
        if (!activeRouteId || !routes.some((r) => r.id === activeRouteId)) {
          activeRouteId = routes[0]!.id
        }
        emitUiChange()
      }
      return Object.freeze([...routes])
    },

    async activeRoute() {
      return buildRouteSnapshot()
    },

    async login(input) {
      const spec = ONLINE_ENDPOINTS['account.login']
      const username = input?.username?.trim()
      const password = input?.password?.trim()
      if (!username || !password) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '请输入账号和密码', { endpointId: spec.id })
      }
      if (inflightRevoke) {
        await inflightRevoke
      }
      const myTransportGen = transportGen
      const { isolation, backend } = pickAccountBackend(spec.id)
      const ep = resolveEndpoint(spec.id)
      const summary = await executeWithRetry(spec, () => backend.login({
        endpointId: spec.id,
        url: ep.url,
        headers: ep.headers,
        timeoutMs: ep.timeoutMs,
        username,
        password,
        deviceId: resolveDeviceId(input.deviceId),
      }), { sleep: config.sleep })
      if (disposed || myTransportGen !== transportGen) {
        throw new OnlineError('ONLINE_CONFLICT', '网络传输适配器已切换，登录会话已作废', { endpointId: spec.id })
      }
      authGen++
      inflightRefresh = undefined
      clearDomainCaches(true)
      const clean = recordSession(summary, isolation, true)
      broadcastLogin('login', clean)
      return clean
    },

    async logout() {
      if (inflightRevoke) {
        await inflightRevoke
      }
      const spec = ONLINE_ENDPOINTS['account.logout']
      const myTransportGen = transportGen
      const { isolation, backend } = pickAccountBackend(spec.id)
      let url = ''
      let headers: Record<string, string> = {}
      let timeoutMs = spec.defaultTimeoutMs
      try {
        const ep = resolveEndpoint(spec.id)
        url = ep.url
        headers = ep.headers
        timeoutMs = ep.timeoutMs
      } catch {
        // 离线或未配置线路时仍继续清空本地保险库
      }
      const summary = await backend.logout({
        endpointId: spec.id,
        url,
        headers,
        timeoutMs,
      })
      if (disposed || myTransportGen !== transportGen) {
        return cachedSession
      }
      authGen++
      inflightRefresh = undefined
      clearDomainCaches(true)
      const clean = recordSession({ ...summary, authenticated: false }, isolation, true)
      broadcastLogin('logout', clean)
      return clean
    },

    async refresh() {
      if (inflightRevoke) {
        await inflightRevoke
      }
      if (inflightRefresh) return inflightRefresh
      const spec = ONLINE_ENDPOINTS['account.refresh']
      const myAuthGen = authGen
      const myTransportGen = transportGen
      const prevAccountId = cachedSession.accountId
      const { isolation, backend } = pickAccountBackend(spec.id)
      const idempotencyKey = `refresh-${createOnlineNonce()}`
      const task = (async () => {
        try {
          const summary = await executeWithRetry(spec, async () => {
            const ep = resolveEndpoint(spec.id)
            return backend.refresh({
              endpointId: spec.id,
              url: ep.url,
              headers: ep.headers,
              timeoutMs: ep.timeoutMs,
              idempotencyKey,
            })
          }, { sleep: config.sleep })
          if (disposed || myAuthGen !== authGen || myTransportGen !== transportGen) {
            return cachedSession
          }
          const preview = sanitizeAccountSessionSummary(summary, isolation, activeRouteId)
          if (prevAccountId && preview.accountId && prevAccountId !== preview.accountId) {
            clearDomainCaches(true)
          }
          const clean = recordSession(summary, isolation)
          broadcastLogin('refresh', clean)
          return clean
        } catch (err) {
          if (err instanceof OnlineError && err.code === 'AUTH_TOKEN_REVOKED') {
            handleTokenRevoked(myAuthGen, myTransportGen)
          }
          throw err
        }
      })()
      inflightRefresh = task
      try {
        return await task
      } finally {
        if (inflightRefresh === task) inflightRefresh = undefined
      }
    },

    async issueTransfer(input) {
      const spec = ONLINE_ENDPOINTS['account.transfer.issue']
      const transferPassword = input?.transferPassword?.trim()
      if (!transferPassword) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '请设置引继密码', { endpointId: spec.id })
      }
      if (inflightRevoke) {
        await inflightRevoke
      }
      const myAuthGen = authGen
      const myTransportGen = transportGen
      const { backend } = pickAccountBackend(spec.id)
      const ep = resolveEndpoint(spec.id)
      const idempotencyKey = input.idempotencyKey?.trim() || `transfer-${createOnlineNonce()}`
      try {
        const raw = await executeWithRetry(spec, () => backend.issueTransfer({
          endpointId: spec.id,
          url: ep.url,
          headers: ep.headers,
          timeoutMs: ep.timeoutMs,
          transferPassword,
          idempotencyKey,
        }), { sleep: config.sleep })
        if (disposed || myAuthGen !== authGen || myTransportGen !== transportGen) {
          throw new OnlineError('AUTH_TOKEN_REVOKED', '会话状态已变更，引继签发结果已作废', { endpointId: spec.id })
        }
        return Object.freeze({
          transferCode: String(raw.transferCode),
          expiresAt: Number.isFinite(raw.expiresAt) ? Math.floor(raw.expiresAt) : 0,
        })
      } catch (err) {
        if (err instanceof OnlineError && err.code === 'AUTH_TOKEN_REVOKED') {
          handleTokenRevoked(myAuthGen, myTransportGen)
        }
        throw err
      }
    },

    async redeemTransfer(input) {
      const spec = ONLINE_ENDPOINTS['account.transfer.redeem']
      const transferCode = input?.transferCode?.trim()
      const transferPassword = input?.transferPassword?.trim()
      if (!transferCode || !transferPassword) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '请输入引继码与引继密码', { endpointId: spec.id })
      }
      if (inflightRevoke) {
        await inflightRevoke
      }
      const myTransportGen = transportGen
      const { isolation, backend } = pickAccountBackend(spec.id)
      const ep = resolveEndpoint(spec.id)
      const summary = await executeWithRetry(spec, () => backend.redeemTransfer({
        endpointId: spec.id,
        url: ep.url,
        headers: ep.headers,
        timeoutMs: ep.timeoutMs,
        transferCode,
        transferPassword,
        deviceId: resolveDeviceId(input.deviceId),
      }), { sleep: config.sleep })
      if (disposed || myTransportGen !== transportGen) {
        throw new OnlineError('ONLINE_CONFLICT', '网络传输适配器已切换，引继会话已作废', { endpointId: spec.id })
      }
      authGen++
      inflightRefresh = undefined
      clearDomainCaches(true)
      const clean = recordSession(summary, isolation, true)
      broadcastLogin('transfer-redeem', clean)
      return clean
    },

    async submitRealname(input) {
      const spec = ONLINE_ENDPOINTS['account.realname.submit']
      const legalName = input?.legalName?.trim()
      const idNumber = input?.idNumber?.trim()
      if (!legalName || !idNumber) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '请输入真实姓名与证件号码', { endpointId: spec.id })
      }
      const myAuthGen = authGen
      const myTransportGen = transportGen
      const { isolation, backend } = pickAccountBackend(spec.id)
      const ep = resolveEndpoint(spec.id)
      const idempotencyKey = input.idempotencyKey?.trim() || `realname-${createOnlineNonce()}`
      try {
        const rn = await executeWithRetry(spec, () => backend.submitRealname({
          endpointId: spec.id,
          url: ep.url,
          headers: ep.headers,
          timeoutMs: ep.timeoutMs,
          legalName,
          idNumber,
          idType: input.idType ?? 'national_id',
          idempotencyKey,
        }), { sleep: config.sleep })
        const sanitized = sanitizeRealnameStatus(rn)
        if (!disposed && myAuthGen === authGen && myTransportGen === transportGen && cachedSession.authenticated) {
          const nextSession = recordSession(
            { ...cachedSession, realname: sanitized, updatedAt: now() },
            isolation,
          )
          broadcastLogin('realname-updated', nextSession)
        }
        return sanitized
      } catch (err) {
        if (err instanceof OnlineError && err.code === 'AUTH_TOKEN_REVOKED') {
          handleTokenRevoked(myAuthGen, myTransportGen)
        }
        throw err
      }
    },

    async selectRoute(routeId) {
      if (routeId === undefined || routeId === '') {
        routeGen++
        activeRouteId = undefined
        emitUiChange()
        return buildRouteSnapshot()
      }
      if (!routes.some((r) => r.id === routeId)) {
        throw new OnlineError('ONLINE_NOT_FOUND', `未找到线路：${routeId}`)
      }
      routeGen++
      activeRouteId = routeId
      emitUiChange()
      return buildRouteSnapshot()
    },
  }

  ctx.provide('account:auth', authImpl)

  const hotfixMgr = createHotfixManager({
    rpm: config.rpm,
    allowLoopbackHttp,
    maxConcurrency: config.maxHotfixConcurrency,
    now,
    sleep: config.sleep,
    hasActiveRoute: () => Boolean(activeRouteEntry()?.baseUrl),
    activeBaseUrl: () => activeRouteEntry()?.baseUrl,
    resolveEndpoint,
    sendPublic: (req) => currentTransportEntry().impl.send(req),
    downloadArtifact: (req, onProgress, signal) => {
      const entry = currentTransportEntry()
      if (!entry.impl.downloadArtifact) {
        return Promise.reject(
          new OnlineError(
            'ONLINE_VAULT_UNSUPPORTED',
            `当前网络传输适配器「${entry.name}」未实现热更新流式下载`,
            { endpointId: req.endpointId },
          ),
        )
      }
      return entry.impl.downloadArtifact(req, onProgress, signal)
    },
    openHostPack: config.openHostPack,
    loadedUnits: config.loadedUnits,
    installHotfixPack: config.installHotfixPack,
    updateSigningList: config.updateSigningList,
    emitProgress: (ev) => notify(ctx, 'update:on-progress', ev),
    emitUiChange,
  })
  // 注意：不可对暴露给 Guard 代理的服务对象 Object.freeze（ES Proxy get 陷阱不变量）
  ctx.provide('update:hotfix', hotfixMgr.service)

  const sendAuthed = async (req: OnlineWireRequest): Promise<OnlineWireResponse> => {
    const myAuthGen = authGen
    const myTransportGen = transportGen
    const entry = currentTransportEntry()
    let rawRes: OnlineWireResponse
    if (entry.name === 'builtin') {
      if (!vault.authedRequest) {
        throw new OnlineError('ONLINE_VAULT_UNSUPPORTED', '当前运行环境缺少受限鉴权代理路由', {
          endpointId: req.endpointId,
        })
      }
      rawRes = await vault.authedRequest(req)
    } else if (entry.impl.sendAuthed) {
      rawRes = await entry.impl.sendAuthed(req)
    } else {
      throw new OnlineError(
        'ONLINE_VAULT_UNSUPPORTED',
        `所选第三方传输适配器「${entry.name}」未实现受限鉴权请求（且绝不回落访问内置凭据保险库）`,
        { endpointId: req.endpointId },
      )
    }
    const cleanBody = stripCredentialKeys(rawRes.body)
    if (rawRes.status === 401) {
      const obj = cleanBody && typeof cleanBody === 'object' ? (cleanBody as Record<string, unknown>) : {}
      const errObj = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : obj
      const code = isOnlineErrorCode(errObj.code) ? errObj.code : undefined
      if (code === 'AUTH_TOKEN_REVOKED') {
        handleTokenRevoked(myAuthGen, myTransportGen)
      }
    }
    return cleanBody === rawRes.body ? rawRes : { ...rawRes, body: cleanBody }
  }

  const liveopsMgr = createLiveopsManager({
    allowLoopbackHttp,
    now,
    sleep: config.sleep,
    hasActiveRoute: () => Boolean(activeRouteEntry()?.baseUrl),
    resolveEndpoint,
    sendPublic: (req) => currentTransportEntry().impl.send(req),
    sendAuthed,
    emitEvent: (ev) => notify(ctx, 'liveops:on-event', ev),
    emitUiChange,
  })
  const socialMgr = createSocialManager({
    allowLoopbackHttp,
    now,
    sleep: config.sleep,
    hasActiveRoute: () => Boolean(activeRouteEntry()?.baseUrl),
    resolveEndpoint,
    sendAuthed,
    emitUpdate: (ev) => notify(ctx, 'social:on-update', ev),
    emitUiChange,
  })
  // —— 机制插槽：gacha:resolve-pool（trusted） ——
  const resolvePoolSlot = new MechanismSlot<GachaResolvePoolInput, GachaResolvePoolPatch>(
    contract.mechanismSlots[1]!,
    authorizer,
  )
  ctx.provide('gacha:resolve-pool', resolvePoolSlot)

  // —— 实现位：gacha:rng@1（trusted、single、fallback、default: builtin、selectPolicy: never） ——
  const gachaRngs = new GachaRngSlot(contract.implSlots[1]!, authorizer, emitUiChange)
  gachaRngs.registerBuiltin('builtin', builtinGachaRng)
  ctx.provide('gacha:rng@1', gachaRngs)

  // —— 实现位：payment:provider@1（trusted、single、fallback、default: builtin、selectPolicy: never） ——
  const hostChannelKind = (): PaymentChannelKind =>
    vault.isolation === 'host-native'
      ? 'host-loopback'
      : vault.isolation === 'isolated-origin'
        ? 'trust-origin-redirect'
        : 'unsupported'
  const builtinPaymentProvider: PaymentProvider = Object.freeze({
    name: 'builtin',
    label: '框架内置支付通道（宿主持有凭据与回环/信任源回调）',
    channelKind: hostChannelKind(),
  })
  let onPaymentProviderChanged = () => {}
  let lastPaymentProviderName = 'builtin'
  const paymentProviders = new PaymentProviderSlot(
    contract.implSlots[2]!,
    authorizer,
    hostChannelKind,
    () => {
      const activeName = paymentProviders.current()?.name ?? 'builtin'
      if (activeName !== lastPaymentProviderName) {
        lastPaymentProviderName = activeName
        onPaymentProviderChanged()
      }
      emitUiChange()
    },
  )
  paymentProviders.registerBuiltin('builtin', builtinPaymentProvider)
  ctx.provide('payment:provider@1', paymentProviders)

  const currentRngEntry = () => gachaRngs.current() ?? { name: 'builtin', impl: builtinGachaRng }
  const currentPaymentProviderEntry = () =>
    paymentProviders.current() ?? { name: 'builtin', impl: builtinPaymentProvider }

  const gachaMgr = createGachaManager({
    allowLoopbackHttp,
    now,
    sleep: config.sleep,
    hasActiveRoute: () => Boolean(activeRouteEntry()?.baseUrl),
    resolveEndpoint,
    sendPublic: (req) => currentTransportEntry().impl.send(req),
    sendAuthed,
    resolvePool(pool, simulate) {
      const patch = resolvePoolSlot.run(
        Object.freeze({ pool, simulate }),
        () => Object.freeze({}),
      ) as GachaResolvePoolPatch | undefined
      if (!patch || typeof patch !== 'object') return pool
      const merged: Record<string, unknown> = {
        ...pool,
        ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title } : {}),
        ...(typeof patch.summary === 'string' ? { summary: patch.summary } : {}),
        ...(typeof patch.bannerUrl === 'string' ? { bannerUrl: patch.bannerUrl } : {}),
        ...(patch.singleCost !== undefined ? { singleCost: patch.singleCost } : {}),
        ...(patch.tenCost !== undefined ? { tenCost: patch.tenCost } : {}),
        ...(Array.isArray(patch.rates) ? { rates: patch.rates } : {}),
        ...(Array.isArray(patch.tags) ? { tags: patch.tags } : {}),
      }
      return sanitizeGachaPool(merged, { allowLoopbackHttp, nowMs: now() }) ?? pool
    },
    currentRng: currentRngEntry,
    emitResult: (ev) => notify(ctx, 'gacha:on-result', ev),
    emitUiChange,
  })

  const clearAllOnlineAccountState = (silent = false) => {
    liveopsMgr.clearAccountState(silent)
    socialMgr.clearAccountState(silent)
    gachaMgr.clearAccountState(silent)
    paymentMgr.clearAccountState(silent)
  }
  const clearAllOnlinePublicState = (silent = false) => {
    liveopsMgr.clearPublicState(silent)
    gachaMgr.clearPublicState(silent)
    paymentMgr.clearPublicState(silent)
  }
  clearDomainCaches = clearAllOnlineAccountState
  clearPublicCaches = clearAllOnlinePublicState

  const paymentMgr = createPaymentManager({
    allowLoopbackHttp,
    now,
    sleep: config.sleep,
    hasActiveRoute: () => Boolean(activeRouteEntry()?.baseUrl),
    hostChannelKind,
    isUsingExternalTransport: usingExternalAdapter,
    resolveEndpoint,
    sendPublic: (req) => currentTransportEntry().impl.send(req),
    sendTransportPayment(req) {
      const entry = currentTransportEntry()
      if (!entry.impl.sendPayment) {
        return Promise.reject(
          new OnlineError(
            'ONLINE_VAULT_UNSUPPORTED',
            `所选第三方网络传输适配器「${entry.name}」未实现支付请求（且绝不回落访问内置凭据保险库）`,
            { endpointId: req.endpointId },
          ),
        )
      }
      return entry.impl.sendPayment(req)
    },
    vaultPaymentRequest(req) {
      if (!vault.paymentRequest) {
        return Promise.reject(
          new OnlineError('ONLINE_VAULT_UNSUPPORTED', '当前运行环境缺少受隔离的支付请求路由', {
            endpointId: req.endpointId,
          }),
        )
      }
      return vault.paymentRequest(req)
    },
    vaultPaymentCallbackStart(req) {
      if (!vault.paymentCallbackStart) {
        return Promise.reject(
          new OnlineError('PAYMENT_PROVIDER_UNSUPPORTED', '当前宿主环境不支持启动受隔离的支付回调监听', {
            endpointId: 'payment.order.verify',
          }),
        )
      }
      return vault.paymentCallbackStart(req)
    },
    vaultPaymentCallbackPoll(req) {
      if (!vault.paymentCallbackPoll) {
        return Promise.reject(
          new OnlineError('PAYMENT_PROVIDER_UNSUPPORTED', '当前宿主环境不支持轮询支付回调状态', {
            endpointId: 'payment.order.verify',
          }),
        )
      }
      return vault.paymentCallbackPoll(req)
    },
    currentProvider: currentPaymentProviderEntry,
    onTokenRevoked() {
      handleTokenRevoked()
    },
    captureRevokeGuard() {
      const expectedAuthGen = authGen
      const expectedTransportGen = transportGen
      return () => handleTokenRevoked(expectedAuthGen, expectedTransportGen)
    },
    emitOrderEvent: (ev) => notify(ctx, 'payment:on-order', ev),
    emitUiChange,
  })
  onPaymentProviderChanged = () => {
    paymentMgr.clearProviderState(true)
  }

  // 注意：不可对暴露给 Guard 代理的服务对象 Object.freeze（ES Proxy get 陷阱不变量）
  ctx.provide('liveops:schedule', liveopsMgr.scheduleService)
  ctx.provide('liveops:mail', liveopsMgr.mailService)
  ctx.provide('social:friends', socialMgr.friendsService)
  ctx.provide('social:profile', socialMgr.profileService)
  ctx.provide('gacha:pools', gachaMgr.poolsService)
  ctx.provide('gacha:draw', gachaMgr.drawService)
  ctx.provide('payment:catalog', paymentMgr.catalogService)
  ctx.provide('payment:orders', paymentMgr.ordersService)

  const control: OnlineControl = {
    ...authImpl,
    hotfix: hotfixMgr.service,
    liveops: Object.freeze({
      schedule: liveopsMgr.scheduleService,
      mail: liveopsMgr.mailService,
    }),
    social: Object.freeze({
      friends: socialMgr.friendsService,
      profile: socialMgr.profileService,
    }),
    gacha: Object.freeze({
      pools: gachaMgr.poolsService,
      draw: gachaMgr.drawService,
    }),
    payment: Object.freeze({
      catalog: paymentMgr.catalogService,
      orders: paymentMgr.ordersService,
    }),
    async setCustomRoute(baseUrl, label) {
      routeGen++
      if (baseUrl === undefined || baseUrl.trim() === '') {
        routes = routes.filter((r) => r.id !== CUSTOM_ROUTE_ID)
        if (activeRouteId === CUSTOM_ROUTE_ID) activeRouteId = routes[0]?.id
        emitUiChange()
        return buildRouteSnapshot()
      }
      const valid = assertSafeBaseUrl(baseUrl.trim())
      const entry: OnlineRouteInfo = Object.freeze({
        id: CUSTOM_ROUTE_ID,
        label: (label?.trim() || '自定义线路').slice(0, 128),
        baseUrl: valid.href.replace(/\/$/, ''),
      })
      routes = [...routes.filter((r) => r.id !== CUSTOM_ROUTE_ID).slice(0, MAX_ROUTES - 1), entry]
      activeRouteId = CUSTOM_ROUTE_ID
      emitUiChange()
      return buildRouteSnapshot()
    },
    setRoutes(nextRoutes, nextActiveId) {
      routeGen++
      routes = normalizeRouteList(nextRoutes)
      if (nextActiveId !== undefined) {
        activeRouteId = routes.some((r) => r.id === nextActiveId) ? nextActiveId : undefined
      } else if (activeRouteId && !routes.some((r) => r.id === activeRouteId)) {
        activeRouteId = routes[0]?.id
      }
      emitUiChange()
      return buildRouteSnapshot()
    },
    transports: () => transports.candidates(),
    pickedTransport: () => transports.picked(),
    activeTransport: () => currentTransportEntry().name,
    selectTransport: (target) => transports.select(target),
    restoreTransport: (target) => transports.restore(target),
    gachaRngs: () => gachaRngs.candidates(),
    pickedGachaRng: () => gachaRngs.picked(),
    activeGachaRng: () => currentRngEntry().name,
    selectGachaRng: (target) => gachaRngs.select(target),
    restoreGachaRng: (target) => gachaRngs.restore(target),
    paymentProviders: () => paymentProviders.candidates(),
    pickedPaymentProvider: () => paymentProviders.picked(),
    activePaymentProvider: () => currentPaymentProviderEntry().name,
    selectPaymentProvider: (target) => paymentProviders.select(target),
    restorePaymentProvider: (target) => paymentProviders.restore(target),
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }

  config.onOnlineControl?.(control)

  ctx.effect(() => () => {
    disposed = true
    authGen++
    transportGen++
    routeGen++
    inflightRefresh = undefined
    inflightRevoke = undefined
    hotfixMgr.dispose()
    liveopsMgr.dispose()
    socialMgr.dispose()
    gachaMgr.dispose()
    paymentMgr.dispose()
    listeners.clear()
  })
}
