// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 大插件（online@1）双端共享类型与脱敏边界（设计文稿 §18 Online、§32.2、TBD 12／13，doc-v1.132.0）。
//
// 严格约束：
// - 会话令牌、刷新令牌、账号密码、引继密码、实名证件号与支付密钥／回调秘钥／原始票据一律不得出现在
//   AccountSessionSummary、RealnameStatus、AccountLoginEvent、LiveOps、Social、Gacha 或 Payment 公开摘要及任何扩展单元可读的返回值中；
// - 本模块只放纯类型与脱敏工具，不依赖 Node／Tauri／DOM／src/core。

import type { SerializedOnlineError } from './online-errors'

export const ONLINE_PROTOCOL_VERSION = 1 as const

const NET_TRANSPORT_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const isNetTransportName = (value: unknown): value is string =>
  typeof value === 'string' && NET_TRANSPORT_NAME.test(value)

/** 宿主持有凭据保险库的隔离等级（§22.3 R2、§16.10、§32.2 #6）。 */
export type OnlineVaultIsolation =
  /** Tauri Rust 原生保险库：令牌持久化在应用数据目录，鉴权与 HTTPS 在 Rust 侧完成，令牌永不进入 WebView JS。 */
  | 'host-native'
  /** 网页独立信任页源隔离保险库：令牌仅存于信任页独立源 IndexedDB，主壳与扩展 JS 读写不到。 */
  | 'isolated-origin'
  /** 用户在设置中显式选用了第三方 net:transport@1 适配器；该适配器拿不到内置保险库令牌。 */
  | 'external-adapter'
  /** 当前环境缺少独立隔离保险库：按 R2 如实报不支持，拒绝把凭据落盘主壳同源存储。 */
  | 'unsupported'

export type RealnameState = 'unverified' | 'pending' | 'verified' | 'rejected'

/** 脱敏后的实名核验状态（绝不含姓名原文或证件号码）。 */
export interface RealnameStatus {
  readonly status: RealnameState
  readonly ageBracket?: 'adult' | 'minor' | 'unknown'
  readonly verifiedAt?: number
  readonly reason?: string
}

/** 脱敏后的账号会话摘要（绝不含 accessToken／refreshToken／password 等任何凭据原文）。 */
export interface AccountSessionSummary {
  readonly authenticated: boolean
  readonly accountId?: string
  readonly displayName?: string
  readonly expiresAt?: number
  readonly apiOrigin?: string
  readonly realname?: RealnameStatus
  readonly vaultIsolation: OnlineVaultIsolation
  readonly routeId?: string
  readonly updatedAt: number
}

/** 线路配置（非敏感配置，可在外壳本地偏好持久化）。 */
export interface OnlineRouteInfo {
  readonly id: string
  readonly label: string
  readonly baseUrl: string
  readonly region?: string
  readonly priority?: number
  readonly healthy?: boolean
  readonly latencyMs?: number
}

export interface OnlineRouteSnapshot {
  readonly activeRouteId: string | undefined
  readonly activeBaseUrl: string | undefined
  readonly routes: readonly OnlineRouteInfo[]
  readonly activeTransport: string
  readonly vaultIsolation: OnlineVaultIsolation
  readonly protocolVersion: number
}

/** account:on-login 通知载荷（仅含脱敏会话摘要）。 */
export interface AccountLoginEvent {
  readonly event: 'login' | 'refresh' | 'logout' | 'transfer-redeem' | 'realname-updated'
  readonly session: AccountSessionSummary
  readonly at: number
}

/** online:resolve-endpoint 机制插槽输入与输出（trusted）。 */
export interface EndpointResolveInput {
  readonly endpointId: string
  readonly method: 'GET' | 'POST'
  readonly baseUrl: string
  readonly path: string
  readonly routeId?: string
  readonly protocolVersion: number
  readonly headers: Readonly<Record<string, string>>
  readonly timeoutMs: number
}

export interface EndpointResolvePatch {
  readonly baseUrl?: string
  readonly path?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
}

export interface LoginInput {
  readonly username: string
  readonly password: string
  readonly deviceId?: string
}

export interface TransferIssueInput {
  readonly transferPassword: string
  readonly idempotencyKey?: string
}

export interface TransferIssueResult {
  readonly transferCode: string
  readonly expiresAt: number
}

export interface TransferRedeemInput {
  readonly transferCode: string
  readonly transferPassword: string
  readonly deviceId?: string
}

export interface RealnameSubmitInput {
  readonly legalName: string
  readonly idNumber: string
  readonly idType?: 'national_id' | 'passport' | 'other'
  readonly idempotencyKey?: string
}

export interface OnlineWireRequest {
  readonly endpointId: string
  readonly method: 'GET' | 'POST'
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: unknown
  readonly timeoutMs: number
  readonly idempotencyKey?: string
}

export interface OnlineWireResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

/** Phase 5 第 2 批：热更新仅允许覆盖四类可变单元或分发包（§14.5 硬约束，严禁大插件／RPM）。 */
export type HotfixUnitKind = 'datapack' | 'resourcepack' | 'plugin' | 'mod' | 'bundle'

export type HotfixTaskState =
  | 'wait'
  | 'running'
  | 'verifying'
  | 'error-retry'
  | 'error-fatal'
  | 'cancelling'
  | 'complete'
  | 'pending-adjudication'
  | 'unchecked'

export interface HotfixPackageEntry {
  readonly id: string
  readonly version: string
  readonly name: string
  readonly kind: HotfixUnitKind
  readonly format: 'zip'
  readonly url: string
  readonly sha256: string
  readonly size?: number
  readonly required: boolean
  readonly notes?: string
}

export interface HotfixManifest {
  readonly format: 1
  readonly releaseId: string
  readonly publishedAt: number
  readonly minFrameworkBuild?: string
  readonly packages: readonly HotfixPackageEntry[]
}

export interface HotfixTaskSnapshot {
  readonly key: string
  readonly id: string
  readonly version: string
  readonly name: string
  readonly kind: HotfixUnitKind
  readonly state: HotfixTaskState
  readonly done: number
  readonly total?: number
  readonly speed?: number
  readonly sampledSeconds?: number
  readonly detail?: string
  readonly errorCode?: string
  readonly sha256: string
  readonly url: string
  readonly required: boolean
}

export interface HotfixStatusSnapshot {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'complete' | 'error'
  readonly releaseId?: string
  readonly checkedAt?: number
  readonly signingListUpdated?: boolean
  readonly signingListSyncedAt?: number
  readonly pendingCount: number
  readonly completedCount: number
  readonly failedCount: number
  readonly forbiddenCount: number
  readonly overallPercent?: number
  readonly speed?: number
  readonly sampledSeconds?: number
  readonly error?: string
  readonly errorCode?: string
  readonly tasks: readonly HotfixTaskSnapshot[]
}

