// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网页独立信任页源内的凭据保险库逻辑（设计文稿 §18 Online、§16.10、§32.2 #6，doc-v1.129.0）。
//
// - 仅运行在独立源（trust.html）内；令牌持久化仅落盘于信任页源专属 IndexedDB，主壳与扩展 JS 读写不到；
// - 与 Rust 侧 online_vault.rs 保持完全一致的安全不变量：禁用自动重定向（redirect: 'manual'）、
//   强制 X-Api-Version: 1、按 apiOrigin 绑定令牌、禁止生产明文 HTTP、绝不向调用方返回任何凭据原文。

import { sha256 } from '../shared/hash'
import { OnlineError, statusToOnlineErrorCode, type OnlineErrorCode } from '../shared/online-errors'
import {
  checkResponseProtocolVersion,
  createOnlineNonce,
  isAllowedAuthedVaultPath,
  isAllowedPaymentVaultPath,
  parseRetryAfterSec,
  readHeaderCaseInsensitive,
  sanitizeCustomHeaders,
  stripCredentialKeys,
  stripPaymentCredentialKeys,
  validateEndpointUrl,
} from '../shared/online-protocol'
import {
  ONLINE_PROTOCOL_VERSION,
  sanitizeAccountSessionSummary,
  sanitizePaymentBalanceEntry,
  sanitizePaymentOrderSummary,
  sanitizeRealnameStatus,
  type AccountSessionSummary,
  type HostVaultEndpointRequest,
  type HostVaultEnvelope,
  type HostVaultLoginRequest,
  type HostVaultRealnameSubmitRequest,
  type HostVaultTransferIssueRequest,
  type HostVaultTransferRedeemRequest,
  type OnlineDownloadPollReply,
  type OnlineDownloadRequest,
  type OnlineDownloadResult,
  type OnlineWireRequest,
  type OnlineWireResponse,
  type PaymentBalanceEntry,
  type PaymentCallbackPollRequest,
  type PaymentCallbackPollResult,
  type PaymentCallbackStartRequest,
  type PaymentCallbackStartResult,
  type PaymentOrderSummary,
  type RealnameStatus,
  type TransferIssueResult,
} from '../shared/online-types'

/** 与 TBD 15 单包上限（1 GiB）一致，避免信任页引入 pack-source / paths 闭包（SUI1–SUI3）。 */
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024
/** 普通 JSON API 响应上限（1 MiB），与 Rust 侧 MAX_RESPONSE_BYTES 一致。 */
const MAX_RESPONSE_BYTES = 1024 * 1024
const MAX_TRACKED_PAYMENTS = 32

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
  authedRequest(req: OnlineWireRequest): Promise<HostVaultEnvelope<OnlineWireResponse>>
  paymentRequest(req: OnlineWireRequest): Promise<HostVaultEnvelope<OnlineWireResponse>>
  paymentCallbackStart(req: PaymentCallbackStartRequest): Promise<HostVaultEnvelope<PaymentCallbackStartResult>>
  paymentCallbackPoll(req: PaymentCallbackPollRequest): Promise<HostVaultEnvelope<PaymentCallbackPollResult>>
  /** 仅独立信任源内部或双源测试回调模拟使用，不向主壳暴露。 */
  deliverIsolatedPaymentCallback?(
    callbackId: string,
    rawBody: string,
    headers?: Readonly<Record<string, string>>,
  ): Promise<{ readonly status: number }>
  downloadStart(req: OnlineDownloadRequest): Promise<HostVaultEnvelope<{ readonly downloadId: string }>>
  downloadPoll(req: { readonly downloadId: string }): Promise<HostVaultEnvelope<OnlineDownloadPollReply>>
  downloadCancel(req: { readonly downloadId: string }): Promise<HostVaultEnvelope<{ readonly cancelled: boolean }>>
}

export interface IsolatedVaultOptions {
  readonly store: OnlineVaultStore
  readonly fetchImpl?: typeof fetch
  readonly allowLoopbackHttp?: boolean
  readonly now?: () => number
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new OnlineError('ONLINE_OFFLINE', '当前环境不支持 WebCrypto HMAC-SHA256 验签', { status: 500 })
  }
  const enc = new TextEncoder()
  const key = await subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await subtle.sign('HMAC', key, enc.encode(message))
  const bytes = new Uint8Array(sig)
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0')
  }
  return hex
}

