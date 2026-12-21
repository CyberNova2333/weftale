// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 商城目录、宿主持有凭据支付通道与订单核验子域（设计文稿 §18 Online、§29 Phase 5 第 4 批，doc-v1.132.0）。
//
// - payment:catalog（products/balances 只读 public，refresh/refreshBalances 管理 closed）；
// - payment:orders（list/get 只读 public，status/create/checkout/pollCheckout/verify/cancel 管理 closed）；
// - 内置通道经专属 host.online.payment.* 与宿主持有回环/信任源回调核验，绝不让密钥或回调秘钥跨出隔离边界；
// - 切换至第三方 payment:provider@1 或第三方传输适配器后严禁访问内置保险库，且绝不自动改写本地 Save 存档。

import { OnlineError, isOnlineErrorCode } from '../../shared/online-errors'
import {
  ONLINE_ENDPOINTS,
  assertWireSuccess,
  buildQueryPath,
  createOnlineNonce,
  executeWithRetry,
  stripCredentialKeys,
  stripPaymentCredentialKeys,
  validateEndpointUrl,
  type OnlineEndpointId,
} from '../../shared/online-protocol'
import {
  sanitizePaymentBalanceEntry,
  sanitizePaymentOrderSummary,
  sanitizePaymentProduct,
  type OnlineWireRequest,
  type OnlineWireResponse,
  type PaymentBalanceEntry,
  type PaymentBalanceSnapshot,
  type PaymentCallbackPollRequest,
  type PaymentCallbackPollResult,
  type PaymentCallbackStartRequest,
  type PaymentCallbackStartResult,
  type PaymentCatalogSnapshot,
  type PaymentChannelKind,
  type PaymentCheckoutInput,
  type PaymentCreateOrderInput,
  type PaymentOrderEventPayload,
  type PaymentOrderSummary,
  type PaymentOrdersSnapshot,
  type PaymentProduct,
  type PaymentProvider,
  type PaymentVerifyInput,
} from '../../shared/online-types'

export interface PaymentOrderCheckoutResult {
  readonly order: PaymentOrderSummary
  readonly callback: PaymentCallbackStartResult
  readonly balances?: readonly PaymentBalanceEntry[]
}

export interface PaymentOrderVerifyResult {
  readonly order: PaymentOrderSummary
  readonly balances?: readonly PaymentBalanceEntry[]
}

export interface PaymentCatalogService {
  products(): Promise<PaymentCatalogSnapshot>
  balances(): Promise<PaymentBalanceSnapshot>
  refresh(options?: { readonly silentOffline?: boolean }): Promise<PaymentCatalogSnapshot>
  refreshBalances(options?: { readonly silentOffline?: boolean }): Promise<PaymentBalanceSnapshot>
}

export interface PaymentOrdersService {
  list(): Promise<PaymentOrdersSnapshot>
  get(orderId: string): Promise<PaymentOrderSummary | undefined>
  status(orderId: string): Promise<PaymentOrderSummary>
  create(input: PaymentCreateOrderInput): Promise<PaymentOrderSummary>
  checkout(input: PaymentCheckoutInput): Promise<PaymentOrderCheckoutResult>
  pollCheckout(callbackId: string): Promise<PaymentCallbackPollResult>
  verify(input: PaymentVerifyInput): Promise<PaymentOrderVerifyResult>
  cancel(orderId: string, callbackId?: string): Promise<PaymentOrderSummary>
}

export interface PaymentManagerDeps {
  readonly allowLoopbackHttp: boolean
  readonly now: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly hasActiveRoute: () => boolean
  readonly hostChannelKind: () => PaymentChannelKind
  readonly isUsingExternalTransport: () => boolean
  resolveEndpoint(endpointId: OnlineEndpointId, explicitBaseUrl?: string, explicitPath?: string): {
    url: string
    origin: string
    headers: Record<string, string>
    timeoutMs: number
  }
  sendPublic(req: OnlineWireRequest): Promise<OnlineWireResponse>
  sendTransportPayment(req: OnlineWireRequest): Promise<OnlineWireResponse>
  vaultPaymentRequest(req: OnlineWireRequest): Promise<OnlineWireResponse>
  vaultPaymentCallbackStart(req: PaymentCallbackStartRequest): Promise<PaymentCallbackStartResult>
  vaultPaymentCallbackPoll(req: PaymentCallbackPollRequest): Promise<PaymentCallbackPollResult>
  currentProvider(): { name: string; impl: PaymentProvider }
  onTokenRevoked(): void
  readonly captureRevokeGuard?: () => (() => void)
  emitOrderEvent(payload: PaymentOrderEventPayload): void
  emitUiChange(): void
}

function isQuietOfflineError(error: unknown): boolean {
  return error instanceof OnlineError && (error.code === 'ONLINE_OFFLINE' || error.code === 'ONLINE_TIMEOUT')
}

const MAX_PRODUCTS = 500
const MAX_BALANCES = 100
const MAX_ORDERS = 64
const MAX_CALLBACK_MAPPINGS = 64
const VALID_POLL_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'verifying',
  'paid',
  'failed',
  'cancelled',
  'expired',
])

function isTerminalCallbackStatus(status: PaymentCallbackPollResult['status']): boolean {
  return status === 'paid' || status === 'failed' || status === 'cancelled' || status === 'expired'
}

