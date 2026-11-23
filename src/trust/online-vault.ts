// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网页独立信任页源内的凭据保险库逻辑（设计文稿 §18 Online、§16.10、§32.2 #6，doc-v1.129.0）。
//
// - 仅运行在独立源（trust.html）内；令牌持久化仅落盘于信任页源专属 IndexedDB，主壳与扩展 JS 读写不到；
// - 与 Rust 侧 online_vault.rs 保持完全一致的安全不变量：禁用自动重定向（redirect: 'manual'）、
//   强制 X-Api-Version: 1、按 apiOrigin 绑定令牌、禁止生产明文 HTTP、绝不向调用方返回任何凭据原文。

import { OnlineError, statusToOnlineErrorCode } from '../shared/online-errors'
import {
  checkResponseProtocolVersion,
  parseRetryAfterSec,
  readHeaderCaseInsensitive,
  sanitizeCustomHeaders,
  validateEndpointUrl,
} from '../shared/online-protocol'
import {
  ONLINE_PROTOCOL_VERSION,
  sanitizeAccountSessionSummary,
  sanitizeRealnameStatus,
  type AccountSessionSummary,
  type HostVaultEndpointRequest,
  type HostVaultEnvelope,
  type HostVaultLoginRequest,
  type HostVaultRealnameSubmitRequest,
  type HostVaultTransferIssueRequest,
  type HostVaultTransferRedeemRequest,
  type OnlineWireRequest,
  type OnlineWireResponse,
  type RealnameStatus,
  type TransferIssueResult,
} from '../shared/online-types'

export interface VaultStoredSession {
  readonly format: 1
  readonly apiOrigin: string
  readonly accountId: string
  readonly displayName?: string
  readonly accessToken: string
  readonly refreshToken?: string
  readonly expiresAt?: number
  readonly realname?: RealnameStatus
  readonly updatedAt: number
}

export interface OnlineVaultStore {
  load(): Promise<VaultStoredSession | undefined>
  save(record: VaultStoredSession): Promise<void>
  clear(): Promise<void>
}

export interface TrustOnlineVaultHandler {
  status(): Promise<HostVaultEnvelope<AccountSessionSummary>>
  login(req: HostVaultLoginRequest): Promise<HostVaultEnvelope<AccountSessionSummary>>
  session(req: HostVaultEndpointRequest): Promise<HostVaultEnvelope<AccountSessionSummary>>
  refresh(req: HostVaultEndpointRequest): Promise<HostVaultEnvelope<AccountSessionSummary>>
  logout(req: HostVaultEndpointRequest): Promise<HostVaultEnvelope<AccountSessionSummary>>
  issueTransfer(req: HostVaultTransferIssueRequest): Promise<HostVaultEnvelope<TransferIssueResult>>
  redeemTransfer(req: HostVaultTransferRedeemRequest): Promise<HostVaultEnvelope<AccountSessionSummary>>
  realnameStatus(req: HostVaultEndpointRequest): Promise<HostVaultEnvelope<RealnameStatus>>
  submitRealname(req: HostVaultRealnameSubmitRequest): Promise<HostVaultEnvelope<RealnameStatus>>
  publicRequest(req: OnlineWireRequest): Promise<HostVaultEnvelope<OnlineWireResponse>>
}

export interface IsolatedVaultOptions {
  readonly store: OnlineVaultStore
  readonly fetchImpl?: typeof fetch
  readonly allowLoopbackHttp?: boolean
  readonly now?: () => number
}

function toErrorEnvelope<T>(error: unknown): HostVaultEnvelope<T> {
  if (error instanceof OnlineError) {
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        status: error.status,
        ...(error.retryAfterSec !== undefined ? { retryAfterSec: error.retryAfterSec } : {}),
      },
    }
  }
  const msg = error instanceof Error ? error.message : '在线保险库处理失败'
  return {
    ok: false,
    error: { code: 'ONLINE_OFFLINE', message: msg, status: 0 },
  }
}

