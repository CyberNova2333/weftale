// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Author 运营后台（ops:console）独立开放 REST/JSON v1 协议、集中错误码、Online-v1 离线生成与强校验（设计文稿 §18 Author、§32.2、§32.3，doc-v1.142.0）。
//
// 严格约束：
// - 本模块仅由 Author 大插件（dist-editor/）及编辑器测试使用，严禁进入游戏运行时（dist/）；
// - 不引入 Node／Tauri／DOM／src/core／src/host／src/boot 依赖；
// - 强守卫（§14.5）：热更新清单严禁触及大插件、RPM、内置包或安全关键 UI，违例一律以 HOTFIX_FORBIDDEN_TARGET 拒绝；
// - 凭据隔离：所有载荷、配置模板与请求构造绝不包含或写入任何密码、会话令牌、支付秘钥或私钥。

import { parseHotfixManifest } from './hotfix-guard'
import { OnlineError } from './online-errors'
import {
  buildEndpointUrl,
  createOnlineNonce,
  parseRetryAfterSec,
  readHeaderCaseInsensitive,
  sanitizeCustomHeaders,
  stripCredentialKeys,
  stripPaymentCredentialKeys,
  validateEndpointUrl,
} from './online-protocol'
import {
  sanitizeGachaPool,
  sanitizeLiveopsAnnouncement,
  sanitizeLiveopsEvent,
  sanitizeMailItem,
  sanitizePaymentProduct,
  type GachaPoolEntry,
  type HotfixManifest,
  type LiveopsAnnouncement,
  type LiveopsEventItem,
  type LiveopsMailItem,
  type OnlineVaultIsolation,
  type PaymentProduct,
} from './online-types'
import type { Rpm } from './rpm'

export const OPS_PROTOCOL_VERSION = 1 as const

export const OPS_ERROR_CODES = [
  'OPS_PAYLOAD_INVALID',
  'OPS_TRANSPORT_UNCONFIGURED',
  'OPS_TRANSPORT_FORBIDDEN',
  'OPS_UNAUTHORIZED',
  'OPS_RATE_LIMIT_EXCEEDED',
  'OPS_PROTOCOL_VERSION_UNSUPPORTED',
  'OPS_ENDPOINT_INVALID',
  'OPS_SERVER_ERROR',
  'OPS_TIMEOUT',
  'HOTFIX_FORBIDDEN_TARGET',
  'HOTFIX_MANIFEST_INVALID',
] as const

export type OpsErrorCode = (typeof OPS_ERROR_CODES)[number]

export interface OpsErrorSpec {
  readonly code: OpsErrorCode
  readonly defaultStatus: number
  readonly retryable: boolean
  readonly message: string
}

const OPS_CODE_SET: ReadonlySet<string> = new Set(OPS_ERROR_CODES)

export const isOpsErrorCode = (value: unknown): value is OpsErrorCode =>
  typeof value === 'string' && OPS_CODE_SET.has(value)

export const OPS_ERROR_REGISTRY: Readonly<Record<OpsErrorCode, OpsErrorSpec>> = Object.freeze({
  OPS_PAYLOAD_INVALID: Object.freeze({
    code: 'OPS_PAYLOAD_INVALID',
    defaultStatus: 422,
    retryable: false,
    message: '运营配置载荷校验未通过，请按字段提示修正后再导出或发布',
  }),
  OPS_TRANSPORT_UNCONFIGURED: Object.freeze({
    code: 'OPS_TRANSPORT_UNCONFIGURED',
    defaultStatus: 0,
    retryable: false,
    message: '尚未接入受控远端传输适配器，请先使用离线 Online-v1 校验与导出或由宿主注入适配器',
  }),
  OPS_TRANSPORT_FORBIDDEN: Object.freeze({
    code: 'OPS_TRANSPORT_FORBIDDEN',
    defaultStatus: 403,
    retryable: false,
    message: '运营传输适配器地址或配置不符合安全边界，已拒绝接入或请求',
  }),
  OPS_UNAUTHORIZED: Object.freeze({
    code: 'OPS_UNAUTHORIZED',
    defaultStatus: 401,
    retryable: false,
    message: '运营后台服务端拒绝认证或权限不足，请检查受控适配器或宿主凭据',
  }),
  OPS_RATE_LIMIT_EXCEEDED: Object.freeze({
    code: 'OPS_RATE_LIMIT_EXCEEDED',
    defaultStatus: 429,
    retryable: true,
    message: '运营接口请求过于频繁，请按 Retry-After 退避后重试',
  }),
  OPS_PROTOCOL_VERSION_UNSUPPORTED: Object.freeze({
    code: 'OPS_PROTOCOL_VERSION_UNSUPPORTED',
    defaultStatus: 426,
    retryable: false,
    message: '运营服务端协议版本与当前客户端（v1）不兼容',
  }),
  OPS_ENDPOINT_INVALID: Object.freeze({
    code: 'OPS_ENDPOINT_INVALID',
    defaultStatus: 0,
    retryable: false,
    message: '运营端点地址不符合安全要求（须为 https，调试模式允许本机回环 http，禁止内嵌凭据）',
  }),
  OPS_SERVER_ERROR: Object.freeze({
    code: 'OPS_SERVER_ERROR',
    defaultStatus: 500,
    retryable: true,
    message: '运营后端服务暂不可用或网络不可达，离线导出功能照常可用',
  }),
  OPS_TIMEOUT: Object.freeze({
    code: 'OPS_TIMEOUT',
    defaultStatus: 504,
    retryable: true,
    message: '运营后端请求超时，可检查线路后重试',
  }),
  HOTFIX_FORBIDDEN_TARGET: Object.freeze({
    code: 'HOTFIX_FORBIDDEN_TARGET',
    defaultStatus: 403,
    retryable: false,
    message: '禁止热更新目标：热更新只能覆盖四类可变单元或分发包，严禁触及大插件、RPM、内置包或保留路径',
  }),
  HOTFIX_MANIFEST_INVALID: Object.freeze({
    code: 'HOTFIX_MANIFEST_INVALID',
    defaultStatus: 422,
    retryable: false,
    message: '热更新清单格式或字段校验失败',
  }),
})

export interface OpsErrorOptions {
  readonly status?: number
  readonly retryAfterSec?: number
  readonly endpointId?: string
  readonly retryable?: boolean
  readonly issues?: readonly string[]
}

export class OpsError extends Error {
  readonly code: OpsErrorCode
  readonly status: number
  readonly retryAfterSec?: number
  readonly endpointId?: string
  readonly retryable: boolean
  readonly issues?: readonly string[]

  constructor(code: OpsErrorCode, message?: string, options: OpsErrorOptions = {}) {
    const spec = OPS_ERROR_REGISTRY[code]
    super(message && message.trim() ? message.trim() : spec.message)
    this.name = 'OpsError'
    this.code = code
    this.status = options.status ?? spec.defaultStatus
    this.retryable = options.retryable ?? spec.retryable
    if (options.retryAfterSec !== undefined && Number.isFinite(options.retryAfterSec) && options.retryAfterSec >= 0) {
      this.retryAfterSec = Math.floor(options.retryAfterSec)
    }
    if (options.endpointId) this.endpointId = options.endpointId
    if (options.issues && options.issues.length > 0) this.issues = Object.freeze([...options.issues])
  }
}