export interface HotfixProgressEvent {
  readonly status: HotfixStatusSnapshot
  readonly at: number
}

export interface HotfixApplyResult {
  readonly releaseId?: string
  readonly applied: readonly string[]
  readonly skipped: readonly string[]
  readonly failed: ReadonlyArray<{ readonly id: string; readonly code: string; readonly message: string }>
}

export interface HotfixSigningSyncResult {
  readonly updated: boolean
  readonly skippedOffline?: boolean
  readonly error?: string
}

/** 二进制热更新制品流式下载请求（公开非鉴权，严禁附加会话令牌）。 */
export interface OnlineDownloadRequest {
  readonly endpointId: string
  readonly url: string
  readonly headers?: Readonly<Record<string, string>>
  readonly expectedSha256: string
  readonly expectedSize?: number
  readonly maxBytes?: number
  readonly timeoutMs?: number
}

export interface OnlineDownloadProgress {
  readonly receivedBytes: number
  readonly totalBytes?: number
}

export type OnlineDownloadResult =
  | {
    readonly kind: 'bytes'
    readonly bytes: Uint8Array
    readonly sha256: string
    readonly size: number
    readonly url: string
    readonly modifiedAt?: number
    readonly tlsSubject?: string
  }
  | {
    readonly kind: 'host-pack'
    readonly handle: string
    readonly name: string
    readonly form: 'zip'
    readonly sha256: string
    readonly size: number
    readonly url: string
    readonly modifiedAt?: number
    readonly tlsSubject?: string
  }

export interface OnlineDownloadPollReply {
  readonly status: 'running' | 'verifying' | 'complete' | 'error' | 'cancelled'
  readonly receivedBytes: number
  readonly totalBytes?: number
  readonly result?: OnlineDownloadResult
  readonly error?: SerializedOnlineError
}

/** 传给宿主保险库的已解析端点调用载荷。 */
export interface HostVaultEndpointRequest {
  readonly endpointId: string
  readonly url: string
  readonly headers?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly idempotencyKey?: string
}

export interface HostVaultLoginRequest extends HostVaultEndpointRequest {
  readonly username: string
  readonly password: string
  readonly deviceId: string
}

export interface HostVaultTransferIssueRequest extends HostVaultEndpointRequest {
  readonly transferPassword: string
}

export interface HostVaultTransferRedeemRequest extends HostVaultEndpointRequest {
  readonly transferCode: string
  readonly transferPassword: string
  readonly deviceId: string
}

export interface HostVaultRealnameSubmitRequest extends HostVaultEndpointRequest {
  readonly legalName: string
  readonly idNumber: string
  readonly idType: 'national_id' | 'passport' | 'other'
}

export type HostVaultEnvelope<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: SerializedOnlineError }

/**
 * 宿主持有凭据保险库与鉴权代理接口（boot 注入给 Online，不进 ctx，扩展单元拿不到）。
 * - Tauri 端：TrustFrame → Rust (`host.online.*`, Callers::TrustFrame) → ureq + online-vault.json；
 * - 网页端：TrustFrame 独立源 IndexedDB + 同源 fetch；无独立源时如实报 ONLINE_VAULT_UNSUPPORTED。
 */
