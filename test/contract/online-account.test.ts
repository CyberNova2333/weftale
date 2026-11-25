// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 账号认证（account:auth）、account:on-login、宿主凭据隔离、Guard 权限与设置页双端共用契约测试（doc-v1.129.0）。

import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { sha256 } from '../../src/shared/hash'
import {
  OnlineError,
  type AccountAuthService,
  type AccountLoginEvent,
  type OnlineControl,
  type OnlineHostVault,
} from '../../src/core/online/index'
import { createIsolatedOnlineVault, type OnlineVaultStore, type VaultStoredSession } from '../../src/trust/online-vault'
import { createOnlinePreference, type OnlinePreferenceData, type OnlinePreferenceStorage } from '../../src/shell/online-pref'
import { settingsScreen } from '../../src/shell/settings-screen'
import { DEFAULT_SETTINGS, type PlaybackSettings } from '../../src/shell/settings'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'

const harnesses: Harness[] = []
const domNodes: Element[] = []
afterEach(async () => {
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

describe('Online 账号认证、凭据隔离、Guard 权限与单机退化（共用契约）', () => {
  it('完整账号生命周期：登录／同步／同飞刷新／引继签发与核销／实名提交／登出，且绝不泄露任何凭据原文', async () => {
    const mem = memoryVaultStore()
    let refreshHits = 0
    let failOffline = false
    const seenAuthHeaders: string[] = []
    const mockFetch: typeof fetch = async (input, init) => {
      if (failOffline) throw new TypeError('offline')
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      const authHeader = headers.get('authorization')
      if (authHeader) seenAuthHeaders.push(authHeader)
      const parsed = new URL(url)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } })

      if (parsed.pathname === '/v1/account/login') {
        expect(body.password).toBe('pw-secret-01')
        return json({
          token: 'tok-access-v1',
          refreshToken: 'tok-refresh-v1',
          expiresAt: 1890001000,
          account: { id: 'uid-77', displayName: '星织', realname: { status: 'unverified' } },
        })
      }
      if (parsed.pathname === '/v1/account/session') {
        return json({
          account: { id: 'uid-77', displayName: '星织·同步', realname: { status: 'unverified' } },
          expiresAt: 1890002000,
        })
      }
      if (parsed.pathname === '/v1/account/refresh') {
        refreshHits++
        expect(body.refreshToken).toBe('tok-refresh-v1')
        expect(headers.get('idempotency-key')).toMatch(/^refresh-/)
        await new Promise((r) => setTimeout(r, 15))
        return json({
          token: 'tok-access-v2',
          refreshToken: 'tok-refresh-v2',
          expiresAt: 1890009000,
        })
      }
      if (parsed.pathname === '/v1/account/transfer/issue') {
        expect(authHeader).toBe('Bearer tok-access-v2')
        expect(body.transferPassword).toBe('trf-pw-secret')
        return json({ transferCode: 'TRF-2026-ABCD', expiresAt: 1890015000 })
      }
      if (parsed.pathname === '/v1/account/transfer/redeem') {
        expect(body.transferCode).toBe('TRF-2026-ABCD')
        expect(body.transferPassword).toBe('trf-pw-secret')
        return json({
          token: 'tok-access-v3',
          refreshToken: 'tok-refresh-v3',
          expiresAt: 1890020000,
          account: { id: 'uid-77', displayName: '星织·新设备', realname: { status: 'unverified' } },
        })
      }
      if (parsed.pathname === '/v1/account/realname' && init?.method === 'POST') {
        expect(authHeader).toBe('Bearer tok-access-v3')
        expect(body.idNumber).toBe('ID-SENSITIVE-8888')
        return json({ status: 'verified', ageBracket: 'adult', verifiedAt: 1890021000, idNumber: 'ID-SENSITIVE-8888', legalName: '某姓名' })
      }
      if (parsed.pathname === '/v1/account/realname' && init?.method === 'GET') {
        return json({ status: 'verified', ageBracket: 'adult', verifiedAt: 1890021000 })
      }
      if (parsed.pathname === '/v1/account/logout') {
        return json({})
      }
      return json({ error: { code: 'ONLINE_NOT_FOUND' } }, 404)
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      onlineConfig: {
        vault: wrapHandlerAsVault(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    const loginEvents: AccountLoginEvent[] = []
    h.root.on('account:on-login', (ev) => loginEvents.push(ev))

    const auth = h.root.get('account:auth') as AccountAuthService

    // 1. 登录
    const s1 = await auth.login({ username: 'star', password: 'pw-secret-01', deviceId: 'dev-a' })
    expect(s1.authenticated).toBe(true)
    expect(s1.accountId).toBe('uid-77')
    expect(s1.vaultIsolation).toBe('isolated-origin')
    expect(JSON.stringify(s1)).not.toMatch(/tok-access|tok-refresh|pw-secret/)

    // 2. 远端同步会话
    const s2 = await auth.session({ remote: true })
    expect(s2.displayName).toBe('星织·同步')

    // 3. 并发刷新应合并为单飞请求并轮换令牌
    const [r1, r2] = await Promise.all([auth.refresh(), auth.refresh()])
    expect(refreshHits).toBe(1)
    expect(r1.expiresAt).toBe(1890009000)
    expect(r2.expiresAt).toBe(1890009000)
    expect(mem.peek()?.accessToken).toBe('tok-access-v2')

    // 4. 签发引继码并核销
    const issued = await auth.issueTransfer({ transferPassword: 'trf-pw-secret' })
    expect(issued.transferCode).toBe('TRF-2026-ABCD')
    expect(JSON.stringify(issued)).not.toContain('trf-pw-secret')
    expect(JSON.stringify(mem.peek())).not.toContain('trf-pw-secret')

    const s3 = await auth.redeemTransfer({ transferCode: 'TRF-2026-ABCD', transferPassword: 'trf-pw-secret', deviceId: 'dev-b' })
    expect(s3.displayName).toBe('星织·新设备')
    expect(mem.peek()?.accessToken).toBe('tok-access-v3')

    // 5. 提交实名核验：证件号与姓名原文既不留存本地保险库也不回传调用方
    const rn = await auth.submitRealname({ legalName: '某姓名', idNumber: 'ID-SENSITIVE-8888' })
    expect(rn).toEqual({ status: 'verified', ageBracket: 'adult', verifiedAt: 1890021000 })
    expect(JSON.stringify(rn)).not.toContain('ID-SENSITIVE-8888')
    expect(JSON.stringify(mem.peek())).not.toContain('ID-SENSITIVE-8888')
    expect(JSON.stringify(mem.peek())).not.toContain('某姓名')

    // 6. 离线登出仍必须清空本地保险库
    failOffline = true
    const cleared = await auth.logout()
    expect(cleared.authenticated).toBe(false)
    expect(mem.peek()).toBeUndefined()

    // 7. 所有 account:on-login 通知均脱敏，无任何令牌或密码原文
    expect(loginEvents.map((e) => e.event)).toEqual(['login', 'refresh', 'transfer-redeem', 'realname-updated', 'logout'])
    const allEventsJson = JSON.stringify(loginEvents)
    expect(allEventsJson).not.toMatch(/tok-access|tok-refresh|pw-secret|trf-pw-secret|ID-SENSITIVE/)
    expect(seenAuthHeaders.length).toBeGreaterThan(0)
    expect(control).toBeDefined()
  })

  it('跨源保护、重定向阻断与 AUTH_TOKEN_REVOKED 自动清库', async () => {
    const mem = memoryVaultStore()
    let mode: 'ok' | 'redirect' | 'revoked' = 'ok'
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url)
      if (mode === 'redirect') {
        return new Response(null, { status: 302, headers: { Location: 'https://evil.example.invalid/steal' } })
      }
      if (mode === 'revoked') {
        return new Response(JSON.stringify({ error: { code: 'AUTH_TOKEN_REVOKED', message: '会话已撤销' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' },
        })
      }
      if (parsed.pathname === '/v1/account/login') {
        return new Response(JSON.stringify({ token: 'tok-origin-a', account: { id: 'u1' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' },
        })
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } })
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      onlineConfig: {
        vault: wrapHandlerAsVault(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        initialRoutes: [
          { id: 'a', label: '源 A', baseUrl: 'https://a.example.invalid' },
          { id: 'b', label: '源 B', baseUrl: 'https://b.example.invalid' },
        ],
        initialRouteId: 'a',
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    await control!.login({ username: 'u1', password: 'pw' })
    // 切到不同源 B 后请求远端 session 必须拒绝发送原源 A 的令牌
    await control!.selectRoute('b')
    await expect(control!.session({ remote: true })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })

    // 切回源 A 遇到 302 重定向必须阻断
    await control!.selectRoute('a')
    mode = 'redirect'
    await expect(control!.session({ remote: true })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })

    // 遇到 AUTH_TOKEN_REVOKED 自动清空本地保险库
    mode = 'revoked'
    await expect(control!.session({ remote: true })).rejects.toMatchObject({ code: 'AUTH_TOKEN_REVOKED' })
    expect(mem.peek()).toBeUndefined()
  })

  it('Guard 边界：扩展单元只可读 account:auth 脱敏摘要，调用任何写/管理方法或改写服务均被拒绝', async () => {
    const keys = await newKeyPair()
    const mem = memoryVaultStore()
    const mockFetch: typeof fetch = async () => new Response(
      JSON.stringify({ token: 'guard-secret-tok', account: { id: 'uid-guard', displayName: '守卫测试' } }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } },
    )
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'AuthProbePub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapHandlerAsVault(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    const auth = h.root.get('account:auth') as AccountAuthService
    await auth.login({ username: 'g', password: 'p' })

    const probeFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.auth-probe',
        kind: 'plugin',
        name: '账号边界探测插件',
        publisher: 'AuthProbePub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [{ slot: 'net:transport@1', name: 'demo.auth-probe-net' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['account:auth', 'net:transport@1']
          export async function apply(ctx) {
            ctx['net:transport@1'].register('demo.auth-probe-net', { name: 'demo.auth-probe-net', send: async () => ({ status: 200, headers: {}, body: {} }) })
            const a = ctx['account:auth']
            const readSummary = await a.session()
            const readRoutes = await a.routes()
            const denied = {}
            for (const [m, arg] of [
              ['login', { username: 'x', password: 'y' }],
              ['logout', undefined],
              ['refresh', undefined],
              ['issueTransfer', { transferPassword: 'z' }],
              ['redeemTransfer', { transferCode: 'c', transferPassword: 'p' }],
              ['submitRealname', { legalName: 'n', idNumber: 'i' }],
              ['selectRoute', undefined],
            ]) {
              try {
                await a[m](arg)
                denied[m] = 'ALLOWED_BUG'
              } catch (err) {
                denied[m] = err?.code ?? err?.message ?? String(err)
              }
            }
            globalThis.__AUTH_PROBE_RESULT__ = { readSummary, readRoutesCount: readRoutes.length, denied }
          }
        `,
      },
      keys,
    )
    const [outcome] = await h.control.load({ form: 'builtin', source: { files: probeFiles } })
    expect(outcome).toMatchObject({ status: 'loaded' })
    const res = (globalThis as Record<string, unknown>).__AUTH_PROBE_RESULT__ as {
      readSummary: Record<string, unknown>
      readRoutesCount: number
      denied: Record<string, string>
    }
    expect(res.readSummary.authenticated).toBe(true)
    expect(res.readSummary.accountId).toBe('uid-guard')
    expect(JSON.stringify(res.readSummary)).not.toContain('guard-secret-tok')
    expect(res.readRoutesCount).toBe(1)
    for (const method of ['login', 'logout', 'refresh', 'issueTransfer', 'redeemTransfer', 'submitRealname', 'selectRoute']) {
      expect(res.denied[method], method).not.toBe('ALLOWED_BUG')
      expect(res.denied[method], method).toBeTruthy()
    }

    // 尝试声明 intercept account:auth 必须被 Guard 拒绝（policy: closed）
    const hijackFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.auth-hijack',
        kind: 'mod',
        name: '劫持账号服务',
        publisher: 'AuthProbePub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [], intercepts: ['account:auth'], isolateProvides: [] },
      },
      { 'code/index.js': 'export function apply() {}' },
      keys,
    )
    const [hijackOutcome] = await h.control.load({ form: 'builtin', source: { files: hijackFiles } })
    expect(hijackOutcome).toMatchObject({ status: 'rejected', code: 'GUARD_POLICY_CLOSED' })

    delete (globalThis as Record<string, unknown>).__AUTH_PROBE_RESULT__
  })

  it('无独立源凭据保险库时按 R2 如实报 ONLINE_VAULT_UNSUPPORTED，绝不写主壳 localStorage，单机读态照常工作', async () => {
    const beforeStorageLen = typeof localStorage !== 'undefined' ? localStorage.length : 0
    const h = await startKernel({
      onlineConfig: {
        // 故意不注入 vault
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    const auth = h.root.get('account:auth') as AccountAuthService
    const sess = await auth.session()
    expect(sess.authenticated).toBe(false)
    expect(sess.vaultIsolation).toBe('unsupported')

    await expect(auth.login({ username: 'u', password: 'p' })).rejects.toMatchObject({ code: 'ONLINE_VAULT_UNSUPPORTED' })
    if (typeof localStorage !== 'undefined') {
      expect(localStorage.length).toBe(beforeStorageLen)
    }
  })

  it('独立设置界面解锁「下载线路」与「账号」分组，登录提交后立即清空密码框', async () => {
    if (typeof document === 'undefined') return
    const mem = memoryVaultStore()
    const mockFetch: typeof fetch = async () => new Response(
      JSON.stringify({ token: 'ui-secret-token', account: { id: 'uid-ui', displayName: '界面旅人' } }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } },
    )
    let control: OnlineControl | undefined
    const h = await startKernel({
      onlineConfig: {
        vault: wrapHandlerAsVault(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    const hostEl = document.createElement('div')
    document.body.append(hostEl)
    domNodes.push(hostEl)

    const policy = builtinAutoplay()
    const fakeCtx = h.root.extend()
    fakeCtx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
    fakeCtx.provide('text:view', { setSpeed: () => {}, speed: () => 40, render: async () => {} })
    fakeCtx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: policy }) })

    settingsScreen({
      ctx: () => fakeCtx,
      settings: () => structuredClone({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } }) as PlaybackSettings,
      theme: () => 'light',
      setTheme() {},
      scale: () => 100,
      setScale() {},
      scales: [90, 100, 110, 125],
      screens: { screens: () => [], candidates: () => [], picked: () => undefined, resolve: () => undefined, choose() {}, source: () => undefined },
      languages: { available: async () => [], chosen: () => undefined, system: () => 'zh-CN', set() {} },
      skins: { list: () => [], chosen: () => undefined, active: () => undefined, choose() {}, reset() {} },
      online: {
        control: control!,
        transportSource: () => undefined,
        saveRoutePref: async () => undefined,
        saveTransportPref: async () => undefined,
      },
      confirm: (_t, _b, run) => run(),
      subscribe: () => () => {},
    }).render(hostEl, { params: { group: 'account' }, navigate() {}, back: () => false })

    await new Promise((r) => setTimeout(r, 30))
    const routeNav = hostEl.querySelector('[data-skin="settings.nav.route"]') as HTMLButtonElement
    const accountNav = hostEl.querySelector('[data-skin="settings.nav.account"]') as HTMLButtonElement
    expect(routeNav.disabled).toBe(false)
    expect(accountNav.disabled).toBe(false)
    expect(routeNav.textContent).not.toContain('暂未提供')
    expect(accountNav.textContent).not.toContain('暂未提供')

    const userInput = hostEl.querySelector('[data-skin="settings.account.username"]') as HTMLInputElement
    const passInput = hostEl.querySelector('[data-skin="settings.account.password"]') as HTMLInputElement
    const loginBtn = hostEl.querySelector('[data-skin="settings.account.login"]') as HTMLButtonElement
    userInput.value = 'ui-traveler'
    passInput.value = 'ui-pass-secret'
    loginBtn.click()
    // 点击后密码框应同步清空，不留在 DOM 中
    expect(passInput.value).toBe('')

    await new Promise((r) => setTimeout(r, 50))
    expect(hostEl.querySelector('[data-skin="settings.account.summary"]')?.textContent).toContain('界面旅人')
    expect(hostEl.textContent).not.toContain('ui-secret-token')
    expect(hostEl.textContent).not.toContain('ui-pass-secret')
  })

  it('在线线路与传输适配器本机偏好持久化：只保存非敏感线路与适配器名，损坏或失败时安全回落', async () => {
    let savedData: unknown = {
      customBaseUrl: 'https://edge.example.invalid',
      customLabel: '边缘线路',
      routeId: 'custom',
      transport: 'demo.custom-net',
      accessToken: 'should-be-dropped',
      password: 'should-be-dropped',
    }
    let failWrite = false
    const storage: OnlinePreferenceStorage = {
      read: async () => savedData,
      write: async (next: OnlinePreferenceData) => {
        if (failWrite) throw new Error('disk full')
        savedData = next
      },
    }
    const pref = createOnlinePreference(storage)
    await pref.ready
    expect(pref.current()).toEqual({
      customBaseUrl: 'https://edge.example.invalid',
      customLabel: '边缘线路',
      routeId: 'custom',
      transport: 'demo.custom-net',
    })
    expect(JSON.stringify(pref.current())).not.toContain('should-be-dropped')

    // 切回 builtin 时自动清除 transport 字段
    expect(await pref.save({ transport: 'builtin' })).toBeUndefined()
    expect(pref.current().transport).toBeUndefined()

    // 写入失败时返回中文提示且保留内存当前状态
    failWrite = true
    const err = await pref.save({ customBaseUrl: 'https://another.example.invalid' })
    expect(err).toContain('保存在线线路偏好失败')
    expect(pref.current().customBaseUrl).toBe('https://edge.example.invalid')
  })

  it('submitRealname 不在未登录状态伪造 authenticated=true；session/refresh 遇 AUTH_TOKEN_REVOKED 自动清空会话并联动登出', async () => {
    let control: OnlineControl | undefined
    let logoutCalls = 0
    let sessionMode: 'ok' | 'revoked' = 'ok'
    const baseVault: OnlineHostVault = {
      isolation: 'isolated-origin',
      status: async () => ({ authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 1 }),
      login: async () => ({ authenticated: true, accountId: 'u-1', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      session: async () => {
        if (sessionMode === 'revoked') throw new OnlineError('AUTH_TOKEN_REVOKED', '已吊销', { status: 401 })
        return { authenticated: true, accountId: 'u-1', vaultIsolation: 'isolated-origin', updatedAt: 3 }
      },
      refresh: async () => ({ authenticated: true, accountId: 'u-1', vaultIsolation: 'isolated-origin', updatedAt: 4 }),
      logout: async () => {
        logoutCalls++
        return { authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 5 }
      },
      issueTransfer: async () => ({ transferCode: 'c', expiresAt: 1 }),
      redeemTransfer: async () => ({ authenticated: true, accountId: 'u-1', vaultIsolation: 'isolated-origin', updatedAt: 1 }),
      realnameStatus: async () => ({ status: 'unverified' }),
      submitRealname: async () => ({ status: 'verified', ageBracket: 'adult' }),
      publicRequest: async () => ({ status: 200, headers: {}, body: {} }),
    }
    const h = await startKernel({
      onlineConfig: {
        vault: baseVault,
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    // 未登录调用 submitRealname 时不可将 cachedSession 伪造为 authenticated=true
    await control!.submitRealname({ legalName: '张三', idNumber: '110101199001011234' })
    expect((await control!.session()).authenticated).toBe(false)

    // 登录后遇 AUTH_TOKEN_REVOKED，立即清空本地状态并调用 vault.logout
    await control!.login({ username: 'u-1', password: 'pw' })
    expect((await control!.session({ remote: true })).authenticated).toBe(true)
    sessionMode = 'revoked'
    await expect(control!.session({ remote: true })).rejects.toMatchObject({ code: 'AUTH_TOKEN_REVOKED' })
    expect((await control!.session()).authenticated).toBe(false)
    await new Promise((r) => setTimeout(r, 15))
    expect(logoutCalls).toBe(1)
  })

  it('在线偏好存储：ready 未完成前并发 save() 串行排队，不会丢失已保存线路字段', async () => {
    let finishRead!: (value: OnlinePreferenceData) => void
    let stored: OnlinePreferenceData = {}
    const storage: OnlinePreferenceStorage = {
      read: () => new Promise<OnlinePreferenceData>((resolve) => { finishRead = resolve }),
      write: async (next) => {
        await new Promise((r) => setTimeout(r, 5))
        stored = next
      },
    }
    const pref = createOnlinePreference(storage)
    const p1 = pref.save({ transport: 'demo.net' })
    const p2 = pref.save({ gachaRng: 'demo.rng' })
    finishRead({ routeId: 'r1', customBaseUrl: 'https://saved.example.invalid' })
    expect(await Promise.all([p1, p2])).toEqual([undefined, undefined])
    expect(pref.current()).toEqual({
      routeId: 'r1',
      customBaseUrl: 'https://saved.example.invalid',
      transport: 'demo.net',
      gachaRng: 'demo.rng',
    })
    expect(stored).toEqual(pref.current())
  })

  it('吊销收敛与并发代次隔离（#2/#2b/#3/#4a）：issueTransfer 遇 AUTH_TOKEN_REVOKED 清库并让 session 等待登出，切号与陈旧远端响应不互相污染', async () => {
    let control: OnlineControl | undefined
    let logoutCalls = 0
    let currentUser = 'alice'
    let vaultAuthenticated = false
    let deferLogoutResolve: (() => void) | undefined
    let deferSessionResolve: ((v: { authenticated: boolean; accountId: string; vaultIsolation: 'isolated-origin'; updatedAt: number }) => void) | undefined
    let deferMailResolve: ((v: { status: number; headers: Record<string, string>; body: unknown }) => void) | undefined
    let issueMode: 'ok' | 'revoked' = 'ok'

    const baseVault: OnlineHostVault = {
      isolation: 'isolated-origin',
      status: async () => ({
        authenticated: vaultAuthenticated,
        ...(vaultAuthenticated ? { accountId: currentUser } : {}),
        vaultIsolation: 'isolated-origin',
        updatedAt: 10,
      }),
      login: async (req) => {
        currentUser = req.username
        vaultAuthenticated = true
        return { authenticated: true, accountId: req.username, vaultIsolation: 'isolated-origin', updatedAt: 20 }
      },
      session: async () => {
        if (deferSessionResolve) {
          return new Promise((resolve) => { deferSessionResolve = resolve })
        }
        return { authenticated: vaultAuthenticated, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 30 }
      },
      refresh: async () => ({ authenticated: vaultAuthenticated, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 40 }),
      logout: async () => {
        logoutCalls++
        if (deferLogoutResolve) {
          await new Promise<void>((resolve) => {
            const done = deferLogoutResolve!
            deferLogoutResolve = undefined
            setTimeout(() => { done(); resolve() }, 15)
          })
        }
        vaultAuthenticated = false
        return { authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 50 }
      },
      issueTransfer: async () => {
        if (issueMode === 'revoked') {
          throw new OnlineError('AUTH_TOKEN_REVOKED', '令牌已吊销', { status: 401 })
        }
        return { transferCode: 'tr-1', expiresAt: 999_999 }
      },
      redeemTransfer: async () => {
        vaultAuthenticated = true
        return { authenticated: true, accountId: 'redeemed', vaultIsolation: 'isolated-origin', updatedAt: 60 }
      },
      realnameStatus: async () => ({ status: 'verified', ageBracket: 'adult' }),
      submitRealname: async () => ({ status: 'verified', ageBracket: 'adult' }),
      publicRequest: async () => ({ status: 200, headers: { 'x-api-version': '1' }, body: {} }),
      authedRequest: async (req) => {
        if (req.endpointId === 'liveops.mail.list') {
          if (deferMailResolve) {
            return new Promise((resolve) => { deferMailResolve = resolve })
          }
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              items: [{ mailId: `mail-${currentUser}`, title: `${currentUser}的邮件`, sentAt: 100 }],
              total: 1,
            },
          }
        }
        return { status: 200, headers: { 'x-api-version': '1' }, body: {} }
      },
    }

    const h = await startKernel({
      onlineConfig: {
        vault: baseVault,
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    await control!.login({ username: 'alice', password: 'pw' })
    await control!.liveops.mail.refresh()
    expect((await control!.liveops.mail.list()).items).toHaveLength(1)

    // issueTransfer 遇 AUTH_TOKEN_REVOKED 时立即清库、发起 logout，且 session() 等待 inflightRevoke 收敛
    issueMode = 'revoked'
    deferLogoutResolve = () => {}
    await expect(control!.issueTransfer({ transferPassword: 'secret' })).rejects.toMatchObject({ code: 'AUTH_TOKEN_REVOKED' })
    const postRevoke = await control!.session()
    expect(postRevoke.authenticated).toBe(false)
    expect(logoutCalls).toBe(1)
    expect((await control!.liveops.mail.list()).items).toHaveLength(0)

    // 切号瞬间：订阅者在 UI 通知时即已看到空邮件缓存；未决的 Alice 远端 session/mail 响应不污染 Bob
    issueMode = 'ok'
    await control!.login({ username: 'alice', password: 'pw' })
    await control!.liveops.mail.refresh()
    expect((await control!.liveops.mail.list()).items[0]?.mailId).toBe('mail-alice')

    let resolveSlowSession!: (v: { authenticated: boolean; accountId: string; vaultIsolation: 'isolated-origin'; updatedAt: number }) => void
    let resolveSlowMail!: (v: { status: number; headers: Record<string, string>; body: unknown }) => void
    const prevSessionHook = baseVault.session
    baseVault.session = async () => new Promise((r) => { resolveSlowSession = r })
    deferMailResolve = () => {}
    const origAuthed = baseVault.authedRequest!
    baseVault.authedRequest = async (req) => {
      if (req.endpointId === 'liveops.mail.list') {
        return new Promise((r) => { resolveSlowMail = r })
      }
      return origAuthed(req)
    }

    const staleSessionPromise = control!.session({ remote: true })
    const staleMailPromise = control!.liveops.mail.refresh()

    const seenDuringLoginNotify: number[] = []
    let checkingSwitch = false
    const unsub = control!.subscribe(() => {
      if (checkingSwitch) {
        void control!.liveops.mail.list().then((snap) => seenDuringLoginNotify.push(snap.items.length))
      }
    })
    checkingSwitch = true
    await control!.login({ username: 'bob', password: 'pw' })
    checkingSwitch = false
    unsub()
    await new Promise((r) => setTimeout(r, 5))
    expect(seenDuringLoginNotify).toContain(0)

    baseVault.session = prevSessionHook
    baseVault.authedRequest = origAuthed
    resolveSlowSession({ authenticated: true, accountId: 'alice', vaultIsolation: 'isolated-origin', updatedAt: 99 })
    resolveSlowMail({
      status: 200,
      headers: { 'x-api-version': '1' },
      body: { items: [{ mailId: 'mail-alice-stale', title: '陈旧邮件', sentAt: 101 }], total: 1 },
    })
    await staleSessionPromise
    await staleMailPromise

    expect((await control!.session()).accountId).toBe('bob')
    expect((await control!.liveops.mail.list()).items).toHaveLength(0)
    expect(logoutCalls).toBe(1)
  })

  it('第三方 net:transport@1（#2/#8）：吊销仅调适配器 account.logout 绝不触发 builtin vault.logout，切换传输同步清空公开缓存', async () => {
    const keys = await newKeyPair()
    let control: OnlineControl | undefined
    let builtinLogoutCalls = 0
    let extLogoutCalls = 0

    const builtinVault: OnlineHostVault = {
      isolation: 'isolated-origin',
      status: async () => ({ authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 1 }),
      login: async () => ({ authenticated: true, accountId: 'u-b', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      session: async () => ({ authenticated: true, accountId: 'u-b', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      refresh: async () => ({ authenticated: true, accountId: 'u-b', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      logout: async () => {
        builtinLogoutCalls++
        return { authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 3 }
      },
      issueTransfer: async () => ({ transferCode: 'c', expiresAt: 1 }),
      redeemTransfer: async () => ({ authenticated: true, accountId: 'u-b', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      realnameStatus: async () => ({ status: 'unverified' }),
      submitRealname: async () => ({ status: 'unverified' }),
      publicRequest: async (req) => {
        if (req.endpointId === 'liveops.schedule') {
          return { status: 200, headers: { 'x-api-version': '1' }, body: { events: [{ id: 'ev-1', title: '公开活动', startAt: 1, endAt: 9_999_999_999_999 }] } }
        }
        if (req.endpointId === 'liveops.announcements') {
          return { status: 200, headers: { 'x-api-version': '1' }, body: { announcements: [{ id: 'ann-1', title: '公开公告', body: 'hi', publishedAt: 1 }] } }
        }
        if (req.endpointId === 'gacha.pools') {
          return { status: 200, headers: { 'x-api-version': '1' }, body: { pools: [{ poolId: 'p-pub', title: '公开池', kind: 'standard', startAt: 1, endAt: 9_999_999_999_999, singleCost: 1, tenCost: 10 }] } }
        }
        if (req.endpointId === 'payment.products') {
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              products: [{
                productId: 'prod-pub',
                title: '公开商品',
                priceMinor: 100,
                currency: 'USD',
                grantItemId: 'gem',
                grantAmount: 60,
              }],
            },
          }
        }
        return { status: 200, headers: { 'x-api-version': '1' }, body: {} }
      },
    }

    ;(globalThis as Record<string, unknown>).__EXT_NET_REV__ = {
      name: 'ext.net-rev',
      label: '外部吊销测试传输',
      send: async () => ({ status: 200, headers: { 'x-api-version': '1' }, body: {} }),
      sendAuthed: async () => ({
        status: 401,
        headers: { 'x-api-version': '1' },
        body: { error: { code: 'AUTH_TOKEN_REVOKED', message: '外部令牌已吊销' } },
      }),
      account: {
        status: async () => ({ authenticated: false, vaultIsolation: 'external-adapter', updatedAt: 1 }),
        login: async () => ({ authenticated: true, accountId: 'u-ext', vaultIsolation: 'external-adapter', updatedAt: 2 }),
        session: async () => ({ authenticated: true, accountId: 'u-ext', vaultIsolation: 'external-adapter', updatedAt: 2 }),
        refresh: async () => ({ authenticated: true, accountId: 'u-ext', vaultIsolation: 'external-adapter', updatedAt: 2 }),
        logout: async () => {
          extLogoutCalls++
          return { authenticated: false, vaultIsolation: 'external-adapter', updatedAt: 3 }
        },
        issueTransfer: async () => ({ transferCode: 'c', expiresAt: 1 }),
        redeemTransfer: async () => ({ authenticated: true, accountId: 'u-ext', vaultIsolation: 'external-adapter', updatedAt: 2 }),
        realnameStatus: async () => ({ status: 'unverified' }),
        submitRealname: async () => ({ status: 'unverified' }),
      },
    }

    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'ExtNetPub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: builtinVault,
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    const netFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.ext-net-rev',
        kind: 'plugin',
        name: '外部传输适配器',
        publisher: 'ExtNetPub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [{ slot: 'net:transport@1', name: 'ext.net-rev' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['net:transport@1']
          export function apply(ctx) {
            const off = ctx['net:transport@1'].register('ext.net-rev', globalThis.__EXT_NET_REV__)
            ctx.effect(() => () => off())
          }
        `,
      },
      keys,
    )
    await h.control.load({ form: 'builtin', source: { files: netFiles } })

    // 先经 builtin 拉取公开缓存
    await control!.liveops.schedule.refresh()
    await control!.gacha.pools.refresh()
    await control!.payment.catalog.refresh()
    expect((await control!.liveops.schedule.events())).toHaveLength(1)
    expect((await control!.gacha.pools.list()).pools).toHaveLength(1)
    expect((await control!.payment.catalog.products()).products).toHaveLength(1)

    // 切换传输后必须立即清空所有公开域缓存
    control!.selectTransport('ext.net-rev')
    expect((await control!.liveops.schedule.events())).toHaveLength(0)
    expect((await control!.liveops.schedule.announcements())).toHaveLength(0)
    expect((await control!.gacha.pools.list()).pools).toHaveLength(0)
    expect((await control!.payment.catalog.products()).products).toHaveLength(0)

    // 外部传输下遇 AUTH_TOKEN_REVOKED 仅回调适配器 account.logout，绝不碰 builtin vault.logout
    await control!.login({ username: 'ext-u', password: 'pw' })
    await expect(control!.liveops.mail.refresh()).rejects.toMatchObject({ code: 'AUTH_TOKEN_REVOKED' })
    await control!.session()
    expect(extLogoutCalls).toBe(1)
    expect(builtinLogoutCalls).toBe(0)
    delete (globalThis as Record<string, unknown>).__EXT_NET_REV__
  })
})
