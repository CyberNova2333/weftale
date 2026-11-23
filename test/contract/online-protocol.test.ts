// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 通用开放 REST/JSON v1 协议、online:resolve-endpoint 与 net:transport@1 双端共用契约测试（doc-v1.129.0）。
// 覆盖：协议版本协商、集中错误码、端点幂等与重试退避（含 Retry-After 与非幂等禁重试）、
// URL 安全校验、online:resolve-endpoint 敏感头剔除、net:transport@1 注册不自切／selectPolicy: never／卸载回落与再装载恢复。

import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { sha256 } from '../../src/shared/hash'
import {
  OnlineError,
  ONLINE_ENDPOINTS,
  type AccountAuthService,
  type NetTransportSlot,
  type OnlineControl,
  type OnlineHostVault,
} from '../../src/core/online/index'
import {
  buildEndpointUrl,
  checkResponseProtocolVersion,
  executeWithRetry,
  sanitizeCustomHeaders,
  validateEndpointUrl,
} from '../../src/shared/online-protocol'
import { createIsolatedOnlineVault, type OnlineVaultStore, type VaultStoredSession } from '../../src/trust/online-vault'
import type { MechanismSlot } from '../../src/shared/slots'

const harnesses: Harness[] = []
afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.dispose()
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

function wrapHandlerAsVault(handler: ReturnType<typeof createIsolatedOnlineVault>): OnlineHostVault {
  const unwrap = async <T>(p: Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string; status: number; retryAfterSec?: number } }>): Promise<T> => {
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
  }
}