export interface OnlineHostVault {
  readonly isolation: OnlineVaultIsolation
  status(): Promise<AccountSessionSummary>
  login(req: HostVaultLoginRequest): Promise<AccountSessionSummary>
  session(req: HostVaultEndpointRequest): Promise<AccountSessionSummary>
  refresh(req: HostVaultEndpointRequest): Promise<AccountSessionSummary>
  logout(req: HostVaultEndpointRequest): Promise<AccountSessionSummary>
  issueTransfer(req: HostVaultTransferIssueRequest): Promise<TransferIssueResult>
  redeemTransfer(req: HostVaultTransferRedeemRequest): Promise<AccountSessionSummary>
  realnameStatus(req: HostVaultEndpointRequest): Promise<RealnameStatus>
  submitRealname(req: HostVaultRealnameSubmitRequest): Promise<RealnameStatus>
  publicRequest(req: OnlineWireRequest): Promise<OnlineWireResponse>
  /** Phase 5 第 3 批：受限鉴权代理请求（放行 /v1/liveops/、/v1/social/、/v1/gacha/，绑定已登录 apiOrigin）。 */
  authedRequest?(req: OnlineWireRequest): Promise<OnlineWireResponse>
  /** Phase 5 第 4 批：支付专属宿主请求（仅放行 /v1/payment/，截留密钥并剥离全部高敏字段）。 */
  paymentRequest?(req: OnlineWireRequest): Promise<OnlineWireResponse>
  /** Phase 5 第 4 批：启动宿主持有的支付回调监听（Tauri 起本地回环接收器；网页独立信任源返回重定向回调信息）。 */
  paymentCallbackStart?(req: PaymentCallbackStartRequest): Promise<PaymentCallbackStartResult>
  /** Phase 5 第 4 批：轮询或取消支付回调监听，仅返回脱敏订单与余额摘要。 */
  paymentCallbackPoll?(req: PaymentCallbackPollRequest): Promise<PaymentCallbackPollResult>
  /** Phase 5 第 2 批：流式下载热更新二进制归档（不附会话令牌；Tauri 落盘 packs/ 返回不透明句柄，网页返回字节）。 */
  downloadArtifact?(
    req: OnlineDownloadRequest,
    onProgress?: (progress: OnlineDownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<OnlineDownloadResult>
}

/**
 * net:transport@1 实现位条目形状（trusted，single，onUnload: fallback，default: builtin，selectPolicy: never）。
 * 外部插件可注册自定义传输适配器以对接任意私有或第三方后端；外部适配器拿不到内置保险库的任何令牌。
 */
export interface NetTransport {
  readonly name: string
  readonly label?: string
  /** 公开非鉴权请求（如线路探测 GET /v1/routes、签名清单、热更新清单、公开卡池与商品目录）。 */
  send(req: OnlineWireRequest): Promise<OnlineWireResponse>
  /** 可选：受限鉴权请求适配器（供 LiveOps 邮箱、Social 与 Gacha 服务端抽卡使用；第三方适配器绝不可访问内置保险库令牌）。 */
  sendAuthed?(req: OnlineWireRequest): Promise<OnlineWireResponse>
  /** 可选：第三方适配器自定义的支付请求接口（严禁访问内置保险库或宿主支付秘钥）。 */
  sendPayment?(req: OnlineWireRequest): Promise<OnlineWireResponse>
  /** 可选：自定义二进制制品流式下载适配器（用于热更新包下载或测试替身）。 */
  downloadArtifact?(
    req: OnlineDownloadRequest,
    onProgress?: (progress: OnlineDownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<OnlineDownloadResult>
  /** 可选：适配器自行承接账号操作（切换后会话隔离级别标注为 external-adapter，绝不读取内置保险库）。 */
  readonly account?: {
    status(): Promise<AccountSessionSummary>
    login(req: HostVaultLoginRequest): Promise<AccountSessionSummary>
    session(req: HostVaultEndpointRequest): Promise<AccountSessionSummary>
    refresh(req: HostVaultEndpointRequest): Promise<AccountSessionSummary>
    logout(req: HostVaultEndpointRequest): Promise<AccountSessionSummary>
    issueTransfer(req: HostVaultTransferIssueRequest): Promise<TransferIssueResult>
    redeemTransfer(req: HostVaultTransferRedeemRequest): Promise<AccountSessionSummary>
    realnameStatus(req: HostVaultEndpointRequest): Promise<RealnameStatus>
    submitRealname(req: HostVaultRealnameSubmitRequest): Promise<RealnameStatus>
  }
}

const VALID_REALNAME_STATES: ReadonlySet<string> = new Set(['unverified', 'pending', 'verified', 'rejected'])
const VALID_AGE_BRACKETS: ReadonlySet<string> = new Set(['adult', 'minor', 'unknown'])
const VALID_ISOLATIONS: ReadonlySet<string> = new Set(['host-native', 'isolated-origin', 'external-adapter', 'unsupported'])

/** 按白名单严格裁剪实名状态，丢弃服务端可能夹带的敏感字段。 */
export function sanitizeRealnameStatus(raw: unknown): RealnameStatus {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const status: RealnameState = typeof obj.status === 'string' && VALID_REALNAME_STATES.has(obj.status)
    ? (obj.status as RealnameState)
    : 'unverified'
  const ageBracket = typeof obj.ageBracket === 'string' && VALID_AGE_BRACKETS.has(obj.ageBracket)
    ? (obj.ageBracket as 'adult' | 'minor' | 'unknown')
    : undefined
  const verifiedAt = typeof obj.verifiedAt === 'number' && Number.isFinite(obj.verifiedAt) && obj.verifiedAt >= 0
    ? Math.floor(obj.verifiedAt)
    : undefined
  const reason = typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim().slice(0, 200) : undefined
  return Object.freeze({
    status,
    ...(ageBracket ? { ageBracket } : {}),
    ...(verifiedAt !== undefined ? { verifiedAt } : {}),
    ...(reason ? { reason } : {}),
  })
}

/** 按白名单严格裁剪会话摘要，确保任何凭据或令牌字段无法透出。 */
export function sanitizeAccountSessionSummary(
  raw: unknown,
  fallbackIsolation: OnlineVaultIsolation,
  routeId?: string,
): AccountSessionSummary {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const authenticated = obj.authenticated === true
  const vaultIsolation: OnlineVaultIsolation =
    typeof obj.vaultIsolation === 'string' && VALID_ISOLATIONS.has(obj.vaultIsolation)
      ? (obj.vaultIsolation as OnlineVaultIsolation)
      : fallbackIsolation
  const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
    ? Math.floor(obj.updatedAt)
    : Date.now()
  if (!authenticated) {
    return Object.freeze({
      authenticated: false,
      vaultIsolation,
      ...(routeId ? { routeId } : typeof obj.routeId === 'string' && obj.routeId ? { routeId: obj.routeId } : {}),
      updatedAt,
    })
  }
  const accountId = typeof obj.accountId === 'string' && obj.accountId.trim() ? obj.accountId.trim().slice(0, 128) : undefined
  const displayName = typeof obj.displayName === 'string' && obj.displayName.trim() ? obj.displayName.trim().slice(0, 128) : undefined
  const expiresAt = typeof obj.expiresAt === 'number' && Number.isFinite(obj.expiresAt) && obj.expiresAt >= 0
    ? Math.floor(obj.expiresAt)
    : undefined
  const apiOrigin = typeof obj.apiOrigin === 'string' && obj.apiOrigin.trim() ? obj.apiOrigin.trim() : undefined
  const realname = obj.realname && typeof obj.realname === 'object' ? sanitizeRealnameStatus(obj.realname) : undefined
  const finalRoute = routeId ?? (typeof obj.routeId === 'string' && obj.routeId ? obj.routeId : undefined)
  return Object.freeze({
    authenticated: true,
    ...(accountId ? { accountId } : {}),
    ...(displayName ? { displayName } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(apiOrigin ? { apiOrigin } : {}),
    ...(realname ? { realname } : {}),
    vaultIsolation,
    ...(finalRoute ? { routeId: finalRoute } : {}),
    updatedAt,
  })
}

// ============================================================================
// Phase 5 第 3 批：LiveOps（活动日程／公告／邮箱）与 Social（好友／公开名片／助战）
// ============================================================================

export type LiveopsEventStatus = 'upcoming' | 'active' | 'ended'

export interface LiveopsEventItem {
  readonly id: string
  readonly title: string
  readonly kind?: string
  readonly summary?: string
  readonly startAt: number
  readonly endAt: number
  readonly bannerUrl?: string
  readonly status: LiveopsEventStatus
  readonly unitId?: string
  readonly tags?: readonly string[]
}

export interface LiveopsAnnouncement {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly category?: string
  readonly publishedAt: number
  readonly pinned: boolean
  readonly url?: string
  readonly read: boolean
}

export interface LiveopsScheduleSnapshot {
  readonly syncedAt?: number
  readonly events: readonly LiveopsEventItem[]
  readonly announcements: readonly LiveopsAnnouncement[]
}

export interface MailAttachment {
  readonly itemId: string
  readonly kind: string
  readonly amount: number
  readonly label?: string
}

export interface LiveopsMailItem {
  readonly mailId: string
  readonly title: string
  readonly body: string
  readonly sender?: string
  readonly sentAt: number
  readonly expiresAt?: number
  readonly read: boolean
  readonly claimed: boolean
  readonly attachments: readonly MailAttachment[]
}

export interface LiveopsMailSnapshot {
  readonly total: number
  readonly unreadCount: number
  readonly unclaimedCount: number
  readonly nextCursor?: string
  readonly items: readonly LiveopsMailItem[]
  readonly syncedAt?: number
}

export interface MailClaimResult {
  readonly claimedIds: readonly string[]
  readonly attachments: readonly MailAttachment[]
  readonly idempotencyKey: string
  readonly alreadyClaimed?: readonly string[]
  readonly serverReceiptId?: string
}

export interface LiveopsEventPayload {
  readonly kind: 'schedule' | 'announcement-read' | 'mail' | 'mail-claim'
  readonly at: number
  readonly unreadCount: number
  readonly unclaimedCount: number
  readonly activeEventCount: number
  readonly announcementCount: number
  readonly claim?: MailClaimResult
}

export interface SocialSupportSlot {
  readonly slotIndex: number
  readonly unitId: string
  readonly label?: string
  readonly power?: number
}

export interface SocialProfile {
  readonly accountId: string
  readonly displayName: string
  readonly bio?: string
  readonly avatarUrl?: string
  readonly rank?: number
  readonly updatedAt: number
  readonly supports: readonly SocialSupportSlot[]
}

export interface SocialProfileUpdateInput {
  readonly displayName?: string
  readonly bio?: string
  readonly avatarUrl?: string
  readonly supports?: readonly SocialSupportSlot[]
}

export interface SocialFriendEntry {
  readonly accountId: string
  readonly displayName: string
  readonly bio?: string
  readonly avatarUrl?: string
  readonly rank?: number
  readonly addedAt: number
  readonly lastActiveAt?: number
  readonly supports: readonly SocialSupportSlot[]
}

export interface SocialFriendRequest {
  readonly requestId: string
  readonly direction: 'incoming' | 'outgoing'
  readonly accountId: string
  readonly displayName: string
  readonly message?: string
  readonly createdAt: number
}

export interface SocialBlockedEntry {
  readonly accountId: string
  readonly displayName?: string
  readonly blockedAt: number
}

export interface SocialFriendsSnapshot {
  readonly friends: readonly SocialFriendEntry[]
  readonly incoming: readonly SocialFriendRequest[]
  readonly outgoing: readonly SocialFriendRequest[]
  readonly blocked: readonly SocialBlockedEntry[]
  readonly nextCursor?: string
  readonly syncedAt?: number
}

export interface SocialUpdatePayload {
  readonly kind: 'profile' | 'supports' | 'friends' | 'requests' | 'blocked'
  readonly at: number
  readonly friendCount: number
  readonly incomingCount: number
  readonly blockedCount: number
  readonly profile?: SocialProfile
}

/** 判定主机名是否为本机回环地址（localhost / ::1 / 127.0.0.0/8）。 */
export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  if (lower === 'localhost' || lower === '::1' || lower === '[::1]') return true
  if (lower.startsWith('127.')) {
    const parts = lower.split('.')
    return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255)
  }
  return false
}

function sanitizeSafePublicUrl(raw: unknown, allowLoopbackHttp: boolean): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 1024) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return undefined
    const proto = parsed.protocol.toLowerCase()
    if (proto === 'https:') return parsed.href
    if (proto === 'http:' && allowLoopbackHttp && isLoopbackHostname(parsed.hostname)) {
      return parsed.href
    }
    return undefined
  } catch {
    return undefined
  }
}