function constantTimeEqualAscii(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function finiteClamped(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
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
    if (params.idempotencyKey !== undefined) {
      const idem = typeof params.idempotencyKey === 'string' ? params.idempotencyKey.trim() : ''
      if (idem) {
        if (
          typeof params.idempotencyKey !== 'string'
          || /[\x00-\x1f\x7f\r\n]/.test(params.idempotencyKey)
          || idem.length > 128
          || !/^[\x21-\x7e]+$/.test(idem)
        ) {
          throw new OnlineError('ONLINE_INVALID_REQUEST', '幂等键 Idempotency-Key 格式无效', { status: 400, endpointId: params.endpointId })
        }
        headers['Idempotency-Key'] = idem
      }
    }

    const timeoutMs = finiteClamped(params.timeoutMs, 15_000, 1_000, 30_000)
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined
    let activeReader: { cancel(): Promise<void> } | undefined
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        controller?.abort()
        void activeReader?.cancel().catch(() => {})
        reject(new OnlineError('ONLINE_TIMEOUT', '在线请求超时', { status: 504, endpointId: params.endpointId }))
      }, timeoutMs)
    })

    const run = async (): Promise<{ status: number; headers: Record<string, string>; body: unknown }> => {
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
        if (timedOut || controller?.signal.aborted) {
          throw new OnlineError('ONLINE_TIMEOUT', '在线请求超时', { status: 504, endpointId: params.endpointId })
        }
        throw new OnlineError('ONLINE_OFFLINE', err instanceof Error ? err.message : '网络不可达', { endpointId: params.endpointId })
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

      const rawLen = readHeaderCaseInsensitive(respHeaders, 'content-length')
      const contentLen = rawLen && /^\d+$/.test(rawLen.trim()) ? Number(rawLen.trim()) : undefined
      if (contentLen !== undefined && contentLen > MAX_RESPONSE_BYTES) {
        void response.body?.cancel?.().catch(() => {})
        throw new OnlineError('ONLINE_SERVER_ERROR', '读取响应体失败或超出大小上限', { status: 502, endpointId: params.endpointId })
      }

      let text = ''
      const reader = response.body?.getReader?.()
      if (reader) {
        activeReader = reader
        try {
          const chunks: Uint8Array[] = []
          let total = 0
          for (;;) {
            if (timedOut) {
              void reader.cancel().catch(() => {})
              throw new OnlineError('ONLINE_TIMEOUT', '在线请求超时', { status: 504, endpointId: params.endpointId })
            }
            const { done, value } = await reader.read()
            if (done) break
            if (value && value.byteLength > 0) {
              total += value.byteLength
              if (total > MAX_RESPONSE_BYTES) {
                void reader.cancel().catch(() => {})
                throw new OnlineError('ONLINE_SERVER_ERROR', '读取响应体失败或超出大小上限', { status: 502, endpointId: params.endpointId })
              }
              chunks.push(value)
            }
          }
          const combined = new Uint8Array(total)
          let offset = 0
          for (const c of chunks) {
            combined.set(c, offset)
            offset += c.byteLength
          }
          text = new TextDecoder().decode(combined)
        } finally {
          activeReader = undefined
        }
      } else if (typeof response.arrayBuffer === 'function') {
        const buf = new Uint8Array(await response.arrayBuffer())
        if (buf.byteLength > MAX_RESPONSE_BYTES) {
          throw new OnlineError('ONLINE_SERVER_ERROR', '读取响应体失败或超出大小上限', { status: 502, endpointId: params.endpointId })
        }
        text = new TextDecoder().decode(buf)
      } else {
        text = await response.text().catch(() => '')
        if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) {
          throw new OnlineError('ONLINE_SERVER_ERROR', '读取响应体失败或超出大小上限', { status: 502, endpointId: params.endpointId })
        }
      }

      let body: unknown = null
      if (text.trim()) {
        try {
          body = JSON.parse(text)
        } catch {
          body = null
        }
      }
      return { status: response.status, headers: respHeaders, body }
    }

    const runPromise = run()
    // 超时先触发后，丢弃底层流或 fetch 随后抛出的拒绝，避免产生未捕获拒绝
    void runPromise.catch(() => {})
    try {
      return await Promise.race([runPromise, timeoutPromise])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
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

  function assertExactPath(href: string, expected: string, endpointId: string): void {
    const pathname = new URL(href).pathname
    if (
      pathname.includes('..')
      || pathname.includes('\\')
      || pathname.includes('%')
      || pathname.includes(';')
      || pathname.includes('//')
      || /[\x00-\x1f\x7f\r\n]/.test(pathname)
      || pathname !== expected
    ) {
      throw new OnlineError('ONLINE_ENDPOINT_INVALID', `请求路径与账号端点声明不匹配：${pathname}`, { endpointId })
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

  interface LocalDownloadJob {
    status: OnlineDownloadPollReply['status']
    receivedBytes: number
    totalBytes?: number
    result?: OnlineDownloadResult
    error?: OnlineError
    cancelled: boolean
    controller?: AbortController
  }

  const MAX_CONCURRENT_DOWNLOADS = 4
  const MAX_TRACKED_DOWNLOADS = 32
  const SHA256_TAG_RE = /^sha256:[a-f0-9]{64}$/
  const downloads = new Map<string, LocalDownloadJob>()
  const downloadOrder: string[] = []

  interface PendingIsolatedPaymentSecret {
    readonly origin: string
    readonly accountId: string
    readonly callbackSecret?: string
    readonly providerToken?: string
    readonly createdAt: number
  }
  interface IsolatedPaymentJob {
    readonly callbackId: string
    readonly orderId: string
    readonly origin: string
    readonly accountId: string
    readonly verifyUrl: string
    readonly headers: Readonly<Record<string, string>>
    readonly nonce: string
    callbackSecret?: string
    providerToken?: string
    readonly expiresAt: number
    status: 'pending' | 'verifying' | 'paid' | 'failed' | 'cancelled' | 'expired'
    order?: PaymentOrderSummary
    balances?: readonly PaymentBalanceEntry[]
    error?: { readonly code: OnlineErrorCode; readonly message: string; readonly status: number }
  }
  const pendingPaymentSecrets = new Map<string, PendingIsolatedPaymentSecret>()
  const paymentCallbacks = new Map<string, IsolatedPaymentJob>()
  const paymentCallbackOrder: string[] = []

  const clearPaymentState = () => {
    pendingPaymentSecrets.clear()
    paymentCallbacks.clear()
    paymentCallbackOrder.length = 0
  }

  const sweepCallbacks = (ts: number) => {
    for (const [k, s] of pendingPaymentSecrets) {
      if (ts - s.createdAt > 900_000) pendingPaymentSecrets.delete(k)
    }
    // 已过期的空闲 pending 回调转入 expired 并清密文，确保达到跟踪上限时可被正常回收
    for (const j of paymentCallbacks.values()) {
      if (j.status === 'pending' && ts >= j.expiresAt) {
        j.status = 'expired'
        j.callbackSecret = undefined
        j.providerToken = undefined
      }
    }
    for (let i = 0; i < paymentCallbackOrder.length && paymentCallbacks.size >= MAX_TRACKED_PAYMENTS;) {
      const id = paymentCallbackOrder[i]!
      const j = paymentCallbacks.get(id)
      if (!j || (j.status !== 'pending' && j.status !== 'verifying')) {
        paymentCallbackOrder.splice(i, 1)
        paymentCallbacks.delete(id)
      } else {
        i++
      }
    }
  }

  const sweepDownloads = () => {
    for (let i = 0; i < downloadOrder.length && downloads.size >= MAX_TRACKED_DOWNLOADS;) {
      const id = downloadOrder[i]!
      const job = downloads.get(id)
      if (!job || (job.status !== 'running' && job.status !== 'verifying')) {
        downloadOrder.splice(i, 1)
        downloads.delete(id)
      } else {
        i++
      }
    }
  }

  const runWebDownload = async (
    job: LocalDownloadJob,
    url: string,
    req: OnlineDownloadRequest,
    expectedSha256: string,
    maxBytes: number,
  ): Promise<void> => {
    if (!fetchFn) {
      job.status = 'error'
      job.error = new OnlineError('ONLINE_OFFLINE', '当前环境不支持网络请求', { endpointId: req.endpointId })
      return
    }
    const timeoutMs = finiteClamped(req.timeoutMs, 120_000, 5_000, 600_000)
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined
    job.controller = controller
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined
    try {
      const headers: Record<string, string> = {
        Accept: 'application/zip, application/octet-stream',
        'X-Api-Version': String(ONLINE_PROTOCOL_VERSION),
        ...sanitizeCustomHeaders(req.headers),
      }
      let response: Response
      try {
        response = await fetchFn(url, {
          method: 'GET',
          headers,
          credentials: 'omit',
          redirect: 'manual',
          ...(controller ? { signal: controller.signal } : {}),
        })
      } catch (err) {
        if (job.cancelled) {
          job.status = 'cancelled'
          return
        }
        if (controller?.signal.aborted) {
          throw new OnlineError('ONLINE_TIMEOUT', '热更新下载超时', { status: 504, endpointId: req.endpointId })
        }
        throw new OnlineError('ONLINE_OFFLINE', err instanceof Error ? err.message : '网络不可达', { endpointId: req.endpointId })
      }
      if (job.cancelled) {
        job.status = 'cancelled'
        return
      }
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        throw new OnlineError('ONLINE_ENDPOINT_INVALID', '安全策略禁止热更新下载地址自动重定向', {
          status: response.status,
          endpointId: req.endpointId,
        })
      }
      const respHeaders: Record<string, string> = {}
      response.headers.forEach((v, k) => {
        respHeaders[k.toLowerCase()] = v
      })
      checkResponseProtocolVersion(respHeaders, req.endpointId)
      if (!response.ok) {
        let bodyObj: Record<string, unknown> = {}
        try {
          const parsed: unknown = JSON.parse(await response.text())
          if (parsed && typeof parsed === 'object') bodyObj = parsed as Record<string, unknown>
        } catch {
          // 忽略非 JSON 错误体
        }
        const errObj = bodyObj.error && typeof bodyObj.error === 'object' ? (bodyObj.error as Record<string, unknown>) : bodyObj
        const code = statusToOnlineErrorCode(response.status, errObj.code)
        const message = typeof errObj.message === 'string' ? errObj.message : undefined
        const retryAfterSec = parseRetryAfterSec(readHeaderCaseInsensitive(respHeaders, 'retry-after'))
        throw new OnlineError(code, message, { status: response.status, retryAfterSec, endpointId: req.endpointId })
      }
      const rawLen = readHeaderCaseInsensitive(respHeaders, 'content-length')
      const contentLen = rawLen && /^\d+$/.test(rawLen.trim()) ? Number(rawLen.trim()) : undefined
      if (contentLen !== undefined) {
        if (contentLen > maxBytes) {
          throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新归档体积超出单包上限', { endpointId: req.endpointId })
        }
        if (req.expectedSize !== undefined && contentLen !== req.expectedSize) {
          throw new OnlineError('HOTFIX_HASH_MISMATCH', '下载归档响应体积与清单声明不一致', { endpointId: req.endpointId })
        }
        job.totalBytes = contentLen
      }
      let bytes: Uint8Array
      const reader = response.body?.getReader?.()
      if (reader) {
        const chunks: Uint8Array[] = []
        let received = 0
        for (;;) {
          if (job.cancelled) {
            void reader.cancel().catch(() => {})
            job.status = 'cancelled'
            return
          }
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.byteLength > 0) {
            received += value.byteLength
            if (received > maxBytes) {
              void reader.cancel().catch(() => {})
              throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新下载字节超出单包上限', { endpointId: req.endpointId })
            }
            chunks.push(value)
            job.receivedBytes = received
          }
        }
        bytes = new Uint8Array(received)
        let offset = 0
        for (const c of chunks) {
          bytes.set(c, offset)
          offset += c.byteLength
        }
      } else {
        const buf = new Uint8Array(await response.arrayBuffer())
        if (buf.byteLength > maxBytes) {
          throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新下载字节超出单包上限', { endpointId: req.endpointId })
        }
        bytes = buf
        job.receivedBytes = bytes.byteLength
      }
      if (job.cancelled) {
        job.status = 'cancelled'
        return
      }
      job.status = 'verifying'
      job.totalBytes = bytes.byteLength
      if (req.expectedSize !== undefined && bytes.byteLength !== req.expectedSize) {
        throw new OnlineError('HOTFIX_HASH_MISMATCH', '下载归档实际大小与清单声明不符', { endpointId: req.endpointId })
      }
      const actualSha256 = await sha256(bytes)
      if (actualSha256 !== expectedSha256) {
        throw new OnlineError('HOTFIX_HASH_MISMATCH', '下载归档 SHA-256 校验未通过', { endpointId: req.endpointId })
      }
      const lastModRaw = readHeaderCaseInsensitive(respHeaders, 'last-modified')
      const lastModMs = lastModRaw ? Date.parse(lastModRaw) : Number.NaN
      job.result = {
        kind: 'bytes',
        bytes,
        sha256: actualSha256,
        size: bytes.byteLength,
        url,
        ...(Number.isFinite(lastModMs) && lastModMs >= 0 ? { modifiedAt: Math.floor(lastModMs) } : {}),
      }
      job.status = 'complete'
    } catch (error) {
      if (job.cancelled || (error instanceof OnlineError && error.code === 'HOTFIX_CANCELLED')) {
        job.status = 'cancelled'
        return
      }
      job.status = 'error'
      job.error = error instanceof OnlineError
        ? error
        : new OnlineError('ONLINE_OFFLINE', error instanceof Error ? error.message : '热更新下载失败', { endpointId: req.endpointId })
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      job.controller = undefined
    }
  }

  return {
    status: () => wrap(() => serial(async () => summaryOf(await options.store.load()))),

    login: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      assertExactPath(valid.href, '/v1/account/login', req.endpointId)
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
      clearPaymentState()
      return summaryOf(record)
    })),

    session: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      assertExactPath(valid.href, '/v1/account/session', req.endpointId)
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
          clearPaymentState()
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
      assertExactPath(valid.href, '/v1/account/refresh', req.endpointId)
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
          clearPaymentState()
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
      clearPaymentState()
      if (current && req.url) {
        try {
          const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
          assertExactPath(valid.href, '/v1/account/logout', req.endpointId)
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

    issueTransfer: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      assertExactPath(valid.href, '/v1/account/transfer/issue', req.endpointId)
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
      let body: Record<string, unknown>
      try {
        body = ensureOk(reply, req.endpointId)
      } catch (err) {
        if (err instanceof OnlineError && err.code === 'AUTH_TOKEN_REVOKED') {
          await options.store.clear()
          clearPaymentState()
        }
        throw err
      }
      const transferCode = typeof body.transferCode === 'string' ? body.transferCode.trim() : ''
      if (!transferCode) throw new OnlineError('ONLINE_SERVER_ERROR', '服务端未返回有效引继码', { status: 502, endpointId: req.endpointId })
      const expiresAt = typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? Math.floor(body.expiresAt) : 0
      return Object.freeze({ transferCode, expiresAt })
    })),

    redeemTransfer: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      assertExactPath(valid.href, '/v1/account/transfer/redeem', req.endpointId)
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
      clearPaymentState()
      return summaryOf(record)
    })),

    realnameStatus: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      assertExactPath(valid.href, '/v1/account/realname', req.endpointId)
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
          clearPaymentState()
        }
        throw err
      }
      const rn = sanitizeRealnameStatus(body)
      await options.store.save({ ...current, realname: rn, updatedAt: now() })
      return rn
    })),

    submitRealname: (req) => wrap(() => serial(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      assertExactPath(valid.href, '/v1/account/realname', req.endpointId)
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
      let body: Record<string, unknown>
      try {
        body = ensureOk(reply, req.endpointId)
      } catch (err) {
        if (err instanceof OnlineError && err.code === 'AUTH_TOKEN_REVOKED') {
          await options.store.clear()
          clearPaymentState()
        }
        throw err
      }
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

    authedRequest: (req) => wrap(() => serial(async () => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '受限鉴权代理仅支持 GET 或 POST 方法', { endpointId: req.endpointId })
      }
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const parsedPath = new URL(valid.href).pathname
      if (!isAllowedAuthedVaultPath(parsedPath)) {
        throw new OnlineError('ONLINE_ENDPOINT_INVALID', `受限鉴权路由拒绝未列入白名单的路径：${parsedPath}`, { endpointId: req.endpointId })
      }
      const current = await requireBoundSession(valid.origin, req.endpointId)
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: req.method,
        url: valid.href,
        headers: req.headers,
        bearer: current.accessToken,
        idempotencyKey: req.idempotencyKey,
        body: req.method === 'POST' ? (req.body ?? {}) : undefined,
        timeoutMs: req.timeoutMs,
      })
      if (reply.status === 401) {
        const bodyObj = reply.body && typeof reply.body === 'object' ? (reply.body as Record<string, unknown>) : {}
        const errObj = bodyObj.error && typeof bodyObj.error === 'object' ? (bodyObj.error as Record<string, unknown>) : bodyObj
        if (errObj.code === 'AUTH_TOKEN_REVOKED') {
          await options.store.clear()
          clearPaymentState()
        }
      }
      return {
        status: reply.status,
        headers: reply.headers,
        body: stripCredentialKeys(reply.body),
      }
    })),

    paymentRequest: (req) => wrap(() => serial(async () => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '支付宿主路由仅支持 GET 或 POST 方法', { endpointId: req.endpointId })
      }
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const parsedPath = new URL(valid.href).pathname
      if (!isAllowedPaymentVaultPath(parsedPath)) {
        throw new OnlineError('ONLINE_ENDPOINT_INVALID', `支付宿主路由拒绝未列入白名单的路径：${parsedPath}`, { endpointId: req.endpointId })
      }
      const current = await requireBoundSession(valid.origin, req.endpointId)
      const reply = await sendHttp({
        endpointId: req.endpointId,
        method: req.method,
        url: valid.href,
        headers: req.headers,
        bearer: current.accessToken,
        idempotencyKey: req.idempotencyKey,
        body: req.method === 'POST' ? (req.body ?? {}) : undefined,
        timeoutMs: req.timeoutMs,
      })
      if (reply.status === 401) {
        const bodyObj = reply.body && typeof reply.body === 'object' ? (reply.body as Record<string, unknown>) : {}
        const errObj = bodyObj.error && typeof bodyObj.error === 'object' ? (bodyObj.error as Record<string, unknown>) : bodyObj
        if (errObj.code === 'AUTH_TOKEN_REVOKED') {
          await options.store.clear()
          clearPaymentState()
        }
      }
      if (reply.status >= 200 && reply.status < 300) {
        const bodyObj = reply.body && typeof reply.body === 'object' ? (reply.body as Record<string, unknown>) : {}
        const orderObj = bodyObj.order && typeof bodyObj.order === 'object' ? (bodyObj.order as Record<string, unknown>) : bodyObj
        const orderId = typeof (orderObj.orderId ?? orderObj.id) === 'string' ? String(orderObj.orderId ?? orderObj.id).trim() : ''
        const callbackSecret = typeof (orderObj.callbackSecret ?? bodyObj.callbackSecret ?? orderObj.webhookSecret ?? bodyObj.webhookSecret) === 'string'
          ? String(orderObj.callbackSecret ?? bodyObj.callbackSecret ?? orderObj.webhookSecret ?? bodyObj.webhookSecret).trim()
          : undefined
        const providerToken = typeof (orderObj.providerToken ?? bodyObj.providerToken ?? orderObj.clientSecret ?? bodyObj.clientSecret) === 'string'
          ? String(orderObj.providerToken ?? bodyObj.providerToken ?? orderObj.clientSecret ?? bodyObj.clientSecret).trim()
          : undefined
        if (orderId && (callbackSecret || providerToken)) {
          pendingPaymentSecrets.set(orderId, { origin: valid.origin, accountId: current.accountId, callbackSecret, providerToken, createdAt: now() })
        }
      }
      return {
        status: reply.status,
        headers: reply.headers,
        body: stripPaymentCredentialKeys(reply.body),
      }
    })),

    paymentCallbackStart: (req) => wrap(() => serial(async () => {
      const orderId = typeof req.orderId === 'string' ? req.orderId.trim() : ''
      if (!orderId) throw new OnlineError('ONLINE_INVALID_REQUEST', '缺少合法的订单标识 orderId')
      const valid = validateEndpointUrl(req.verifyUrl, { allowLoopbackHttp, endpointId: 'payment.order.verify' })
      assertExactPath(valid.href, '/v1/payment/orders/verify', 'payment.order.verify')
      const session = await requireBoundSession(valid.origin, 'payment.order.verify')
      const ts = now()
      sweepCallbacks(ts)
      const callbackId = createOnlineNonce()
      const callbackNonce = createOnlineNonce()
      let ttl = 120_000
      if (req.timeoutMs !== undefined) {
        if (typeof req.timeoutMs !== 'number' || !Number.isFinite(req.timeoutMs) || req.timeoutMs <= 0) {
          throw new OnlineError('ONLINE_INVALID_REQUEST', 'timeoutMs 须为有限正数')
        }
        ttl = Math.min(300_000, Math.max(5_000, Math.floor(req.timeoutMs)))
      }
      const expiresAt = ts + ttl
      if (!Number.isFinite(expiresAt) || expiresAt <= ts) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '支付回调过期时间无效')
      }
      const secretEntry = pendingPaymentSecrets.get(orderId)
      const matchedSecret = secretEntry?.origin === valid.origin && secretEntry.accountId === session.accountId
        ? secretEntry
        : undefined
      const job: IsolatedPaymentJob = {
        callbackId,
        orderId,
        origin: valid.origin,
        accountId: session.accountId,
        verifyUrl: valid.href,
        headers: req.headers ?? {},
        nonce: callbackNonce,
        callbackSecret: matchedSecret?.callbackSecret,
        providerToken: matchedSecret?.providerToken,
        expiresAt,
        status: 'pending',
      }
      paymentCallbacks.set(callbackId, job)
      paymentCallbackOrder.push(callbackId)
      return {
        callbackId,
        callbackUrl: `${valid.origin}/trust-payment-callback/${callbackId}`,
        callbackNonce,
        channelKind: 'trust-origin-redirect' as const,
        expiresAt,
      }
    })),

    paymentCallbackPoll: (req) => wrap(async () => {
      const callbackId = typeof req.callbackId === 'string' ? req.callbackId.trim() : ''
      const job = callbackId ? paymentCallbacks.get(callbackId) : undefined
      if (!job) throw new OnlineError('ONLINE_NOT_FOUND', '未找到对应的支付回调会话', { status: 404 })
      if (req.action === 'cancel') {
        if (job.status === 'pending') job.status = 'cancelled'
        job.callbackSecret = undefined
        job.providerToken = undefined
        pendingPaymentSecrets.delete(job.orderId)
      } else if (job.status === 'pending' && now() >= job.expiresAt) {
        job.status = 'expired'
        job.callbackSecret = undefined
        job.providerToken = undefined
      }
      return {
        callbackId: job.callbackId,
        orderId: job.orderId,
        status: job.status,
        ...(job.order ? { order: job.order } : {}),
        ...(job.balances ? { balances: job.balances } : {}),
        ...(job.error ? { error: job.error } : {}),
      }
    }),

    async deliverIsolatedPaymentCallback(callbackId, rawBody, headers = {}) {
      const job = paymentCallbacks.get(callbackId)
      if (!job) return { status: 404 }
      if (job.status !== 'pending') return { status: 409 }
      if (now() >= job.expiresAt) {
        job.status = 'expired'
        job.callbackSecret = undefined
        job.providerToken = undefined
        return { status: 410 }
      }
      let parsed: Record<string, unknown> = {}
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>
      } catch {}
      const gotNonce = String(parsed.nonce ?? parsed.callbackNonce ?? readHeaderCaseInsensitive(headers, 'x-payment-nonce') ?? '').trim()
      const gotOrder = typeof parsed.orderId === 'string' ? parsed.orderId.trim() : ''
      if (!constantTimeEqualAscii(gotNonce, job.nonce) || gotOrder !== job.orderId) {
        job.status = 'failed'
        job.error = { code: 'PAYMENT_VERIFY_FAILED', message: '支付回调防重放口令或订单标识校验失败', status: 422 }
        job.callbackSecret = undefined
        job.providerToken = undefined
        return { status: 403 }
      }
      // 在进入异步 HMAC 验签前同步锁定为 verifying，防止并发回调重复核验下单
      const callbackSecret = typeof job.callbackSecret === 'string' ? job.callbackSecret.trim() : ''
      if (!callbackSecret) {
        job.status = 'failed'
        job.error = { code: 'PAYMENT_VERIFY_FAILED', message: '缺少支付回调验签秘钥，拒绝未验签回调', status: 403 }
        job.callbackSecret = undefined
        job.providerToken = undefined
        return { status: 403 }
      }
      job.status = 'verifying'
      job.callbackSecret = undefined
      const providedSig = String(readHeaderCaseInsensitive(headers, 'x-payment-signature') ?? '')
        .trim()
        .replace(/^sha256=/i, '')
        .toLowerCase()
      const expectedSig = await hmacSha256Hex(callbackSecret, `${job.callbackId}:${job.orderId}:${job.nonce}:${rawBody}`)
      if (!constantTimeEqualAscii(providedSig, expectedSig)) {
        job.status = 'failed'
        job.error = { code: 'PAYMENT_VERIFY_FAILED', message: '支付回调 HMAC-SHA256 签名校验未通过', status: 422 }
        job.providerToken = undefined
        return { status: 403 }
      }
      try {
        const current = await requireBoundSession(job.origin, 'payment.order.verify')
        if (current.accountId !== job.accountId) {
          throw new OnlineError('AUTH_TOKEN_EXPIRED', '当前登录账号已变更，拒绝跨账号核验支付回调', { status: 401 })
        }
        const reply = await sendHttp({
          endpointId: 'payment.order.verify',
          method: 'POST',
          url: job.verifyUrl,
          headers: job.headers,
          bearer: current.accessToken,
          idempotencyKey: `pay-verify-${job.callbackId.slice(0, 16)}`,
          body: {
            orderId: job.orderId,
            callbackId: job.callbackId,
            callbackNonce: job.nonce,
            ...(parsed.receiptRaw !== undefined ? { receiptRaw: parsed.receiptRaw } : {}),
            ...(parsed.providerSignature !== undefined ? { providerSignature: parsed.providerSignature } : {}),
            ...(job.providerToken ? { providerToken: job.providerToken } : {}),
          },
          timeoutMs: 15_000,
        })
        if (reply.status === 401) {
          const bObj = reply.body && typeof reply.body === 'object' ? (reply.body as Record<string, unknown>) : {}
          const eObj = bObj.error && typeof bObj.error === 'object' ? (bObj.error as Record<string, unknown>) : bObj
          if (eObj.code === 'AUTH_TOKEN_REVOKED') {
            await serial(async () => {
              const latest = await options.store.load()
              if (latest?.accessToken === current.accessToken && latest.accountId === current.accountId) {
                await options.store.clear()
                clearPaymentState()
              }
            })
          }
        }
        const okBody = ensureOk(reply, 'payment.order.verify') as Record<string, unknown>
        const cleanBody = stripPaymentCredentialKeys(okBody) as Record<string, unknown>
        job.order = sanitizePaymentOrderSummary(cleanBody.order, { allowLoopbackHttp, nowMs: now() })
        job.balances = Array.isArray(cleanBody.balances)
          ? cleanBody.balances.map(sanitizePaymentBalanceEntry).filter((b): b is PaymentBalanceEntry => Boolean(b))
          : undefined
        job.status = 'paid'
        return { status: 200 }
      } catch (err) {
        job.status = 'failed'
        const oe = err instanceof OnlineError ? err : new OnlineError('PAYMENT_VERIFY_FAILED', err instanceof Error ? err.message : undefined)
        job.error = { code: oe.code, message: oe.message, status: oe.status }
        return { status: oe.status >= 400 ? oe.status : 422 }
      } finally {
        job.callbackSecret = undefined
        job.providerToken = undefined
        pendingPaymentSecrets.delete(job.orderId)
      }
    },

    downloadStart: (req) => wrap(async () => {
      const valid = validateEndpointUrl(req.url, { allowLoopbackHttp, endpointId: req.endpointId })
      const expectedSha256 = req.expectedSha256?.trim().toLowerCase() ?? ''
      if (!SHA256_TAG_RE.test(expectedSha256)) {
        throw new OnlineError('HOTFIX_MANIFEST_INVALID', '缺少合法的 expectedSha256 校验值', { endpointId: req.endpointId })
      }
      let maxBytes = MAX_DOWNLOAD_BYTES
      if (req.maxBytes !== undefined) {
        if (typeof req.maxBytes !== 'number' || !Number.isFinite(req.maxBytes) || req.maxBytes < 1) {
          throw new OnlineError('HOTFIX_MANIFEST_INVALID', 'maxBytes 须为有限正数', { endpointId: req.endpointId })
        }
        maxBytes = Math.min(MAX_DOWNLOAD_BYTES, Math.floor(req.maxBytes))
      }
      if (req.expectedSize !== undefined && (!Number.isInteger(req.expectedSize) || req.expectedSize <= 0 || req.expectedSize > maxBytes)) {
        throw new OnlineError('HOTFIX_MANIFEST_INVALID', 'expectedSize 超出单包上限', { endpointId: req.endpointId })
      }
      sweepDownloads()
      let active = 0
      for (const j of downloads.values()) {
        if (j.status === 'running' || j.status === 'verifying') active++
      }
      if (active >= MAX_CONCURRENT_DOWNLOADS) {
        throw new OnlineError('RATE_LIMITED', '并发热更新下载任务已达上限，请稍后重试', { status: 429, endpointId: req.endpointId })
      }
      const downloadId = createOnlineNonce()
      const job: LocalDownloadJob = {
        status: 'running',
        receivedBytes: 0,
        ...(req.expectedSize !== undefined ? { totalBytes: req.expectedSize } : {}),
        cancelled: false,
      }
      downloads.set(downloadId, job)
      downloadOrder.push(downloadId)
      void runWebDownload(job, valid.href, req, expectedSha256, maxBytes)
      return { downloadId }
    }),

    downloadPoll: (req) => wrap(async () => {
      const id = req?.downloadId?.trim()
      const job = id ? downloads.get(id) : undefined
      if (!job) {
        throw new OnlineError('ONLINE_NOT_FOUND', '未找到对应的下载任务', { status: 404 })
      }
      const reply: OnlineDownloadPollReply = {
        status: job.status,
        receivedBytes: job.receivedBytes,
        ...(job.totalBytes !== undefined ? { totalBytes: job.totalBytes } : {}),
        ...(job.status === 'complete' && job.result ? { result: job.result } : {}),
        ...(job.status === 'error' && job.error
          ? {
            error: {
              code: job.error.code,
              message: job.error.message,
              status: job.error.status,
              ...(job.error.retryAfterSec !== undefined ? { retryAfterSec: job.error.retryAfterSec } : {}),
            },
          }
          : {}),
      }
      if (job.status === 'complete' && job.result?.kind === 'bytes') {
        // 交出字节后立即释放信任页侧缓存，避免多份大包滞留内存
        downloads.delete(id)
      }
      return reply
    }),

    downloadCancel: (req) => wrap(async () => {
      const id = req?.downloadId?.trim()
      const job = id ? downloads.get(id) : undefined
      if (!job) return { cancelled: false }
      job.cancelled = true
      job.controller?.abort()
      return { cancelled: true }
    }),
  }
}
