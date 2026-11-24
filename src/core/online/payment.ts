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
  emitOrderEvent(payload: PaymentOrderEventPayload): void
  emitUiChange(): void
}

function isQuietOfflineError(error: unknown): boolean {
  return error instanceof OnlineError && (error.code === 'ONLINE_OFFLINE' || error.code === 'ONLINE_TIMEOUT')
}

export function createPaymentManager(deps: PaymentManagerDeps): {
  readonly catalogService: PaymentCatalogService
  readonly ordersService: PaymentOrdersService
  clearAccountState(): void
  dispose(): void
} {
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
    ordersList = [order, ...rest].slice(0, 64)
    ordersSyncedAt = deps.now()
  }

  const applyBalancesIfPresent = (raw: unknown): PaymentBalanceEntry[] | undefined => {
    if (!Array.isArray(raw)) return undefined
    const parsed = raw
      .map(sanitizePaymentBalanceEntry)
      .filter((b): b is PaymentBalanceEntry => Boolean(b))
    balancesList = parsed
    balancesSyncedAt = deps.now()
    return parsed
  }

  const scrubWireBody = (rawRes: OnlineWireResponse): OnlineWireResponse => {
    const step1 = stripCredentialKeys(rawRes.body)
    const step2 = stripPaymentCredentialKeys(step1)
    if (rawRes.status === 401) {
      const obj = step2 && typeof step2 === 'object' ? (step2 as Record<string, unknown>) : {}
      const errObj = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : obj
      const code = isOnlineErrorCode(errObj.code) ? errObj.code : undefined
      if (code === 'AUTH_TOKEN_REVOKED') {
        deps.onTokenRevoked()
      }
    }
    return step2 === rawRes.body ? rawRes : { ...rawRes, body: step2 }
  }

  const callPaymentWire = async (
    endpointId: 'payment.balance' | 'payment.order.create' | 'payment.order.status' | 'payment.order.verify' | 'payment.order.cancel',
    options: { query?: Record<string, string | number | undefined>; body?: unknown; idempotencyKey?: string } = {},
  ): Promise<{ data: Record<string, unknown>; providerName: string; channelKind: PaymentChannelKind }> => {
    const spec = ONLINE_ENDPOINTS[endpointId]
    const rawPath = options.query ? buildQueryPath(spec.path, options.query) : spec.path
    const provider = deps.currentProvider()
    const channelKind: PaymentChannelKind = provider.name !== 'builtin'
      ? (provider.impl.channelKind ?? 'external-adapter')
      : deps.isUsingExternalTransport()
        ? 'external-adapter'
        : deps.hostChannelKind()

    const sendThroughActiveBoundary = async (req: OnlineWireRequest): Promise<OnlineWireResponse> => {
      if (provider.name !== 'builtin') {
        const handler = endpointId === 'payment.order.create'
          ? provider.impl.createOrder
          : endpointId === 'payment.order.verify'
            ? provider.impl.verifyOrder
            : endpointId === 'payment.order.cancel'
              ? provider.impl.cancelOrder
              : provider.impl.queryStatus
        if (typeof handler !== 'function') {
          throw new OnlineError(
            'PAYMENT_PROVIDER_UNSUPPORTED',
            `所选第三方支付提供方「${provider.name}」未实现 ${endpointId}（且绝不回落访问宿主支付保险库）`,
            { endpointId },
          )
        }
        return scrubWireBody(await handler(req))
      }
      if (deps.isUsingExternalTransport()) {
        return scrubWireBody(await deps.sendTransportPayment(req))
      }
      return scrubWireBody(await deps.vaultPaymentRequest(req))
    }

    const rawData = await executeWithRetry(spec, async () => {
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
    const cleanData = stripPaymentCredentialKeys(stripCredentialKeys(rawData))
    const obj = cleanData && typeof cleanData === 'object' ? (cleanData as Record<string, unknown>) : {}
    return { data: obj, providerName: provider.name, channelKind }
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
    return Object.freeze({
      ...base,
      providerName: base.providerName ?? providerName,
      channelKind: base.channelKind ?? channelKind,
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
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return catalogSnapshot()
      }
      const spec = ONLINE_ENDPOINTS['payment.products']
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
        const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
        const rawList = Array.isArray(obj.products) ? obj.products : Array.isArray(obj.items) ? obj.items : []
        productsList = rawList
          .map((item) => sanitizePaymentProduct(item, { allowLoopbackHttp: deps.allowLoopbackHttp }))
          .filter((p): p is PaymentProduct => Boolean(p))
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
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return balancesSnapshot()
      }
      try {
        const { data } = await callPaymentWire('payment.balance')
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
      const id = orderId?.trim()
      if (!id) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '查询订单状态需提供 orderId', {
          endpointId: 'payment.order.status',
        })
      }
      const { data, providerName, channelKind } = await callPaymentWire('payment.order.status', {
        query: { orderId: id },
      })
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
      const productId = input?.productId?.trim()
      const quantity = input?.quantity !== undefined ? Math.floor(input.quantity) : 1
      if (!productId || !Number.isInteger(quantity) || quantity <= 0) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '创建订单需提供商品 ID 与正整数数量', {
          endpointId: 'payment.order.create',
        })
      }
      const flightKey = `${productId}:${quantity}:${deps.currentProvider().name}`
      const existing = inflightCreates.get(flightKey)
      if (existing) return existing

      const idempotencyKey = `pay-create-${productId}-${createOnlineNonce()}`
      const task = (async (): Promise<PaymentOrderSummary> => {
        const { data, providerName, channelKind } = await callPaymentWire('payment.order.create', {
          body: { productId, quantity },
          idempotencyKey,
        })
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
      const order = await ordersService.create({
        productId: input.productId,
        quantity: input.quantity,
      })
      const provider = deps.currentProvider()
      const verifySpec = ONLINE_ENDPOINTS['payment.order.verify']
      const verifyEp = deps.resolveEndpoint(verifySpec.id)
      const cbReq: PaymentCallbackStartRequest = {
        orderId: order.orderId,
        verifyUrl: verifyEp.url,
        headers: verifyEp.headers,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      }

      let callback: PaymentCallbackStartResult
      if (provider.name !== 'builtin') {
        if (typeof provider.impl.startCheckout !== 'function') {
          throw new OnlineError(
            'PAYMENT_PROVIDER_UNSUPPORTED',
            `所选第三方支付提供方「${provider.name}」未实现 startCheckout（且绝不启动宿主支付回调通道）`,
            { endpointId: verifySpec.id },
          )
        }
        callback = await provider.impl.startCheckout(cbReq)
      } else if (deps.isUsingExternalTransport()) {
        throw new OnlineError(
          'PAYMENT_PROVIDER_UNSUPPORTED',
          '当前已切换第三方网络传输适配器，禁止启动内置宿主支付回调监听',
          { endpointId: verifySpec.id },
        )
      } else {
        callback = await deps.vaultPaymentCallbackStart(cbReq)
      }

      orderToCallback.set(order.orderId, callback.callbackId)
      callbackToProvider.set(callback.callbackId, provider.name)

      const updatedOrder: PaymentOrderSummary = Object.freeze({
        ...order,
        status: order.status === 'created' ? 'pending' : order.status,
        channelKind: callback.channelKind,
        providerName: order.providerName ?? provider.name,
        updatedAt: deps.now(),
      })
      upsertOrder(updatedOrder)
      emit('checkout', { order: updatedOrder })

      if (input.openExternal) {
        let targetUrl = callback.callbackUrl
        if (updatedOrder.checkoutUrl) {
          try {
            const urlObj = new URL(updatedOrder.checkoutUrl)
            urlObj.searchParams.set('callbackUrl', callback.callbackUrl)
            urlObj.searchParams.set('callbackNonce', callback.callbackNonce)
            targetUrl = urlObj.href
          } catch {
            targetUrl = callback.callbackUrl
          }
        }
        await input.openExternal(targetUrl)
      }

      return Object.freeze({
        order: updatedOrder,
        callback: Object.freeze({ ...callback }),
      })
    },

    async pollCheckout(callbackId) {
      const cid = callbackId?.trim()
      if (!cid) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '轮询支付回调须提供 callbackId')
      }
      const providerName = callbackToProvider.get(cid) ?? deps.currentProvider().name
      const activeProvider = deps.currentProvider()
      let pollRes: PaymentCallbackPollResult
      if (providerName !== 'builtin') {
        if (activeProvider.name !== providerName || typeof activeProvider.impl.pollCheckout !== 'function') {
          throw new OnlineError(
            'PAYMENT_PROVIDER_UNSUPPORTED',
            `第三方支付提供方「${providerName}」不可用或未实现 pollCheckout`,
          )
        }
        pollRes = await activeProvider.impl.pollCheckout({ callbackId: cid, action: 'poll' })
      } else if (deps.isUsingExternalTransport()) {
        throw new OnlineError('PAYMENT_PROVIDER_UNSUPPORTED', '第三方传输适配器模式下禁止轮询宿主支付回调会话')
      } else {
        pollRes = await deps.vaultPaymentCallbackPoll({ callbackId: cid, action: 'poll' })
      }

      if (pollRes.error?.code === 'AUTH_TOKEN_REVOKED') {
        deps.onTokenRevoked()
      }
      const cleanOrder = pollRes.order
        ? sanitizeOrderFromBody({ order: pollRes.order }, providerName, deps.hostChannelKind())
        : undefined
      if (cleanOrder) upsertOrder(cleanOrder)
      const updatedBalances = applyBalancesIfPresent(pollRes.balances)
      if (cleanOrder || updatedBalances) {
        emit(cleanOrder?.status === 'paid' ? 'verify' : 'order', {
          ...(cleanOrder ? { order: cleanOrder } : {}),
          ...(updatedBalances ? { balances: updatedBalances } : {}),
        })
      }
      return Object.freeze({
        ...pollRes,
        ...(cleanOrder ? { order: cleanOrder } : {}),
        ...(updatedBalances ? { balances: Object.freeze(updatedBalances) } : {}),
      })
    },

    async verify(input) {
      const orderId = input?.orderId?.trim()
      if (!orderId) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '核验订单须提供 orderId', {
          endpointId: 'payment.order.verify',
        })
      }
      const existingFlight = inflightVerifies.get(orderId)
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
      inflightVerifies.set(orderId, task)
      try {
        return await task
      } finally {
        if (inflightVerifies.get(orderId) === task) inflightVerifies.delete(orderId)
      }
    },

    async cancel(orderId, explicitCallbackId) {
      const id = orderId?.trim()
      if (!id) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '取消订单须提供 orderId', {
          endpointId: 'payment.order.cancel',
        })
      }
      const cid = explicitCallbackId?.trim() || orderToCallback.get(id)
      if (cid) {
        const cbProviderName = callbackToProvider.get(cid) ?? deps.currentProvider().name
        if (cbProviderName === 'builtin' && !deps.isUsingExternalTransport()) {
          await deps.vaultPaymentCallbackPoll({ callbackId: cid, action: 'cancel' }).catch(() => {})
        } else {
          const active = deps.currentProvider()
          if (active.name === cbProviderName && active.impl.pollCheckout) {
            await active.impl.pollCheckout({ callbackId: cid, action: 'cancel' }).catch(() => {})
          }
        }
        orderToCallback.delete(id)
        callbackToProvider.delete(cid)
      }

      const idempotencyKey = `pay-cancel-${id}-${createOnlineNonce()}`
      const { data, providerName, channelKind } = await callPaymentWire('payment.order.cancel', {
        body: { orderId: id },
        idempotencyKey,
      })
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
    clearAccountState() {
      balancesList = []
      balancesSyncedAt = undefined
      ordersList = []
      ordersSyncedAt = undefined
      orderToCallback.clear()
      callbackToProvider.clear()
      inflightCreates.clear()
      inflightVerifies.clear()
      deps.emitUiChange()
    },
    dispose() {
      productsList = []
      balancesList = []
      ordersList = []
      orderToCallback.clear()
      callbackToProvider.clear()
      inflightCreates.clear()
      inflightVerifies.clear()
    },
  }
}
