// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 大插件（online@1）双端共享类型与脱敏边界（设计文稿 §18 Online、§32.2、TBD 12／13，doc-v1.129.0）。
//
// 严格约束：
// - 会话令牌、刷新令牌、账号密码、引继密码与实名证件号一律不得出现在 AccountSessionSummary、RealnameStatus、
//   AccountLoginEvent 或任何扩展单元可读的返回值中；
// - 本模块只放纯类型与脱敏工具，不依赖 Node／Tauri／DOM／src/core。

import type { SerializedOnlineError } from './online-errors'

export const ONLINE_PROTOCOL_VERSION = 1 as const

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
  /** 公开非鉴权请求（如线路探测 GET /v1/routes、签名清单与热更新清单）。 */
  send(req: OnlineWireRequest): Promise<OnlineWireResponse>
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
