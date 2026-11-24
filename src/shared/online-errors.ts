// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 通用开放 REST/JSON v1 协议集中错误码表（设计文稿 §32.2 #4、TBD 12，doc-v1.132.0）。

export interface OnlineErrorSpec {
  readonly code: OnlineErrorCode
  readonly defaultStatus: number
  readonly retryable: boolean
  readonly message: string
}

export const ONLINE_ERROR_CODES = [
  'AUTH_INVALID_CREDENTIAL',
  'AUTH_TOKEN_EXPIRED',
  'AUTH_TOKEN_REVOKED',
  'AUTH_LOCKED',
  'AUTH_TRANSFER_INVALID',
  'AUTH_TRANSFER_EXPIRED',
  'AUTH_REALNAME_REQUIRED',
  'AUTH_REALNAME_REJECTED',
  'PROTOCOL_VERSION_UNSUPPORTED',
  'RATE_LIMITED',
  'ONLINE_INVALID_REQUEST',
  'ONLINE_ENDPOINT_INVALID',
  'ONLINE_OFFLINE',
  'ONLINE_TIMEOUT',
  'ONLINE_SERVER_ERROR',
  'ONLINE_VAULT_UNSUPPORTED',
  'ONLINE_VAULT_LOCKED',
  'ONLINE_CONFLICT',
  'ONLINE_NOT_FOUND',
  'HOTFIX_FORBIDDEN_TARGET',
  'HOTFIX_HASH_MISMATCH',
  'HOTFIX_MANIFEST_INVALID',
  'HOTFIX_CANCELLED',
  'LIVEOPS_MAIL_ALREADY_CLAIMED',
  'LIVEOPS_MAIL_EXPIRED',
  'SOCIAL_USER_BLOCKED',
  'SOCIAL_LIMIT_REACHED',
  'GACHA_POOL_CLOSED',
  'GACHA_INSUFFICIENT_CURRENCY',
  'PAYMENT_CANCELLED',
  'PAYMENT_VERIFY_FAILED',
  'PAYMENT_PROVIDER_UNSUPPORTED',
] as const

export type OnlineErrorCode = (typeof ONLINE_ERROR_CODES)[number]

const CODE_SET: ReadonlySet<string> = new Set(ONLINE_ERROR_CODES)

export const isOnlineErrorCode = (value: unknown): value is OnlineErrorCode =>
  typeof value === 'string' && CODE_SET.has(value)

