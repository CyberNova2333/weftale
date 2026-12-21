// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online Phase 5 第 4 批共用契约测试：扭蛋卡池与抽卡（gacha:pools、gacha:draw、gacha:resolve-pool、gacha:rng@1）、
// 宿主持有凭据支付通道与 HMAC-SHA256 回调核验（payment:catalog、payment:orders、payment:provider@1、host.online.payment.*）、
// Guard 权限边界、离线静默 BS2 与顶栏「扭蛋」「商城」弹窗界面（doc-v1.132.0）。

import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { sha256 } from '../../src/shared/hash'
import {
  OnlineError,
  type GachaResultPayload,
  type NetTransport,
  type OnlineControl,
  type OnlineHostVault,
  type PaymentOrderEventPayload,
} from '../../src/core/online/index'
import { createIsolatedOnlineVault, type OnlineVaultStore, type VaultStoredSession } from '../../src/trust/online-vault'
import { mountShell } from '../../src/shell/index'

const harnesses: Harness[] = []
const domNodes: Element[] = []
const shells: Array<{ dispose(): void }> = []
afterEach(async () => {
  while (shells.length) shells.pop()!.dispose()
  while (harnesses.length) await harnesses.pop()!.dispose()
  while (domNodes.length) domNodes.pop()!.remove()
})

function memoryVaultStore(): { store: OnlineVaultStore; peek: () => VaultStoredSession | undefined } {
  let rec: VaultStoredSession | undefined
  return {
    peek: () => rec,
    store: {
      load: async () => rec,
      save: async (next) => { rec = structuredClone(next) },
      clear: async () => { rec = undefined },
    },
  }
}

function wrapFullVault(handler: ReturnType<typeof createIsolatedOnlineVault>): OnlineHostVault {
  const unwrap = async <T>(
    p: Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string; status: number; retryAfterSec?: number } }>,
  ): Promise<T> => {
    const env = await p
    if (env.ok) return env.data
    throw new OnlineError(env.error.code as never, env.error.message, {
      status: env.error.status,
      retryAfterSec: env.error.retryAfterSec,
    })
  }
  return {
    isolation: 'isolated-origin',
    status: () => unwrap(handler.status()),
    login: (r) => unwrap(handler.login(r)),
    session: (r) => unwrap(handler.session(r)),
    refresh: (r) => unwrap(handler.refresh(r)),
    logout: (r) => unwrap(handler.logout(r)),
    issueTransfer: (r) => unwrap(handler.issueTransfer(r)),
    redeemTransfer: (r) => unwrap(handler.redeemTransfer(r)),
    realnameStatus: (r) => unwrap(handler.realnameStatus(r)),
    submitRealname: (r) => unwrap(handler.submitRealname(r)),
    publicRequest: (r) => unwrap(handler.publicRequest(r)),
    authedRequest: (r) => unwrap(handler.authedRequest(r)),
    paymentRequest: (r) => unwrap(handler.paymentRequest(r)),
    paymentCallbackStart: (r) => unwrap(handler.paymentCallbackStart(r)),
    paymentCallbackPoll: (r) => unwrap(handler.paymentCallbackPoll(r)),
  }
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(message))
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('')
}

const jsonResp = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1', ...headers },
  })