function cleanText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const t = raw.trim()
  return t ? t.slice(0, maxLen) : undefined
}

function cleanInt(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
  return Math.floor(raw)
}

export function computeLiveopsEventStatus(startAt: number, endAt: number, nowMs: number): LiveopsEventStatus {
  if (nowMs < startAt) return 'upcoming'
  if (nowMs >= endAt) return 'ended'
  return 'active'
}

export function sanitizeLiveopsEvent(
  raw: unknown,
  options: { readonly allowLoopbackHttp?: boolean; readonly nowMs?: number } = {},
): LiveopsEventItem | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const id = cleanText(obj.id ?? obj.eventId, 128)
  const title = cleanText(obj.title, 200)
  const startAt = cleanInt(obj.startAt)
  const endAt = cleanInt(obj.endAt)
  if (!id || !title || startAt === undefined || endAt === undefined || startAt < 0 || endAt < startAt) {
    return undefined
  }
  const nowMs = options.nowMs ?? Date.now()
  const bannerUrl = sanitizeSafePublicUrl(obj.bannerUrl, options.allowLoopbackHttp === true)
  const kind = cleanText(obj.kind, 64)
  const summary = cleanText(obj.summary, 1000)
  const unitId = cleanText(obj.unitId, 128)
  const tagsRaw = Array.isArray(obj.tags)
    ? obj.tags.map((t) => cleanText(t, 48)).filter((t): t is string => Boolean(t)).slice(0, 12)
    : undefined
  return Object.freeze({
    id,
    title,
    ...(kind ? { kind } : {}),
    ...(summary ? { summary } : {}),
    startAt,
    endAt,
    ...(bannerUrl ? { bannerUrl } : {}),
    status: computeLiveopsEventStatus(startAt, endAt, nowMs),
    ...(unitId ? { unitId } : {}),
    ...(tagsRaw && tagsRaw.length > 0 ? { tags: Object.freeze(tagsRaw) } : {}),
  })
}

export function sanitizeLiveopsAnnouncement(
  raw: unknown,
  options: { readonly allowLoopbackHttp?: boolean; readonly locallyRead?: boolean } = {},
): LiveopsAnnouncement | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const id = cleanText(obj.id ?? obj.announcementId, 128)
  const title = cleanText(obj.title, 200)
  const body = cleanText(obj.body, 8000) ?? ''
  if (!id || !title) return undefined
  const category = cleanText(obj.category, 64)
  const publishedAt = cleanInt(obj.publishedAt) ?? 0
  const url = sanitizeSafePublicUrl(obj.url, options.allowLoopbackHttp === true)
  return Object.freeze({
    id,
    title,
    body,
    ...(category ? { category } : {}),
    publishedAt: Math.max(0, publishedAt),
    pinned: obj.pinned === true,
    ...(url ? { url } : {}),
    read: obj.read === true || options.locallyRead === true,
  })
}

export function sanitizeMailAttachment(raw: unknown): MailAttachment | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const itemId = cleanText(obj.itemId ?? obj.id, 128)
  const kind = cleanText(obj.kind, 64) ?? 'item'
  const amountRaw = cleanInt(obj.amount ?? obj.count)
  if (!itemId || amountRaw === undefined || amountRaw <= 0) return undefined
  const label = cleanText(obj.label, 128)
  return Object.freeze({
    itemId,
    kind,
    amount: amountRaw,
    ...(label ? { label } : {}),
  })
}