export function createPaymentManager(deps: PaymentManagerDeps): {
  readonly catalogService: PaymentCatalogService
  readonly ordersService: PaymentOrdersService
  clearAccountState(silent?: boolean): void
  clearProviderState(silent?: boolean): void
  clearPublicState(silent?: boolean): void
  dispose(): void
} {
  let disposed = false
  let accountGen = 0
  let providerGen = 0
  let publicGen = 0
  let catalogRefreshGen = 0

  let productsList: PaymentProduct[] = []
  let catalogSyncedAt: number | undefined
  let balancesList: PaymentBalanceEntry[] = []
  let balancesSyncedAt: number | undefined
  let ordersList: PaymentOrderSummary[] = []
  let ordersSyncedAt: number | undefined

  const orderToCallback = new Map<string, string>()
  const callbackToProvider = new Map<string, string>()
  const inflightCreates = new Map<string, Promise<PaymentOrderSummary>>()
  const inflightVerifies = new Map<string, Promise<PaymentOrderVerifyResult>>()

  const captureRevoke = (): (() => void) =>
    deps.captureRevokeGuard ? deps.captureRevokeGuard() : deps.onTokenRevoked

  const evictOrderCallback = (orderId?: string, explicitCallbackId?: string) => {
    const mappedCid = orderId ? orderToCallback.get(orderId) : undefined
    if (orderId) orderToCallback.delete(orderId)
    if (mappedCid) callbackToProvider.delete(mappedCid)
    if (explicitCallbackId) callbackToProvider.delete(explicitCallbackId)
  }

  const recordCallbackMapping = (orderId: string, callbackId: string, providerName: string) => {
    evictOrderCallback(orderId, callbackId)
    orderToCallback.set(orderId, callbackId)
    callbackToProvider.set(callbackId, providerName)
    while (orderToCallback.size > MAX_CALLBACK_MAPPINGS) {
      const oldestOrder = orderToCallback.keys().next().value
      if (oldestOrder === undefined) break
      const oldCid = orderToCallback.get(oldestOrder)
      orderToCallback.delete(oldestOrder)
      if (oldCid) callbackToProvider.delete(oldCid)
    }
    while (callbackToProvider.size > MAX_CALLBACK_MAPPINGS) {
      const oldestCid = callbackToProvider.keys().next().value
      if (oldestCid === undefined) break
      callbackToProvider.delete(oldestCid)
    }
  }

  const catalogSnapshot = (): PaymentCatalogSnapshot =>
    Object.freeze({
      ...(catalogSyncedAt !== undefined ? { syncedAt: catalogSyncedAt } : {}),
      products: Object.freeze([...productsList]),
    })

  const balancesSnapshot = (): PaymentBalanceSnapshot =>
    Object.freeze({
      balances: Object.freeze([...balancesList]),
      ...(balancesSyncedAt !== undefined ? { syncedAt: balancesSyncedAt } : {}),
    })

  const ordersSnapshot = (): PaymentOrdersSnapshot =>
    Object.freeze({
      items: Object.freeze([...ordersList]),
      ...(ordersSyncedAt !== undefined ? { syncedAt: ordersSyncedAt } : {}),
    })

  const emit = (
    kind: PaymentOrderEventPayload['kind'],
    extra?: { readonly order?: PaymentOrderSummary; readonly balances?: readonly PaymentBalanceEntry[] },
  ): void => {
    deps.emitOrderEvent(Object.freeze({
      kind,
      at: deps.now(),
      ...(extra?.order ? { order: extra.order } : {}),
      ...(extra?.balances ? { balances: Object.freeze([...extra.balances]) } : {}),
    }))
    deps.emitUiChange()
  }

  const upsertOrder = (order: PaymentOrderSummary) => {
    const rest = ordersList.filter((o) => o.orderId !== order.orderId)
    ordersList = [order, ...rest].slice(0, MAX_ORDERS)
    ordersSyncedAt = deps.now()
    if (order.status === 'paid' || order.status === 'failed' || order.status === 'cancelled' || order.status === 'expired') {
      evictOrderCallback(order.orderId)
    }
  }

  const applyBalancesIfPresent = (raw: unknown): PaymentBalanceEntry[] | undefined => {
    if (!Array.isArray(raw)) return undefined
    const parsed = raw
      .map(sanitizePaymentBalanceEntry)
      .filter((b): b is PaymentBalanceEntry => Boolean(b))
      .slice(0, MAX_BALANCES)
    balancesList = parsed
    balancesSyncedAt = deps.now()
    return parsed
  }

  const scrubWireBody = (rawRes: OnlineWireResponse, reportRevoked?: () => void): OnlineWireResponse => {
    const step1 = stripCredentialKeys(rawRes.body)
    const step2 = stripPaymentCredentialKeys(step1)
    if (rawRes.status === 401 && reportRevoked) {
      const obj = step2 && typeof step2 === 'object' ? (step2 as Record<string, unknown>) : {}
      const errObj = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : obj
      const code = isOnlineErrorCode(errObj.code) ? errObj.code : undefined
      if (code === 'AUTH_TOKEN_REVOKED') {
        reportRevoked()
      }
    }
    return step2 === rawRes.body ? rawRes : { ...rawRes, body: step2 }
  }

  const sanitizeCallbackStartResult = (
    raw: unknown,
    forcedChannelKind: PaymentChannelKind | undefined,
  ): PaymentCallbackStartResult => {
    const scrubbed = stripPaymentCredentialKeys(stripCredentialKeys(raw))
    if (!scrubbed || typeof scrubbed !== 'object') {
      throw new OnlineError('PAYMENT_PROVIDER_UNSUPPORTED', '支付回调通道未返回有效的启动结果', {
        endpointId: 'payment.order.verify',
      })
    }
    const rec = scrubbed as Record<string, unknown>
    const callbackId = typeof rec.callbackId === 'string' ? rec.callbackId.trim().slice(0, 128) : ''
    const callbackUrl = typeof rec.callbackUrl === 'string' ? rec.callbackUrl.trim() : ''
    const callbackNonce = typeof rec.callbackNonce === 'string' ? rec.callbackNonce.trim().slice(0, 128) : ''
    const expiresAt = typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt)
      ? Math.max(0, Math.floor(rec.expiresAt))
      : 0
    if (!callbackId || !callbackUrl || !callbackNonce || expiresAt <= 0) {
      throw new OnlineError('PAYMENT_PROVIDER_UNSUPPORTED', '支付回调启动结果缺少必要字段', {
        endpointId: 'payment.order.verify',
      })
    }
    const rawKind = rec.channelKind
    const resolvedKind: PaymentChannelKind = forcedChannelKind
      ?? (rawKind === 'host-loopback' || rawKind === 'trust-origin-redirect' || rawKind === 'external-adapter'
        ? rawKind
        : deps.hostChannelKind())
    return Object.freeze({
      callbackId,
      callbackUrl,
      callbackNonce,
      channelKind: resolvedKind,
      expiresAt,
    })
  }

  const sanitizePollError = (raw: unknown): PaymentCallbackPollResult['error'] | undefined => {
    if (!raw || typeof raw !== 'object') return undefined
    const rec = raw as Record<string, unknown>
    const code = isOnlineErrorCode(rec.code) ? rec.code : 'PAYMENT_VERIFY_FAILED'
    const message = typeof rec.message === 'string' && rec.message.trim()
      ? rec.message.trim().slice(0, 300)
      : '支付回调状态异常'
    const err = new OnlineError(code, message, {
      ...(typeof rec.status === 'number' && Number.isFinite(rec.status) ? { status: Math.floor(rec.status) } : {}),
      ...(typeof rec.retryAfterSec === 'number' && Number.isFinite(rec.retryAfterSec) && rec.retryAfterSec >= 0
        ? { retryAfterSec: Math.floor(rec.retryAfterSec) }
        : {}),
    })
    return Object.freeze({
      code: err.code,
      message: err.message,
      status: err.status,
      ...(err.retryAfterSec !== undefined ? { retryAfterSec: err.retryAfterSec } : {}),
    })
  }

  const callPaymentWire = async (
    endpointId: 'payment.balance' | 'payment.order.create' | 'payment.order.status' | 'payment.order.verify' | 'payment.order.cancel',
    options: { query?: Record<string, string | number | undefined>; body?: unknown; idempotencyKey?: string } = {},
  ): Promise<{ data: Record<string, unknown>; providerName: string; channelKind: PaymentChannelKind }> => {
    const spec = ONLINE_ENDPOINTS[endpointId]
    const rawPath = options.query ? buildQueryPath(spec.path, options.query) : spec.path
    const myAccountGen = accountGen
    const myProviderGen = providerGen
    const pinnedProvider = deps.currentProvider()
    const pinnedExternalTransport = deps.isUsingExternalTransport()
    const reportRevoked = pinnedProvider.name === 'builtin' ? captureRevoke() : undefined
    const channelKind: PaymentChannelKind = pinnedProvider.name !== 'builtin'
      ? 'external-adapter'
      : pinnedExternalTransport
        ? 'external-adapter'
        : deps.hostChannelKind()

    const assertStillPinned = () => {
      if (disposed || myAccountGen !== accountGen) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '账号会话已变更，支付请求已中止', { endpointId })
      }
      if (
        myProviderGen !== providerGen
        || deps.currentProvider().name !== pinnedProvider.name
        || deps.isUsingExternalTransport() !== pinnedExternalTransport
      ) {
        throw new OnlineError('PAYMENT_PROVIDER_UNSUPPORTED', '支付提供方或传输适配器已切换，支付请求已中止', { endpointId })
      }
    }

    const sendThroughActiveBoundary = async (req: OnlineWireRequest): Promise<OnlineWireResponse> => {
      assertStillPinned()
      let rawRes: OnlineWireResponse
      if (pinnedProvider.name !== 'builtin') {
        const handler = endpointId === 'payment.order.create'
          ? pinnedProvider.impl.createOrder
          : endpointId === 'payment.order.verify'
            ? pinnedProvider.impl.verifyOrder
            : endpointId === 'payment.order.cancel'
              ? pinnedProvider.impl.cancelOrder
              : pinnedProvider.impl.queryStatus
        if (typeof handler !== 'function') {
          throw new OnlineError(
            'PAYMENT_PROVIDER_UNSUPPORTED',
            `所选第三方支付提供方「${pinnedProvider.name}」未实现 ${endpointId}（且绝不回落访问宿主支付保险库）`,
            { endpointId },
          )
        }
        rawRes = await handler(req)
      } else if (pinnedExternalTransport) {
        rawRes = await deps.sendTransportPayment(req)
      } else {
        rawRes = await deps.vaultPaymentRequest(req)
      }
      if (disposed || myAccountGen !== accountGen || myProviderGen !== providerGen) {
        return scrubWireBody(rawRes)
      }
      return scrubWireBody(rawRes, reportRevoked)
    }

    const rawData = await executeWithRetry(spec, async () => {
      assertStillPinned()
      const ep = deps.resolveEndpoint(spec.id, undefined, rawPath)
      const res = await sendThroughActiveBoundary({
        endpointId: spec.id,
        method: spec.method,
        url: ep.url,
        headers: ep.headers,
        timeoutMs: ep.timeoutMs,
        ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        ...(spec.method === 'POST' ? { body: options.body ?? {} } : {}),
      })
      return assertWireSuccess(res, spec.id)
    }, { sleep: deps.sleep })
    assertStillPinned()
    const cleanData = stripPaymentCredentialKeys(stripCredentialKeys(rawData))
    const obj = cleanData && typeof cleanData === 'object' ? (cleanData as Record<string, unknown>) : {}
    return { data: obj, providerName: pinnedProvider.name, channelKind }
  }

  const sanitizeOrderFromBody = (
    body: Record<string, unknown>,
    providerName: string,
    channelKind: PaymentChannelKind,
  ): PaymentOrderSummary | undefined => {
    const candidate = body.order && typeof body.order === 'object' ? body.order : body
    const base = sanitizePaymentOrderSummary(candidate, {
      allowLoopbackHttp: deps.allowLoopbackHttp,
      nowMs: deps.now(),
    })
    if (!base) return undefined
    const effectiveKind: PaymentChannelKind = providerName !== 'builtin'
      ? 'external-adapter'
      : (base.channelKind ?? channelKind)
    return Object.freeze({
      ...base,
      providerName: providerName !== 'builtin' ? providerName : (base.providerName ?? providerName),
      channelKind: effectiveKind,
    })
  }

  const catalogService: PaymentCatalogService = {
    async products() {
      return catalogSnapshot()
    },

    async balances() {
      return balancesSnapshot()
    },

    async refresh(options) {
      if (disposed) return catalogSnapshot()
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return catalogSnapshot()
      }
      const spec = ONLINE_ENDPOINTS['payment.products']
      const myPublicGen = publicGen
      const myAccountGen = accountGen
      const myProviderGen = providerGen
      const myRefreshGen = ++catalogRefreshGen
      try {
        const data = await executeWithRetry(spec, async () => {
          const ep = deps.resolveEndpoint(spec.id)
          const res = await deps.sendPublic({
            endpointId: spec.id,
            method: spec.method,
            url: ep.url,
            headers: ep.headers,
            timeoutMs: ep.timeoutMs,
          })
          return assertWireSuccess(res, spec.id)
        }, { sleep: deps.sleep })
        if (disposed || myProviderGen !== providerGen) {
          // 提供方已变：整份商品目录属于旧提供方，直接丢弃响应，不污染新提供方目录。
          return catalogSnapshot()
        }
        if (disposed || myPublicGen !== publicGen || myRefreshGen !== catalogRefreshGen) {
          return catalogSnapshot()
        }
        const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
        const rawList = Array.isArray(obj.products) ? obj.products : Array.isArray(obj.items) ? obj.items : []
        let sanitized = rawList
          .map((item) => sanitizePaymentProduct(item, { allowLoopbackHttp: deps.allowLoopbackHttp }))
          .filter((p): p is PaymentProduct => Boolean(p))
          .slice(0, MAX_PRODUCTS)
        if (myAccountGen !== accountGen) {
          // 刷新期间切号：商品目录与账号无关仍可采信，但已购数量是旧账号数据，逐项剥离防串号。
          sanitized = sanitized.map((p) => {
            if (p.purchasedCount === undefined) return p
            const { purchasedCount: _pc, ...rest } = p
            return Object.freeze(rest)
          })
        }
        productsList = sanitized
        catalogSyncedAt = deps.now()
        emit('catalog')
        return catalogSnapshot()
      } catch (err) {
        if (options?.silentOffline && isQuietOfflineError(err)) {
          return catalogSnapshot()
        }
        throw err
      }
    },

    async refreshBalances(options) {
      if (disposed) return balancesSnapshot()
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return balancesSnapshot()
      }
      const myAccountGen = accountGen
      const myProviderGen = providerGen
      try {
        const { data } = await callPaymentWire('payment.balance')
        if (disposed || myAccountGen !== accountGen || myProviderGen !== providerGen) {
          return balancesSnapshot()
        }
        const raw = Array.isArray(data.balances) ? data.balances : []
        const updated = applyBalancesIfPresent(raw) ?? []
        emit('balance', { balances: updated })
        return balancesSnapshot()
      } catch (err) {
        if (options?.silentOffline && isQuietOfflineError(err)) {
          return balancesSnapshot()
        }
        throw err
      }
    },
  }

  const ordersService: PaymentOrdersService = {
    async list() {
      return ordersSnapshot()
    },

    async get(orderId) {
      const id = orderId?.trim()
      if (!id) return undefined
      return ordersList.find((o) => o.orderId === id)
    },

    async status(orderId) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '支付模块已销毁', { endpointId: 'payment.order.status' })
      }
      const id = orderId?.trim()
      if (!id) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '查询订单状态需提供 orderId', {
          endpointId: 'payment.order.status',
        })
      }
      const myAccountGen = accountGen
      const myProviderGen = providerGen
      const { data, providerName, channelKind } = await callPaymentWire('payment.order.status', {
        query: { orderId: id },
      })
      if (disposed || myAccountGen !== accountGen || myProviderGen !== providerGen) {
        throw new OnlineError('ONLINE_CONFLICT', '账号或支付提供方已变更，订单状态查询结果已作废', {
          endpointId: 'payment.order.status',
        })
      }
      const order = sanitizeOrderFromBody(data, providerName, channelKind)
      if (!order) {
        throw new OnlineError('ONLINE_SERVER_ERROR', '服务端未返回有效的订单状态摘要', {
          status: 502,
          endpointId: 'payment.order.status',
        })
      }
      upsertOrder(order)
      const balances = applyBalancesIfPresent(data.balances)
      emit('order', { order, ...(balances ? { balances } : {}) })
      return order
    },

    async create(input) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '支付模块已销毁', { endpointId: 'payment.order.create' })
      }
      const productId = input?.productId?.trim()
      const quantity = input?.quantity !== undefined ? Math.floor(input.quantity) : 1
      if (!productId || !Number.isInteger(quantity) || quantity <= 0) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '创建订单需提供商品 ID 与正整数数量', {
          endpointId: 'payment.order.create',
        })
      }
      const pinnedProvider = deps.currentProvider()
      const myAccountGen = accountGen
      const myProviderGen = providerGen
      const flightKey = `${productId}:${quantity}:${pinnedProvider.name}:${myAccountGen}:${myProviderGen}`
      const existing = inflightCreates.get(flightKey)
      if (existing) return existing

      const idempotencyKey = `pay-create-${productId}-${createOnlineNonce()}`
      const task = (async (): Promise<PaymentOrderSummary> => {
        const { data, providerName, channelKind } = await callPaymentWire('payment.order.create', {
          body: { productId, quantity },
          idempotencyKey,
        })
        if (disposed || myAccountGen !== accountGen || myProviderGen !== providerGen) {
          throw new OnlineError('ONLINE_CONFLICT', '账号或支付提供方已变更，创建订单结果已作废', {
            endpointId: 'payment.order.create',
          })
        }
        const order = sanitizeOrderFromBody(data, providerName, channelKind)
        if (!order) {
          throw new OnlineError('ONLINE_SERVER_ERROR', '服务端未返回有效的订单摘要', {
            status: 502,
            endpointId: 'payment.order.create',
          })
        }
        upsertOrder(order)
        emit('order', { order })
        return order
      })()
      inflightCreates.set(flightKey, task)
      try {
        return await task
      } finally {
        if (inflightCreates.get(flightKey) === task) inflightCreates.delete(flightKey)
      }
    },

    async checkout(input) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '支付模块已销毁', { endpointId: 'payment.order.verify' })
      }
      const myAccountGen = accountGen
      const myProviderGen = providerGen
      const pinnedProvider = deps.currentProvider()
      const pinnedExternalTransport = deps.isUsingExternalTransport()

      const order = await ordersService.create({
        productId: input.productId,
        quantity: input.quantity,
      })
      const verifySpec = ONLINE_ENDPOINTS['payment.order.verify']
      const verifyEp = deps.resolveEndpoint(verifySpec.id)
      try {
        if (
          disposed
          || myAccountGen !== accountGen
          || myProviderGen !== providerGen
          || deps.currentProvider().name !== pinnedProvider.name
          || deps.isUsingExternalTransport() !== pinnedExternalTransport
        ) {
          throw new OnlineError('ONLINE_CONFLICT', '账号或支付提供方状态已变更，结算已中止', {
            endpointId: verifySpec.id,
          })
        }

        const cbReq: PaymentCallbackStartRequest = {
          orderId: order.orderId,
          verifyUrl: verifyEp.url,
          headers: verifyEp.headers,
          ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        }

        let rawCallback: PaymentCallbackStartResult
        if (pinnedProvider.name !== 'builtin') {
          if (typeof pinnedProvider.impl.startCheckout !== 'function') {
            throw new OnlineError(
              'PAYMENT_PROVIDER_UNSUPPORTED',
              `所选第三方支付提供方「${pinnedProvider.name}」未实现 startCheckout（且绝不启动宿主支付回调通道）`,
              { endpointId: verifySpec.id },
            )
          }
          rawCallback = await pinnedProvider.impl.startCheckout(cbReq)
        } else if (pinnedExternalTransport) {
          throw new OnlineError(
            'PAYMENT_PROVIDER_UNSUPPORTED',
            '当前已切换第三方网络传输适配器，禁止启动内置宿主支付回调监听',
            { endpointId: verifySpec.id },
          )
        } else {
          rawCallback = await deps.vaultPaymentCallbackStart(cbReq)
        }

        const forcedChannelKind: PaymentChannelKind | undefined =
          pinnedProvider.name !== 'builtin' || pinnedExternalTransport ? 'external-adapter' : undefined
        let callback: PaymentCallbackStartResult
        try {
          callback = sanitizeCallbackStartResult(rawCallback, forcedChannelKind)
        } catch (err) {
          const rawCid = rawCallback && typeof rawCallback === 'object' && typeof (rawCallback as { callbackId?: unknown }).callbackId === 'string'
            ? (rawCallback as { callbackId: string }).callbackId.trim()
            : ''
          if (rawCid) {
            if (pinnedProvider.name === 'builtin' && !pinnedExternalTransport) {
              await deps.vaultPaymentCallbackPoll({ callbackId: rawCid, action: 'cancel' }).catch(() => {})
            } else if (pinnedProvider.name !== 'builtin' && typeof pinnedProvider.impl.pollCheckout === 'function') {
              await pinnedProvider.impl.pollCheckout({ callbackId: rawCid, action: 'cancel' }).catch(() => {})
            }
          }
          throw err
        }

        const cancelStartedCallback = async () => {
          if (pinnedProvider.name === 'builtin' && !pinnedExternalTransport) {
            await deps.vaultPaymentCallbackPoll({ callbackId: callback.callbackId, action: 'cancel' }).catch(() => {})
          } else if (pinnedProvider.name !== 'builtin' && typeof pinnedProvider.impl.pollCheckout === 'function') {
            await pinnedProvider.impl.pollCheckout({ callbackId: callback.callbackId, action: 'cancel' }).catch(() => {})
          }
        }

        try {
          if (
            disposed
            || myAccountGen !== accountGen
            || myProviderGen !== providerGen
            || deps.currentProvider().name !== pinnedProvider.name
            || deps.isUsingExternalTransport() !== pinnedExternalTransport
          ) {
            throw new OnlineError('ONLINE_CONFLICT', '账号或支付提供方状态已变更，已取消新启动的支付回调', {
              endpointId: verifySpec.id,
            })
          }

          // 仅允许内置原生回环回调使用 127.0.0.1；第三方适配器和外部收银台 URL 始终遵守全局 allowLoopbackHttp
          const allowCallbackLoopback = deps.allowLoopbackHttp
            || (pinnedProvider.name === 'builtin' && !pinnedExternalTransport && callback.channelKind === 'host-loopback')
          const safeCallbackUrl = validateEndpointUrl(callback.callbackUrl, {
            allowLoopbackHttp: allowCallbackLoopback,
            endpointId: 'payment.order.verify',
          }).href

          const updatedOrder: PaymentOrderSummary = Object.freeze({
            ...order,
            status: order.status === 'created' ? 'pending' : order.status,
            channelKind: callback.channelKind,
            providerName: order.providerName ?? pinnedProvider.name,
            updatedAt: deps.now(),
          })

          if (input.openExternal) {
            let targetUrl = safeCallbackUrl
            if (updatedOrder.checkoutUrl) {
              const validatedCheckout = validateEndpointUrl(updatedOrder.checkoutUrl, {
                allowLoopbackHttp: deps.allowLoopbackHttp,
                endpointId: 'payment.order.verify',
              })
              // 只把回调地址与 nonce 带给与当前在线 API 线路同源的收银台（H-7 决策 A4）：
              // 跨源第三方页面拿不到回调也不能验证 nonce，不应把宿主回环回调地址明文外发给不可信站点。
              if (validatedCheckout.origin === verifyEp.origin) {
                const urlObj = new URL(validatedCheckout.href)
                urlObj.searchParams.set('callbackUrl', safeCallbackUrl)
                urlObj.searchParams.set('callbackNonce', callback.callbackNonce)
                targetUrl = urlObj.href
              } else {
                targetUrl = validatedCheckout.href
              }
            }
            await input.openExternal(targetUrl)
          }

          if (
            disposed
            || myAccountGen !== accountGen
            || myProviderGen !== providerGen
            || deps.currentProvider().name !== pinnedProvider.name
            || deps.isUsingExternalTransport() !== pinnedExternalTransport
          ) {
            throw new OnlineError('ONLINE_CONFLICT', '账号或支付提供方状态已变更，已取消本次结算', {
              endpointId: verifySpec.id,
            })
          }

          recordCallbackMapping(order.orderId, callback.callbackId, pinnedProvider.name)
          upsertOrder(updatedOrder)
          emit('checkout', { order: updatedOrder })

          return Object.freeze({
            order: updatedOrder,
            callback,
          })
        } catch (err) {
          await cancelStartedCallback()
          throw err
        }
      } catch (err) {
        // create 之后的任何失败/中止路径：尽力取消服务端已建订单，避免孤儿订单滞留；
        // 取消失败（离线、切号、提供方已切换等）不掩盖原始错误。
        try {
          await ordersService.cancel(order.orderId)
        } catch { /* 尽力而为 */ }
        throw err
      }
    },

    async pollCheckout(callbackId) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '支付模块已销毁')
      }
      const cid = callbackId?.trim()
      if (!cid) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '轮询支付回调须提供 callbackId')
      }
      const myAccountGen = accountGen
      const myProviderGen = providerGen
      const activeProvider = deps.currentProvider()
      const isExtTransport = deps.isUsingExternalTransport()
      const mappedProvider = callbackToProvider.get(cid)
      if (mappedProvider !== undefined && activeProvider.name !== mappedProvider) {
        throw new OnlineError(
          'PAYMENT_PROVIDER_UNSUPPORTED',
          `当前支付提供方已切换为「${activeProvider.name}」，禁止轮询「${mappedProvider}」回调`,
        )
      }
      const providerName = mappedProvider ?? activeProvider.name
      const reportRevoked = providerName === 'builtin' ? captureRevoke() : undefined

      let rawPollRes: PaymentCallbackPollResult
      if (providerName !== 'builtin') {
        if (typeof activeProvider.impl.pollCheckout !== 'function') {
          throw new OnlineError(
            'PAYMENT_PROVIDER_UNSUPPORTED',
            `第三方支付提供方「${providerName}」未实现 pollCheckout`,
          )
        }
        rawPollRes = await activeProvider.impl.pollCheckout({ callbackId: cid, action: 'poll' })
      } else if (isExtTransport) {
        throw new OnlineError('PAYMENT_PROVIDER_UNSUPPORTED', '第三方传输适配器模式下禁止轮询宿主支付回调会话')
      } else {
        rawPollRes = await deps.vaultPaymentCallbackPoll({ callbackId: cid, action: 'poll' })
      }

      if (disposed || myAccountGen !== accountGen || myProviderGen !== providerGen) {
        throw new OnlineError('ONLINE_CONFLICT', '账号或支付提供方状态已变更，轮询结果已作废')
      }

      const scrubbed = stripPaymentCredentialKeys(stripCredentialKeys(rawPollRes))
      const rec = scrubbed && typeof scrubbed === 'object' ? (scrubbed as Record<string, unknown>) : {}
      const rawStatus = typeof rec.status === 'string' && VALID_POLL_STATUSES.has(rec.status)
        ? (rec.status as PaymentCallbackPollResult['status'])
        : undefined
      if (!rawStatus) {
        throw new OnlineError('ONLINE_SERVER_ERROR', '支付回调轮询返回了无效的状态字段', { status: 502 })
      }
      const cleanError = sanitizePollError(rec.error)
      if (providerName === 'builtin' && cleanError?.code === 'AUTH_TOKEN_REVOKED') {
        reportRevoked?.()
        evictOrderCallback(typeof rec.orderId === 'string' ? rec.orderId.trim() : undefined, cid)
        return Object.freeze({
          callbackId: typeof rec.callbackId === 'string' && rec.callbackId.trim() ? rec.callbackId.trim().slice(0, 128) : cid,
          orderId: typeof rec.orderId === 'string' ? rec.orderId.trim().slice(0, 128) : '',
          status: rawStatus,
          error: cleanError,
        })
      }

      const expectedChannelKind: PaymentChannelKind = providerName !== 'builtin' || isExtTransport
        ? 'external-adapter'
        : deps.hostChannelKind()
      const cleanOrder = rec.order
        ? sanitizeOrderFromBody({ order: rec.order }, providerName, expectedChannelKind)
        : undefined
      const cleanOrderId = cleanOrder?.orderId
        ?? (typeof rec.orderId === 'string' && rec.orderId.trim() ? rec.orderId.trim().slice(0, 128) : '')

      if (isTerminalCallbackStatus(rawStatus)) {
        evictOrderCallback(cleanOrderId || undefined, cid)
      }
      if (cleanOrder) upsertOrder(cleanOrder)
      const updatedBalances = applyBalancesIfPresent(rec.balances)
      if (cleanOrder || updatedBalances) {
        emit(cleanOrder?.status === 'paid' ? 'verify' : 'order', {
          ...(cleanOrder ? { order: cleanOrder } : {}),
          ...(updatedBalances ? { balances: updatedBalances } : {}),
        })
      }
      return Object.freeze({
        callbackId: typeof rec.callbackId === 'string' && rec.callbackId.trim() ? rec.callbackId.trim().slice(0, 128) : cid,
        orderId: cleanOrderId,
        status: rawStatus,
        ...(cleanOrder ? { order: cleanOrder } : {}),
        ...(updatedBalances ? { balances: Object.freeze(updatedBalances) } : {}),
        ...(cleanError ? { error: cleanError } : {}),
      })
    },

    async verify(input) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '支付模块已销毁', { endpointId: 'payment.order.verify' })
      }
      const orderId = input?.orderId?.trim()
      if (!orderId) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '核验订单须提供 orderId', {
          endpointId: 'payment.order.verify',
        })
      }
      const myAccountGen = accountGen
      const myProviderGen = providerGen
      const flightKey = `${orderId}:${deps.currentProvider().name}:${myAccountGen}:${myProviderGen}`
      const existingFlight = inflightVerifies.get(flightKey)
      if (existingFlight) return existingFlight

      const task = (async (): Promise<PaymentOrderVerifyResult> => {
        if (input.callbackId?.trim()) {
          const poll = await ordersService.pollCheckout(input.callbackId.trim())
          if (poll.status === 'paid' && poll.order) {
            return Object.freeze({
              order: poll.order,
              ...(poll.balances ? { balances: poll.balances } : {}),
            })
          }
          if (poll.status === 'failed' || poll.status === 'cancelled' || poll.status === 'expired') {
            throw new OnlineError(
              poll.error?.code ?? (poll.status === 'cancelled' || poll.status === 'expired' ? 'PAYMENT_CANCELLED' : 'PAYMENT_VERIFY_FAILED'),
              poll.error?.message,
              { status: poll.error?.status, endpointId: 'payment.order.verify' },
            )
          }
        }

        const idempotencyKey = `pay-verify-${orderId}-${createOnlineNonce()}`
        const { data, providerName, channelKind } = await callPaymentWire('payment.order.verify', {
          body: { orderId },
          idempotencyKey,
        })
        if (disposed || myAccountGen !== accountGen || myProviderGen !== providerGen) {
          throw new OnlineError('ONLINE_CONFLICT', '账号或支付提供方状态已变更，核验结果已作废', {
            endpointId: 'payment.order.verify',
          })
        }
        const order = sanitizeOrderFromBody(data, providerName, channelKind)
        if (!order) {
          throw new OnlineError('PAYMENT_VERIFY_FAILED', '服务端未返回有效的支付核验订单摘要', {
            status: 422,
            endpointId: 'payment.order.verify',
          })
        }
        upsertOrder(order)
        const balances = applyBalancesIfPresent(data.balances)
        emit('verify', { order, ...(balances ? { balances } : {}) })
        return Object.freeze({
          order,
          ...(balances ? { balances: Object.freeze(balances) } : {}),
        })
      })()
      inflightVerifies.set(flightKey, task)
      try {
        return await task
      } finally {
        if (inflightVerifies.get(flightKey) === task) inflightVerifies.delete(flightKey)
      }
    },

    async cancel(orderId, explicitCallbackId) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '支付模块已销毁', { endpointId: 'payment.order.cancel' })
      }
      const id = orderId?.trim()
      if (!id) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '取消订单须提供 orderId', {
          endpointId: 'payment.order.cancel',
        })
      }
      const myAccountGen = accountGen
      const myProviderGen = providerGen
      const cid = explicitCallbackId?.trim() || orderToCallback.get(id)
      if (cid) {
        const active = deps.currentProvider()
        const cbProviderName = callbackToProvider.get(cid) ?? active.name
        if (cbProviderName === 'builtin' && active.name === 'builtin' && !deps.isUsingExternalTransport()) {
          await deps.vaultPaymentCallbackPoll({ callbackId: cid, action: 'cancel' }).catch(() => {})
        } else if (cbProviderName !== 'builtin' && active.name === cbProviderName && active.impl.pollCheckout) {
          await active.impl.pollCheckout({ callbackId: cid, action: 'cancel' }).catch(() => {})
        }
        if (myAccountGen === accountGen && myProviderGen === providerGen) {
          evictOrderCallback(id, cid)
        }
      }

      const idempotencyKey = `pay-cancel-${id}-${createOnlineNonce()}`
      const { data, providerName, channelKind } = await callPaymentWire('payment.order.cancel', {
        body: { orderId: id },
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen || myProviderGen !== providerGen) {
        throw new OnlineError('ONLINE_CONFLICT', '账号或支付提供方状态已变更，取消结果已作废', {
          endpointId: 'payment.order.cancel',
        })
      }
      const existing = ordersList.find((o) => o.orderId === id)
      const order = sanitizeOrderFromBody(data, providerName, channelKind)
        ?? (existing
          ? Object.freeze({ ...existing, status: 'cancelled' as const, updatedAt: deps.now() })
          : undefined)
      if (!order) {
        throw new OnlineError('ONLINE_SERVER_ERROR', '服务端未返回已取消的订单摘要', {
          status: 502,
          endpointId: 'payment.order.cancel',
        })
      }
      upsertOrder(order)
      emit('cancel', { order })
      return order
    },
  }

  return {
    catalogService,
    ordersService,
    clearAccountState(silent = false) {
      accountGen++
      balancesList = []
      balancesSyncedAt = undefined
      ordersList = []
      ordersSyncedAt = undefined
      productsList = productsList.map((p) => {
        if (p.purchasedCount === undefined) return p
        const { purchasedCount: _pc, ...rest } = p
        return Object.freeze(rest)
      })
      orderToCallback.clear()
      callbackToProvider.clear()
      inflightCreates.clear()
      inflightVerifies.clear()
      if (!silent) deps.emitUiChange()
    },
    clearProviderState(silent = false) {
      providerGen++
      balancesList = []
      balancesSyncedAt = undefined
      ordersList = []
      ordersSyncedAt = undefined
      // 提供方切换后商品目录与同步时间一并作废：残留会让新提供方目录展示旧价目与旧购买入口
      productsList = []
      catalogSyncedAt = undefined
      orderToCallback.clear()
      callbackToProvider.clear()
      inflightCreates.clear()
      inflightVerifies.clear()
      if (!silent) deps.emitUiChange()
    },
    clearPublicState(silent = false) {
      publicGen++
      productsList = []
      catalogSyncedAt = undefined
      if (!silent) deps.emitUiChange()
    },
    dispose() {
      disposed = true
      accountGen++
      providerGen++
      publicGen++
      productsList = []
      catalogSyncedAt = undefined
      balancesList = []
      balancesSyncedAt = undefined
      ordersList = []
      ordersSyncedAt = undefined
      orderToCallback.clear()
      callbackToProvider.clear()
      inflightCreates.clear()
      inflightVerifies.clear()
    },
  }
}