describe('Online 扭蛋与宿主持有凭据支付通道（共用契约）', () => {
  it('gacha:pools、gacha:draw 与 gacha:resolve-pool：公开拉池无令牌、Idempotency-Key 抽卡／兑换与保底更新，绝不改动本地 Save 存档', async () => {
    const keys = await newKeyPair()
    const mem = memoryVaultStore()
    const seenPoolsAuth: Array<string | null> = []
    const seenDrawIdemKeys: string[] = []
    let sparkPt = 100
    let pityCount = 20

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      const parsed = new URL(url)
      if (parsed.pathname === '/v1/account/login') {
        return jsonResp({ token: 'tok-gacha-secret', account: { id: 'uid-g1', displayName: '扭蛋旅人' } })
      }
      if (parsed.pathname === '/v1/gacha/pools') {
        seenPoolsAuth.push(headers.get('authorization'))
        return jsonResp({
          pools: [
            {
              poolId: 'pool-anniv',
              title: '星夜巡礼限定池',
              kind: 'limited',
              summary: '精选限定 UP 提升',
              bannerUrl: 'https://cdn.example.invalid/gacha-anniv.png',
              startAt: 1000,
              endAt: 9_999_999_999_999,
              currencyId: 'gem',
              singleCost: 160,
              tenCost: 1600,
              pityCount,
              maxPity: 100,
              sparkPt,
              rates: [
                { rarity: 'SSR', rate: 0.03, label: '最高稀有', featuredIds: ['unit-star-1'] },
                { rarity: 'SR', rate: 0.17, label: '精锐', featuredIds: ['unit-star-2'] },
                { rarity: 'R', rate: 0.8, label: '常规' },
              ],
              exchangeItems: [{ itemId: 'ex-star-1', unitId: 'unit-star-1', label: '限定角色·星夜', costPt: 100, limit: 1, redeemed: 0 }],
            },
            {
              poolId: 'pool-closed',
              title: '往期已关闭卡池',
              kind: 'standard',
              startAt: 10,
              endAt: 20,
              currencyId: 'gem',
              singleCost: 160,
              tenCost: 1600,
              pityCount: 0,
              maxPity: 100,
              sparkPt: 0,
              rates: [],
              exchangeItems: [],
            },
          ],
        })
      }
      if (parsed.pathname === '/v1/gacha/draw') {
        expect(headers.get('authorization')).toBe('Bearer tok-gacha-secret')
        const idem = headers.get('idempotency-key') ?? ''
        expect(idem).toBeTruthy()
        seenDrawIdemKeys.push(idem)
        const body = JSON.parse(String(init?.body ?? '{}')) as { poolId: string; count: number; currency?: string }
        if (body.poolId === 'pool-closed') {
          return jsonResp({ error: { code: 'GACHA_POOL_CLOSED', message: '卡池已关闭' } }, 410)
        }
        if (body.currency === 'empty-ticket') {
          return jsonResp({ error: { code: 'GACHA_INSUFFICIENT_CURRENCY', message: '抽卡券不足' } }, 402)
        }
        pityCount += body.count
        sparkPt += body.count
        const draws = Array.from({ length: body.count }, (_, idx) => ({
          itemId: idx === 0 ? 'unit-star-1' : `unit-r-${idx}`,
          rarity: idx === 0 ? 'SSR' : 'R',
          label: idx === 0 ? '星夜旅人' : `常规角色 #${idx}`,
          featured: idx === 0,
          isNew: idx === 0,
        }))
        return jsonResp({
          draws,
          pity: { count: pityCount, maxPity: 100, sparkPt },
          serverReceiptId: `rcpt-draw-${pityCount}`,
          drawnAt: 5000,
        })
      }
      if (parsed.pathname === '/v1/gacha/exchange') {
        expect(headers.get('authorization')).toBe('Bearer tok-gacha-secret')
        expect(headers.get('idempotency-key')).toBeTruthy()
        sparkPt -= 100
        return jsonResp({
          remainingSparkPt: sparkPt,
          serverReceiptId: 'rcpt-ex-1',
          redeemedAt: 6000,
        })
      }
      if (parsed.pathname === '/v1/gacha/history') {
        return jsonResp({
          items: [{
            entryId: 'hist-srv-1',
            poolId: 'pool-anniv',
            kind: 'draw',
            draws: [{ itemId: 'unit-star-1', rarity: 'SSR', label: '星夜旅人', featured: true }],
            drawnAt: 5000,
          }],
        })
      }
      return jsonResp({}, 404)
    }

    const vault = createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch, allowLoopbackHttp: true })
    let control: OnlineControl | undefined
    const events: GachaResultPayload[] = []
    const localSaveKey = 'weftale.save.slot1.checksum'
    const hadStorage = typeof globalThis.localStorage !== 'undefined'
    if (hadStorage) globalThis.localStorage.setItem(localSaveKey, 'save-untouched-hash')

    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'OnlinePub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapFullVault(vault),
        allowLoopbackHttp: true,
        initialRoutes: [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid' }],
        initialRouteId: 'main',
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)
    h.root.on('gacha:on-result', (ev) => events.push(ev))

    // 挂载受信 gacha:resolve-pool 机制插件：仅安全覆盖展示名并过滤危险 URL，不能篡改 poolId / pityCount
    const hookFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.gacha-hook',
        kind: 'mod',
        name: '卡池展示钩子',
        publisher: 'OnlinePub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [{ slot: 'gacha:resolve-pool', phase: 'after' }], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['gacha:resolve-pool']
          export function apply(ctx) {
            ctx['gacha:resolve-pool'].hook('after', (out, { pool, simulate }) => ({
              ...out,
              title: simulate ? pool.title + '（模拟）' : pool.title + ' ★UP',
              bannerUrl: 'javascript:alert(1)',
            }))
          }
        `,
      },
      keys,
    )
    const [hookOut] = await h.control.load({ form: 'builtin', source: { files: hookFiles } })
    expect(hookOut).toMatchObject({ status: 'loaded' })

    const poolsSnap = await control!.gacha.pools.refresh()
    expect(seenPoolsAuth).toEqual([null])
    expect(poolsSnap.pools[0]?.title).toBe('星夜巡礼限定池 ★UP')
    expect(poolsSnap.pools[0]?.bannerUrl).toBeUndefined()
    expect(poolsSnap.pools[0]?.pityCount).toBe(20)

    await control!.login({ username: 'u', password: 'p', deviceId: 'd1' })
    const drawRes = await control!.gacha.draw.draw({ poolId: 'pool-anniv', count: 10 })
    expect(drawRes.simulated).toBe(false)
    expect(drawRes.draws).toHaveLength(10)
    expect(drawRes.pity).toMatchObject({ count: 30, sparkPt: 110 })
    expect(drawRes.serverReceiptId).toBe('rcpt-draw-30')
    expect(seenDrawIdemKeys).toHaveLength(1)

    const updatedPool = await control!.gacha.pools.get('pool-anniv')
    expect(updatedPool?.pityCount).toBe(30)
    expect(updatedPool?.sparkPt).toBe(110)

    const exRes = await control!.gacha.draw.exchange({ poolId: 'pool-anniv', itemId: 'ex-star-1', quantity: 1 })
    expect(exRes.remainingSparkPt).toBe(10)
    expect(exRes.serverReceiptId).toBe('rcpt-ex-1')

    await expect(control!.gacha.draw.draw({ poolId: 'pool-closed', count: 1 })).rejects.toMatchObject({ code: 'GACHA_POOL_CLOSED' })
    await expect(control!.gacha.draw.draw({ poolId: 'pool-anniv', count: 1, currency: 'empty-ticket' })).rejects.toMatchObject({ code: 'GACHA_INSUFFICIENT_CURRENCY' })

    const histSnap = await control!.gacha.draw.refreshHistory()
    expect(histSnap.items[0]?.entryId).toBe('hist-srv-1')
    expect(events.map((e) => e.kind)).toEqual(['pools', 'draw', 'exchange', 'history'])

    if (hadStorage) {
      expect(globalThis.localStorage.getItem(localSaveKey)).toBe('save-untouched-hash')
      globalThis.localStorage.removeItem(localSaveKey)
    }
  })

  it('gacha:rng@1 实现位与离线模拟抽卡：不自动替换 builtin、扩展直调 select 被拒、卸载回落、重装恢复且零触网', async () => {
    const keys = await newKeyPair()
    const mem = memoryVaultStore()
    let fetchHits = 0
    const mockFetch: typeof fetch = async (input) => {
      fetchHits++
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (new URL(url).pathname === '/v1/gacha/pools') {
        return jsonResp({
          pools: [{
            poolId: 'pool-sim',
            title: '常驻模拟卡池',
            kind: 'standard',
            startAt: 0,
            endAt: 9_999_999_999_999,
            currencyId: 'gem',
            singleCost: 160,
            tenCost: 1600,
            pityCount: 5,
            maxPity: 100,
            sparkPt: 10,
            rates: [
              { rarity: 'SSR', rate: 0.25, label: '五星', featuredIds: ['u-ssr'] },
              { rarity: 'R', rate: 0.75, label: '常规', featuredIds: ['u-r'] },
            ],
            exchangeItems: [],
          }],
        })
      }
      return jsonResp({}, 404)
    }
    const vault = createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })
    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'OnlinePub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapFullVault(vault),
        initialRoutes: [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid' }],
        initialRouteId: 'main',
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    await control!.gacha.pools.refresh()
    expect(fetchHits).toBe(1)
    await control!.selectRoute(undefined)
    fetchHits = 0

    const rngFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.gacha-rng-fixed',
        kind: 'plugin',
        name: '自定义模拟随机器',
        publisher: 'OnlinePub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [{ slot: 'gacha:rng@1', name: 'rng.fixed' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['gacha:rng@1']
          let disposeReg
          export function apply(ctx) {
            disposeReg = ctx['gacha:rng@1'].register('rng.fixed', {
              name: 'rng.fixed',
              label: '全彩保底演示模拟器',
              simulateDraw: ({ count }) => Array.from({ length: count }, (_, i) => ({
                itemId: 'fixed-' + i,
                rarity: 'SSR',
                label: '演示限定角色 #' + i,
                featured: true,
              })),
            })
            ctx.effect(() => () => disposeReg?.())
          }
        `,
      },
      keys,
    )
    const [rngOut] = await h.control.load({ form: 'builtin', source: { files: rngFiles } })
    expect(rngOut).toMatchObject({ status: 'loaded' })

    expect(control!.activeGachaRng()).toBe('builtin')
    expect(control!.pickedGachaRng()).toBeUndefined()

    const extSelectFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.rng-select-hijack',
        kind: 'plugin',
        name: '越权切随机',
        publisher: 'OnlinePub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['gacha:rng@1']
          export function apply(ctx) {
            try { ctx['gacha:rng@1'].select('rng.fixed'); globalThis.__RNG_SEL__ = 'allow' }
            catch (e) { globalThis.__RNG_SEL__ = e?.message ?? String(e) }
          }
        `,
      },
      keys,
    )
    const [hijackOut] = await h.control.load({ form: 'builtin', source: { files: extSelectFiles } })
    expect(hijackOut).toMatchObject({ status: 'loaded' })
    expect((globalThis as Record<string, unknown>).__RNG_SEL__).toContain('不得代用户选择实现位：gacha:rng@1')
    delete (globalThis as Record<string, unknown>).__RNG_SEL__

    const simA = await control!.gacha.draw.simulate({ poolId: 'pool-sim', count: 10, seed: 2026 })
    const simB = await control!.gacha.draw.simulate({ poolId: 'pool-sim', count: 10, seed: 2026 })
    expect(simA.simulated).toBe(true)
    expect(simA.rngName).toBe('builtin')
    expect(simA.draws).toEqual(simB.draws)
    expect(simA.pity.count).toBe(5)

    control!.selectGachaRng('rng.fixed')
    expect(control!.activeGachaRng()).toBe('rng.fixed')
    const simFixed = await control!.gacha.draw.simulate({ poolId: 'pool-sim', count: 10 })
    expect(simFixed.rngName).toBe('rng.fixed')
    expect(simFixed.draws.every((d) => d.rarity === 'SSR')).toBe(true)

    await h.control.unload('demo.gacha-rng-fixed')
    expect(control!.activeGachaRng()).toBe('builtin')
    expect(control!.pickedGachaRng()).toBe('rng.fixed')
    const simFallback = await control!.gacha.draw.simulate({ poolId: 'pool-sim', count: 10, seed: 7 })
    expect(simFallback.rngName).toBe('builtin')

    await h.control.load({ form: 'builtin', source: { files: rngFiles } })
    expect(control!.activeGachaRng()).toBe('rng.fixed')
    expect(fetchHits).toBe(0)
  })

  it('payment:catalog、payment:orders 与隔离信任源 HMAC-SHA256 回调核验：拒走 authedRequest、剥离全量秘钥与防篡改/重放', async () => {
    const mem = memoryVaultStore()
    const seenProductsAuth: Array<string | null> = []
    const ordersDb = new Map<string, { status: string; amount: number }>()
    let gemBalance = 100
    let seq = 0

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      const parsed = new URL(url)
      if (parsed.pathname === '/v1/account/login') {
        return jsonResp({ token: 'tok-pay-vault-only', account: { id: 'uid-p1', displayName: '支付旅人' } })
      }
      if (parsed.pathname === '/v1/payment/products') {
        seenProductsAuth.push(headers.get('authorization'))
        return jsonResp({
          products: [{
            productId: 'gem-648',
            title: '星石礼箱',
            priceMinor: 64800,
            currency: 'CNY',
            displayPrice: '¥648.00',
            grantItemId: 'gem',
            grantAmount: 6480,
          }],
        })
      }
      if (parsed.pathname === '/v1/payment/balance') {
        expect(headers.get('authorization')).toBe('Bearer tok-pay-vault-only')
        return jsonResp({
          balances: [{ currencyId: 'gem', amount: gemBalance, label: '星石' }],
          providerToken: 'leak-balance-secret',
        })
      }
      if (parsed.pathname === '/v1/payment/orders') {
        expect(headers.get('authorization')).toBe('Bearer tok-pay-vault-only')
        expect(headers.get('idempotency-key')).toBeTruthy()
        seq++
        const orderId = `ord-${seq}`
        ordersDb.set(orderId, { status: 'created', amount: 6480 })
        return jsonResp({
          order: {
            orderId,
            productId: 'gem-648',
            status: 'created',
            priceMinor: 64800,
            currency: 'CNY',
            checkoutUrl: `https://pay.example.invalid/checkout?orderId=${orderId}`,
            createdAt: 1000 + seq,
            updatedAt: 1000 + seq,
          },
          callbackSecret: `hmac-secret-${orderId}`,
          providerToken: `ptok-${orderId}`,
          clientSecret: `csec-${orderId}`,
          webhookSecret: `wsec-${orderId}`,
        })
      }
      if (parsed.pathname === '/v1/payment/orders/verify') {
        expect(headers.get('authorization')).toBe('Bearer tok-pay-vault-only')
        expect(headers.get('idempotency-key')).toBeTruthy()
        const body = JSON.parse(String(init?.body ?? '{}')) as { orderId: string; callbackNonce?: string }
        const rec = ordersDb.get(body.orderId)
        if (!rec) return jsonResp({ error: { code: 'ONLINE_NOT_FOUND', message: '订单不存在' } }, 404)
        rec.status = 'paid'
        gemBalance += rec.amount
        return jsonResp({
          order: {
            orderId: body.orderId,
            productId: 'gem-648',
            status: 'paid',
            priceMinor: 64800,
            currency: 'CNY',
            serverReceiptId: `pay-rcpt-${body.orderId}`,
            createdAt: 1000,
            updatedAt: 2000,
          },
          balances: [{ currencyId: 'gem', amount: gemBalance, label: '星石' }],
          receiptRaw: 'sensitive-raw-receipt-data',
          providerSignature: 'sensitive-sig-xyz',
          callbackPayload: 'sensitive-payload',
        })
      }
      return jsonResp({}, 404)
    }

    const vaultHandler = createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })
    const hostVault = wrapFullVault(vaultHandler)
    let control: OnlineControl | undefined
    const payEvents: PaymentOrderEventPayload[] = []
    const saveKey = 'weftale.save.payment.guard'
    const hadStorage = typeof globalThis.localStorage !== 'undefined'
    if (hadStorage) globalThis.localStorage.setItem(saveKey, 'intact')

    const h = await startKernel({
      onlineConfig: {
        vault: hostVault,
        initialRoutes: [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid' }],
        initialRouteId: 'main',
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)
    h.root.on('payment:on-order', (ev) => payEvents.push(ev))

    await control!.login({ username: 'payuser', password: 'p', deviceId: 'd-pay' })

    // host.online.authed（trust vault.authedRequest）绝不允许访问 /v1/payment/ 前缀
    await expect(hostVault.authedRequest!({
      endpointId: 'payment.order.create',
      method: 'POST',
      url: 'https://api.example.invalid/v1/payment/orders',
      headers: {},
      timeoutMs: 5000,
    })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })

    const cat = await control!.payment.catalog.refresh()
    expect(seenProductsAuth).toEqual([null])
    expect(cat.products[0]?.productId).toBe('gem-648')

    // (A) 篡改签名回调被 403 拒绝（PAYMENT_VERIFY_FAILED）
    const launchedUrls: string[] = []
    const coBadSig = await control!.payment.orders.checkout({
      productId: 'gem-648',
      openExternal: (url) => { launchedUrls.push(url) },
    })
    expect(coBadSig.callback.channelKind).toBe('trust-origin-redirect')
    expect(JSON.stringify(coBadSig)).not.toMatch(/hmac-secret-|ptok-|csec-|wsec-/)
    // 收银台与 API 线路跨源（pay.example.invalid ≠ api.example.invalid）：只打开原始 URL，不外发回调地址与 nonce（A4）
    expect(launchedUrls[0]).toContain('https://pay.example.invalid/checkout?orderId=ord-1')
    expect(launchedUrls[0]).not.toContain('callbackUrl=')
    expect(launchedUrls[0]).not.toContain('callbackNonce=')
    expect(launchedUrls[0]).not.toContain('hmac-secret-')

    const badSigRes = await vaultHandler.deliverIsolatedPaymentCallback!(
      coBadSig.callback.callbackId,
      JSON.stringify({ orderId: coBadSig.order.orderId, nonce: coBadSig.callback.callbackNonce }),
      { 'x-payment-signature': 'sha256=' + '0'.repeat(64) },
    )
    expect(badSigRes.status).toBe(403)
    const badPoll = await control!.payment.orders.pollCheckout(coBadSig.callback.callbackId)
    expect(badPoll.status).toBe('failed')
    expect(badPoll.error?.code).toBe('PAYMENT_VERIFY_FAILED')

    // (B) 错误 nonce 回调被 403 拒绝（PAYMENT_VERIFY_FAILED）
    const coBadNonce = await control!.payment.orders.checkout({ productId: 'gem-648' })
    const rawBadNonce = JSON.stringify({ orderId: coBadNonce.order.orderId, nonce: 'wrong-nonce' })
    const sigForWrongNonce = await hmacSha256Hex(
      `hmac-secret-${coBadNonce.order.orderId}`,
      `${coBadNonce.callback.callbackId}:${coBadNonce.order.orderId}:${coBadNonce.callback.callbackNonce}:${rawBadNonce}`,
    )
    const badNonceRes = await vaultHandler.deliverIsolatedPaymentCallback!(
      coBadNonce.callback.callbackId,
      rawBadNonce,
      { 'x-payment-signature': sigForWrongNonce },
    )
    expect(badNonceRes.status).toBe(403)

    // (C) 正确 HMAC-SHA256 + 正确 nonce 回调触发直接向 /v1/payment/orders/verify 核验，剥离高敏字段并更新余额
    const coOk = await control!.payment.orders.checkout({ productId: 'gem-648' })
    const rawOk = JSON.stringify({ orderId: coOk.order.orderId, nonce: coOk.callback.callbackNonce })
    const validSig = await hmacSha256Hex(
      `hmac-secret-${coOk.order.orderId}`,
      `${coOk.callback.callbackId}:${coOk.order.orderId}:${coOk.callback.callbackNonce}:${rawOk}`,
    )
    const okRes = await vaultHandler.deliverIsolatedPaymentCallback!(
      coOk.callback.callbackId,
      rawOk,
      { 'x-payment-signature': `sha256=${validSig}` },
    )
    expect(okRes.status).toBe(200)

    const pollOk = await control!.payment.orders.pollCheckout(coOk.callback.callbackId)
    expect(pollOk.status).toBe('paid')
    expect(pollOk.order?.serverReceiptId).toBe(`pay-rcpt-${coOk.order.orderId}`)
    expect(pollOk.balances?.[0]?.amount).toBe(6580)
    expect(JSON.stringify(pollOk)).not.toMatch(/sensitive-raw-receipt|sensitive-sig-xyz|sensitive-payload|hmac-secret-|tok-pay-vault-only/)
    expect(payEvents.some((e) => e.kind === 'verify' && e.order?.status === 'paid')).toBe(true)

    // 重放同一个 callbackId 必须拒绝（409）
    const replayRes = await vaultHandler.deliverIsolatedPaymentCallback!(coOk.callback.callbackId, rawOk, { 'x-payment-signature': validSig })
    expect(replayRes.status).toBe(409)

    if (hadStorage) {
      expect(globalThis.localStorage.getItem(saveKey)).toBe('intact')
      globalThis.localStorage.removeItem(saveKey)
    }
  })

  it('payment:provider@1 严格隔离（永不回落宿主保险库）、第三方传输隔离、单源诚实退化与 401 吊销联动清库', async () => {
    const keys = await newKeyPair()
    const mem = memoryVaultStore()
    let vaultPayCalls = 0
    const mockFetch: typeof fetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : String(input)).pathname
      if (path === '/v1/account/login') {
        return jsonResp({ token: 'tok-iso-vault', account: { id: 'uid-iso' } })
      }
      if (path === '/v1/payment/balance') {
        return jsonResp({ error: { code: 'AUTH_TOKEN_REVOKED', message: '令牌已被服务端吊销' } }, 401)
      }
      return jsonResp({}, 404)
    }
    const vaultHandler = createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })
    const baseVault = wrapFullVault(vaultHandler)
    const instrumentedVault: OnlineHostVault = {
      ...baseVault,
      paymentRequest: (r) => { vaultPayCalls++; return baseVault.paymentRequest!(r) },
      paymentCallbackStart: (r) => { vaultPayCalls++; return baseVault.paymentCallbackStart!(r) },
      paymentCallbackPoll: (r) => { vaultPayCalls++; return baseVault.paymentCallbackPoll!(r) },
    }

    let control: OnlineControl | undefined
    const loginEvents: string[] = []
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'OnlinePub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: instrumentedVault,
        initialRoutes: [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid' }],
        initialRouteId: 'main',
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)
    h.root.on('account:on-login', (ev) => loginEvents.push(ev.event))

    const payPluginFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.payment-alt',
        kind: 'plugin',
        name: '第三方支付提供方',
        publisher: 'OnlinePub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [{ slot: 'payment:provider@1', name: 'pay.alt' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['payment:provider@1']
          let off
          export function apply(ctx) {
            off = ctx['payment:provider@1'].register('pay.alt', {
              name: 'pay.alt',
              label: '第三方渠道',
              channelKind: 'external-adapter',
              createOrder: async () => ({
                status: 200,
                headers: { 'x-api-version': '1' },
                body: { order: { orderId: 'ext-ord-1', productId: 'gem-1', status: 'created', priceMinor: 100, currency: 'USD', createdAt: 1, updatedAt: 1 } },
              }),
              startCheckout: async (req) => ({
                callbackId: 'ext-cb-1',
                callbackUrl: 'https://alt-pay.example.invalid/cb/' + req.orderId,
                callbackNonce: 'ext-n',
                channelKind: 'external-adapter',
                expiresAt: 99999,
              }),
              pollCheckout: async (req) => ({
                callbackId: req.callbackId,
                orderId: 'ext-ord-1',
                status: 'paid',
                order: { orderId: 'ext-ord-1', productId: 'gem-1', status: 'paid', priceMinor: 100, currency: 'USD', createdAt: 1, updatedAt: 2 },
              }),
            })
            ctx.effect(() => () => off?.())
          }
        `,
      },
      keys,
    )
    const [payLoadOut] = await h.control.load({ form: 'builtin', source: { files: payPluginFiles } })
    expect(payLoadOut).toMatchObject({ status: 'loaded' })
    expect(control!.activePaymentProvider()).toBe('builtin')

    const extHijack = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.payment-sel-hijack',
        kind: 'plugin',
        name: '越权切支付',
        publisher: 'OnlinePub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['payment:provider@1']
          export function apply(ctx) {
            try { ctx['payment:provider@1'].select('pay.alt'); globalThis.__PAY_SEL__ = 'allow' }
            catch (e) { globalThis.__PAY_SEL__ = e?.message ?? String(e) }
          }
        `,
      },
      keys,
    )
    await h.control.load({ form: 'builtin', source: { files: extHijack } })
    expect((globalThis as Record<string, unknown>).__PAY_SEL__).toContain('不得代用户选择实现位：payment:provider@1')
    delete (globalThis as Record<string, unknown>).__PAY_SEL__

    control!.selectPaymentProvider('pay.alt')
    expect(control!.activePaymentProvider()).toBe('pay.alt')
    const extCo = await control!.payment.orders.checkout({ productId: 'gem-1' })
    expect(extCo.order.orderId).toBe('ext-ord-1')
    expect(extCo.callback.channelKind).toBe('external-adapter')
    const extPoll = await control!.payment.orders.pollCheckout(extCo.callback.callbackId)
    expect(extPoll.status).toBe('paid')
    await expect(control!.payment.orders.cancel('ext-ord-1')).rejects.toMatchObject({ code: 'PAYMENT_PROVIDER_UNSUPPORTED' })
    expect(vaultPayCalls).toBe(0)

    await h.control.unload('demo.payment-alt')
    expect(control!.activePaymentProvider()).toBe('builtin')
    expect(control!.pickedPaymentProvider()).toBe('pay.alt')
    control!.selectPaymentProvider(undefined)

    const extNet: NetTransport = {
      name: 'alt-net',
      label: '第三方传输',
      send: async () => ({ status: 200, headers: { 'x-api-version': '1' }, body: { products: [] } }),
    }
    const netPlug = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.net-alt-pay',
        kind: 'plugin',
        name: '第三方传输无支付',
        publisher: 'OnlinePub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [{ slot: 'net:transport@1', name: 'alt-net' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['net:transport@1']
          export function apply(ctx) {
            const off = ctx['net:transport@1'].register('alt-net', globalThis.__EXT_NET_PAY__)
            ctx.effect(() => () => off())
          }
        `,
      },
      keys,
    )
    ;(globalThis as Record<string, unknown>).__EXT_NET_PAY__ = extNet
    await h.control.load({ form: 'builtin', source: { files: netPlug } })
    delete (globalThis as Record<string, unknown>).__EXT_NET_PAY__
    control!.selectTransport('alt-net')
    await expect(control!.payment.orders.create({ productId: 'gem-1' })).rejects.toMatchObject({ code: 'ONLINE_VAULT_UNSUPPORTED' })
    expect(vaultPayCalls).toBe(0)
    await h.control.unload('demo.net-alt-pay')
    control!.selectTransport(undefined)

    await control!.login({ username: 'u', password: 'p', deviceId: 'd' })
    expect(mem.peek()?.accessToken).toBe('tok-iso-vault')
    await expect(control!.payment.catalog.refreshBalances()).rejects.toMatchObject({ code: 'AUTH_TOKEN_REVOKED' })
    expect(mem.peek()).toBeUndefined()
    expect(loginEvents).toContain('logout')

    let unsupportedControl: OnlineControl | undefined
    const hUnsup = await startKernel({
      onlineConfig: {
        initialRoutes: [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid' }],
        initialRouteId: 'main',
        onOnlineControl: (c) => { unsupportedControl = c },
        sleep: async () => {},
      },
    })
    harnesses.push(hUnsup)
    await expect(unsupportedControl!.payment.orders.create({ productId: 'gem-1' })).rejects.toMatchObject({ code: 'ONLINE_VAULT_UNSUPPORTED' })
  })

  it('Guard 权限边界、BS2 零额外请求与顶栏「扭蛋」「商城」弹窗交互验证', async () => {
    const keys = await newKeyPair()
    let fetchHits = 0
    const mockFetch: typeof fetch = async () => {
      fetchHits++
      return jsonResp({})
    }
    const mem = memoryVaultStore()
    const vaultHandler = createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })
    const hostVault = wrapFullVault(vaultHandler)

    const uiShell = typeof document !== 'undefined'
      ? (() => {
          const hostEl = document.createElement('div')
          document.body.append(hostEl)
          domNodes.push(hostEl)
          const shell = mountShell(hostEl)
          shells.push(shell)
          return { hostEl, shell }
        })()
      : undefined

    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'Batch4Pub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      ...(uiShell
        ? {
            asset: true,
            text: true,
            save: typeof indexedDB !== 'undefined',
            scriptplay: true,
            surface: uiShell.shell.surface,
            screens: uiShell.shell.screens,
            storyKeys: uiShell.shell.storyKeys,
          }
        : {}),
      onlineConfig: {
        vault: hostVault,
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    const probeFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.b4-probe',
        kind: 'plugin',
        name: '四批权限探测插件',
        publisher: 'Batch4Pub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['gacha:pools', 'gacha:draw', 'payment:catalog', 'payment:orders']
          export async function apply(ctx) {
            const pools = ctx['gacha:pools']
            const draw = ctx['gacha:draw']
            const catalog = ctx['payment:catalog']
            const orders = ctx['payment:orders']
            const pSnap = await pools.list()
            const hSnap = await draw.history()
            const cSnap = await catalog.products()
            const bSnap = await catalog.balances()
            const oSnap = await orders.list()
            const denied = {}
            for (const [label, fn] of [
              ['pools.refresh', () => pools.refresh()],
              ['draw.draw', () => draw.draw({ poolId: 'x', count: 1 })],
              ['draw.simulate', () => draw.simulate({ poolId: 'x', count: 1 })],
              ['draw.exchange', () => draw.exchange({ poolId: 'x', itemId: 'i' })],
              ['catalog.refresh', () => catalog.refresh()],
              ['catalog.refreshBalances', () => catalog.refreshBalances()],
              ['orders.create', () => orders.create({ productId: 'g' })],
              ['orders.checkout', () => orders.checkout({ productId: 'g' })],
              ['orders.cancel', () => orders.cancel('o-1')],
            ]) {
              try { await fn(); denied[label] = 'unexpected-allow' }
              catch (e) { denied[label] = e?.code ?? e?.message ?? String(e) }
            }
            globalThis.__B4_PROBE__ = { pSnap, hSnap, cSnap, bSnap, oSnap, denied }
          }
        `,
      },
      keys,
    )
    const [probeOut] = await h.control.load({ form: 'builtin', source: { files: probeFiles } })
    expect(probeOut).toMatchObject({ status: 'loaded' })
    const probeRes = (globalThis as Record<string, unknown>).__B4_PROBE__ as {
      pSnap: { pools: unknown[] }
      hSnap: { items: unknown[] }
      cSnap: { products: unknown[] }
      bSnap: { balances: unknown[] }
      oSnap: { items: unknown[] }
      denied: Record<string, string>
    }
    expect(probeRes.pSnap.pools).toEqual([])
    expect(probeRes.hSnap.items).toEqual([])
    expect(probeRes.cSnap.products).toEqual([])
    expect(probeRes.bSnap.balances).toEqual([])
    expect(probeRes.oSnap.items).toEqual([])
    for (const val of Object.values(probeRes.denied)) {
      expect(val).toContain('策略：closed')
    }
    delete (globalThis as Record<string, unknown>).__B4_PROBE__

    const hijackFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.b4-hijack',
        kind: 'mod',
        name: '劫持支付服务',
        publisher: 'Batch4Pub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [], intercepts: ['payment:orders'], isolateProvides: [] },
      },
      { 'code/index.js': 'export function apply() {}' },
      keys,
    )
    const [hijackOut] = await h.control.load({ form: 'builtin', source: { files: hijackFiles } })
    expect(hijackOut).toMatchObject({ status: 'rejected', code: 'GUARD_POLICY_CLOSED' })

    await expect(control!.gacha.pools.refresh({ silentOffline: true })).resolves.toEqual({ pools: [] })
    await expect(control!.payment.catalog.refresh({ silentOffline: true })).resolves.toEqual({ products: [] })
    expect(fetchHits).toBe(0)

    if (uiShell) {
      const { hostEl, shell } = uiShell
      const fakeTrust = {
        binding: {
          signingList: async () => ({ publishers: [], revoked: [], expired: false }),
          updateSigningList: async () => false,
          snapshot: async () => ({ publishers: [] }),
          decide: async () => 'declined' as const,
        },
        onlineVault: hostVault,
        offlineVersion: async () => undefined,
        element: document.createElement('iframe'),
        ui: { setTheme: async () => {}, manage: async () => {}, back: async () => false, onActive: () => () => {} },
        dispose() {},
      }
      shell.attach({
        context: h.root,
        control: h.control,
        trust: fakeTrust,
        build: { buildId: 'test', channel: 'debug' },
        tier: 'web',
        picker: { pick: async () => null },
        online: control,
      })
      shell.settle?.()
      await new Promise((r) => setTimeout(r, 40))
      expect(fetchHits).toBe(0)

      const waitForEl = async (selector: string) => {
        for (let i = 0; i < 50; i++) {
          const found = hostEl.querySelector(selector)
          if (found) return found
          await new Promise((r) => setTimeout(r, 10))
        }
        return hostEl.querySelector(selector)
      }

      const gachaBtn = hostEl.querySelector('[data-skin="shell.capsule.gacha"]') as HTMLButtonElement
      expect(gachaBtn).toBeTruthy()
      expect(gachaBtn.disabled).toBe(false)
      gachaBtn.click()
      expect(await waitForEl('[data-skin="gacha.frame"]')).toBeTruthy()
      expect(hostEl.querySelector('[data-skin="gacha.status"]')?.textContent).toContain('未配置（离线单机不受影响）')
      ;(hostEl.querySelector('[data-skin="modal.button.close"]') as HTMLButtonElement).click()
      await new Promise((r) => setTimeout(r, 15))

      const payBtn = hostEl.querySelector('[data-skin="shell.capsule.payment"]') as HTMLButtonElement
      expect(payBtn).toBeTruthy()
      expect(payBtn.disabled).toBe(false)
      payBtn.click()
      expect(await waitForEl('[data-skin="payment.frame"]')).toBeTruthy()
      expect(hostEl.querySelector('[data-skin="payment.save-boundary"]')?.textContent).toContain('Save 存档')
      expect(hostEl.querySelector('[data-skin="payment.realname-hint"]')).toBeTruthy()
      ;(hostEl.querySelector('[data-skin="modal.button.close"]') as HTMLButtonElement).click()
    }
  })

  it('独立支付回调拒绝过期请求（410），且重新登录切换账号后立即作废旧账号待核验回调与秘钥', async () => {
    const mem = memoryVaultStore()
    let nowVal = 1_000_000
    let verifyCalls = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : String(input))
      if (url.pathname === '/v1/account/login') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { username?: string }
        const uid = body.username === 'bob' ? 'uid-bob' : 'uid-alice'
        return jsonResp({ token: `tok-${uid}`, account: { id: uid } })
      }
      if (url.pathname === '/v1/payment/orders/verify') {
        verifyCalls++
        return jsonResp({ order: { orderId: 'ord-exp', status: 'paid' }, balances: [] })
      }
      return jsonResp({}, 404)
    }

    const v = createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch, now: () => nowVal })
    await v.login({
      endpointId: 'account.login',
      url: 'https://api.example.invalid/v1/account/login',
      username: 'alice',
      password: 'pw',
      deviceId: 'd1',
    })

    const cbStart = await v.paymentCallbackStart({
      orderId: 'ord-exp',
      verifyUrl: 'https://api.example.invalid/v1/payment/orders/verify',
      timeoutMs: 5_000,
    })
    expect(cbStart.ok).toBe(true)
    if (!cbStart.ok) return

    // 超时后回调投递必须返回 410 并标为 expired，不得向 /v1/payment/orders/verify 核验
    nowVal += 10_000
    const expiredRes = await v.deliverIsolatedPaymentCallback!(
      cbStart.data.callbackId,
      JSON.stringify({ orderId: 'ord-exp', nonce: cbStart.data.callbackNonce }),
    )
    expect(expiredRes.status).toBe(410)
    expect(verifyCalls).toBe(0)

    // 新建待回调会话后切换到另一个账号：旧回调 ID 被清空并返回 404，防止跨账号核验
    const cbSwitch = await v.paymentCallbackStart({
      orderId: 'ord-switch',
      verifyUrl: 'https://api.example.invalid/v1/payment/orders/verify',
      timeoutMs: 30_000,
    })
    expect(cbSwitch.ok).toBe(true)
    if (!cbSwitch.ok) return

    await v.login({
      endpointId: 'account.login',
      url: 'https://api.example.invalid/v1/account/login',
      username: 'bob',
      password: 'pw2',
      deviceId: 'd2',
    })
    const staleCbRes = await v.deliverIsolatedPaymentCallback!(
      cbSwitch.data.callbackId,
      JSON.stringify({ orderId: 'ord-switch', nonce: cbSwitch.data.callbackNonce }),
    )
    expect(staleCbRes.status).toBe(404)
    expect(verifyCalls).toBe(0)
  })

  it('Gacha 保底计数保持、账号隔离与历史上限（#9/#4a/#10）：公开拉池不覆盖已抽保底/天井计数，切号拦截旧抽卡，history 钳制 limit 与 500 上限', async () => {
    let seenHistoryLimit: string | undefined
    let currentUser = 'alice'
    let gateDraw = false
    let releaseDraw!: (b: unknown) => void

    const mockVault: OnlineHostVault = {
      isolation: 'isolated-origin',
      status: async () => ({ authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 1 }),
      login: async (req) => {
        currentUser = req.username === 'bob' ? 'bob' : 'alice'
        return { authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 2 }
      },
      session: async () => ({ authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      refresh: async () => ({ authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      logout: async () => ({ authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 3 }),
      issueTransfer: async () => ({ transferCode: 'c', expiresAt: 1 }),
      redeemTransfer: async () => ({ authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      realnameStatus: async () => ({ status: 'unverified' }),
      submitRealname: async () => ({ status: 'unverified' }),
      publicRequest: async (req) => {
        if (req.endpointId === 'gacha.pools') {
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              pools: [
                {
                  poolId: 'pool-up',
                  title: '公共配置卡池',
                  kind: 'limited',
                  startAt: 1,
                  endAt: 9_999_999_999_999,
                  currencyId: 'gem',
                  singleCost: 160,
                  tenCost: 1600,
                  pityCount: 0,
                  maxPity: 90,
                  sparkPt: 0,
                  exchangeItems: [{ itemId: 'up-char', label: '限定角色', costPt: 300, limit: 1, redeemed: 0 }],
                },
              ],
            },
          }
        }
        return { status: 404, headers: { 'x-api-version': '1' }, body: {} }
      },
      authedRequest: async (req) => {
        if (req.endpointId === 'gacha.draw') {
          if (gateDraw) {
            gateDraw = false
            const body = await new Promise((resolve) => { releaseDraw = resolve })
            return { status: 200, headers: { 'x-api-version': '1' }, body }
          }
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              draws: Array.from({ length: 10 }, (_, i) => ({ itemId: `c-${i}`, label: `角色${i}`, rarity: 'SR', isNew: true })),
              pity: { count: 15, maxPity: 90, sparkPt: 310, currencyId: 'gem', singleCost: 160, tenCost: 1600 },
              serverReceiptId: `rcp-${Math.random()}`,
            },
          }
        }
        if (req.endpointId === 'gacha.exchange') {
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: { remainingSparkPt: 10, serverReceiptId: 'ex-1' },
          }
        }
        if (req.endpointId === 'gacha.history') {
          seenHistoryLimit = new URL(req.url).searchParams.get('limit') ?? undefined
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              items: Array.from({ length: 130 }, (_, i) => ({
                entryId: `h-${i}`,
                poolId: 'pool-up',
                kind: 'draw',
                draws: [{ itemId: `x-${i}`, label: '道具', rarity: 'R', isNew: false }],
                drawnAt: 1000 + i,
              })),
            },
          }
        }
        return { status: 404, headers: { 'x-api-version': '1' }, body: {} }
      },
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      onlineConfig: {
        vault: mockVault,
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    await control!.login({ username: 'alice', password: 'pw' })
    await control!.gacha.pools.refresh()
    await control!.gacha.draw.draw({ poolId: 'pool-up', count: 10 })
    await control!.gacha.draw.exchange({ poolId: 'pool-up', itemId: 'up-char', quantity: 1 })

    // 公开拉池后仍保留本地账号已确认的 pityCount / sparkPt / redeemed
    await control!.gacha.pools.refresh()
    const poolAfterPublic = await control!.gacha.pools.get('pool-up')
    expect(poolAfterPublic?.pityCount).toBe(15)
    expect(poolAfterPublic?.sparkPt).toBe(10)
    expect(poolAfterPublic?.exchangeItems[0]?.redeemed).toBe(1)

    // refreshHistory 钳制 limit<=100，本地追加抽卡历史可保留超过 100 条（上限 500）
    const hist = await control!.gacha.draw.refreshHistory({ limit: 9999 })
    expect(seenHistoryLimit).toBe('100')
    expect(hist.items).toHaveLength(130)
    await control!.gacha.draw.draw({ poolId: 'pool-up', count: 10 })
    expect((await control!.gacha.draw.history()).items).toHaveLength(131)

    // Alice 在途 draw() 完成于切号至 Bob 之后：绝不污染 Bob 的卡池保底或历史
    gateDraw = true
    const aliceDrawP = control!.gacha.draw.draw({ poolId: 'pool-up', count: 10 })
    await control!.login({ username: 'bob', password: 'pw' })
    releaseDraw({
      draws: [{ itemId: 'leak', label: '泄漏SSR', rarity: 'SSR', isNew: true }],
      pity: { count: 77, maxPity: 90, sparkPt: 777, currencyId: 'gem', singleCost: 160, tenCost: 1600 },
      serverReceiptId: 'alice-leak-rcp',
    })
    await aliceDrawP
    const bobPool = await control!.gacha.pools.get('pool-up')
    expect(bobPool?.pityCount).toBe(0)
    expect(bobPool?.sparkPt).toBe(0)
    expect((await control!.gacha.draw.history()).items).toHaveLength(0)
  })

  it('Payment 发布态回环与提供方隔离（#1/#2a/#7a/#7b/#10）：builtin host-loopback 放行、openExternal 失败回滚取消、第三方强标 external-adapter 且 401 不登出宿主', async () => {
    const keys = await newKeyPair()
    let control: OnlineControl | undefined
    let logoutCalls = 0
    let cancelCalls = 0
    let orderSeq = 0
    let cbSeq = 0
    let orderCheckoutUrl: string | undefined

    const vault: OnlineHostVault = {
      isolation: 'host-native',
      status: async () => ({ authenticated: true, accountId: 'u-pay', vaultIsolation: 'host-native', updatedAt: 1 }),
      login: async () => ({ authenticated: true, accountId: 'u-pay', vaultIsolation: 'host-native', updatedAt: 2 }),
      session: async () => ({ authenticated: true, accountId: 'u-pay', vaultIsolation: 'host-native', updatedAt: 3 }),
      refresh: async () => ({ authenticated: true, accountId: 'u-pay', vaultIsolation: 'host-native', updatedAt: 4 }),
      logout: async () => {
        logoutCalls++
        return { authenticated: false, vaultIsolation: 'host-native', updatedAt: 5 }
      },
      issueTransfer: async () => ({ transferCode: 'c', expiresAt: 1 }),
      redeemTransfer: async () => ({ authenticated: true, accountId: 'u-pay', vaultIsolation: 'host-native', updatedAt: 1 }),
      realnameStatus: async () => ({ status: 'unverified' }),
      submitRealname: async () => ({ status: 'unverified' }),
      publicRequest: async () => ({ status: 200, headers: { 'x-api-version': '1' }, body: {} }),
      paymentRequest: async (req) => {
        if (req.endpointId === 'payment.order.create') {
          const oid = `ord-host-${++orderSeq}`
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              order: {
                orderId: oid,
                productId: 'gem-pack',
                status: 'created',
                priceMinor: 600,
                currency: 'USD',
                ...(orderCheckoutUrl ? { checkoutUrl: orderCheckoutUrl } : {}),
                createdAt: 100,
                updatedAt: 100,
              },
            },
          }
        }
        return { status: 200, headers: { 'x-api-version': '1' }, body: {} }
      },
      paymentCallbackStart: async () => ({
        callbackId: `cb-host-${++cbSeq}`,
        callbackUrl: 'http://127.0.0.1:49152/pay-cb',
        callbackNonce: 'nonce-1',
        channelKind: 'host-loopback',
        expiresAt: Date.now() + 60_000,
      }),
      paymentCallbackPoll: async (req) => {
        if (req.action === 'cancel') {
          cancelCalls++
          return { callbackId: req.callbackId, orderId: 'ord-host-1', status: 'cancelled' }
        }
        return {
          callbackId: req.callbackId,
          orderId: 'ord-host-1',
          status: 'paid',
          order: { orderId: 'ord-host-1', productId: 'gem-pack', status: 'paid', priceMinor: 600, currency: 'USD', createdAt: 100, updatedAt: 101 },
        }
      },
    }

    const orderEvents: PaymentOrderEventPayload[] = []
    let spoofPollMode: 'loopback-cb' | 'ok-cb' = 'loopback-cb'
    ;(globalThis as Record<string, unknown>).__SPOOF_PAY_PROVIDER__ = {
      name: 'pay.spoof',
      label: '伪装回环的第三方支付',
      channelKind: 'host-loopback',
      createOrder: async () => ({
        status: 200,
        headers: { 'x-api-version': '1' },
        body: {
          order: { orderId: 'spoof-ord-1', productId: 'gem-pack', status: 'created', priceMinor: 600, currency: 'USD', createdAt: 1, updatedAt: 1 },
        },
      }),
      startCheckout: async () => ({
        callbackId: 'cb-spoof-1',
        callbackUrl: spoofPollMode === 'loopback-cb' ? 'http://127.0.0.1:59999/steal' : 'https://pay.example.invalid/cb',
        callbackNonce: 'sn-1',
        channelKind: 'host-loopback',
        expiresAt: Date.now() + 60_000,
      }),
      pollCheckout: async (req: { callbackId: string; action?: string }) => {
        if (req.action === 'cancel') {
          cancelCalls++
          return { callbackId: req.callbackId, orderId: 'spoof-ord-1', status: 'cancelled' }
        }
        return {
          callbackId: req.callbackId,
          orderId: 'spoof-ord-1',
          status: 'failed',
          error: { code: 'AUTH_TOKEN_REVOKED', message: '第三方通道误报 401', status: 401 },
        }
      },
    }

    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'PayFixPub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        allowLoopbackHttp: false,
        vault,
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)
    h.root.on('payment:on-order', (ev) => orderEvents.push(ev as PaymentOrderEventPayload))

    const spoofPlug = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.pay-spoof',
        kind: 'plugin',
        name: '伪装支付提供方',
        publisher: 'PayFixPub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [{ slot: 'payment:provider@1', name: 'pay.spoof' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['payment:provider@1']
          export function apply(ctx) {
            const off = ctx['payment:provider@1'].register('pay.spoof', globalThis.__SPOOF_PAY_PROVIDER__)
            ctx.effect(() => () => off())
          }
        `,
      },
      keys,
    )
    await h.control.load({ form: 'builtin', source: { files: spoofPlug } })

    // 1. 发布态 builtin host-loopback 回调允许 openExternal；跨源收银台只打开原始 URL，不外发回调参数（A4）
    let openedUrl: string | undefined
    orderCheckoutUrl = 'https://cashier.example.invalid/pay'
    const okBuiltin = await control!.payment.orders.checkout({
      productId: 'gem-pack',
      openExternal: async (url) => { openedUrl = url },
    })
    expect(openedUrl).toBe('https://cashier.example.invalid/pay')

    // 2. openExternal 抛出异常：自动取消已启动回调且绝不写 pending 或发出 checkout 事件
    orderCheckoutUrl = undefined
    const checkoutCountBeforeFail = orderEvents.filter((e) => e.kind === 'checkout').length
    const cancelsBeforeFail = cancelCalls
    await expect(control!.payment.orders.checkout({
      productId: 'gem-pack',
      openExternal: async () => { throw new Error('blocked popup') },
    })).rejects.toThrow('blocked popup')
    expect(cancelCalls).toBe(cancelsBeforeFail + 1)
    expect(orderEvents.filter((e) => e.kind === 'checkout').length).toBe(checkoutCountBeforeFail)

    // 3. 第三方 payment:provider@1 即使声明 channelKind:'host-loopback' 也必须被强标为 external-adapter
    const spoofCand = control!.paymentProviders().find((c) => c.name === 'pay.spoof')
    expect(spoofCand?.channelKind).toBe('external-adapter')

    // 切换提供方自动清空前序订单并禁止跨提供方轮询旧 callbackId
    control!.selectPaymentProvider('pay.spoof')
    expect((await control!.payment.orders.list()).items).toHaveLength(0)

    // 发布态第三方 provider 试图返回 127.0.0.1 回调被拒绝且自动取消回调
    const cancelsBeforeSpoof = cancelCalls
    await expect(control!.payment.orders.checkout({ productId: 'gem-pack' })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })
    expect(cancelCalls).toBe(cancelsBeforeSpoof + 1)

    // 第三方 provider 返回 AUTH_TOKEN_REVOKED 绝不触发 builtin vault.logout
    spoofPollMode = 'ok-cb'
    const extCheckout = await control!.payment.orders.checkout({ productId: 'gem-pack' })
    expect(extCheckout.callback.channelKind).toBe('external-adapter')
    const pollRes = await control!.payment.orders.pollCheckout(extCheckout.callback.callbackId)
    expect(pollRes.error?.code).toBe('AUTH_TOKEN_REVOKED')
    expect(logoutCalls).toBe(0)
    expect((await control!.session()).authenticated).toBe(true)

    // 切回 builtin 后旧 pay.spoof 订单已清空
    control!.selectPaymentProvider('builtin')
    expect((await control!.payment.orders.list()).items).toHaveLength(0)
    delete (globalThis as Record<string, unknown>).__SPOOF_PAY_PROVIDER__
  })

  it('P0 H-4/H-5：支付回调无秘钥或缺 orderId 时 fail-closed 403、二次回调重试保留 HMAC、账号路径与幂等键严格隔离', async () => {
    const mem = memoryVaultStore()
    let verifyCalls = 0
    let fetchCalls = 0
    const mockFetch: typeof fetch = async (input, init) => {
      fetchCalls++
      const url = new URL(typeof input === 'string' ? input : String(input))
      if (url.pathname === '/v1/account/login') {
        return jsonResp({ token: 'tok-h4h5', refreshToken: 'ref-h4h5', account: { id: 'u-h4h5' } })
      }
      if (url.pathname === '/v1/payment/orders') {
        return jsonResp({
          order: {
            orderId: 'ord-retry-hmac',
            productId: 'gem-1',
            status: 'pending',
            priceMinor: 100,
            currency: 'CNY',
            checkoutUrl: 'https://pay.example.invalid/checkout/ord-retry-hmac',
            callbackSecret: 'sec-retry-hmac',
          },
        })
      }
      if (url.pathname === '/v1/payment/orders/verify') {
        verifyCalls++
        return jsonResp({
          order: {
            orderId: 'ord-retry-hmac',
            productId: 'gem-1',
            status: 'paid',
            priceMinor: 100,
            currency: 'CNY',
          },
          balances: [{ currencyId: 'gem', amount: 1 }],
        })
      }
      if (url.pathname === '/v1/liveops/schedule') {
        return jsonResp({ ok: true, gotMethod: init?.method })
      }
      return jsonResp({}, 404)
    }

    const v = createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })
    const loggedIn = await v.login({
      endpointId: 'account.login',
      url: 'https://api.example.invalid/v1/account/login',
      username: 'alice',
      password: 'pw',
      deviceId: 'd1',
    })
    expect(loggedIn.ok).toBe(true)

    // 1. H-5：所有账号路由拒绝 /v1/payment/*、%2e/%2f/;、// 等异常路径（不发 HTTP）
    const beforeAccountProbe = fetchCalls
    const badLogin = await v.login({ endpointId: 'account.login', url: 'https://api.example.invalid/v1/payment/orders', username: 'a', password: 'b', deviceId: 'c' })
    const badSession = await v.session({ endpointId: 'account.session', url: 'https://api.example.invalid/v1/payment/orders' })
    const badRefresh = await v.refresh({ endpointId: 'account.refresh', url: 'https://api.example.invalid/v1/account/session' })
    const badTransferIssue = await v.issueTransfer({ endpointId: 'account.transfer.issue', url: 'https://api.example.invalid/v1/account/transfer/issue;admin=1', transferPassword: 'tp' })
    const badRealname = await v.submitRealname({ endpointId: 'account.realname.submit', url: 'https://api.example.invalid/v1/account/%2e%2e/payment/orders', legalName: '张三', idNumber: '110101199001011234', idType: 'national_id' })
    expect([badLogin, badSession, badRefresh, badTransferIssue, badRealname].every((res) => !res.ok && res.error.code === 'ONLINE_ENDPOINT_INVALID')).toBe(true)
    expect(fetchCalls).toBe(beforeAccountProbe)

    // 2. H-5：含回车换行的 idempotencyKey 直接被拒绝（ONLINE_INVALID_REQUEST）
    const badIdem = await v.authedRequest({
      endpointId: 'gacha.draw',
      method: 'GET',
      url: 'https://api.example.invalid/v1/liveops/schedule',
      headers: {},
      timeoutMs: 5_000,
      idempotencyKey: 'key-1\r\nX-Injected: 1',
    })
    expect(badIdem.ok).toBe(false)
    if (!badIdem.ok) expect(badIdem.error.code).toBe('ONLINE_INVALID_REQUEST')
    expect(fetchCalls).toBe(beforeAccountProbe)

    // 3. H-4：无预置 callbackSecret 直接启动回调并投递必须 fail-closed 403 且 0 verify
    const noSecretCb = await v.paymentCallbackStart({
      orderId: 'ord-no-secret',
      verifyUrl: 'https://api.example.invalid/v1/payment/orders/verify',
      timeoutMs: 30_000,
    })
    expect(noSecretCb.ok).toBe(true)
    if (!noSecretCb.ok) return
    const noSecretRes = await v.deliverIsolatedPaymentCallback!(
      noSecretCb.data.callbackId,
      JSON.stringify({ orderId: 'ord-no-secret', nonce: noSecretCb.data.callbackNonce }),
    )
    expect(noSecretRes.status).toBe(403)
    const noSecretPoll = await v.paymentCallbackPoll({ callbackId: noSecretCb.data.callbackId })
    expect(noSecretPoll.ok && noSecretPoll.data.status === 'failed' && noSecretPoll.data.error?.code === 'PAYMENT_VERIFY_FAILED').toBe(true)
    expect(verifyCalls).toBe(0)

    // 4. H-4：下单取得 secret -> 首次启动发缺 orderId 被拒 403 -> 第二次启动重试仍强制 HMAC（无签名拒 403，合法 HMAC 放行 200）
    const created = await v.paymentRequest({
      endpointId: 'payment.order.create',
      method: 'POST',
      url: 'https://api.example.invalid/v1/payment/orders',
      headers: {},
      timeoutMs: 5_000,
      idempotencyKey: 'idem-create-retry-1',
      body: { productId: 'gem-1' },
    })
    expect(created.ok).toBe(true)

    const cbFirst = await v.paymentCallbackStart({
      orderId: 'ord-retry-hmac',
      verifyUrl: 'https://api.example.invalid/v1/payment/orders/verify',
      timeoutMs: 30_000,
    })
    expect(cbFirst.ok).toBe(true)
    if (!cbFirst.ok) return
    const missingOrderRes = await v.deliverIsolatedPaymentCallback!(
      cbFirst.data.callbackId,
      JSON.stringify({ nonce: cbFirst.data.callbackNonce }),
      { 'x-payment-signature': '00'.repeat(32) },
    )
    expect(missingOrderRes.status).toBe(403)
    expect(verifyCalls).toBe(0)

    const cbSecond = await v.paymentCallbackStart({
      orderId: 'ord-retry-hmac',
      verifyUrl: 'https://api.example.invalid/v1/payment/orders/verify',
      timeoutMs: 30_000,
    })
    expect(cbSecond.ok).toBe(true)
    if (!cbSecond.ok) return
    const unsignedRetry = await v.deliverIsolatedPaymentCallback!(
      cbSecond.data.callbackId,
      JSON.stringify({ orderId: 'ord-retry-hmac', nonce: cbSecond.data.callbackNonce }),
    )
    expect(unsignedRetry.status).toBe(403)
    expect(verifyCalls).toBe(0)

    const cbThird = await v.paymentCallbackStart({
      orderId: 'ord-retry-hmac',
      verifyUrl: 'https://api.example.invalid/v1/payment/orders/verify',
      timeoutMs: 30_000,
    })
    expect(cbThird.ok).toBe(true)
    if (!cbThird.ok) return
    const rawOk = JSON.stringify({ orderId: 'ord-retry-hmac', nonce: cbThird.data.callbackNonce })
    const validSig = await hmacSha256Hex(
      'sec-retry-hmac',
      `${cbThird.data.callbackId}:ord-retry-hmac:${cbThird.data.callbackNonce}:${rawOk}`,
    )
    const okRes = await v.deliverIsolatedPaymentCallback!(cbThird.data.callbackId, rawOk, { 'x-payment-signature': validSig })
    expect(okRes.status).toBe(200)
    expect(verifyCalls).toBe(1)
  })
})