export const ONLINE_ERROR_REGISTRY: Readonly<Record<OnlineErrorCode, OnlineErrorSpec>> = Object.freeze({
  AUTH_INVALID_CREDENTIAL: Object.freeze({
    code: 'AUTH_INVALID_CREDENTIAL',
    defaultStatus: 401,
    retryable: false,
    message: '账号或凭据不正确，请核对后重试',
  }),
  AUTH_TOKEN_EXPIRED: Object.freeze({
    code: 'AUTH_TOKEN_EXPIRED',
    defaultStatus: 401,
    retryable: false,
    message: '会话令牌已过期，请刷新会话或重新登录',
  }),
  AUTH_TOKEN_REVOKED: Object.freeze({
    code: 'AUTH_TOKEN_REVOKED',
    defaultStatus: 401,
    retryable: false,
    message: '当前会话已被撤销，请重新登录',
  }),
  AUTH_LOCKED: Object.freeze({
    code: 'AUTH_LOCKED',
    defaultStatus: 423,
    retryable: false,
    message: '账号当前处于锁定状态，请稍后再试或联系服务方',
  }),
  AUTH_TRANSFER_INVALID: Object.freeze({
    code: 'AUTH_TRANSFER_INVALID',
    defaultStatus: 400,
    retryable: false,
    message: '引继码或引继密码无效',
  }),
  AUTH_TRANSFER_EXPIRED: Object.freeze({
    code: 'AUTH_TRANSFER_EXPIRED',
    defaultStatus: 410,
    retryable: false,
    message: '引继码已过期或已被使用',
  }),
  AUTH_REALNAME_REQUIRED: Object.freeze({
    code: 'AUTH_REALNAME_REQUIRED',
    defaultStatus: 403,
    retryable: false,
    message: '服务端要求完成实名校验后才可继续操作',
  }),
  AUTH_REALNAME_REJECTED: Object.freeze({
    code: 'AUTH_REALNAME_REJECTED',
    defaultStatus: 422,
    retryable: false,
    message: '实名信息未通过服务端核验',
  }),
  PROTOCOL_VERSION_UNSUPPORTED: Object.freeze({
    code: 'PROTOCOL_VERSION_UNSUPPORTED',
    defaultStatus: 426,
    retryable: false,
    message: '服务端协议版本与当前客户端（v1）不兼容',
  }),
  RATE_LIMITED: Object.freeze({
    code: 'RATE_LIMITED',
    defaultStatus: 429,
    retryable: true,
    message: '请求过于频繁，请按服务端退避时间稍后再试',
  }),
  ONLINE_INVALID_REQUEST: Object.freeze({
    code: 'ONLINE_INVALID_REQUEST',
    defaultStatus: 400,
    retryable: false,
    message: '在线请求参数不合法',
  }),
  ONLINE_ENDPOINT_INVALID: Object.freeze({
    code: 'ONLINE_ENDPOINT_INVALID',
    defaultStatus: 0,
    retryable: false,
    message: '端点地址不符合安全要求（须为 https，且受鉴权请求不得跨源或重定向）',
  }),
  ONLINE_OFFLINE: Object.freeze({
    code: 'ONLINE_OFFLINE',
    defaultStatus: 0,
    retryable: true,
    message: '当前处于离线或网络不可达状态，单机功能照常可用',
  }),
  ONLINE_TIMEOUT: Object.freeze({
    code: 'ONLINE_TIMEOUT',
    defaultStatus: 504,
    retryable: true,
    message: '在线请求超时，请检查线路后重试',
  }),
  ONLINE_SERVER_ERROR: Object.freeze({
    code: 'ONLINE_SERVER_ERROR',
    defaultStatus: 500,
    retryable: true,
    message: '在线服务暂时不可用，请稍后再试',
  }),
  ONLINE_VAULT_UNSUPPORTED: Object.freeze({
    code: 'ONLINE_VAULT_UNSUPPORTED',
    defaultStatus: 0,
    retryable: false,
    message: '当前运行环境缺少受隔离的宿主凭据保险库，拒绝将敏感凭据落盘到主壳存储',
  }),
  ONLINE_VAULT_LOCKED: Object.freeze({
    code: 'ONLINE_VAULT_LOCKED',
    defaultStatus: 0,
    retryable: false,
    message: '宿主凭据保险库不可读写或文件已损坏',
  }),
  ONLINE_CONFLICT: Object.freeze({
    code: 'ONLINE_CONFLICT',
    defaultStatus: 409,
    retryable: false,
    message: '服务端状态冲突，请刷新后重试',
  }),
  ONLINE_NOT_FOUND: Object.freeze({
    code: 'ONLINE_NOT_FOUND',
    defaultStatus: 404,
    retryable: false,
    message: '请求的在线资源或端点不存在',
  }),
  HOTFIX_FORBIDDEN_TARGET: Object.freeze({
    code: 'HOTFIX_FORBIDDEN_TARGET',
    defaultStatus: 403,
    retryable: false,
    message: '热更新目标被禁止：热更新只能更新四类可变单元，严禁触及大插件、RPM、内置包或安全关键路径',
  }),
  HOTFIX_HASH_MISMATCH: Object.freeze({
    code: 'HOTFIX_HASH_MISMATCH',
    defaultStatus: 422,
    retryable: true,
    message: '热更新归档完整性校验未通过（SHA-256 或字节大小不符）',
  }),
  HOTFIX_MANIFEST_INVALID: Object.freeze({
    code: 'HOTFIX_MANIFEST_INVALID',
    defaultStatus: 422,
    retryable: false,
    message: '远端热更新清单格式无效或缺少必要字段',
  }),
  HOTFIX_CANCELLED: Object.freeze({
    code: 'HOTFIX_CANCELLED',
    defaultStatus: 0,
    retryable: true,
    message: '热更新任务已取消',
  }),
  LIVEOPS_MAIL_ALREADY_CLAIMED: Object.freeze({
    code: 'LIVEOPS_MAIL_ALREADY_CLAIMED',
    defaultStatus: 409,
    retryable: false,
    message: '该邮件附件已领取',
  }),
  LIVEOPS_MAIL_EXPIRED: Object.freeze({
    code: 'LIVEOPS_MAIL_EXPIRED',
    defaultStatus: 410,
    retryable: false,
    message: '该邮件已过期，无法领取或操作',
  }),
  SOCIAL_USER_BLOCKED: Object.freeze({
    code: 'SOCIAL_USER_BLOCKED',
    defaultStatus: 403,
    retryable: false,
    message: '对方或当前账号已设置拉黑，无法执行该社交操作',
  }),
  SOCIAL_LIMIT_REACHED: Object.freeze({
    code: 'SOCIAL_LIMIT_REACHED',
    defaultStatus: 422,
    retryable: false,
    message: '好友数量、待处理申请或黑名单已达到上限',
  }),
  GACHA_POOL_CLOSED: Object.freeze({
    code: 'GACHA_POOL_CLOSED',
    defaultStatus: 410,
    retryable: false,
    message: '当前扭蛋卡池未开放或已结束',
  }),
  GACHA_INSUFFICIENT_CURRENCY: Object.freeze({
    code: 'GACHA_INSUFFICIENT_CURRENCY',
    defaultStatus: 402,
    retryable: false,
    message: '抽卡货币、抽卡券或天井点数不足',
  }),
  PAYMENT_CANCELLED: Object.freeze({
    code: 'PAYMENT_CANCELLED',
    defaultStatus: 0,
    retryable: false,
    message: '支付流程已取消或回调超时',
  }),
  PAYMENT_VERIFY_FAILED: Object.freeze({
    code: 'PAYMENT_VERIFY_FAILED',
    defaultStatus: 422,
    retryable: false,
    message: '支付回调签名、防重放口令或票据核验失败',
  }),
  PAYMENT_PROVIDER_UNSUPPORTED: Object.freeze({
    code: 'PAYMENT_PROVIDER_UNSUPPORTED',
    defaultStatus: 0,
    retryable: false,
    message: '当前宿主环境或支付提供方不支持该支付动作',
  }),
})

