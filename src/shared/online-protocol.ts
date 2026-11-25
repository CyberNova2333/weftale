// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 通用开放 REST/JSON v1 协议规则：端点元数据、URL 安全校验、敏感头剥离、版本协商与幂等重试（§32.2／§32.3，doc-v1.132.0）。

import { OnlineError, deserializeOnlineError, statusToOnlineErrorCode } from './online-errors'
import { isLoopbackHostname, ONLINE_PROTOCOL_VERSION, type OnlineRouteInfo, type OnlineWireResponse } from './online-types'
export { isLoopbackHostname }

export type OnlineEndpointId =
  | 'online.routes'
  | 'online.signing-list'
  | 'hotfix.manifest'
  | 'hotfix.artifact'
  | 'account.login'
  | 'account.session'
  | 'account.refresh'
  | 'account.logout'
  | 'account.transfer.issue'
  | 'account.transfer.redeem'
  | 'account.realname.status'
  | 'account.realname.submit'
  | 'liveops.schedule'
  | 'liveops.announcements'
  | 'liveops.mail.list'
  | 'liveops.mail.read'
  | 'liveops.mail.claim'
  | 'liveops.mail.delete'
  | 'social.profile.get'
  | 'social.profile.update'
  | 'social.friends.list'
  | 'social.friends.search'
  | 'social.friends.request'
  | 'social.friends.respond'
  | 'social.friends.remove'
  | 'social.friends.block'
  | 'gacha.pools'
  | 'gacha.draw'
  | 'gacha.exchange'
  | 'gacha.history'
  | 'payment.products'
  | 'payment.balance'
  | 'payment.order.create'
  | 'payment.order.status'
  | 'payment.order.verify'
  | 'payment.order.cancel'