export function createIsolatedOnlineVault(options: IsolatedVaultOptions): TrustOnlineVaultHandler {
  const fetchFn = options.fetchImpl ?? globalThis.fetch?.bind(globalThis)
  const allowLoopbackHttp = options.allowLoopbackHttp === true
  const now = options.now ?? Date.now
  let writeChain = Promise.resolve()

  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(task)
    writeChain = next.then(() => undefined, () => undefined)
    return next
  }

  const summaryOf = (record: VaultStoredSession | undefined): AccountSessionSummary =>
    record
      ? sanitizeAccountSessionSummary(
        {
          authenticated: true,
          accountId: record.accountId,
          displayName: record.displayName,
          expiresAt: record.expiresAt,
          apiOrigin: record.apiOrigin,
          realname: record.realname,
          vaultIsolation: 'isolated-origin',
          updatedAt: record.updatedAt,
        },
        'isolated-origin',
      )
      : sanitizeAccountSessionSummary(
        { authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: now() },
        'isolated-origin',
      )

  async function sendHttp(params: {
    endpointId: string
    method: 'GET' | 'POST'
    url: string
    headers?: Readonly<Record<string, string>>
    bearer?: string
    idempotencyKey?: string
    body?: unknown
    timeoutMs?: number
  }): Promise<{ status: number; headers: Record<string, string>; body: unknown }> {
    if (!fetchFn) throw new OnlineError('ONLINE_OFFLINE', '当前环境不支持网络请求', { endpointId: params.endpointId })
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Api-Version': String(ONLINE_PROTOCOL_VERSION),
      ...sanitizeCustomHeaders(params.headers),
    }
    if (params.method === 'POST') headers['Content-Type'] = 'application/json'
    if (params.bearer) headers.Authorization = `Bearer ${params.bearer}`
    if (params.idempotencyKey) headers['Idempotency-Key'] = params.idempotencyKey

    const timeoutMs = Math.min(30_000, Math.max(1_000, params.timeoutMs ?? 15_000))
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined
    let response: Response
    try {
      response = await fetchFn(params.url, {
        method: params.method,
        headers,
        body: params.method === 'POST' ? JSON.stringify(params.body ?? {}) : undefined,
        credentials: 'omit',
        redirect: 'manual',
        ...(controller ? { signal: controller.signal } : {}),
      })
    } catch (err) {
      if (controller?.signal.aborted) {
        throw new OnlineError('ONLINE_TIMEOUT', '在线请求超时', { status: 504, endpointId: params.endpointId })
      }
      throw new OnlineError('ONLINE_OFFLINE', err instanceof Error ? err.message : '网络不可达', { endpointId: params.endpointId })
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      throw new OnlineError('ONLINE_ENDPOINT_INVALID', '安全策略禁止鉴权或协议端点自动重定向', {
        status: response.status,
        endpointId: params.endpointId,
      })
    }

    const respHeaders: Record<string, string> = {}
    response.headers.forEach((v, k) => {
      respHeaders[k.toLowerCase()] = v
    })
    checkResponseProtocolVersion(respHeaders, params.endpointId)

    let body: unknown = null
    const text = await response.text().catch(() => '')
    if (text.trim()) {
      try {
        body = JSON.parse(text)
      } catch {
        body = null
      }
    }
    return { status: response.status, headers: respHeaders, body }
  }

  function ensureOk(reply: { status: number; headers: Record<string, string>; body: unknown }, endpointId: string): Record<string, unknown> {
    if (reply.status >= 200 && reply.status < 300) {
      return reply.body && typeof reply.body === 'object' ? (reply.body as Record<string, unknown>) : {}
    }
    const bodyObj = reply.body && typeof reply.body === 'object' ? (reply.body as Record<string, unknown>) : {}
    const errObj = bodyObj.error && typeof bodyObj.error === 'object' ? (bodyObj.error as Record<string, unknown>) : bodyObj
    const code = statusToOnlineErrorCode(reply.status, errObj.code)
    const message = typeof errObj.message === 'string' ? errObj.message : undefined
    const retryAfterSec = parseRetryAfterSec(readHeaderCaseInsensitive(reply.headers, 'retry-after'))
    throw new OnlineError(code, message, { status: reply.status, retryAfterSec, endpointId })
  }

  function parseVaultRecord(body: Record<string, unknown>, apiOrigin: string, fallbackAccount?: string): VaultStoredSession {
    const token = typeof body.token === 'string' ? body.token.trim() : ''
    if (!token) throw new OnlineError('ONLINE_SERVER_ERROR', '服务端未返回有效会话令牌', { status: 502 })
    const refreshToken = typeof body.refreshToken === 'string' && body.refreshToken.trim() ? body.refreshToken.trim() : undefined
    const expiresAt = typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? Math.floor(body.expiresAt) : undefined
    const accountObj = body.account && typeof body.account === 'object' ? (body.account as Record<string, unknown>) : undefined
    const rawId = (typeof accountObj?.id === 'string' ? accountObj.id : undefined)
      ?? (typeof accountObj?.accountId === 'string' ? accountObj.accountId : undefined)
      ?? (typeof body.accountId === 'string' ? body.accountId : undefined)
      ?? fallbackAccount
      ?? 'account'
    const rawName = (typeof accountObj?.displayName === 'string' ? accountObj.displayName : undefined)
      ?? (typeof body.displayName === 'string' ? body.displayName : undefined)
    const rawRealname = accountObj?.realname ?? body.realname
    return {
      format: 1,
      apiOrigin,
      accountId: rawId.trim().slice(0, 128),
      ...(rawName?.trim() ? { displayName: rawName.trim().slice(0, 128) } : {}),
      accessToken: token,
      ...(refreshToken ? { refreshToken } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(rawRealname && typeof rawRealname === 'object' ? { realname: sanitizeRealnameStatus(rawRealname) } : {}),
      updatedAt: now(),
    }
  }

  async function requireBoundSession(targetOrigin: string, endpointId: string): Promise<VaultStoredSession> {
    const current = await options.store.load()
    if (!current || !current.accessToken) {
      throw new OnlineError('AUTH_TOKEN_EXPIRED', '尚未登录或本地会话已清空', { status: 401, endpointId })
    }
    if (current.apiOrigin !== targetOrigin) {
      throw new OnlineError('ONLINE_ENDPOINT_INVALID', '拒绝向与已登录会话不同源的地址发送会话凭据', { endpointId })
    }
    return current
  }

  const wrap = async <T>(fn: () => Promise<T>): Promise<HostVaultEnvelope<T>> => {
    try {
      return { ok: true, data: await fn() }
    } catch (error) {
      return toErrorEnvelope<T>(error)
    }
  }

  return {
    status: () => wrap(async () => summaryOf(await options.store.load())),

    login: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const username = req.username?.trim()
      const password = req.password?.trim()
      const deviceId = req.deviceId?.trim()
      if (!username || !password || !deviceId) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '登录缺少账号、密码或设备标识', { endpointId: req.endpointId })
      }
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: 'POST',
        url: valid.href,
        headers: req.headers,
        body: { username, password, deviceId },
        timeoutMs: req.timeoutMs,
      })
      const body = ensureOk(reply, req.endpointId)
      const record = parseVaultRecord(body, valid.origin, username)
      await options.store.save(record)
      return summaryOf(record)
    })),

    session: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const current = await requireBoundSession(valid.origin, req.endpointId)
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: 'GET',
        url: valid.href,
        headers: req.headers,
        bearer: current.accessToken,
        timeoutMs: req.timeoutMs,
      })
      let body: Record<string, unknown>
      try {
        body = ensureOk(reply, req.endpointId)
      } catch (err) {
        if (err instanceof OnlineError && err.code === 'AUTH_TOKEN_REVOKED') {
          await options.store.clear()
        }
        throw err
      }
      const accountObj = body.account && typeof body.account === 'object' ? (body.account as Record<string, unknown>) : undefined
      const rawId = (typeof accountObj?.id === 'string' ? accountObj.id : undefined)
        ?? (typeof accountObj?.accountId === 'string' ? accountObj.accountId : undefined)
        ?? (typeof body.accountId === 'string' ? body.accountId : undefined)
      const rawName = (typeof accountObj?.displayName === 'string' ? accountObj.displayName : undefined)
        ?? (typeof body.displayName === 'string' ? body.displayName : undefined)
      const rawRealname = accountObj?.realname ?? body.realname
      const next: VaultStoredSession = {
        ...current,
        ...(rawId?.trim() ? { accountId: rawId.trim().slice(0, 128) } : {}),
        ...(rawName?.trim() ? { displayName: rawName.trim().slice(0, 128) } : {}),
        ...(typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? { expiresAt: Math.floor(body.expiresAt) } : {}),
        ...(rawRealname && typeof rawRealname === 'object' ? { realname: sanitizeRealnameStatus(rawRealname) } : {}),
        updatedAt: now(),
      }
      await options.store.save(next)
      return summaryOf(next)
    })),

    refresh: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const current = await requireBoundSession(valid.origin, req.endpointId)
      if (!current.refreshToken) {
        throw new OnlineError('AUTH_TOKEN_EXPIRED', '当前会话没有可用的刷新令牌，请重新登录', { status: 401, endpointId: req.endpointId })
      }
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: 'POST',
        url: valid.href,
        headers: req.headers,
        bearer: current.accessToken,
        idempotencyKey: req.idempotencyKey,
        body: { refreshToken: current.refreshToken },
        timeoutMs: req.timeoutMs,
      })
      let body: Record<string, unknown>
      try {
        body = ensureOk(reply, req.endpointId)
      } catch (err) {
        if (err instanceof OnlineError && err.code === 'AUTH_TOKEN_REVOKED') {
          await options.store.clear()
        }
        throw err
      }
      const nextToken = typeof body.token === 'string' ? body.token.trim() : ''
      if (!nextToken) throw new OnlineError('ONLINE_SERVER_ERROR', '刷新接口未返回新的会话令牌', { status: 502, endpointId: req.endpointId })
      const nextRefresh = typeof body.refreshToken === 'string' && body.refreshToken.trim() ? body.refreshToken.trim() : current.refreshToken
      const next: VaultStoredSession = {
        ...current,
        accessToken: nextToken,
        ...(nextRefresh ? { refreshToken: nextRefresh } : {}),
        ...(typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? { expiresAt: Math.floor(body.expiresAt) } : {}),
        updatedAt: now(),
      }
      await options.store.save(next)
      return summaryOf(next)
    })),

    logout: (req) => wrap(() => serial(async () => {
      const current = await options.store.load()
      await options.store.clear()
      if (current && req.url) {
        try {
          const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
          if (valid.origin === current.apiOrigin) {
            await sendHttp({
              endpointId: req.endpointId,
              method: 'POST',
              url: valid.href,
              headers: req.headers,
              bearer: current.accessToken,
              body: {},
              timeoutMs: req.timeoutMs,
            }).catch(() => {})
          }
        } catch {
          // 离线或无效地址不影响本地登出清理
        }
      }
      return summaryOf(undefined)
    })),

    issueTransfer: (req) => wrap(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const transferPassword = req.transferPassword?.trim()
      if (!transferPassword) throw new OnlineError('ONLINE_INVALID_REQUEST', '签发引继码须提供引继密码', { endpointId: req.endpointId })
      const current = await requireBoundSession(valid.origin, req.endpointId)
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: 'POST',
        url: valid.href,
        headers: req.headers,
        bearer: current.accessToken,
        idempotencyKey: req.idempotencyKey,
        body: { transferPassword },
        timeoutMs: req.timeoutMs,
      })
      const body = ensureOk(reply, req.endpointId)
      const transferCode = typeof body.transferCode === 'string' ? body.transferCode.trim() : ''
      if (!transferCode) throw new OnlineError('ONLINE_SERVER_ERROR', '服务端未返回有效引继码', { status: 502, endpointId: req.endpointId })
      const expiresAt = typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? Math.floor(body.expiresAt) : 0
      return Object.freeze({ transferCode, expiresAt })
    }),

    redeemTransfer: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const transferCode = req.transferCode?.trim()
      const transferPassword = req.transferPassword?.trim()
      const deviceId = req.deviceId?.trim()
      if (!transferCode || !transferPassword || !deviceId) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '核销引继码缺少引继码、引继密码或设备标识', { endpointId: req.endpointId })
      }
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: 'POST',
        url: valid.href,
        headers: req.headers,
        body: { transferCode, transferPassword, deviceId },
        timeoutMs: req.timeoutMs,
      })
      const body = ensureOk(reply, req.endpointId)
      const record = parseVaultRecord(body, valid.origin)
      await options.store.save(record)
      return summaryOf(record)
    })),

    realnameStatus: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const current = await requireBoundSession(valid.origin, req.endpointId)
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: 'GET',
        url: valid.href,
        headers: req.headers,
        bearer: current.accessToken,
        timeoutMs: req.timeoutMs,
      })
      const body = ensureOk(reply, req.endpointId)
      const rn = sanitizeRealnameStatus(body)
      await options.store.save({ ...current, realname: rn, updatedAt: now() })
      return rn
    })),

    submitRealname: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const legalName = req.legalName?.trim()
      const idNumber = req.idNumber?.trim()
      if (!legalName || !idNumber) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '实名提交缺少姓名或证件号', { endpointId: req.endpointId })
      }
      const current = await requireBoundSession(valid.origin, req.endpointId)
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: 'POST',
        url: valid.href,
        headers: req.headers,
        bearer: current.accessToken,
        idempotencyKey: req.idempotencyKey,
        body: { legalName, idNumber, idType: req.idType ?? 'national_id' },
        timeoutMs: req.timeoutMs,
      })
      const body = ensureOk(reply, req.endpointId)
      const rn = sanitizeRealnameStatus(body)
      // 证件号与姓名原文绝不写入本地保险库
      await options.store.save({ ...current, realname: rn, updatedAt: now() })
      return rn
    })),

    publicRequest: (req) => wrap(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: req.method,
        url: valid.href,
        headers: req.headers,
        idempotencyKey: req.idempotencyKey,
        body: req.body,
        timeoutMs: req.timeoutMs,
      })
      return {
        status: reply.status,
        headers: reply.headers,
        body: reply.body,
      }
    }),
  }
}