export type OpsEndpointId =
  | 'ops.status'
  | 'ops.hotfix.publish'
  | 'ops.liveops.schedule.publish'
  | 'ops.liveops.announcements.publish'
  | 'ops.liveops.mail.publish'
  | 'ops.gacha.pools.publish'
  | 'ops.payment.products.publish'
  | 'ops.audit.list'

export interface OpsEndpointSpec {
  readonly id: OpsEndpointId
  readonly method: 'GET' | 'POST'
  readonly path: string
  readonly idempotent: boolean
  readonly maxRetries: number
  readonly baseBackoffMs: number
  readonly requiresAuth: boolean
  readonly usesIdempotencyKey: boolean
  readonly introducedVersion: number
  readonly compatibleRange: string
  readonly defaultTimeoutMs: number
}

const getSpec = (id: OpsEndpointId, path: string): OpsEndpointSpec => Object.freeze({
  id,
  method: 'GET',
  path,
  idempotent: true,
  maxRetries: 2,
  baseBackoffMs: 300,
  requiresAuth: true,
  usesIdempotencyKey: false,
  introducedVersion: 1,
  compatibleRange: '^1',
  defaultTimeoutMs: 10_000,
})

const postSpec = (id: OpsEndpointId, path: string): OpsEndpointSpec => Object.freeze({
  id,
  method: 'POST',
  path,
  idempotent: true,
  maxRetries: 0,
  baseBackoffMs: 0,
  requiresAuth: true,
  usesIdempotencyKey: true,
  introducedVersion: 1,
  compatibleRange: '^1',
  defaultTimeoutMs: 15_000,
})

/** Author ops:console 开放 REST/JSON v1 全部 8 条端点声明表（与设计文稿 §32.3 严格对齐）。 */
export const OPS_ENDPOINTS: Readonly<Record<OpsEndpointId, OpsEndpointSpec>> = Object.freeze({
  'ops.status': getSpec('ops.status', '/v1/ops/status'),
  'ops.audit.list': getSpec('ops.audit.list', '/v1/ops/audit'),
  'ops.hotfix.publish': postSpec('ops.hotfix.publish', '/v1/ops/hotfix/manifest'),
  'ops.liveops.schedule.publish': postSpec('ops.liveops.schedule.publish', '/v1/ops/liveops/schedule'),
  'ops.liveops.announcements.publish': postSpec('ops.liveops.announcements.publish', '/v1/ops/liveops/announcements'),
  'ops.liveops.mail.publish': postSpec('ops.liveops.mail.publish', '/v1/ops/liveops/mail'),
  'ops.gacha.pools.publish': postSpec('ops.gacha.pools.publish', '/v1/ops/gacha/pools'),
  'ops.payment.products.publish': postSpec('ops.payment.products.publish', '/v1/ops/payment/products'),
})

export const OPS_PAYLOAD_KINDS = [
  'hotfix-manifest',
  'liveops-schedule',
  'liveops-announcements',
  'liveops-mail',
  'gacha-pools',
  'payment-products',
] as const

export type OpsPayloadKind = (typeof OPS_PAYLOAD_KINDS)[number]

export interface OpsWireRequest {
  readonly endpointId: OpsEndpointId
  readonly method: 'GET' | 'POST'
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: unknown
  readonly timeoutMs: number
  readonly idempotencyKey?: string
}

export interface OpsWireResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

export interface OpsTransport {
  readonly name: string
  readonly label?: string
  readonly baseUrl: string
  readonly isolation?: OnlineVaultIsolation
  send(req: OpsWireRequest): Promise<OpsWireResponse>
}

export interface OpsTransportSummary {
  readonly name: string
  readonly label: string
  readonly baseUrl: string
  readonly isolation: OnlineVaultIsolation
}

export interface OpsSchedulePayload {
  readonly events: readonly Omit<LiveopsEventItem, 'status'>[]
}

export interface OpsAnnouncementsPayload {
  readonly announcements: readonly LiveopsAnnouncement[]
}

export interface OpsMailTemplateItem {
  readonly mailId: string
  readonly title: string
  readonly body: string
  readonly sender?: string
  readonly sentAt: number
  readonly expiresAt?: number
  readonly attachments: readonly LiveopsMailItem['attachments'][number][]
}

export interface OpsMailPayload {
  readonly mails: readonly OpsMailTemplateItem[]
}

export interface OpsGachaPoolsPayload {
  readonly pools: readonly Omit<GachaPoolEntry, 'active'>[]
}

export interface OpsPaymentProductsPayload {
  readonly products: readonly PaymentProduct[]
}

export type OpsNormalizedPayloadMap = {
  'hotfix-manifest': HotfixManifest
  'liveops-schedule': OpsSchedulePayload
  'liveops-announcements': OpsAnnouncementsPayload
  'liveops-mail': OpsMailPayload
  'gacha-pools': OpsGachaPoolsPayload
  'payment-products': OpsPaymentProductsPayload
}

export type OpsValidationResult<K extends OpsPayloadKind = OpsPayloadKind> =
  | {
    readonly ok: true
    readonly kind: K
    readonly endpointPath: string
    readonly normalized: OpsNormalizedPayloadMap[K]
    readonly summary: string
  }
  | {
    readonly ok: false
    readonly kind: K
    readonly endpointPath: string
    readonly code: OpsErrorCode
    readonly issues: readonly string[]
  }

export interface OpsValidateOptions {
  readonly allowLoopbackHttp?: boolean
  readonly rpm?: Rpm
  readonly nowMs?: number
}

const VALID_POOL_KINDS: ReadonlySet<string> = new Set(['limited', 'standard', 'stepup', 'starter', 'support'])
const CURRENCY_CODE_RE = /^[A-Z]{3,16}$/
const FORBIDDEN_SECRET_KEY_NORMALIZED: ReadonlySet<string> = new Set([
  'password',
  'passwd',
  'passphrase',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'secret',
  'apikey',
  'xapikey',
  'authorization',
  'cookie',
  'privatekey',
  'clientsecret',
  'callbacksecret',
  'webhooksecret',
  'providertoken',
  'providersignature',
  'receiptraw',
  'callbackpayload',
  'sessiontoken',
  'sessionsecret',
  'sessionid',
  'operatortoken',
  'bearer',
  'jwt',
  'hmackey',
  'signingkey',
  'signingsecret',
  'authkey',
  'credentials',
])
const FORBIDDEN_SECRET_KEY_SUBSTRING = /(?:password|passwd|passphrase|secret|apikey|token|authorization|cookie|privatekey|hmackey|signingkey|authkey|credentials|sessionid|jwt|bearer)/i
const FORBIDDEN_SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /^[a-z][a-z0-9+.-]*:\/\/[^/\s@]+:[^/\s@]+@/i,
  /[?&](?:access_?token|refresh_?token|id_?token|token|secret|api_?key|password|passwd|sig|signature|auth|jwt|session_?id)=/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
]
const PROTO_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
  }
  return value
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