export function sanitizeMailItem(raw: unknown): LiveopsMailItem | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const mailId = cleanText(obj.mailId ?? obj.id, 128)
  const title = cleanText(obj.title, 200)
  if (!mailId || !title) return undefined
  const body = cleanText(obj.body, 8000) ?? ''
  const sender = cleanText(obj.sender, 128)
  const sentAt = Math.max(0, cleanInt(obj.sentAt) ?? 0)
  const expiresAtRaw = cleanInt(obj.expiresAt)
  const attachments = Array.isArray(obj.attachments)
    ? obj.attachments.map(sanitizeMailAttachment).filter((a): a is MailAttachment => Boolean(a)).slice(0, 32)
    : []
  return Object.freeze({
    mailId,
    title,
    body,
    ...(sender ? { sender } : {}),
    sentAt,
    ...(expiresAtRaw !== undefined && expiresAtRaw >= 0 ? { expiresAt: expiresAtRaw } : {}),
    read: obj.read === true,
    claimed: obj.claimed === true,
    attachments: Object.freeze(attachments),
  })
}

export function sanitizeSocialSupportSlot(raw: unknown): SocialSupportSlot | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const slotIndex = cleanInt(obj.slotIndex)
  const unitId = cleanText(obj.unitId, 128)
  if (slotIndex === undefined || slotIndex < 0 || slotIndex > 15 || !unitId) return undefined
  const label = cleanText(obj.label, 128)
  const power = cleanInt(obj.power)
  return Object.freeze({
    slotIndex,
    unitId,
    ...(label ? { label } : {}),
    ...(power !== undefined && power >= 0 ? { power } : {}),
  })
}

export function sanitizeSocialSupportsList(raw: unknown): readonly SocialSupportSlot[] {
  if (!Array.isArray(raw)) return Object.freeze([])
  const seen = new Set<number>()
  const out: SocialSupportSlot[] = []
  for (const item of raw) {
    const clean = sanitizeSocialSupportSlot(item)
    if (!clean || seen.has(clean.slotIndex)) continue
    seen.add(clean.slotIndex)
    out.push(clean)
    if (out.length >= 8) break
  }
  out.sort((a, b) => a.slotIndex - b.slotIndex)
  return Object.freeze(out)
}

export function sanitizeSocialProfile(
  raw: unknown,
  options: { readonly allowLoopbackHttp?: boolean; readonly nowMs?: number } = {},
): SocialProfile | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const accountId = cleanText(obj.accountId ?? obj.id, 128)
  const displayName = cleanText(obj.displayName ?? obj.nickname, 128)
  if (!accountId || !displayName) return undefined
  const bio = cleanText(obj.bio, 300)
  const avatarUrl = sanitizeSafePublicUrl(obj.avatarUrl, options.allowLoopbackHttp === true)
  const rank = cleanInt(obj.rank)
  const updatedAt = cleanInt(obj.updatedAt) ?? options.nowMs ?? Date.now()
  return Object.freeze({
    accountId,
    displayName,
    ...(bio ? { bio } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
    ...(rank !== undefined && rank >= 0 ? { rank } : {}),
    updatedAt: Math.max(0, updatedAt),
    supports: sanitizeSocialSupportsList(obj.supports),
  })
}

export function sanitizeSocialFriend(
  raw: unknown,
  options: { readonly allowLoopbackHttp?: boolean; readonly nowMs?: number } = {},
): SocialFriendEntry | undefined {
  const profile = sanitizeSocialProfile(raw, options)
  if (!profile) return undefined
  const obj = raw as Record<string, unknown>
  const addedAt = cleanInt(obj.addedAt) ?? profile.updatedAt
  const lastActiveAt = cleanInt(obj.lastActiveAt)
  return Object.freeze({
    accountId: profile.accountId,
    displayName: profile.displayName,
    ...(profile.bio ? { bio: profile.bio } : {}),
    ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
    ...(profile.rank !== undefined ? { rank: profile.rank } : {}),
    addedAt: Math.max(0, addedAt),
    ...(lastActiveAt !== undefined && lastActiveAt >= 0 ? { lastActiveAt } : {}),
    supports: profile.supports,
  })
}

export function sanitizeSocialFriendRequest(raw: unknown): SocialFriendRequest | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const requestId = cleanText(obj.requestId ?? obj.id, 128)
  const accountId = cleanText(obj.accountId ?? obj.fromAccountId ?? obj.toAccountId, 128)
  const displayName = cleanText(obj.displayName, 128)
  if (!requestId || !accountId || !displayName) return undefined
  const direction: 'incoming' | 'outgoing' = obj.direction === 'outgoing' ? 'outgoing' : 'incoming'
  const message = cleanText(obj.message, 200)
  const createdAt = Math.max(0, cleanInt(obj.createdAt) ?? 0)
  return Object.freeze({
    requestId,
    direction,
    accountId,
    displayName,
    ...(message ? { message } : {}),
    createdAt,
  })
}

export function sanitizeSocialBlocked(raw: unknown): SocialBlockedEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const accountId = cleanText(obj.accountId ?? obj.id, 128)
  if (!accountId) return undefined
  const displayName = cleanText(obj.displayName, 128)
  const blockedAt = Math.max(0, cleanInt(obj.blockedAt) ?? 0)
  return Object.freeze({
    accountId,
    ...(displayName ? { displayName } : {}),
    blockedAt,
  })
}

// ============================================================================
// Phase 5 第 4 批：Gacha（扭蛋）与 Payment（宿主持有凭据支付）
// ============================================================================

export type GachaPoolKind = 'limited' | 'standard' | 'stepup' | 'starter' | 'support'

export interface GachaRateEntry {
  readonly rarity: string
  readonly rate: number
  readonly label?: string
  readonly featuredIds?: readonly string[]
}

export interface GachaStepInfo {
  readonly step: number
  readonly maxStep: number
  readonly costAmount: number
  readonly guaranteedRarity?: string
}

export interface GachaExchangeItem {
  readonly itemId: string
  readonly unitId?: string
  readonly label: string
  readonly costPt: number
  readonly limit?: number
  readonly redeemed?: number
}

export interface GachaPitySummary {
  readonly count: number
  readonly maxPity: number
  readonly sparkPt: number
  readonly currencyId?: string
  readonly singleCost?: number
  readonly tenCost?: number
}