export interface OnlineErrorOptions {
  readonly status?: number
  readonly retryAfterSec?: number
  readonly endpointId?: string
  readonly retryable?: boolean
}

export class OnlineError extends Error {
  readonly code: OnlineErrorCode
  readonly status: number
  readonly retryAfterSec?: number
  readonly endpointId?: string
  readonly retryable: boolean

  constructor(code: OnlineErrorCode, message?: string, options: OnlineErrorOptions = {}) {
    const spec = ONLINE_ERROR_REGISTRY[code]
    super(message && message.trim() ? message.trim() : spec.message)
    this.name = 'OnlineError'
    this.code = code
    this.status = options.status ?? spec.defaultStatus
    this.retryable = options.retryable ?? spec.retryable
    if (options.retryAfterSec !== undefined && Number.isFinite(options.retryAfterSec) && options.retryAfterSec >= 0) {
      this.retryAfterSec = Math.floor(options.retryAfterSec)
    }
    if (options.endpointId) this.endpointId = options.endpointId
  }
}

export function statusToOnlineErrorCode(status: number, bodyCode?: unknown): OnlineErrorCode {
  if (isOnlineErrorCode(bodyCode)) return bodyCode
  if (status === 400) return 'ONLINE_INVALID_REQUEST'
  if (status === 401) return 'AUTH_INVALID_CREDENTIAL'
  if (status === 403) return 'AUTH_REALNAME_REQUIRED'
  if (status === 404) return 'ONLINE_NOT_FOUND'
  if (status === 406 || status === 426) return 'PROTOCOL_VERSION_UNSUPPORTED'
  if (status === 409) return 'ONLINE_CONFLICT'
  if (status === 410) return 'AUTH_TRANSFER_EXPIRED'
  if (status === 422) return 'AUTH_REALNAME_REJECTED'
  if (status === 423) return 'AUTH_LOCKED'
  if (status === 429) return 'RATE_LIMITED'
  if (status === 408 || status === 504) return 'ONLINE_TIMEOUT'
  if (status >= 500) return 'ONLINE_SERVER_ERROR'
  return 'ONLINE_SERVER_ERROR'
}

export interface SerializedOnlineError {
  readonly code: OnlineErrorCode
  readonly message: string
  readonly status: number
  readonly retryAfterSec?: number
}

export function deserializeOnlineError(raw: unknown, endpointId?: string): OnlineError {
  if (raw instanceof OnlineError) {
    if (!endpointId || raw.endpointId === endpointId) return raw
    return new OnlineError(raw.code, raw.message, {
      status: raw.status,
      retryAfterSec: raw.retryAfterSec,
      endpointId,
      retryable: raw.retryable,
    })
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    if (isOnlineErrorCode(obj.code)) {
      return new OnlineError(obj.code, typeof obj.message === 'string' ? obj.message : undefined, {
        status: typeof obj.status === 'number' ? obj.status : undefined,
        retryAfterSec: typeof obj.retryAfterSec === 'number' ? obj.retryAfterSec : undefined,
        endpointId,
      })
    }
  }
  if (typeof raw === 'string' && isOnlineErrorCode(raw)) {
    return new OnlineError(raw, undefined, { endpointId })
  }
  const msg = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : undefined
  return new OnlineError('ONLINE_OFFLINE', msg, { endpointId })
}