export interface OnlineEndpointSpec {
  readonly id: OnlineEndpointId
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

/** 第 1–4 批全部 36 条端点声明表（与 §32.3 端点文档及 32 项集中错误码表严格一一对应）。 */
export const ONLINE_ENDPOINTS: Readonly<Record<OnlineEndpointId, OnlineEndpointSpec>> = Object.freeze({
  'online.routes': Object.freeze({
    id: 'online.routes',
    method: 'GET',
    path: '/v1/routes',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 10_000,
  }),
  'online.signing-list': Object.freeze({
    id: 'online.signing-list',
    method: 'GET',
    path: '/v1/trust/signing-list',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'hotfix.manifest': Object.freeze({
    id: 'hotfix.manifest',
    method: 'GET',
    path: '/v1/hotfix/manifest',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'hotfix.artifact': Object.freeze({
    id: 'hotfix.artifact',
    method: 'GET',
    path: '/v1/hotfix/artifact',
    idempotent: true,
    maxRetries: 1,
    baseBackoffMs: 400,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 60_000,
  }),
  'account.login': Object.freeze({
    id: 'account.login',
    method: 'POST',
    path: '/v1/account/login',
    idempotent: false,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 15_000,
  }),
  'account.session': Object.freeze({
    id: 'account.session',
    method: 'GET',
    path: '/v1/account/session',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 10_000,
  }),
  'account.refresh': Object.freeze({
    id: 'account.refresh',
    method: 'POST',
    path: '/v1/account/refresh',
    idempotent: true,
    maxRetries: 1,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'account.logout': Object.freeze({
    id: 'account.logout',
    method: 'POST',
    path: '/v1/account/logout',
    idempotent: true,
    maxRetries: 1,
    baseBackoffMs: 200,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 8_000,
  }),
  'account.transfer.issue': Object.freeze({
    id: 'account.transfer.issue',
    method: 'POST',
    path: '/v1/account/transfer/issue',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'account.transfer.redeem': Object.freeze({
    id: 'account.transfer.redeem',
    method: 'POST',
    path: '/v1/account/transfer/redeem',
    idempotent: false,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 15_000,
  }),
  'account.realname.status': Object.freeze({
    id: 'account.realname.status',
    method: 'GET',
    path: '/v1/account/realname',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 10_000,
  }),
  'account.realname.submit': Object.freeze({
    id: 'account.realname.submit',
    method: 'POST',
    path: '/v1/account/realname',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 15_000,
  }),
  'liveops.schedule': Object.freeze({
    id: 'liveops.schedule',
    method: 'GET',
    path: '/v1/liveops/schedule',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'liveops.announcements': Object.freeze({
    id: 'liveops.announcements',
    method: 'GET',
    path: '/v1/liveops/announcements',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'liveops.mail.list': Object.freeze({
    id: 'liveops.mail.list',
    method: 'GET',
    path: '/v1/liveops/mail',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'liveops.mail.read': Object.freeze({
    id: 'liveops.mail.read',
    method: 'POST',
    path: '/v1/liveops/mail/read',
    idempotent: true,
    maxRetries: 1,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 10_000,
  }),
  'liveops.mail.claim': Object.freeze({
    id: 'liveops.mail.claim',
    method: 'POST',
    path: '/v1/liveops/mail/claim',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'liveops.mail.delete': Object.freeze({
    id: 'liveops.mail.delete',
    method: 'POST',
    path: '/v1/liveops/mail/delete',
    idempotent: true,
    maxRetries: 1,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 10_000,
  }),
  'social.profile.get': Object.freeze({
    id: 'social.profile.get',
    method: 'GET',
    path: '/v1/social/profile',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 10_000,
  }),
  'social.profile.update': Object.freeze({
    id: 'social.profile.update',
    method: 'POST',
    path: '/v1/social/profile',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'social.friends.list': Object.freeze({
    id: 'social.friends.list',
    method: 'GET',
    path: '/v1/social/friends',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'social.friends.search': Object.freeze({
    id: 'social.friends.search',
    method: 'GET',
    path: '/v1/social/friends/search',
    idempotent: true,
    maxRetries: 1,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 10_000,
  }),
  'social.friends.request': Object.freeze({
    id: 'social.friends.request',
    method: 'POST',
    path: '/v1/social/friends/request',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'social.friends.respond': Object.freeze({
    id: 'social.friends.respond',
    method: 'POST',
    path: '/v1/social/friends/respond',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'social.friends.remove': Object.freeze({
    id: 'social.friends.remove',
    method: 'POST',
    path: '/v1/social/friends/remove',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'social.friends.block': Object.freeze({
    id: 'social.friends.block',
    method: 'POST',
    path: '/v1/social/friends/block',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'gacha.pools': Object.freeze({
    id: 'gacha.pools',
    method: 'GET',
    path: '/v1/gacha/pools',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'gacha.draw': Object.freeze({
    id: 'gacha.draw',
    method: 'POST',
    path: '/v1/gacha/draw',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 15_000,
  }),
  'gacha.exchange': Object.freeze({
    id: 'gacha.exchange',
    method: 'POST',
    path: '/v1/gacha/exchange',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 15_000,
  }),
  'gacha.history': Object.freeze({
    id: 'gacha.history',
    method: 'GET',
    path: '/v1/gacha/history',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'payment.products': Object.freeze({
    id: 'payment.products',
    method: 'GET',
    path: '/v1/payment/products',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: false,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'payment.balance': Object.freeze({
    id: 'payment.balance',
    method: 'GET',
    path: '/v1/payment/balance',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'payment.order.create': Object.freeze({
    id: 'payment.order.create',
    method: 'POST',
    path: '/v1/payment/orders',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 15_000,
  }),
  'payment.order.status': Object.freeze({
    id: 'payment.order.status',
    method: 'GET',
    path: '/v1/payment/orders/status',
    idempotent: true,
    maxRetries: 2,
    baseBackoffMs: 300,
    requiresAuth: true,
    usesIdempotencyKey: false,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
  'payment.order.verify': Object.freeze({
    id: 'payment.order.verify',
    method: 'POST',
    path: '/v1/payment/orders/verify',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 15_000,
  }),
  'payment.order.cancel': Object.freeze({
    id: 'payment.order.cancel',
    method: 'POST',
    path: '/v1/payment/orders/cancel',
    idempotent: true,
    maxRetries: 0,
    baseBackoffMs: 0,
    requiresAuth: true,
    usesIdempotencyKey: true,
    introducedVersion: 1,
    compatibleRange: '^1',
    defaultTimeoutMs: 12_000,
  }),
})

/** online:resolve-endpoint 与调用方一律不得覆写的敏感／协议保留头。 */
const FORBIDDEN_HEADER_NAMES: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'host',
  'origin',
  'referer',
  'content-type',
  'accept',
  'content-length',
  'transfer-encoding',
  'connection',
  'x-api-version',
  'x-http-method-override',
  'idempotency-key',
  'adv-caller-token',
  'adv-command',
])

const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/
const HEADER_VALUE_FORBIDDEN = /[\r\n\0]/

export interface ValidatedUrl {
  readonly href: string
  readonly origin: string
}

/** 校验在线端点 URL：默认仅放行 https；仅在显式允许的调试／测试环境放行回环 http。 */
export function validateEndpointUrl(
  rawUrl: string,
  options: { allowLoopbackHttp?: boolean; endpointId?: string } = {},
): ValidatedUrl {
  if (typeof rawUrl !== 'string' || /[\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new OnlineError('ONLINE_ENDPOINT_INVALID', `端点地址格式无效：${String(rawUrl)}`, { endpointId: options.endpointId })
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new OnlineError('ONLINE_ENDPOINT_INVALID', `端点地址格式无效：${rawUrl}`, { endpointId: options.endpointId })
  }
  if (parsed.username || parsed.password) {
    throw new OnlineError('ONLINE_ENDPOINT_INVALID', '端点地址不得包含内嵌账号密码', { endpointId: options.endpointId })
  }
  const proto = parsed.protocol.toLowerCase()
  if (proto === 'https:') {
    return { href: parsed.href, origin: parsed.origin }
  }
  if (proto === 'http:' && options.allowLoopbackHttp === true && isLoopbackHostname(parsed.hostname)) {
    return { href: parsed.href, origin: parsed.origin }
  }
  throw new OnlineError(
    'ONLINE_ENDPOINT_INVALID',
    proto === 'http:' ? '生产端点必须使用 https，拒绝明文 http' : `不支持的端点协议：${proto}`,
    { endpointId: options.endpointId },
  )
}

/** 组合 baseUrl 与逻辑路径，并做安全校验。 */
export function buildEndpointUrl(
  baseUrl: string,
  path: string,
  options: { allowLoopbackHttp?: boolean; endpointId?: string } = {},
): ValidatedUrl {
  const base = validateEndpointUrl(baseUrl, options)
  const baseParsed = new URL(base.href)
  if (
    baseParsed.search
    || baseParsed.hash
    || baseParsed.pathname.startsWith('//')
    || baseUrl.includes('?')
    || baseUrl.includes('#')
  ) {
    throw new OnlineError('ONLINE_ENDPOINT_INVALID', '基础服务地址不得包含查询参数、锚点片段或双斜杠前缀路径', {
      endpointId: options.endpointId,
    })
  }
  if (
    typeof path !== 'string'
    || !path.startsWith('/')
    || path.startsWith('//')
    || path.includes('\\')
    || /[\x00-\x1f\x7f\r\n]/.test(path)
  ) {
    throw new OnlineError('ONLINE_ENDPOINT_INVALID', `端点路径不合法：${String(path)}`, { endpointId: options.endpointId })
  }
  const basePath = base.href.endsWith('/') ? base.href.slice(0, -1) : base.href
  const full = validateEndpointUrl(`${basePath}${path}`, options)
  const fullParsed = new URL(full.href)
  if (full.origin !== base.origin || fullParsed.pathname.startsWith('//')) {
    throw new OnlineError('ONLINE_ENDPOINT_INVALID', '端点路径不得跳转到不同源或形成双斜杠前缀路径', {
      endpointId: options.endpointId,
    })
  }
  return full
}

const AUTHED_PATH_PREFIXES = ['/v1/liveops/', '/v1/social/', '/v1/gacha/'] as const
const PAYMENT_PATH_PREFIX = '/v1/payment/' as const
const CREDENTIAL_RESPONSE_KEYS = new Set(['token', 'accessToken', 'refreshToken', 'password'])
const PAYMENT_CREDENTIAL_RESPONSE_KEYS = new Set([
  'token',
  'accessToken',
  'refreshToken',
  'password',
  'clientSecret',
  'callbackSecret',
  'webhookSecret',
  'providerToken',
  'receiptRaw',
  'providerSignature',
  'callbackPayload',
])

function isSafePathShape(pathname: unknown): pathname is string {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) return false
  if (pathname.includes('..') || pathname.includes('\\') || /[\x00-\x1f\x7f\r\n]/.test(pathname)) return false
  const lower = pathname.toLowerCase()
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) return false
  return true
}

/**
 * 校验受限鉴权代理路由 `host.online.authed` 允许的请求路径前缀：
 * 严格限定 `/v1/liveops/`、`/v1/social/` 与 `/v1/gacha/`，严禁放行 `/v1/payment/`，拒绝穿越与控制字符。
 */
export function isAllowedAuthedVaultPath(pathname: string): boolean {
  if (!isSafePathShape(pathname)) return false
  return AUTHED_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

/** 校验支付专属宿主路由 `host.online.payment.*` 允许的路径前缀（仅 `/v1/payment/`）。 */
export function isAllowedPaymentVaultPath(pathname: string): boolean {
  if (!isSafePathShape(pathname)) return false
  return pathname.startsWith(PAYMENT_PATH_PREFIX)
}

const PROTO_POLLUTION_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function stripSensitiveKeysRecursive(value: unknown, blockedKeys: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => stripSensitiveKeysRecursive(item, blockedKeys))
  if (!value || typeof value !== 'object') return value
  const src = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(src)) {
    if (blockedKeys.has(k) || PROTO_POLLUTION_KEYS.has(k)) continue
    Object.defineProperty(out, k, {
      value: stripSensitiveKeysRecursive(v, blockedKeys),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

/** 递归剔除支付响应体中绝不可进入 WebView JS 的高敏凭据与票据原文键名。 */
export function stripPaymentCredentialKeys(value: unknown): unknown {
  return stripSensitiveKeysRecursive(value, PAYMENT_CREDENTIAL_RESPONSE_KEYS)
}

/** 构造带 URL 编码查询参数的相对路径（供 `buildEndpointUrl` 复用）。 */
export function buildQueryPath(
  basePath: string,
  query: Readonly<Record<string, string | number | boolean | undefined>>,
): string {
  const params = new URLSearchParams()
  for (const [key, val] of Object.entries(query)) {
    if (val === undefined) continue
    const text = typeof val === 'string' ? val.trim() : String(val)
    if (!text) continue
    params.set(key, text)
  }
  const encoded = params.toString()
  if (!encoded) return basePath
  return `${basePath}${basePath.includes('?') ? '&' : '?'}${encoded}`
}

/** 递归防御性剥离服务端在普通业务响应体中意外附带的凭据字段。 */
export function stripCredentialKeys(body: unknown): unknown {
  return stripSensitiveKeysRecursive(body, CREDENTIAL_RESPONSE_KEYS)
}

/** 过滤并标准化外部自定义头，严格剔除敏感头、协议保留头与非法字符。 */
export function sanitizeCustomHeaders(headers: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers || typeof headers !== 'object') return out
  let count = 0
  for (const [k, v] of Object.entries(headers)) {
    if (count >= 24) break
    if (typeof k !== 'string' || typeof v !== 'string') continue
    const key = k.trim()
    if (!key || key.length > 64 || !HEADER_NAME_RE.test(key)) continue
    const lower = key.toLowerCase()
    if (FORBIDDEN_HEADER_NAMES.has(lower) || PROTO_POLLUTION_KEYS.has(lower)) continue
    if (v.length > 1024 || HEADER_VALUE_FORBIDDEN.test(v)) continue
    Object.defineProperty(out, key, {
      value: v.trim(),
      enumerable: true,
      writable: true,
      configurable: true,
    })
    count++
  }
  return out
}

/** 核验响应头 X-Api-Version 的主版本号是否兼容当前客户端（v1）。 */
export function checkResponseProtocolVersion(
  headers: Readonly<Record<string, string>>,
  endpointId?: string,
): void {
  const raw = readHeaderCaseInsensitive(headers, 'x-api-version')
  if (raw === undefined || raw.trim() === '') return
  const majorText = raw.trim().split('.')[0] ?? ''
  const major = Number(majorText)
  if (!Number.isInteger(major) || major !== ONLINE_PROTOCOL_VERSION) {
    throw new OnlineError(
      'PROTOCOL_VERSION_UNSUPPORTED',
      `服务端返回不兼容的协议版本 X-Api-Version=${raw}（客户端仅支持 v${ONLINE_PROTOCOL_VERSION}）`,
      { status: 426, endpointId },
    )
  }
}

export function readHeaderCaseInsensitive(headers: Readonly<Record<string, string>>, target: string): string | undefined {
  const lower = target.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

export function parseRetryAfterSec(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed)
    return Number.isFinite(n) ? Math.min(3600, Math.max(0, n)) : undefined
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    const deltaSec = Math.ceil((dateMs - Date.now()) / 1000)
    return Math.min(3600, Math.max(0, deltaSec))
  }
  return undefined
}

/** 检查原始协议响应：核验版本头、将非 2xx 映射为标准 OnlineError。 */
export function assertWireSuccess(res: OnlineWireResponse, endpointId: string): unknown {
  checkResponseProtocolVersion(res.headers, endpointId)
  if (res.status >= 200 && res.status < 300) {
    return res.body
  }
  const bodyObj = res.body && typeof res.body === 'object' ? (res.body as Record<string, unknown>) : {}
  const errObj = bodyObj.error && typeof bodyObj.error === 'object' ? (bodyObj.error as Record<string, unknown>) : bodyObj
  const code = statusToOnlineErrorCode(res.status, errObj.code)
  const message = typeof errObj.message === 'string' ? errObj.message : undefined
  const retryAfterSec = parseRetryAfterSec(readHeaderCaseInsensitive(res.headers, 'retry-after'))
  throw new OnlineError(code, message, { status: res.status, retryAfterSec, endpointId })
}

const MAX_PARSED_ROUTES = 64

export function parseRoutesResponse(raw: unknown, allowLoopbackHttp: boolean): OnlineRouteInfo[] {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const list = Array.isArray(obj.routes) ? obj.routes : Array.isArray(raw) ? raw : []
  const out: OnlineRouteInfo[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (out.length >= MAX_PARSED_ROUTES) break
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const label = typeof rec.label === 'string' ? rec.label.trim() : id
    const baseUrl = typeof rec.baseUrl === 'string' ? rec.baseUrl.trim() : ''
    if (!id || !baseUrl || seen.has(id)) continue
    try {
      const valid = validateEndpointUrl(baseUrl, { allowLoopbackHttp })
      const parsed = new URL(valid.href)
      if (
        parsed.search
        || parsed.hash
        || parsed.pathname.startsWith('//')
        || baseUrl.includes('?')
        || baseUrl.includes('#')
      ) {
        continue
      }
      seen.add(id)
      out.push(Object.freeze({
        id: id.slice(0, 64),
        label: (label || id).slice(0, 128),
        baseUrl: valid.href.replace(/\/$/, ''),
        ...(typeof rec.region === 'string' && rec.region.trim() ? { region: rec.region.trim().slice(0, 64) } : {}),
        ...(typeof rec.priority === 'number' && Number.isFinite(rec.priority) ? { priority: Math.floor(rec.priority) } : {}),
        ...(typeof rec.healthy === 'boolean' ? { healthy: rec.healthy } : {}),
        ...(typeof rec.latencyMs === 'number' && Number.isFinite(rec.latencyMs) && rec.latencyMs >= 0 ? { latencyMs: Math.round(rec.latencyMs) } : {}),
      }))
    } catch {
      // 非法、含查询/锚点或明文非回环线路直接忽略，不污染线路表
    }
  }
  return out
}

export interface RetryOptions {
  readonly sleep?: (ms: number) => Promise<void>
  readonly maxRetryWaitMs?: number
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 按端点声明的幂等与退避策略执行请求；非幂等端点（maxRetries=0）绝不自动重试。 */
export async function executeWithRetry<T>(
  spec: OnlineEndpointSpec,
  attemptFn: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const sleep = options.sleep ?? defaultSleep
  const maxWait = options.maxRetryWaitMs ?? 5_000
  let lastError: OnlineError | undefined
  for (let attempt = 0; attempt <= spec.maxRetries; attempt++) {
    try {
      return await attemptFn(attempt)
    } catch (rawError) {
      const err = deserializeOnlineError(rawError, spec.id)
      lastError = err
      const canRetry = spec.maxRetries > 0 && attempt < spec.maxRetries && err.retryable
      if (!canRetry) throw err
      const waitMs = err.retryAfterSec !== undefined
        ? Math.min(maxWait, err.retryAfterSec * 1000)
        : Math.min(maxWait, spec.baseBackoffMs * (2 ** attempt))
      if (waitMs > 0) await sleep(waitMs)
    }
  }
  throw lastError ?? new OnlineError('ONLINE_SERVER_ERROR', undefined, { endpointId: spec.id })
}

/** 生成 32 位十六进制随机请求／幂等标识（优先 Web Crypto）。 */
export function createOnlineNonce(): string {
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