export interface GachaPoolEntry {
  readonly poolId: string
  readonly title: string
  readonly kind: GachaPoolKind
  readonly summary?: string
  readonly bannerUrl?: string
  readonly startAt: number
  readonly endAt: number
  readonly active: boolean
  readonly currencyId: string
  readonly singleCost: number
  readonly tenCost: number
  readonly pityCount: number
  readonly maxPity: number
  readonly sparkPt: number
  readonly rates: readonly GachaRateEntry[]
  readonly stepInfo?: GachaStepInfo
  readonly exchangeItems: readonly GachaExchangeItem[]
  readonly tags?: readonly string[]
}

export interface GachaPullItem {
  readonly itemId: string
  readonly unitId?: string
  readonly rarity: string
  readonly label: string
  readonly isNew?: boolean
  readonly featured?: boolean
  readonly convertedPt?: number
}

export interface GachaDrawInput {
  readonly poolId: string
  readonly count: 1 | 10
  readonly currency?: string
}

export interface GachaDrawResult {
  readonly poolId: string
  readonly simulated: boolean
  readonly rngName?: string
  readonly draws: readonly GachaPullItem[]
  readonly pity: GachaPitySummary
  readonly serverReceiptId?: string
  readonly idempotencyKey: string
  readonly drawnAt: number
}

export interface GachaExchangeInput {
  readonly poolId: string
  readonly itemId: string
  readonly quantity?: number
}

export interface GachaExchangeResult {
  readonly poolId: string
  readonly itemId: string
  readonly quantity: number
  readonly remainingSparkPt: number
  readonly serverReceiptId?: string
  readonly idempotencyKey: string
  readonly redeemedAt: number
}

export interface GachaHistoryEntry {
  readonly entryId: string
  readonly poolId: string
  readonly kind: 'draw' | 'exchange'
  readonly draws: readonly GachaPullItem[]
  readonly exchangedItemId?: string
  readonly drawnAt: number
}

export interface GachaHistorySnapshot {
  readonly items: readonly GachaHistoryEntry[]
  readonly nextCursor?: string
  readonly syncedAt?: number
}

export interface GachaPoolsSnapshot {
  readonly syncedAt?: number
  readonly pools: readonly GachaPoolEntry[]
}

export interface GachaResolvePoolInput {
  readonly pool: GachaPoolEntry
  readonly simulate: boolean
}

export interface GachaResolvePoolPatch {
  readonly title?: string
  readonly summary?: string
  readonly bannerUrl?: string
  readonly singleCost?: number
  readonly tenCost?: number
  readonly rates?: readonly GachaRateEntry[]
  readonly tags?: readonly string[]
}

export interface GachaResultPayload {
  readonly kind: 'pools' | 'draw' | 'simulate' | 'exchange' | 'history'
  readonly at: number
  readonly poolCount: number
  readonly draw?: GachaDrawResult
  readonly exchange?: GachaExchangeResult
}

/** gacha:rng@1 实现位条目形状（trusted，single，onUnload: fallback，default: builtin，selectPolicy: never）。 */
export interface GachaRng {
  readonly name: string
  readonly label?: string
  simulateDraw(input: {
    readonly pool: GachaPoolEntry
    readonly count: 1 | 10
    readonly seed?: number
  }): Promise<readonly GachaPullItem[]> | readonly GachaPullItem[]
}

export type PaymentOrderStatus =
  | 'created'
  | 'pending'
  | 'verifying'
  | 'paid'
  | 'failed'
  | 'cancelled'
  | 'expired'

export type PaymentChannelKind =
  | 'host-loopback'
  | 'trust-origin-redirect'
  | 'external-adapter'
  | 'unsupported'

export interface PaymentProduct {
  readonly productId: string
  readonly title: string
  readonly description?: string
  readonly priceMinor: number
  readonly currency: string
  readonly displayPrice: string
  readonly grantItemId: string
  readonly grantAmount: number
  readonly bonusAmount?: number
  readonly iconUrl?: string
  readonly limitPerAccount?: number
  readonly purchasedCount?: number
}

export interface PaymentBalanceEntry {
  readonly currencyId: string
  readonly amount: number
  readonly label?: string
}

export interface PaymentBalanceSnapshot {
  readonly balances: readonly PaymentBalanceEntry[]
  readonly syncedAt?: number
}