function hasForbiddenSecretValue(value: string): boolean {
  for (const pattern of FORBIDDEN_SECRET_VALUE_PATTERNS) {
    if (pattern.test(value)) return true
  }
  return false
}

/** 递归检测任何配置载荷中是否混入密码、令牌、JWT、HMAC 密钥、URL 查询凭据或私钥等禁止入页敏感信息（M-9）。 */
export function findForbiddenSecretPaths(value: unknown, prefix = '$', depth = 0): string[] {
  if (depth > 32) return []
  if (typeof value === 'string') {
    return hasForbiddenSecretValue(value) ? [prefix] : []
  }
  if (!value || typeof value !== 'object') return []
  const found: string[] = []
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      found.push(...findForbiddenSecretPaths(value[i], `${prefix}[${i}]`, depth + 1))
      if (found.length >= 16) break
    }
    return found
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (PROTO_KEYS.has(key)) {
      found.push(`${prefix}.${key}`)
      continue
    }
    const normalizedKey = key.replace(/[-_]/g, '').toLowerCase()
    if (FORBIDDEN_SECRET_KEY_NORMALIZED.has(normalizedKey) || FORBIDDEN_SECRET_KEY_SUBSTRING.test(normalizedKey)) {
      found.push(`${prefix}.${key}`)
    }
    const child = (value as Record<string, unknown>)[key]
    found.push(...findForbiddenSecretPaths(child, `${prefix}.${key}`, depth + 1))
    if (found.length >= 16) break
  }
  return found
}