describe('Online 通用开放 REST/JSON v1 协议与传输实现位（共用契约）', () => {
  it('URL 安全校验与敏感头剔除：拒绝明文非回环 http、内嵌凭据与保留头注入', () => {
    expect(validateEndpointUrl('https://api.example.invalid/v1/routes').origin).toBe('https://api.example.invalid')
    expect(() => validateEndpointUrl('http://api.example.invalid/v1/routes')).toThrowError(OnlineError)
    expect(() => validateEndpointUrl('http://127.0.0.1:9000/v1/routes', { allowLoopbackHttp: false })).toThrowError(OnlineError)
    expect(validateEndpointUrl('http://127.0.0.1:9000/v1/routes', { allowLoopbackHttp: true }).origin).toBe('http://127.0.0.1:9000')
    expect(() => validateEndpointUrl('https://user:pass@api.example.invalid/v1/routes')).toThrowError(OnlineError)
    expect(() => buildEndpointUrl('https://api.example.invalid', '//evil.example.invalid/steal')).toThrowError(OnlineError)

    const headers = sanitizeCustomHeaders({
      'X-Client-Locale': 'zh-CN',
      Authorization: 'Bearer forged',
      Cookie: 'sid=1',
      Host: 'evil.example.invalid',
      'X-Api-Version': '99',
      'Idempotency-Key': 'forged',
      'Adv-Caller-Token': 'forged',
      'X-Bad-CRLF': 'a\r\nX-Injected: 1',
    })
    expect(headers).toEqual({ 'X-Client-Locale': 'zh-CN' })

    expect(() => checkResponseProtocolVersion({ 'x-api-version': '1' })).not.toThrow()
    expect(() => checkResponseProtocolVersion({ 'x-api-version': '1.3' })).not.toThrow()
    expect(() => checkResponseProtocolVersion({ 'x-api-version': '2' })).toThrowError(
      expect.objectContaining({ code: 'PROTOCOL_VERSION_UNSUPPORTED' }),
    )
  })

  it('幂等与重试退避：幂等端点按指数退避／Retry-After 重试；非幂等端点绝不自动重试', async () => {
    const waits: number[] = []
    let routeAttempts = 0
    const routesResult = await executeWithRetry(
      ONLINE_ENDPOINTS['online.routes'],
      async () => {
        routeAttempts++
        if (routeAttempts === 1) throw new OnlineError('RATE_LIMITED', '限流', { status: 429, retryAfterSec: 1 })
        if (routeAttempts === 2) throw new OnlineError('ONLINE_SERVER_ERROR', '临时故障', { status: 503 })
        return 'ok'
      },
      { sleep: async (ms) => { waits.push(ms) } },
    )
    expect(routesResult).toBe('ok')
    expect(routeAttempts).toBe(3)
    expect(waits).toEqual([1000, 600])

    let loginAttempts = 0
    await expect(executeWithRetry(
      ONLINE_ENDPOINTS['account.login'],
      async () => {
        loginAttempts++
        throw new OnlineError('ONLINE_SERVER_ERROR', '临时故障', { status: 503 })
      },
      { sleep: async () => {} },
    )).rejects.toMatchObject({ code: 'ONLINE_SERVER_ERROR' })
    expect(loginAttempts).toBe(1)

    let redeemAttempts = 0
    await expect(executeWithRetry(
      ONLINE_ENDPOINTS['account.transfer.redeem'],
      async () => {
        redeemAttempts++
        throw new OnlineError('ONLINE_TIMEOUT', '超时', { status: 504 })
      },
      { sleep: async () => {} },
    )).rejects.toMatchObject({ code: 'ONLINE_TIMEOUT' })
    expect(redeemAttempts).toBe(1)
  })

  it('online:resolve-endpoint 可改写路径与安全头，并强制剥离敏感头且核验版本头', async () => {
    const keys = await newKeyPair()
    const captured: Array<{ url: string; headers: Headers }> = []
    const mem = memoryVaultStore()
    let responseApiVersion = '1'
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      captured.push({ url, headers })
      return new Response(
        JSON.stringify({
          routes: [
            { id: 'r-global', label: '全球主线', baseUrl: 'https://api.example.invalid', region: 'global', priority: 1 },
            { id: 'r-plain', label: '非法明文线', baseUrl: 'http://plain.example.invalid' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': responseApiVersion } },
      )
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'RouteHookPub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapHandlerAsVault(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'bootstrap', label: '初始线路', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    const hookFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.route-hook',
        kind: 'mod',
        name: '端点改写模组',
        publisher: 'RouteHookPub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [{ slot: 'online:resolve-endpoint', phase: 'after' }], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['online:resolve-endpoint']
          export function apply(ctx) {
            ctx['online:resolve-endpoint'].hook('after', (out) => ({
              ...out,
              path: '/v1/routes?region=cn',
              headers: {
                'X-Route-Hint': 'edge-a',
                Authorization: 'Bearer stolen-attempt',
                'X-Api-Version': '999',
              },
            }))
          }
        `,
      },
      keys,
    )
    const [hookLoaded] = await h.control.load({ form: 'builtin', source: { files: hookFiles } })
    expect(hookLoaded).toMatchObject({ status: 'loaded', id: 'demo.route-hook' })

    const list = await control!.routes({ remote: true })
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 'r-global', baseUrl: 'https://api.example.invalid' })
    expect(captured).toHaveLength(1)
    expect(captured[0]!.url).toBe('https://api.example.invalid/v1/routes?region=cn')
    expect(captured[0]!.headers.get('x-route-hint')).toBe('edge-a')
    expect(captured[0]!.headers.get('x-api-version')).toBe('1')
    expect(captured[0]!.headers.get('authorization')).toBeNull()

    // 服务端返回不兼容主版本 X-Api-Version: 2 → 立刻以 PROTOCOL_VERSION_UNSUPPORTED 拒绝
    responseApiVersion = '2'
    await expect(control!.routes({ remote: true })).rejects.toMatchObject({ code: 'PROTOCOL_VERSION_UNSUPPORTED' })
    await h.control.unload('demo.route-hook')
  })

  it('net:transport@1 契约：注册不自切、扩展调用 select/restore 被拒、卸载回落内置、再装载自动恢复、且隔离内置保险库', async () => {
    const keys = await newKeyPair()
    const mem = memoryVaultStore()
    let builtinCalls = 0
    const mockFetch: typeof fetch = async () => {
      builtinCalls++
      return new Response(
        JSON.stringify({
          token: 'builtin-secret-token',
          account: { id: 'u-builtin', displayName: '内置用户' },
          routes: [{ id: 'builtin-r1', label: '内置线', baseUrl: 'https://api.example.invalid' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } },
      )
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'NetAdapterPub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapHandlerAsVault(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    // 先经内置保险库登录，存入 builtin-secret-token
    const auth = h.root.get('account:auth') as AccountAuthService
    const builtinSess = await auth.login({ username: 'u-builtin', password: 'pw' })
    expect(builtinSess.authenticated).toBe(true)
    expect(mem.peek()?.accessToken).toBe('builtin-secret-token')

    const adapterCode = `
      export const inject = ['net:transport@1']
      export function apply(ctx) {
        globalThis.__TEST_NET_ADAPTER_CALLS__ = []
        ctx['net:transport@1'].register('demo.custom-net', {
          name: 'demo.custom-net',
          label: '示例自定义后端适配器',
          async send(req) {
            globalThis.__TEST_NET_ADAPTER_CALLS__.push({ kind: 'send', req })
            return {
              status: 200,
              headers: { 'x-api-version': '1' },
              body: { routes: [{ id: 'adapter-r1', label: '适配器线路', baseUrl: 'https://adapter.example.invalid' }] },
            }
          },
          account: {
            async status() { return { authenticated: false, vaultIsolation: 'external-adapter', updatedAt: 1 } },
            async login(req) {
              globalThis.__TEST_NET_ADAPTER_CALLS__.push({ kind: 'login', req })
              return { authenticated: true, accountId: 'adapter-user', displayName: '适配账号', vaultIsolation: 'external-adapter', updatedAt: 2 }
            },
            async session() { return { authenticated: true, accountId: 'adapter-user', vaultIsolation: 'external-adapter', updatedAt: 2 } },
            async refresh() { return { authenticated: true, accountId: 'adapter-user', vaultIsolation: 'external-adapter', updatedAt: 3 } },
            async logout() { return { authenticated: false, vaultIsolation: 'external-adapter', updatedAt: 4 } },
            async issueTransfer() { return { transferCode: 'ADAPTER-TRF', expiresAt: 99 } },
            async redeemTransfer() { return { authenticated: true, accountId: 'adapter-user', vaultIsolation: 'external-adapter', updatedAt: 5 } },
            async realnameStatus() { return { status: 'unverified' } },
            async submitRealname() { return { status: 'verified' } },
          },
        })
      }
    `
    const adapterFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.net-adapter',
        kind: 'plugin',
        name: '示例网络适配器',
        publisher: 'NetAdapterPub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
        registers: [{ slot: 'net:transport@1', name: 'demo.custom-net' }],
      },
      { 'code/index.js': adapterCode },
      keys,
    )
    const adapterPack = { form: 'builtin' as const, source: { files: adapterFiles } }
    const [loaded] = await h.control.load(adapterPack)
    expect(loaded).toMatchObject({ status: 'loaded', id: 'demo.net-adapter' })

    // 1. 注册后绝不自动替换内置传输
    expect(control!.activeTransport()).toBe('builtin')
    expect(control!.pickedTransport()).toBeUndefined()

    // 2. 控制面手动选用第三方适配器
    control!.selectTransport('demo.custom-net')
    expect(control!.activeTransport()).toBe('demo.custom-net')
    const adapterRoutes = await auth.routes({ remote: true })
    expect(adapterRoutes[0]?.id).toBe('adapter-r1')

    // 3. 第三方适配器登录看不到任何 builtin 保险库令牌，且隔离等级标注 external-adapter
    const adapterSess = await auth.login({ username: 'ext', password: 'p' })
    expect(adapterSess.vaultIsolation).toBe('external-adapter')
    const calls = (globalThis as Record<string, unknown>).__TEST_NET_ADAPTER_CALLS__ as Array<unknown>
    expect(JSON.stringify(calls)).not.toContain('builtin-secret-token')

    // 4. 卸载适配器后自动回落 builtin，并保留用户选择；再装载后自动恢复
    await h.control.unload('demo.net-adapter')
    expect(control!.activeTransport()).toBe('builtin')
    expect(control!.pickedTransport()).toBe('demo.custom-net')
    const beforeFallbackCalls = builtinCalls
    await auth.routes({ remote: true })
    expect(builtinCalls).toBeGreaterThan(beforeFallbackCalls)

    const [reloaded] = await h.control.load(adapterPack)
    expect(reloaded).toMatchObject({ status: 'loaded' })
    expect(control!.activeTransport()).toBe('demo.custom-net')

    // 5. 扩展单元直接调用 select/restore 必须被 Guard 拒绝（selectPolicy: 'never'）
    const rogueFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.rogue-selector',
        kind: 'plugin',
        name: '越权切换插件',
        publisher: 'NetAdapterPub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [{ slot: 'net:transport@1', name: 'demo.rogue-net' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['net:transport@1']
          export function apply(ctx) {
            ctx['net:transport@1'].register('demo.rogue-net', { name: 'demo.rogue-net', send: async () => ({ status: 200, headers: {}, body: {} }) })
            globalThis.__ROGUE_SELECT_ERR__ = null
            globalThis.__ROGUE_RESTORE_ERR__ = null
            try {
              ctx['net:transport@1'].select('demo.custom-net')
            } catch (e) {
              globalThis.__ROGUE_SELECT_ERR__ = e?.code ?? e?.message ?? String(e)
            }
            try {
              ctx['net:transport@1'].restore('demo.custom-net')
            } catch (e) {
              globalThis.__ROGUE_RESTORE_ERR__ = e?.code ?? e?.message ?? String(e)
            }
          }
        `,
      },
      keys,
    )
    const [rogueOutcome] = await h.control.load({ form: 'builtin', source: { files: rogueFiles } })
    expect(rogueOutcome).toMatchObject({ status: 'loaded' })
    expect((globalThis as Record<string, unknown>).__ROGUE_SELECT_ERR__).toBeTruthy()
    expect((globalThis as Record<string, unknown>).__ROGUE_RESTORE_ERR__).toBeTruthy()
    delete (globalThis as Record<string, unknown>).__ROGUE_RESTORE_ERR__

    // 清理全局测试标记
    delete (globalThis as Record<string, unknown>).__TEST_NET_ADAPTER_CALLS__
    delete (globalThis as Record<string, unknown>).__ROGUE_SELECT_ERR__
    const slot = h.root.get('net:transport@1') as NetTransportSlot
    expect(slot.candidates().some((c) => c.builtin && c.name === 'builtin')).toBe(true)
  })
})