export interface PaymentOrderSummary {
  readonly orderId: string
  readonly productId: string
  readonly status: PaymentOrderStatus
  readonly priceMinor: number
  readonly currency: string
  readonly providerName?: string
  readonly checkoutUrl?: string
  readonly serverReceiptId?: string
  readonly channelKind?: PaymentChannelKind
  readonly failureReason?: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface PaymentOrdersSnapshot {
  readonly items: readonly PaymentOrderSummary[]
  readonly nextCursor?: string
  readonly syncedAt?: number
}

export interface PaymentCatalogSnapshot {
  readonly syncedAt?: number
  readonly products: readonly PaymentProduct[]
}

export interface PaymentCreateOrderInput {
  readonly productId: string
  readonly quantity?: number
}

export interface PaymentCheckoutInput {
  readonly productId: string
  readonly quantity?: number
  readonly openExternal?: (checkoutUrl: string) => Promise<void> | void
  readonly timeoutMs?: number
}

export interface PaymentVerifyInput {
  readonly orderId: string
  readonly callbackId?: string
}

export interface PaymentCallbackStartRequest {
  readonly orderId: string
  readonly verifyUrl: string
  readonly headers?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
}

export interface PaymentCallbackStartResult {
  readonly callbackId: string
  readonly callbackUrl: string
  readonly callbackNonce: string
  readonly channelKind: PaymentChannelKind
  readonly expiresAt: number
}

export interface PaymentCallbackPollRequest {
  readonly callbackId: string
  readonly action?: 'poll' | 'cancel'
}

export interface PaymentCallbackPollResult {
  readonly callbackId: string
  readonly orderId: string
  readonly status: 'pending' | 'verifying' | 'paid' | 'failed' | 'cancelled' | 'expired'
  readonly order?: PaymentOrderSummary
  readonly balances?: readonly PaymentBalanceEntry[]
  readonly error?: SerializedOnlineError
}

export interface PaymentOrderEventPayload {
  readonly kind: 'catalog' | 'balance' | 'order' | 'checkout' | 'verify' | 'cancel'
  readonly at: number
  readonly order?: PaymentOrderSummary
  readonly balances?: readonly PaymentBalanceEntry[]
}

/**
 * payment:provider@1 实现位条目形状（trusted，single，onUnload: fallback，default: builtin，selectPolicy: never）。
 * 外部适配器切换后严禁读取内置保险库令牌或宿主支付回调秘钥。
 */
export interface PaymentProvider {
  readonly name: string
  readonly label?: string
  readonly channelKind?: PaymentChannelKind
  createOrder?(req: OnlineWireRequest): Promise<OnlineWireResponse>
  startCheckout?(req: PaymentCallbackStartRequest): Promise<PaymentCallbackStartResult>
  pollCheckout?(req: PaymentCallbackPollRequest): Promise<PaymentCallbackPollResult>
  queryStatus?(req: OnlineWireRequest): Promise<OnlineWireResponse>
  verifyOrder?(req: OnlineWireRequest): Promise<OnlineWireResponse>
  cancelOrder?(req: OnlineWireRequest): Promise<OnlineWireResponse>
}

const VALID_POOL_KINDS: ReadonlySet<string> = new Set(['limited', 'standard', 'stepup', 'starter', 'support'])
const VALID_ORDER_STATUS: ReadonlySet<string> = new Set([
  'created',
  'pending',
  'verifying',
  'paid',
  'failed',
  'cancelled',
  'expired',
])
const VALID_CHANNEL_KINDS: ReadonlySet<string> = new Set([
  'host-loopback',
  'trust-origin-redirect',
  'external-adapter',
  'unsupported',
])

export function sanitizeGachaPity(raw: unknown, fallback?: Partial<GachaPitySummary>): GachaPitySummary {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const count = Math.max(0, cleanInt(obj.count ?? obj.pityCount) ?? fallback?.count ?? 0)
  const maxPity = Math.max(1, cleanInt(obj.maxPity) ?? fallback?.maxPity ?? 100)
  const sparkPt = Math.max(0, cleanInt(obj.sparkPt ?? obj.pt) ?? fallback?.sparkPt ?? 0)
  const currencyId = cleanText(obj.currencyId, 64) ?? fallback?.currencyId
  const singleCost = cleanInt(obj.singleCost) ?? fallback?.singleCost
  const tenCost = cleanInt(obj.tenCost) ?? fallback?.tenCost
  return Object.freeze({
    count,
    maxPity,
    sparkPt,
    ...(currencyId ? { currencyId } : {}),
    ...(singleCost !== undefined && singleCost >= 0 ? { singleCost } : {}),
    ...(tenCost !== undefined && tenCost >= 0 ? { tenCost } : {}),
  })
}

export function sanitizeGachaPool(
  raw: unknown,
  options: { readonly allowLoopbackHttp?: boolean; readonly nowMs?: number } = {},
): GachaPoolEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const poolId = cleanText(obj.poolId ?? obj.id, 128)
  const title = cleanText(obj.title ?? obj.name, 200)
  if (!poolId || !title) return undefined
  const kindRaw = typeof obj.kind === 'string' && VALID_POOL_KINDS.has(obj.kind) ? obj.kind : 'standard'
  const kind = kindRaw as GachaPoolKind
  const startAt = Math.max(0, cleanInt(obj.startAt) ?? 0)
  const endAt = Math.max(startAt, cleanInt(obj.endAt) ?? Number.MAX_SAFE_INTEGER)
  const nowMs = options.nowMs ?? Date.now()
  const active = obj.active === false ? false : (nowMs >= startAt && nowMs < endAt)
  const currencyId = cleanText(obj.currencyId, 64) ?? 'gem'
  const singleCost = Math.max(0, cleanInt(obj.singleCost) ?? 1)
  const tenCost = Math.max(0, cleanInt(obj.tenCost) ?? singleCost * 10)
  const pityCount = Math.max(0, cleanInt(obj.pityCount) ?? 0)
  const maxPity = Math.max(1, cleanInt(obj.maxPity) ?? 100)
  const sparkPt = Math.max(0, cleanInt(obj.sparkPt) ?? 0)
  const summary = cleanText(obj.summary, 1000)
  const bannerUrl = sanitizeSafePublicUrl(obj.bannerUrl, options.allowLoopbackHttp === true)

  const rates: GachaRateEntry[] = []
  if (Array.isArray(obj.rates)) {
    for (const r of obj.rates.slice(0, 16)) {
      if (!r || typeof r !== 'object') continue
      const rec = r as Record<string, unknown>
      const rarity = cleanText(rec.rarity, 32)
      const rate = typeof rec.rate === 'number' && Number.isFinite(rec.rate) && rec.rate >= 0 && rec.rate <= 1
        ? Number(rec.rate)
        : undefined
      if (!rarity || rate === undefined) continue
      const label = cleanText(rec.label, 128)
      const featuredIds = Array.isArray(rec.featuredIds)
        ? rec.featuredIds.map((x) => cleanText(x, 128)).filter((x): x is string => Boolean(x)).slice(0, 24)
        : undefined
      rates.push(Object.freeze({
        rarity,
        rate,
        ...(label ? { label } : {}),
        ...(featuredIds && featuredIds.length > 0 ? { featuredIds: Object.freeze(featuredIds) } : {}),
      }))
    }
  }

  let stepInfo: GachaStepInfo | undefined
  if (obj.stepInfo && typeof obj.stepInfo === 'object') {
    const st = obj.stepInfo as Record<string, unknown>
    const step = cleanInt(st.step)
    const maxStep = cleanInt(st.maxStep)
    const costAmount = cleanInt(st.costAmount)
    if (step !== undefined && maxStep !== undefined && step >= 1 && maxStep >= step) {
      const guaranteedRarity = cleanText(st.guaranteedRarity, 32)
      stepInfo = Object.freeze({
        step,
        maxStep,
        costAmount: Math.max(0, costAmount ?? singleCost),
        ...(guaranteedRarity ? { guaranteedRarity } : {}),
      })
    }
  }

  const exchangeItems: GachaExchangeItem[] = []
  if (Array.isArray(obj.exchangeItems)) {
    for (const e of obj.exchangeItems.slice(0, 32)) {
      if (!e || typeof e !== 'object') continue
      const rec = e as Record<string, unknown>
      const itemId = cleanText(rec.itemId ?? rec.id, 128)
      const label = cleanText(rec.label, 160)
      const costPt = cleanInt(rec.costPt)
      if (!itemId || !label || costPt === undefined || costPt < 0) continue
      const unitId = cleanText(rec.unitId, 128)
      const limit = cleanInt(rec.limit)
      const redeemed = cleanInt(rec.redeemed)
      exchangeItems.push(Object.freeze({
        itemId,
        ...(unitId ? { unitId } : {}),
        label,
        costPt,
        ...(limit !== undefined && limit >= 0 ? { limit } : {}),
        ...(redeemed !== undefined && redeemed >= 0 ? { redeemed } : {}),
      }))
    }
  }