function checkUrlField(
  rawUrl: unknown,
  fieldLabel: string,
  options: OpsValidateOptions,
  issues: string[],
): string | undefined {
  if (rawUrl === undefined) return undefined
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    issues.push(`${fieldLabel} 必须是非空 URL 字符串`)
    return undefined
  }
  try {
    return validateEndpointUrl(rawUrl.trim(), { allowLoopbackHttp: options.allowLoopbackHttp }).href
  } catch (error) {
    issues.push(`${fieldLabel} 非法：${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

function checkIntRange(
  raw: unknown,
  fieldLabel: string,
  min: number,
  max: number,
  issues: string[],
): number | undefined {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    issues.push(`${fieldLabel} 必须是 [${min}, ${max}] 内的整数`)
    return undefined
  }
  return raw
}

function checkRequiredString(raw: unknown, fieldLabel: string, maxLen: number, issues: string[]): string | undefined {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > maxLen) {
    issues.push(`${fieldLabel} 必须是 1..${maxLen} 字符的非空字符串`)
    return undefined
  }
  return raw.trim()
}

function checkOptionalString(raw: unknown, fieldLabel: string, maxLen: number, issues: string[]): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') {
    issues.push(`${fieldLabel} 必须是字符串`)
    return undefined
  }
  const trimmed = raw.trim()
  if (trimmed.length > maxLen) {
    issues.push(`${fieldLabel} 不得超过 ${maxLen} 字符`)
    return undefined
  }
  return trimmed || undefined
}

function checkStringArray(raw: unknown, fieldLabel: string, maxItems: number, maxLen: number, issues: string[]): string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length > maxItems) {
    issues.push(`${fieldLabel} 必须是长度不超过 ${maxItems} 的字符串数组`)
    return undefined
  }
  const out: string[] = []
  for (let i = 0; i < raw.length; i++) {
    const s = checkRequiredString(raw[i], `${fieldLabel}[${i}]`, maxLen, issues)
    if (s) out.push(s)
  }
  return out
}

const TARGET_ENDPOINT_BY_KIND: Readonly<Record<OpsPayloadKind, string>> = Object.freeze({
  'hotfix-manifest': '/v1/hotfix/manifest',
  'liveops-schedule': '/v1/liveops/schedule',
  'liveops-announcements': '/v1/liveops/announcements',
  'liveops-mail': '/v1/liveops/mail',
  'gacha-pools': '/v1/gacha/pools',
  'payment-products': '/v1/payment/products',
})

function failValidation<K extends OpsPayloadKind>(
  kind: K,
  code: OpsErrorCode,
  issues: readonly string[],
): OpsValidationResult<K> {
  return deepFreeze({
    ok: false as const,
    kind,
    endpointPath: TARGET_ENDPOINT_BY_KIND[kind],
    code,
    issues: [...issues],
  })
}

function okValidation<K extends OpsPayloadKind>(
  kind: K,
  normalized: OpsNormalizedPayloadMap[K],
  summary: string,
): OpsValidationResult<K> {
  return deepFreeze({
    ok: true as const,
    kind,
    endpointPath: TARGET_ENDPOINT_BY_KIND[kind],
    normalized,
    summary,
  })
}

function validateHotfixPayload(raw: unknown, options: OpsValidateOptions): OpsValidationResult<'hotfix-manifest'> {
  try {
    const parsed = parseHotfixManifest(raw, { allowLoopbackHttp: options.allowLoopbackHttp, rpm: options.rpm })
    if (parsed.rejected.length > 0) {
      const hasForbidden = parsed.rejected.some((r) => r.code === 'HOTFIX_FORBIDDEN_TARGET')
      const issues = parsed.rejected.map((r) => `[${r.code}] ${r.id}@${r.version}：${r.message}`)
      return failValidation('hotfix-manifest', hasForbidden ? 'HOTFIX_FORBIDDEN_TARGET' : 'HOTFIX_MANIFEST_INVALID', issues)
    }
    return okValidation(
      'hotfix-manifest',
      parsed.manifest,
      `热更新清单 ${parsed.manifest.releaseId}（${parsed.manifest.packages.length} 个合法可变包）`,
    )
  } catch (error) {
    if (error instanceof OnlineError && error.code === 'HOTFIX_FORBIDDEN_TARGET') {
      return failValidation('hotfix-manifest', 'HOTFIX_FORBIDDEN_TARGET', [error.message])
    }
    return failValidation(
      'hotfix-manifest',
      'HOTFIX_MANIFEST_INVALID',
      [error instanceof Error ? error.message : '热更新清单格式无效'],
    )
  }
}

function validateSchedulePayload(raw: unknown, options: OpsValidateOptions): OpsValidationResult<'liveops-schedule'> {
  if (!isPlainRecord(raw)) return failValidation('liveops-schedule', 'OPS_PAYLOAD_INVALID', ['活动日程顶层必须是 JSON 对象'])
  const rawEvents = raw.events
  if (!Array.isArray(rawEvents) || rawEvents.length > 128) {
    return failValidation('liveops-schedule', 'OPS_PAYLOAD_INVALID', ['events 必须是长度不超过 128 的数组'])
  }
  const issues: string[] = []
  const seen = new Set<string>()
  const events: Omit<LiveopsEventItem, 'status'>[] = []
  for (let i = 0; i < rawEvents.length; i++) {
    const item = rawEvents[i]
    if (!isPlainRecord(item)) {
      issues.push(`events[${i}] 必须是对象`)
      continue
    }
    const id = checkRequiredString(item.id, `events[${i}].id`, 128, issues)
    if (id) {
      if (seen.has(id)) issues.push(`events[${i}].id 重复：${id}`)
      seen.add(id)
    }
    const title = checkRequiredString(item.title, `events[${i}].title`, 200, issues)
    const startAt = checkIntRange(item.startAt, `events[${i}].startAt`, 0, Number.MAX_SAFE_INTEGER, issues)
    const endAt = checkIntRange(item.endAt, `events[${i}].endAt`, 0, Number.MAX_SAFE_INTEGER, issues)
    if (startAt !== undefined && endAt !== undefined && endAt <= startAt) {
      issues.push(`events[${i}].endAt（${endAt}）必须严格大于 startAt（${startAt}）`)
    }
    const bannerUrl = checkUrlField(item.bannerUrl, `events[${i}].bannerUrl`, options, issues)
    const kind = checkOptionalString(item.kind, `events[${i}].kind`, 64, issues)
    const summary = checkOptionalString(item.summary, `events[${i}].summary`, 1000, issues)
    const unitId = checkOptionalString(item.unitId, `events[${i}].unitId`, 128, issues)
    const tags = checkStringArray(item.tags, `events[${i}].tags`, 12, 48, issues)
    const sanitized = sanitizeLiveopsEvent(item, { allowLoopbackHttp: options.allowLoopbackHttp, nowMs: options.nowMs })
    if (!sanitized && id && title && startAt !== undefined && endAt !== undefined && endAt > startAt) {
      issues.push(`events[${i}] 无法通过 Online-v1 活动清洗规则`)
    }
    if (id && title && startAt !== undefined && endAt !== undefined && endAt > startAt) {
      events.push({
        id,
        title,
        ...(kind ? { kind } : {}),
        ...(summary ? { summary } : {}),
        startAt,
        endAt,
        ...(bannerUrl ? { bannerUrl } : {}),
        ...(unitId ? { unitId } : {}),
        ...(tags && tags.length > 0 ? { tags } : {}),
      })
    }
  }
  if (issues.length > 0) return failValidation('liveops-schedule', 'OPS_PAYLOAD_INVALID', issues)
  return okValidation('liveops-schedule', { events }, `活动日程（${events.length} 项活动）`)
}

function validateAnnouncementsPayload(raw: unknown, options: OpsValidateOptions): OpsValidationResult<'liveops-announcements'> {
  if (!isPlainRecord(raw)) return failValidation('liveops-announcements', 'OPS_PAYLOAD_INVALID', ['公告配置顶层必须是 JSON 对象'])
  const rawList = raw.announcements
  if (!Array.isArray(rawList) || rawList.length > 128) {
    return failValidation('liveops-announcements', 'OPS_PAYLOAD_INVALID', ['announcements 必须是长度不超过 128 的数组'])
  }
  const issues: string[] = []
  const seen = new Set<string>()
  const announcements: LiveopsAnnouncement[] = []
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i]
    if (!isPlainRecord(item)) {
      issues.push(`announcements[${i}] 必须是对象`)
      continue
    }
    const id = checkRequiredString(item.id, `announcements[${i}].id`, 128, issues)
    if (id) {
      if (seen.has(id)) issues.push(`announcements[${i}].id 重复：${id}`)
      seen.add(id)
    }
    const title = checkRequiredString(item.title, `announcements[${i}].title`, 200, issues)
    if (typeof item.body !== 'string' || item.body.length > 8000) {
      issues.push(`announcements[${i}].body 必须是长度不超过 8000 的字符串`)
    }
    const publishedAt = checkIntRange(item.publishedAt, `announcements[${i}].publishedAt`, 0, Number.MAX_SAFE_INTEGER, issues)
    if (item.pinned !== undefined && typeof item.pinned !== 'boolean') {
      issues.push(`announcements[${i}].pinned 必须是布尔值`)
    }
    const category = checkOptionalString(item.category, `announcements[${i}].category`, 64, issues)
    const url = checkUrlField(item.url, `announcements[${i}].url`, options, issues)
    const sanitized = sanitizeLiveopsAnnouncement(item, { allowLoopbackHttp: options.allowLoopbackHttp })
    if (!sanitized && id && title && typeof item.body === 'string') {
      issues.push(`announcements[${i}] 无法通过 Online-v1 公告清洗规则`)
    }
    if (id && title && typeof item.body === 'string' && publishedAt !== undefined && sanitized) {
      announcements.push({
        id,
        title,
        body: item.body.trim(),
        ...(category ? { category } : {}),
        publishedAt,
        pinned: item.pinned === true,
        ...(url ? { url } : {}),
        read: false,
      })
    }
  }
  if (issues.length > 0) return failValidation('liveops-announcements', 'OPS_PAYLOAD_INVALID', issues)
  return okValidation('liveops-announcements', { announcements }, `运营公告（${announcements.length} 条）`)
}

function validateMailPayload(raw: unknown): OpsValidationResult<'liveops-mail'> {
  if (!isPlainRecord(raw)) return failValidation('liveops-mail', 'OPS_PAYLOAD_INVALID', ['邮件配置顶层必须是 JSON 对象'])
  const rawMails = raw.mails
  if (!Array.isArray(rawMails) || rawMails.length > 128) {
    return failValidation('liveops-mail', 'OPS_PAYLOAD_INVALID', ['mails 必须是长度不超过 128 的数组'])
  }
  const issues: string[] = []
  const seen = new Set<string>()
  const mails: OpsMailTemplateItem[] = []
  for (let i = 0; i < rawMails.length; i++) {
    const item = rawMails[i]
    if (!isPlainRecord(item)) {
      issues.push(`mails[${i}] 必须是对象`)
      continue
    }
    const mailId = checkRequiredString(item.mailId, `mails[${i}].mailId`, 128, issues)
    if (mailId) {
      if (seen.has(mailId)) issues.push(`mails[${i}].mailId 重复：${mailId}`)
      seen.add(mailId)
    }
    const title = checkRequiredString(item.title, `mails[${i}].title`, 200, issues)
    if (typeof item.body !== 'string' || item.body.length > 8000) {
      issues.push(`mails[${i}].body 必须是长度不超过 8000 的字符串`)
    }
    const sender = checkOptionalString(item.sender, `mails[${i}].sender`, 128, issues)
    const sentAt = checkIntRange(item.sentAt, `mails[${i}].sentAt`, 0, Number.MAX_SAFE_INTEGER, issues)
    let expiresAt: number | undefined
    if (item.expiresAt !== undefined) {
      expiresAt = checkIntRange(item.expiresAt, `mails[${i}].expiresAt`, 0, Number.MAX_SAFE_INTEGER, issues)
      if (sentAt !== undefined && expiresAt !== undefined && expiresAt <= sentAt) {
        issues.push(`mails[${i}].expiresAt（${expiresAt}）必须严格大于 sentAt（${sentAt}）`)
      }
    }
    const attachments: OpsMailTemplateItem['attachments'][number][] = []
    if (item.attachments !== undefined) {
      if (!Array.isArray(item.attachments) || item.attachments.length > 32) {
        issues.push(`mails[${i}].attachments 必须是长度不超过 32 的数组`)
      } else {
        for (let j = 0; j < item.attachments.length; j++) {
          const att = item.attachments[j]
          if (!isPlainRecord(att)) {
            issues.push(`mails[${i}].attachments[${j}] 必须是对象`)
            continue
          }
          const itemId = checkRequiredString(att.itemId, `mails[${i}].attachments[${j}].itemId`, 128, issues)
          const kind = checkRequiredString(att.kind, `mails[${i}].attachments[${j}].kind`, 64, issues)
          const amount = checkIntRange(att.amount, `mails[${i}].attachments[${j}].amount`, 1, Number.MAX_SAFE_INTEGER, issues)
          const label = checkOptionalString(att.label, `mails[${i}].attachments[${j}].label`, 128, issues)
          if (itemId && kind && amount !== undefined) {
            attachments.push({ itemId, kind, amount, ...(label ? { label } : {}) })
          }
        }
      }
    }
    if (mailId && title && typeof item.body === 'string' && sentAt !== undefined) {
      const normalizedItem: OpsMailTemplateItem = {
        mailId,
        title,
        body: item.body.trim(),
        ...(sender ? { sender } : {}),
        sentAt,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        attachments,
      }
      if (!sanitizeMailItem(normalizedItem)) {
        issues.push(`mails[${i}] 无法通过 Online-v1 邮件清洗规则`)
      } else {
        mails.push(normalizedItem)
      }
    }
  }
  if (issues.length > 0) return failValidation('liveops-mail', 'OPS_PAYLOAD_INVALID', issues)
  return okValidation('liveops-mail', { mails }, `运营邮件模板（${mails.length} 封）`)
}

function validateGachaPoolsPayload(raw: unknown, options: OpsValidateOptions): OpsValidationResult<'gacha-pools'> {
  if (!isPlainRecord(raw)) return failValidation('gacha-pools', 'OPS_PAYLOAD_INVALID', ['扭蛋卡池顶层必须是 JSON 对象'])
  const rawPools = raw.pools
  if (!Array.isArray(rawPools) || rawPools.length > 128) {
    return failValidation('gacha-pools', 'OPS_PAYLOAD_INVALID', ['pools 必须是长度不超过 128 的数组'])
  }
  const issues: string[] = []
  const seen = new Set<string>()
  const pools: Omit<GachaPoolEntry, 'active'>[] = []
  for (let i = 0; i < rawPools.length; i++) {
    const item = rawPools[i]
    if (!isPlainRecord(item)) {
      issues.push(`pools[${i}] 必须是对象`)
      continue
    }
    const poolId = checkRequiredString(item.poolId, `pools[${i}].poolId`, 128, issues)
    if (poolId) {
      if (seen.has(poolId)) issues.push(`pools[${i}].poolId 重复：${poolId}`)
      seen.add(poolId)
    }
    const title = checkRequiredString(item.title, `pools[${i}].title`, 200, issues)
    const kindRaw = typeof item.kind === 'string' ? item.kind.trim() : ''
    if (!VALID_POOL_KINDS.has(kindRaw)) {
      issues.push(`pools[${i}].kind 非法：${String(item.kind)}`)
    }
    const startAt = checkIntRange(item.startAt, `pools[${i}].startAt`, 0, Number.MAX_SAFE_INTEGER, issues)
    const endAt = checkIntRange(item.endAt, `pools[${i}].endAt`, 0, Number.MAX_SAFE_INTEGER, issues)
    if (startAt !== undefined && endAt !== undefined && endAt <= startAt) {
      issues.push(`pools[${i}].endAt（${endAt}）必须严格大于 startAt（${startAt}）`)
    }
    const currencyId = checkRequiredString(item.currencyId, `pools[${i}].currencyId`, 64, issues)
    const singleCost = checkIntRange(item.singleCost, `pools[${i}].singleCost`, 0, Number.MAX_SAFE_INTEGER, issues)
    const tenCost = checkIntRange(item.tenCost, `pools[${i}].tenCost`, 0, Number.MAX_SAFE_INTEGER, issues)
    const pityCount = item.pityCount !== undefined
      ? checkIntRange(item.pityCount, `pools[${i}].pityCount`, 0, Number.MAX_SAFE_INTEGER, issues)
      : 0
    const maxPity = checkIntRange(item.maxPity, `pools[${i}].maxPity`, 1, Number.MAX_SAFE_INTEGER, issues)
    const sparkPt = item.sparkPt !== undefined
      ? checkIntRange(item.sparkPt, `pools[${i}].sparkPt`, 0, Number.MAX_SAFE_INTEGER, issues)
      : 0
    const summary = checkOptionalString(item.summary, `pools[${i}].summary`, 1000, issues)
    const bannerUrl = checkUrlField(item.bannerUrl, `pools[${i}].bannerUrl`, options, issues)
    const tags = checkStringArray(item.tags, `pools[${i}].tags`, 12, 48, issues)

    const rates: GachaPoolEntry['rates'][number][] = []
    if (!Array.isArray(item.rates) || item.rates.length === 0 || item.rates.length > 16) {
      issues.push(`pools[${i}].rates 必须包含 1..16 个概率档位`)
    } else {
      let sum = 0
      for (let j = 0; j < item.rates.length; j++) {
        const r = item.rates[j]
        if (!isPlainRecord(r)) {
          issues.push(`pools[${i}].rates[${j}] 必须是对象`)
          continue
        }
        const rarity = checkRequiredString(r.rarity, `pools[${i}].rates[${j}].rarity`, 32, issues)
        const rate = typeof r.rate === 'number' && Number.isFinite(r.rate) && r.rate > 0 && r.rate <= 1
          ? r.rate
          : undefined
        if (rate === undefined) issues.push(`pools[${i}].rates[${j}].rate 必须是 (0, 1] 之间的有限数值`)
        else sum += rate
        const label = checkOptionalString(r.label, `pools[${i}].rates[${j}].label`, 128, issues)
        const featuredIds = checkStringArray(r.featuredIds, `pools[${i}].rates[${j}].featuredIds`, 24, 128, issues)
        if (rarity && rate !== undefined) {
          rates.push({
            rarity,
            rate,
            ...(label ? { label } : {}),
            ...(featuredIds && featuredIds.length > 0 ? { featuredIds } : {}),
          })
        }
      }
      if (rates.length === item.rates.length && Math.abs(sum - 1) > 1e-4) {
        issues.push(`pools[${i}].rates 概率总和必须等于 1（当前为 ${sum.toFixed(6)}）`)
      }
    }

    let stepInfo: GachaPoolEntry['stepInfo'] | undefined
    if (item.stepInfo !== undefined) {
      if (!isPlainRecord(item.stepInfo)) {
        issues.push(`pools[${i}].stepInfo 必须是对象`)
      } else {
        const step = checkIntRange(item.stepInfo.step, `pools[${i}].stepInfo.step`, 1, 100, issues)
        const maxStep = checkIntRange(item.stepInfo.maxStep, `pools[${i}].stepInfo.maxStep`, 1, 100, issues)
        if (step !== undefined && maxStep !== undefined && maxStep < step) {
          issues.push(`pools[${i}].stepInfo.maxStep 必须大于或等于 step`)
        }
        const costAmount = checkIntRange(item.stepInfo.costAmount, `pools[${i}].stepInfo.costAmount`, 0, Number.MAX_SAFE_INTEGER, issues)
        const guaranteedRarity = checkOptionalString(item.stepInfo.guaranteedRarity, `pools[${i}].stepInfo.guaranteedRarity`, 32, issues)
        if (step !== undefined && maxStep !== undefined && maxStep >= step && costAmount !== undefined) {
          stepInfo = { step, maxStep, costAmount, ...(guaranteedRarity ? { guaranteedRarity } : {}) }
        }
      }
    }

    const exchangeItems: GachaPoolEntry['exchangeItems'][number][] = []
    if (item.exchangeItems !== undefined) {
      if (!Array.isArray(item.exchangeItems) || item.exchangeItems.length > 32) {
        issues.push(`pools[${i}].exchangeItems 必须是长度不超过 32 的数组`)
      } else {
        const seenExchange = new Set<string>()
        for (let j = 0; j < item.exchangeItems.length; j++) {
          const ex = item.exchangeItems[j]
          if (!isPlainRecord(ex)) {
            issues.push(`pools[${i}].exchangeItems[${j}] 必须是对象`)
            continue
          }
          const itemId = checkRequiredString(ex.itemId, `pools[${i}].exchangeItems[${j}].itemId`, 128, issues)
          if (itemId) {
            if (seenExchange.has(itemId)) issues.push(`pools[${i}].exchangeItems[${j}].itemId 重复：${itemId}`)
            seenExchange.add(itemId)
          }
          const label = checkRequiredString(ex.label, `pools[${i}].exchangeItems[${j}].label`, 160, issues)
          const costPt = checkIntRange(ex.costPt, `pools[${i}].exchangeItems[${j}].costPt`, 0, Number.MAX_SAFE_INTEGER, issues)
          const unitId = checkOptionalString(ex.unitId, `pools[${i}].exchangeItems[${j}].unitId`, 128, issues)
          const limit = ex.limit !== undefined
            ? checkIntRange(ex.limit, `pools[${i}].exchangeItems[${j}].limit`, 0, Number.MAX_SAFE_INTEGER, issues)
            : undefined
          if (itemId && label && costPt !== undefined) {
            exchangeItems.push({
              itemId,
              ...(unitId ? { unitId } : {}),
              label,
              costPt,
              ...(limit !== undefined ? { limit } : {}),
            })
          }
        }
      }
    }

    if (
      poolId && title && VALID_POOL_KINDS.has(kindRaw) && startAt !== undefined && endAt !== undefined && endAt > startAt
      && currencyId && singleCost !== undefined && tenCost !== undefined && pityCount !== undefined && maxPity !== undefined && sparkPt !== undefined
    ) {
      const candidate: Omit<GachaPoolEntry, 'active'> = {
        poolId,
        title,
        kind: kindRaw as GachaPoolEntry['kind'],
        ...(summary ? { summary } : {}),
        ...(bannerUrl ? { bannerUrl } : {}),
        startAt,
        endAt,
        currencyId,
        singleCost,
        tenCost,
        pityCount,
        maxPity,
        sparkPt,
        rates,
        ...(stepInfo ? { stepInfo } : {}),
        exchangeItems,
        ...(tags && tags.length > 0 ? { tags } : {}),
      }
      if (!sanitizeGachaPool(candidate, { allowLoopbackHttp: options.allowLoopbackHttp, nowMs: options.nowMs })) {
        issues.push(`pools[${i}] 无法通过 Online-v1 卡池清洗规则`)
      } else {
        pools.push(candidate)
      }
    }
  }
  if (issues.length > 0) return failValidation('gacha-pools', 'OPS_PAYLOAD_INVALID', issues)
  return okValidation('gacha-pools', { pools }, `扭蛋卡池配置（${pools.length} 个卡池）`)
}

function validatePaymentProductsPayload(raw: unknown, options: OpsValidateOptions): OpsValidationResult<'payment-products'> {
  if (!isPlainRecord(raw)) return failValidation('payment-products', 'OPS_PAYLOAD_INVALID', ['商品目录顶层必须是 JSON 对象'])
  const rawProducts = raw.products
  if (!Array.isArray(rawProducts) || rawProducts.length > 500) {
    return failValidation('payment-products', 'OPS_PAYLOAD_INVALID', ['products 必须是长度不超过 500 的数组'])
  }
  const issues: string[] = []
  const seen = new Set<string>()
  const products: PaymentProduct[] = []
  for (let i = 0; i < rawProducts.length; i++) {
    const item = rawProducts[i]
    if (!isPlainRecord(item)) {
      issues.push(`products[${i}] 必须是对象`)
      continue
    }
    const productId = checkRequiredString(item.productId, `products[${i}].productId`, 128, issues)
    if (productId) {
      if (seen.has(productId)) issues.push(`products[${i}].productId 重复：${productId}`)
      seen.add(productId)
    }
    const title = checkRequiredString(item.title, `products[${i}].title`, 200, issues)
    const description = checkOptionalString(item.description, `products[${i}].description`, 500, issues)
    const priceMinor = checkIntRange(item.priceMinor, `products[${i}].priceMinor`, 0, Number.MAX_SAFE_INTEGER, issues)
    const currencyRaw = checkRequiredString(item.currency, `products[${i}].currency`, 16, issues)
    const currency = currencyRaw?.toUpperCase()
    if (currency && !CURRENCY_CODE_RE.test(currency)) {
      issues.push(`products[${i}].currency 必须是 3..16 位大写币种代码（例如 CNY、USD、JPY）`)
    }
    const displayPrice = checkRequiredString(item.displayPrice, `products[${i}].displayPrice`, 64, issues)
    const grantItemId = checkRequiredString(item.grantItemId, `products[${i}].grantItemId`, 128, issues)
    const grantAmount = checkIntRange(item.grantAmount, `products[${i}].grantAmount`, 1, Number.MAX_SAFE_INTEGER, issues)
    const bonusAmount = item.bonusAmount !== undefined
      ? checkIntRange(item.bonusAmount, `products[${i}].bonusAmount`, 0, Number.MAX_SAFE_INTEGER, issues)
      : undefined
    const limitPerAccount = item.limitPerAccount !== undefined
      ? checkIntRange(item.limitPerAccount, `products[${i}].limitPerAccount`, 0, Number.MAX_SAFE_INTEGER, issues)
      : undefined
    const iconUrl = checkUrlField(item.iconUrl, `products[${i}].iconUrl`, options, issues)

    if (
      productId && title && priceMinor !== undefined && currency && CURRENCY_CODE_RE.test(currency)
      && displayPrice && grantItemId && grantAmount !== undefined
    ) {
      const candidate: PaymentProduct = {
        productId,
        title,
        ...(description ? { description } : {}),
        priceMinor,
        currency,
        displayPrice,
        grantItemId,
        grantAmount,
        ...(bonusAmount !== undefined ? { bonusAmount } : {}),
        ...(iconUrl ? { iconUrl } : {}),
        ...(limitPerAccount !== undefined ? { limitPerAccount } : {}),
      }
      if (!sanitizePaymentProduct(candidate, { allowLoopbackHttp: options.allowLoopbackHttp })) {
        issues.push(`products[${i}] 无法通过 Online-v1 商品清洗规则`)
      } else {
        products.push(candidate)
      }
    }
  }
  if (issues.length > 0) return failValidation('payment-products', 'OPS_PAYLOAD_INVALID', issues)
  return okValidation('payment-products', { products }, `商城商品目录（${products.length} 项商品）`)
}

/** 校验并标准化 6 类 Online-v1 运营配置载荷。所有违例在触网与导出前被明确拦截。 */
export function validateOpsPayload<K extends OpsPayloadKind>(
  kind: K,
  raw: unknown,
  options: OpsValidateOptions = {},
): OpsValidationResult<K> {
  const secretPaths = findForbiddenSecretPaths(raw)
  if (secretPaths.length > 0) {
    return failValidation(
      kind,
      'OPS_PAYLOAD_INVALID',
      secretPaths.map((p) => `禁止在配置载荷中携带敏感凭据字段 ${p}`),
    )
  }
  switch (kind) {
    case 'hotfix-manifest':
      return validateHotfixPayload(raw, options) as OpsValidationResult<K>
    case 'liveops-schedule':
      return validateSchedulePayload(raw, options) as OpsValidationResult<K>
    case 'liveops-announcements':
      return validateAnnouncementsPayload(raw, options) as OpsValidationResult<K>
    case 'liveops-mail':
      return validateMailPayload(raw) as OpsValidationResult<K>
    case 'gacha-pools':
      return validateGachaPoolsPayload(raw, options) as OpsValidationResult<K>
    case 'payment-products':
      return validatePaymentProductsPayload(raw, options) as OpsValidationResult<K>
  }
}

/** 将已通过强校验的配置序列化为标准 Online-v1 离线 JSON；校验不通过抛出对应 OpsError。 */
export function exportOpsPayloadJson<K extends OpsPayloadKind>(
  kind: K,
  raw: unknown,
  options: OpsValidateOptions = {},
): string {
  const result = validateOpsPayload(kind, raw, options)
  if (!result.ok) {
    throw new OpsError(result.code, result.issues.join('；'), { issues: result.issues })
  }
  return `${JSON.stringify(result.normalized, null, 2)}\n`
}

/** 生成中性、开箱即通过校验的 6 类 Online-v1 模板对象（严禁任何凭据或特定作品名）。 */
export function defaultOpsPayload<K extends OpsPayloadKind>(
  kind: K,
  nowMs = Date.now(),
): OpsNormalizedPayloadMap[K] {
  return buildDefaultOpsPayload(kind, nowMs) as OpsNormalizedPayloadMap[K]
}

function buildDefaultOpsPayload(
  kind: OpsPayloadKind,
  nowMs: number,
): OpsNormalizedPayloadMap[OpsPayloadKind] {
  const baseAt = Math.max(0, Math.floor(nowMs))
  const day = 86_400_000
  switch (kind) {
    case 'hotfix-manifest':
      return deepFreeze({
        format: 1 as const,
        releaseId: 'rel-2026-12-01',
        publishedAt: baseAt,
        minFrameworkBuild: '2026.12.01',
        packages: [
          {
            id: 'demo.story.patch',
            version: '1.0.1',
            name: '示例剧情增补包',
            kind: 'datapack' as const,
            format: 'zip' as const,
            url: 'https://cdn.example.invalid/hotfix/demo.story.patch-1.0.1.zip',
            sha256: `sha256:${'a'.repeat(64)}`,
            size: 4096,
            required: false,
            notes: '增量剧情节点修订',
          },
        ],
      })
    case 'liveops-schedule':
      return deepFreeze({
        events: [
          {
            id: 'event.winter.prologue',
            title: '示例季节活动',
            kind: 'story',
            summary: '开放期间可解锁季节章节与活动关卡。',
            startAt: baseAt,
            endAt: baseAt + 14 * day,
            bannerUrl: 'https://cdn.example.invalid/banners/winter-prologue.png',
            unitId: 'demo.story.patch',
            tags: ['seasonal', 'story'],
          },
        ],
      })
    case 'liveops-announcements':
      return deepFreeze({
        announcements: [
          {
            id: 'notice.maintenance.01',
            title: '示例维护与内容更新公告',
            body: '新增示例章节与平衡性调整，详见公告正文。',
            category: 'update',
            publishedAt: baseAt,
            pinned: true,
            url: 'https://news.example.invalid/notices/maintenance-01',
            read: false,
          },
        ],
      })
    case 'liveops-mail':
      return deepFreeze({
        mails: [
          {
            mailId: 'mail.welcome.01',
            title: '示例开服纪念礼',
            body: '感谢参与测试，请领取随信附带的示例道具。',
            sender: '运营团队',
            sentAt: baseAt,
            expiresAt: baseAt + 30 * day,
            attachments: [
              { itemId: 'item.gem.free', kind: 'currency', amount: 300, label: '示例宝石' },
            ],
          },
        ],
      })
    case 'gacha-pools':
      return deepFreeze({
        pools: [
          {
            poolId: 'pool.featured.01',
            title: '示例限定招募卡池',
            kind: 'limited' as const,
            summary: '100 抽保底四星角色。',
            bannerUrl: 'https://cdn.example.invalid/gacha/pool-01.png',
            startAt: baseAt,
            endAt: baseAt + 14 * day,
            currencyId: 'gem',
            singleCost: 25,
            tenCost: 250,
            pityCount: 0,
            maxPity: 100,
            sparkPt: 0,
            rates: [
              { rarity: 'SSR', rate: 0.03, label: '特选角色', featuredIds: ['unit.featured.01'] },
              { rarity: 'SR', rate: 0.17, label: '高阶角色' },
              { rarity: 'R', rate: 0.80, label: '常规角色' },
            ],
            exchangeItems: [
              { itemId: 'unit.featured.01', unitId: 'unit.featured.01', label: '特选角色兑换', costPt: 200, limit: 1 },
            ],
            tags: ['featured'],
          },
        ],
      })
    case 'payment-products':
      return deepFreeze({
        products: [
          {
            productId: 'sku.starter.bundle',
            title: '示例入门礼包',
            description: '含基础宝石与少量赠礼。',
            priceMinor: 600,
            currency: 'CNY',
            displayPrice: '6.00 CNY',
            grantItemId: 'gem_paid',
            grantAmount: 60,
            bonusAmount: 15,
            iconUrl: 'https://cdn.example.invalid/shop/starter.png',
            limitPerAccount: 1,
          },
        ],
      })
  }
}

export function statusToOpsErrorCode(status: number, bodyCode?: unknown): OpsErrorCode {
  if (isOpsErrorCode(bodyCode)) return bodyCode
  if (status === 401) return 'OPS_UNAUTHORIZED'
  if (status === 403) return 'OPS_TRANSPORT_FORBIDDEN'
  if (status === 406 || status === 426) return 'OPS_PROTOCOL_VERSION_UNSUPPORTED'
  if (status === 408 || status === 504) return 'OPS_TIMEOUT'
  if (status === 400 || status === 422) return 'OPS_PAYLOAD_INVALID'
  if (status === 429) return 'OPS_RATE_LIMIT_EXCEEDED'
  return 'OPS_SERVER_ERROR'
}

export function deserializeOpsError(raw: unknown, endpointId?: string): OpsError {
  if (raw instanceof OpsError) {
    if (!endpointId || raw.endpointId === endpointId) return raw
    return new OpsError(raw.code, raw.message, {
      status: raw.status,
      retryAfterSec: raw.retryAfterSec,
      endpointId,
      retryable: raw.retryable,
      issues: raw.issues,
    })
  }
  if (raw instanceof OnlineError) {
    let mapped: OpsErrorCode = 'OPS_SERVER_ERROR'
    if (raw.code === 'ONLINE_ENDPOINT_INVALID') mapped = 'OPS_ENDPOINT_INVALID'
    else if (raw.code === 'PROTOCOL_VERSION_UNSUPPORTED') mapped = 'OPS_PROTOCOL_VERSION_UNSUPPORTED'
    else if (raw.code === 'RATE_LIMITED') mapped = 'OPS_RATE_LIMIT_EXCEEDED'
    else if (raw.code === 'ONLINE_TIMEOUT') mapped = 'OPS_TIMEOUT'
    else if (raw.code === 'HOTFIX_FORBIDDEN_TARGET') mapped = 'HOTFIX_FORBIDDEN_TARGET'
    else if (raw.code === 'HOTFIX_MANIFEST_INVALID') mapped = 'HOTFIX_MANIFEST_INVALID'
    return new OpsError(mapped, raw.message, {
      status: raw.status,
      retryAfterSec: raw.retryAfterSec,
      endpointId,
      retryable: raw.retryable,
    })
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    if (obj.name === 'AbortError' || obj.name === 'TimeoutError') {
      return new OpsError('OPS_TIMEOUT', undefined, { endpointId })
    }
    if (isOpsErrorCode(obj.code)) {
      return new OpsError(obj.code, typeof obj.message === 'string' ? obj.message : undefined, {
        status: typeof obj.status === 'number' ? obj.status : undefined,
        retryAfterSec: typeof obj.retryAfterSec === 'number' ? obj.retryAfterSec : undefined,
        endpointId,
      })
    }
  }
  const msg = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : undefined
  return new OpsError('OPS_SERVER_ERROR', msg, { status: 0, endpointId, retryable: true })
}

export function checkOpsResponseVersion(headers: Readonly<Record<string, string>>, endpointId?: string): void {
  const raw = readHeaderCaseInsensitive(headers, 'x-api-version')
  if (raw === undefined || raw.trim() === '') return
  const majorText = raw.trim().split('.')[0] ?? ''
  const major = Number(majorText)
  if (!Number.isInteger(major) || major !== OPS_PROTOCOL_VERSION) {
    throw new OpsError(
      'OPS_PROTOCOL_VERSION_UNSUPPORTED',
      `运营服务端返回不兼容协议版本 X-Api-Version=${raw}（仅支持 v${OPS_PROTOCOL_VERSION}）`,
      { status: 426, endpointId },
    )
  }
}

export function assertOpsWireSuccess(res: OpsWireResponse, endpointId: OpsEndpointId): unknown {
  checkOpsResponseVersion(res.headers, endpointId)
  const cleanBody = stripCredentialKeys(stripPaymentCredentialKeys(res.body))
  if (res.status >= 200 && res.status < 300) {
    return cleanBody
  }
  const bodyObj = cleanBody && typeof cleanBody === 'object' ? (cleanBody as Record<string, unknown>) : {}
  const errObj = bodyObj.error && typeof bodyObj.error === 'object' ? (bodyObj.error as Record<string, unknown>) : bodyObj
  const code = statusToOpsErrorCode(res.status, errObj.code)
  const message = typeof errObj.message === 'string' ? errObj.message : undefined
  const retryAfterSec = parseRetryAfterSec(readHeaderCaseInsensitive(res.headers, 'retry-after'))
  throw new OpsError(code, message, { status: res.status, retryAfterSec, endpointId })
}

export function buildOpsRequest(
  spec: OpsEndpointSpec,
  baseUrl: string,
  options: {
    readonly allowLoopbackHttp?: boolean
    readonly pathWithQuery?: string
    readonly headers?: Readonly<Record<string, string>>
    readonly body?: unknown
  } = {},
): OpsWireRequest {
  let validUrl: string
  try {
    validUrl = buildEndpointUrl(baseUrl, options.pathWithQuery ?? spec.path, {
      allowLoopbackHttp: options.allowLoopbackHttp,
      endpointId: spec.id,
    }).href
  } catch (error) {
    throw deserializeOpsError(error, spec.id)
  }
  const idempotencyKey = spec.usesIdempotencyKey ? `ops-${createOnlineNonce()}` : undefined
  const customHeaders = sanitizeCustomHeaders(options.headers)
  const headers: Record<string, string> = {
    ...customHeaders,
    Accept: 'application/json',
    'X-Api-Version': String(OPS_PROTOCOL_VERSION),
    ...(spec.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
  }
  return Object.freeze({
    endpointId: spec.id,
    method: spec.method,
    url: validUrl,
    headers: Object.freeze(headers),
    ...(spec.method === 'POST' ? { body: options.body ?? {} } : {}),
    timeoutMs: spec.defaultTimeoutMs,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  })
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function executeOpsWithRetry<T>(
  spec: OpsEndpointSpec,
  attemptFn: (attempt: number) => Promise<T>,
  options: { readonly sleep?: (ms: number) => Promise<void>; readonly maxRetryWaitMs?: number } = {},
): Promise<T> {
  const sleep = options.sleep ?? defaultSleep
  const maxWait = options.maxRetryWaitMs ?? 5_000
  let lastError: OpsError | undefined
  for (let attempt = 0; attempt <= spec.maxRetries; attempt++) {
    try {
      return await attemptFn(attempt)
    } catch (rawError) {
      const err = deserializeOpsError(rawError, spec.id)
      lastError = err
      const canRetry = spec.maxRetries > 0 && attempt < spec.maxRetries && err.retryable
      if (!canRetry) throw err
      const waitMs = err.retryAfterSec !== undefined
        ? Math.min(maxWait, err.retryAfterSec * 1000)
        : Math.min(maxWait, spec.baseBackoffMs * (2 ** attempt))
      if (waitMs > 0) await sleep(waitMs)
    }
  }
  throw lastError ?? new OpsError('OPS_SERVER_ERROR', undefined, { endpointId: spec.id })
}

export { sanitizeGachaPool, sanitizeLiveopsAnnouncement, sanitizeLiveopsEvent, sanitizeMailItem, sanitizePaymentProduct }
