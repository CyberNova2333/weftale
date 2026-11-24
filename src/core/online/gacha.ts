// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 扭蛋卡池、服务端抽卡、本地模拟与天井兑换子域（设计文稿 §18 Online、§29 Phase 5 第 4 批，doc-v1.132.0）。
//
// - gacha:pools（list/get 只读 public，refresh 管理 closed）；
// - gacha:draw（history 只读 public，draw/simulate/exchange/refreshHistory 管理 closed）；
// - 真实抽卡、天井兑换与历史查询经受限鉴权代理 host.online.authed（/v1/gacha/），携带 Idempotency-Key；
// - 仅记录服务端确认结果，绝不直接写入或篡改单机 Save 存档；本地 simulate 使用 gacha:rng@1 且不触网。

import { OnlineError } from '../../shared/online-errors'
import {
  ONLINE_ENDPOINTS,
  assertWireSuccess,
  buildQueryPath,
  createOnlineNonce,
  executeWithRetry,
  type OnlineEndpointId,
} from '../../shared/online-protocol'
import {
  sanitizeGachaHistoryEntry,
  sanitizeGachaPity,
  sanitizeGachaPool,
  sanitizeGachaPullItem,
  type GachaDrawInput,
  type GachaDrawResult,
  type GachaExchangeInput,
  type GachaExchangeResult,
  type GachaHistoryEntry,
  type GachaHistorySnapshot,
  type GachaPoolEntry,
  type GachaPoolsSnapshot,
  type GachaPullItem,
  type GachaResultPayload,
  type GachaRng,
  type OnlineWireRequest,
  type OnlineWireResponse,
} from '../../shared/online-types'

export interface GachaPoolsService {
  list(options?: { readonly includeEnded?: boolean }): Promise<GachaPoolsSnapshot>
  get(poolId: string): Promise<GachaPoolEntry | undefined>
  refresh(options?: { readonly silentOffline?: boolean }): Promise<GachaPoolsSnapshot>
}

export interface GachaDrawService {
  draw(input: GachaDrawInput): Promise<GachaDrawResult>
  simulate(input: { readonly poolId: string; readonly count: 1 | 10; readonly seed?: number }): Promise<GachaDrawResult>
  exchange(input: GachaExchangeInput): Promise<GachaExchangeResult>
  history(options?: { readonly poolId?: string }): Promise<GachaHistorySnapshot>
  refreshHistory(options?: {
    readonly poolId?: string
    readonly cursor?: string
    readonly limit?: number
    readonly silentOffline?: boolean
  }): Promise<GachaHistorySnapshot>
}

export interface GachaManagerDeps {
  readonly allowLoopbackHttp: boolean
  readonly now: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly hasActiveRoute: () => boolean
  resolveEndpoint(endpointId: OnlineEndpointId, explicitBaseUrl?: string, explicitPath?: string): {
    url: string
    origin: string
    headers: Record<string, string>
    timeoutMs: number
  }
  sendPublic(req: OnlineWireRequest): Promise<OnlineWireResponse>
  sendAuthed(req: OnlineWireRequest): Promise<OnlineWireResponse>
  resolvePool(pool: GachaPoolEntry, simulate: boolean): GachaPoolEntry
  currentRng(): { name: string; impl: GachaRng }
  emitResult(payload: GachaResultPayload): void
  emitUiChange(): void
}

function isQuietOfflineError(error: unknown): boolean {
  return error instanceof OnlineError && (error.code === 'ONLINE_OFFLINE' || error.code === 'ONLINE_TIMEOUT')
}