  const tags = Array.isArray(obj.tags)
    ? obj.tags.map((t) => cleanText(t, 48)).filter((t): t is string => Boolean(t)).slice(0, 12)
    : undefined

  return Object.freeze({
    poolId,
    title,
    kind,
    ...(summary ? { summary } : {}),
    ...(bannerUrl ? { bannerUrl } : {}),
    startAt,
    endAt,
    active,
    currencyId,
    singleCost,
    tenCost,
    pityCount,
    maxPity,
    sparkPt,
    rates: Object.freeze(rates),
    ...(stepInfo ? { stepInfo } : {}),
    exchangeItems: Object.freeze(exchangeItems),
    ...(tags && tags.length > 0 ? { tags: Object.freeze(tags) } : {}),
  })
}

export function sanitizeGachaPullItem(raw: unknown): GachaPullItem | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const itemId = cleanText(obj.itemId ?? obj.id, 128)
  const rarity = cleanText(obj.rarity, 32)
  const label = cleanText(obj.label ?? obj.name, 160)
  if (!itemId || !rarity || !label) return undefined
  const unitId = cleanText(obj.unitId, 128)
  const convertedPt = cleanInt(obj.convertedPt)
  return Object.freeze({
    itemId,
    ...(unitId ? { unitId } : {}),
    rarity,
    label,
    ...(obj.isNew === true ? { isNew: true } : {}),
    ...(obj.featured === true ? { featured: true } : {}),
    ...(convertedPt !== undefined && convertedPt >= 0 ? { convertedPt } : {}),
  })
}

export function sanitizeGachaHistoryEntry(raw: unknown): GachaHistoryEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const entryId = cleanText(obj.entryId ?? obj.id, 128)
  const poolId = cleanText(obj.poolId, 128)
  if (!entryId || !poolId) return undefined
  const kind: 'draw' | 'exchange' = obj.kind === 'exchange' ? 'exchange' : 'draw'
  const draws = Array.isArray(obj.draws)
    ? obj.draws.map(sanitizeGachaPullItem).filter((d): d is GachaPullItem => Boolean(d)).slice(0, 20)
    : []
  const exchangedItemId = cleanText(obj.exchangedItemId, 128)
  const drawnAt = Math.max(0, cleanInt(obj.drawnAt ?? obj.at) ?? 0)
  return Object.freeze({
    entryId,
    poolId,
    kind,
    draws: Object.freeze(draws),
    ...(exchangedItemId ? { exchangedItemId } : {}),
    drawnAt,
  })
}

export function sanitizePaymentProduct(
  raw: unknown,
  options: { readonly allowLoopbackHttp?: boolean } = {},
): PaymentProduct | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const productId = cleanText(obj.productId ?? obj.id, 128)
  const title = cleanText(obj.title ?? obj.name, 200)
  const priceMinor = cleanInt(obj.priceMinor)
  const grantItemId = cleanText(obj.grantItemId, 128)
  const grantAmount = cleanInt(obj.grantAmount)
  if (!productId || !title || priceMinor === undefined || priceMinor < 0 || !grantItemId || grantAmount === undefined || grantAmount <= 0) {
    return undefined
  }
  const description = cleanText(obj.description, 500)
  const currency = (cleanText(obj.currency, 16) ?? 'CNY').toUpperCase()
  const displayPrice = cleanText(obj.displayPrice, 64) ?? `${(priceMinor / 100).toFixed(2)} ${currency}`
  const bonusAmount = cleanInt(obj.bonusAmount)
  const iconUrl = sanitizeSafePublicUrl(obj.iconUrl, options.allowLoopbackHttp === true)
  const limitPerAccount = cleanInt(obj.limitPerAccount)
  const purchasedCount = cleanInt(obj.purchasedCount)
  return Object.freeze({
    productId,
    title,
    ...(description ? { description } : {}),
    priceMinor,
    currency,
    displayPrice,
    grantItemId,
    grantAmount,
    ...(bonusAmount !== undefined && bonusAmount >= 0 ? { bonusAmount } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(limitPerAccount !== undefined && limitPerAccount >= 0 ? { limitPerAccount } : {}),
    ...(purchasedCount !== undefined && purchasedCount >= 0 ? { purchasedCount } : {}),
  })
}

export function sanitizePaymentBalanceEntry(raw: unknown): PaymentBalanceEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const currencyId = cleanText(obj.currencyId ?? obj.id, 64)
  const amount = cleanInt(obj.amount)
  if (!currencyId || amount === undefined || amount < 0) return undefined
  const label = cleanText(obj.label, 128)
  return Object.freeze({
    currencyId,
    amount,
    ...(label ? { label } : {}),
  })
}

export function sanitizePaymentOrderSummary(
  raw: unknown,
  options: { readonly allowLoopbackHttp?: boolean; readonly nowMs?: number } = {},
): PaymentOrderSummary | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const orderId = cleanText(obj.orderId ?? obj.id, 128)
  const productId = cleanText(obj.productId, 128)
  if (!orderId || !productId) return undefined
  const statusRaw = typeof obj.status === 'string' && VALID_ORDER_STATUS.has(obj.status) ? obj.status : 'created'
  const priceMinor = Math.max(0, cleanInt(obj.priceMinor) ?? 0)
  const currency = (cleanText(obj.currency, 16) ?? 'CNY').toUpperCase()
  const providerName = cleanText(obj.providerName ?? obj.provider, 64)
  const checkoutUrl = sanitizeSafePublicUrl(obj.checkoutUrl, options.allowLoopbackHttp === true)
  const serverReceiptId = cleanText(obj.serverReceiptId, 128)
  const channelKind = typeof obj.channelKind === 'string' && VALID_CHANNEL_KINDS.has(obj.channelKind)
    ? (obj.channelKind as PaymentChannelKind)
    : undefined
  const failureReason = cleanText(obj.failureReason, 300)
  const fallbackNow = options.nowMs ?? Date.now()
  const createdAt = Math.max(0, cleanInt(obj.createdAt) ?? fallbackNow)
  const updatedAt = Math.max(createdAt, cleanInt(obj.updatedAt) ?? createdAt)
  return Object.freeze({
    orderId,
    productId,
    status: statusRaw as PaymentOrderStatus,
    priceMinor,
    currency,
    ...(providerName ? { providerName } : {}),
    ...(checkoutUrl ? { checkoutUrl } : {}),
    ...(serverReceiptId ? { serverReceiptId } : {}),
    ...(channelKind ? { channelKind } : {}),
    ...(failureReason ? { failureReason } : {}),
    createdAt,
    updatedAt,
  })
}