export function createGachaManager(deps: GachaManagerDeps): {
  readonly poolsService: GachaPoolsService
  readonly drawService: GachaDrawService
  clearAccountState(): void
  dispose(): void
} {
  let rawPools: GachaPoolEntry[] = []
  let poolsSyncedAt: number | undefined
  let historyItems: GachaHistoryEntry[] = []
  let historyNextCursor: string | undefined
  let historySyncedAt: number | undefined

  const inflightDraws = new Map<string, Promise<GachaDrawResult>>()
  const inflightExchanges = new Map<string, Promise<GachaExchangeResult>>()

  const resolvedPools = (includeEnded = true): readonly GachaPoolEntry[] => {
    const mapped = rawPools.map((pool) => deps.resolvePool(pool, false))
    const filtered = includeEnded ? mapped : mapped.filter((p) => p.active)
    return Object.freeze(filtered)
  }

  const poolsSnapshot = (includeEnded = true): GachaPoolsSnapshot =>
    Object.freeze({
      ...(poolsSyncedAt !== undefined ? { syncedAt: poolsSyncedAt } : {}),
      pools: resolvedPools(includeEnded),
    })

  const historySnapshot = (poolId?: string): GachaHistorySnapshot => {
    const cleanPool = poolId?.trim()
    const items = cleanPool
      ? historyItems.filter((h) => h.poolId === cleanPool)
      : historyItems
    return Object.freeze({
      items: Object.freeze([...items]),
      ...(historyNextCursor ? { nextCursor: historyNextCursor } : {}),
      ...(historySyncedAt !== undefined ? { syncedAt: historySyncedAt } : {}),
    })
  }

  const emit = (
    kind: GachaResultPayload['kind'],
    extra?: { readonly draw?: GachaDrawResult; readonly exchange?: GachaExchangeResult },
  ): void => {
    deps.emitResult(Object.freeze({
      kind,
      at: deps.now(),
      poolCount: rawPools.length,
      ...(extra?.draw ? { draw: extra.draw } : {}),
      ...(extra?.exchange ? { exchange: extra.exchange } : {}),
    }))
    deps.emitUiChange()
  }

  const updatePoolAccountCounters = (
    poolId: string,
    patch: { pityCount?: number; maxPity?: number; sparkPt?: number; redeemedItemId?: string; redeemedQty?: number },
  ) => {
    rawPools = rawPools.map((p) => {
      if (p.poolId !== poolId) return p
      const exchangeItems = patch.redeemedItemId
        ? Object.freeze(p.exchangeItems.map((item) =>
          item.itemId === patch.redeemedItemId
            ? Object.freeze({ ...item, redeemed: (item.redeemed ?? 0) + (patch.redeemedQty ?? 1) })
            : item,
        ))
        : p.exchangeItems
      return Object.freeze({
        ...p,
        ...(patch.pityCount !== undefined ? { pityCount: patch.pityCount } : {}),
        ...(patch.maxPity !== undefined ? { maxPity: patch.maxPity } : {}),
        ...(patch.sparkPt !== undefined ? { sparkPt: patch.sparkPt } : {}),
        exchangeItems,
      })
    })
  }

  const callAuthed = async (
    endpointId: 'gacha.draw' | 'gacha.exchange' | 'gacha.history',
    options: { query?: Record<string, string | number | undefined>; body?: unknown; idempotencyKey?: string } = {},
  ): Promise<Record<string, unknown>> => {
    const spec = ONLINE_ENDPOINTS[endpointId]
    const rawPath = options.query ? buildQueryPath(spec.path, options.query) : spec.path
    const data = await executeWithRetry(spec, async () => {
      const ep = deps.resolveEndpoint(spec.id, undefined, rawPath)
      const res = await deps.sendAuthed({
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
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  }

  const poolsService: GachaPoolsService = {
    async list(options) {
      return poolsSnapshot(options?.includeEnded !== false)
    },

    async get(poolId) {
      const id = poolId?.trim()
      if (!id) return undefined
      const found = rawPools.find((p) => p.poolId === id)
      return found ? deps.resolvePool(found, false) : undefined
    },

    async refresh(options) {
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return poolsSnapshot()
      }
      const spec = ONLINE_ENDPOINTS['gacha.pools']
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
        const rawList = Array.isArray(obj.pools) ? obj.pools : Array.isArray(obj.items) ? obj.items : []
        const nowMs = deps.now()
        rawPools = rawList
          .map((item) => sanitizeGachaPool(item, { allowLoopbackHttp: deps.allowLoopbackHttp, nowMs }))
          .filter((p): p is GachaPoolEntry => Boolean(p))
        poolsSyncedAt = nowMs
        emit('pools')
        return poolsSnapshot()
      } catch (err) {
        if (options?.silentOffline && isQuietOfflineError(err)) {
          return poolsSnapshot()
        }
        throw err
      }
    },
  }

  const drawService: GachaDrawService = {
    async draw(input) {
      const poolId = input?.poolId?.trim()
      const count = input?.count
      if (!poolId || (count !== 1 && count !== 10)) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '抽卡参数需指定卡池 ID 及次数（1 或 10）', {
          endpointId: 'gacha.draw',
        })
      }
      const currency = input?.currency?.trim()
      const flightKey = `${poolId}:${count}:${currency ?? ''}`
      const existingFlight = inflightDraws.get(flightKey)
      if (existingFlight) return existingFlight

      const idempotencyKey = `gacha-draw-${poolId}-${createOnlineNonce()}`
      const task = (async (): Promise<GachaDrawResult> => {
        const body = await callAuthed('gacha.draw', {
          body: { poolId, count, ...(currency ? { currency } : {}) },
          idempotencyKey,
        })
        const draws = Array.isArray(body.draws)
          ? body.draws.map(sanitizeGachaPullItem).filter((d): d is GachaPullItem => Boolean(d)).slice(0, 20)
          : []
        if (draws.length === 0) {
          throw new OnlineError('ONLINE_SERVER_ERROR', '服务端未返回有效的抽卡结果清单', {
            status: 502,
            endpointId: 'gacha.draw',
          })
        }
        const existingPool = rawPools.find((p) => p.poolId === poolId)
        const pity = sanitizeGachaPity(body.pity, existingPool
          ? {
            count: existingPool.pityCount,
            maxPity: existingPool.maxPity,
            sparkPt: existingPool.sparkPt,
            currencyId: existingPool.currencyId,
            singleCost: existingPool.singleCost,
            tenCost: existingPool.tenCost,
          }
          : undefined)
        const serverReceiptId = typeof body.serverReceiptId === 'string' && body.serverReceiptId.trim()
          ? body.serverReceiptId.trim().slice(0, 128)
          : undefined
        const drawnAt = typeof body.drawnAt === 'number' && Number.isFinite(body.drawnAt)
          ? Math.max(0, Math.floor(body.drawnAt))
          : deps.now()

        updatePoolAccountCounters(poolId, {
          pityCount: pity.count,
          maxPity: pity.maxPity,
          sparkPt: pity.sparkPt,
        })
        const histEntry = sanitizeGachaHistoryEntry({
          entryId: serverReceiptId ?? idempotencyKey,
          poolId,
          kind: 'draw',
          draws,
          drawnAt,
        })
        if (histEntry) {
          historyItems = [histEntry, ...historyItems].slice(0, 100)
        }
        const result: GachaDrawResult = Object.freeze({
          poolId,
          simulated: false,
          draws: Object.freeze(draws),
          pity,
          ...(serverReceiptId ? { serverReceiptId } : {}),
          idempotencyKey,
          drawnAt,
        })
        emit('draw', { draw: result })
        return result
      })()
      inflightDraws.set(flightKey, task)
      try {
        return await task
      } finally {
        if (inflightDraws.get(flightKey) === task) inflightDraws.delete(flightKey)
      }
    },

    async simulate(input) {
      const poolId = input?.poolId?.trim()
      const count = input?.count
      if (!poolId || (count !== 1 && count !== 10)) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '模拟抽卡需指定卡池 ID 及次数（1 或 10）')
      }
      const rawPool = rawPools.find((p) => p.poolId === poolId)
      if (!rawPool) {
        throw new OnlineError('ONLINE_NOT_FOUND', `未找到卡池：${poolId}`, { status: 404 })
      }
      const resolved = deps.resolvePool(rawPool, true)
      const rng = deps.currentRng()
      const rawDraws = await rng.impl.simulateDraw({
        pool: resolved,
        count,
        ...(input.seed !== undefined ? { seed: input.seed } : {}),
      })
      if (!Array.isArray(rawDraws)) {
        throw new OnlineError('ONLINE_SERVER_ERROR', `模拟随机实现「${rng.name}」返回值须为数组`)
      }
      const draws = rawDraws
        .map(sanitizeGachaPullItem)
        .filter((d): d is GachaPullItem => Boolean(d))
        .slice(0, 20)
      if (draws.length !== count) {
        throw new OnlineError('ONLINE_SERVER_ERROR', `模拟随机实现「${rng.name}」返回条目数与预期不符`)
      }
      const pity = sanitizeGachaPity(undefined, {
        count: resolved.pityCount,
        maxPity: resolved.maxPity,
        sparkPt: resolved.sparkPt,
        currencyId: resolved.currencyId,
        singleCost: resolved.singleCost,
        tenCost: resolved.tenCost,
      })
      const result: GachaDrawResult = Object.freeze({
        poolId,
        simulated: true,
        rngName: rng.name,
        draws: Object.freeze(draws),
        pity,
        idempotencyKey: `sim-${createOnlineNonce()}`,
        drawnAt: deps.now(),
      })
      emit('simulate', { draw: result })
      return result
    },

    async exchange(input) {
      const poolId = input?.poolId?.trim()
      const itemId = input?.itemId?.trim()
      const quantity = input?.quantity !== undefined ? Math.floor(input.quantity) : 1
      if (!poolId || !itemId || !Number.isInteger(quantity) || quantity <= 0) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '天井兑换需指定有效卡池、目标道具与正整数数量', {
          endpointId: 'gacha.exchange',
        })
      }
      const flightKey = `${poolId}:${itemId}:${quantity}`
      const existingFlight = inflightExchanges.get(flightKey)
      if (existingFlight) return existingFlight

      const idempotencyKey = `gacha-ex-${poolId}-${itemId}-${createOnlineNonce()}`
      const task = (async (): Promise<GachaExchangeResult> => {
        const body = await callAuthed('gacha.exchange', {
          body: { poolId, itemId, quantity },
          idempotencyKey,
        })
        const remainingSparkPt = typeof body.remainingSparkPt === 'number' && Number.isFinite(body.remainingSparkPt)
          ? Math.max(0, Math.floor(body.remainingSparkPt))
          : 0
        const serverReceiptId = typeof body.serverReceiptId === 'string' && body.serverReceiptId.trim()
          ? body.serverReceiptId.trim().slice(0, 128)
          : undefined
        const redeemedAt = typeof body.redeemedAt === 'number' && Number.isFinite(body.redeemedAt)
          ? Math.max(0, Math.floor(body.redeemedAt))
          : deps.now()

        updatePoolAccountCounters(poolId, {
          sparkPt: remainingSparkPt,
          redeemedItemId: itemId,
          redeemedQty: quantity,
        })
        const histEntry = sanitizeGachaHistoryEntry({
          entryId: serverReceiptId ?? idempotencyKey,
          poolId,
          kind: 'exchange',
          exchangedItemId: itemId,
          draws: [],
          drawnAt: redeemedAt,
        })
        if (histEntry) {
          historyItems = [histEntry, ...historyItems].slice(0, 100)
        }
        const result: GachaExchangeResult = Object.freeze({
          poolId,
          itemId,
          quantity,
          remainingSparkPt,
          ...(serverReceiptId ? { serverReceiptId } : {}),
          idempotencyKey,
          redeemedAt,
        })
        emit('exchange', { exchange: result })
        return result
      })()
      inflightExchanges.set(flightKey, task)
      try {
        return await task
      } finally {
        if (inflightExchanges.get(flightKey) === task) inflightExchanges.delete(flightKey)
      }
    },

    async history(options) {
      return historySnapshot(options?.poolId)
    },

    async refreshHistory(options) {
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return historySnapshot(options?.poolId)
      }
      try {
        const body = await callAuthed('gacha.history', {
          query: {
            ...(options?.poolId?.trim() ? { poolId: options.poolId.trim() } : {}),
            ...(options?.cursor?.trim() ? { cursor: options.cursor.trim() } : {}),
            ...(options?.limit !== undefined ? { limit: options.limit } : {}),
          },
        })
        const rawList = Array.isArray(body.items) ? body.items : []
        historyItems = rawList
          .map(sanitizeGachaHistoryEntry)
          .filter((entry): entry is GachaHistoryEntry => Boolean(entry))
        historyNextCursor = typeof body.nextCursor === 'string' && body.nextCursor.trim()
          ? body.nextCursor.trim().slice(0, 256)
          : undefined
        historySyncedAt = deps.now()
        const snap = historySnapshot(options?.poolId)
        emit('history')
        return snap
      } catch (err) {
        if (options?.silentOffline && isQuietOfflineError(err)) {
          return historySnapshot(options?.poolId)
        }
        throw err
      }
    },
  }

  return {
    poolsService,
    drawService,
    clearAccountState() {
      historyItems = []
      historyNextCursor = undefined
      historySyncedAt = undefined
      rawPools = rawPools.map((pool) => Object.freeze({
        ...pool,
        pityCount: 0,
        sparkPt: 0,
        exchangeItems: Object.freeze(pool.exchangeItems.map((item) => Object.freeze({ ...item, redeemed: 0 }))),
      }))
      inflightDraws.clear()
      inflightExchanges.clear()
      deps.emitUiChange()
    },
    dispose() {
      rawPools = []
      historyItems = []
      inflightDraws.clear()
      inflightExchanges.clear()
    },
  }
}
