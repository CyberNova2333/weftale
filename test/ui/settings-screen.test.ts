// 独立设置界面「画面」组的恢复默认（附录 D Q86、Q92、Q95）：回到首次启动时的状态——皮肤清掉记录、按 Q92 套默认皮肤，
// 不记成「显式选了内置样式」；界面实现回到「跟随默认」，主题与缩放回到浅色、100%。只在网页端跑。
import { Context } from 'cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { mountShell } from '../../src/shell/index'
import { mountPlayback } from '../../src/shell/playback'
import { settingsScreen } from '../../src/shell/settings-screen'
import { openOnlineHubModal } from '../../src/shell/online-hub-modal'
import { openGachaModal } from '../../src/shell/gacha-modal'
import { openPaymentModal } from '../../src/shell/payment-modal'
import { DEFAULT_SETTINGS, type PlaybackSettings } from '../../src/shell/settings'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'
import { startKernel } from '../helpers/kernel-harness'
import type { TrustFrame } from '../../src/host/shared/trust-frame'
import type { SaveGcControl } from '../../src/core/save/index'
import type { OnlineControl } from '../../src/core/online/index'

const nodes: Element[] = []
afterEach(() => { for (const n of nodes.splice(0)) n.remove() })

it('画面组恢复默认：皮肤走 reset（回到默认皮肤），不走「不换皮」', () => {
  const el = document.createElement('div')
  document.body.append(el)
  nodes.push(el)
  const ctx = new Context()
  ctx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
  ctx.provide('text:view', { setSpeed: () => {}, speed: () => 40, render: async () => {} })
  ctx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: builtinAutoplay() }) })
  const settings: PlaybackSettings = structuredClone({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } })
  const calls: string[] = []
  let confirmed = ''
  settingsScreen({
    ctx: () => ctx, settings: () => settings, theme: () => 'dark', setTheme: (t) => calls.push(`theme:${t}`), scale: () => 125, setScale: (s) => calls.push(`scale:${s}`), scales: [90, 100, 110, 125],
    screens: {
      screens: () => ['core:home'], candidates: () => [{ name: 'core:home', builtin: true, declared: false }], picked: () => undefined,
      resolve: (s) => ({ name: s }), choose: (s, name) => calls.push(`screen:${s}=${String(name)}`), source: () => undefined,
    },
    languages: { available: async () => [], chosen: () => undefined, system: () => 'zh-CN', set() {} },
    skins: { list: () => [{ name: '夜色', source: '示例包 1.0.0' }], chosen: () => '夜色', active: () => '夜色', choose: (n) => calls.push(`choose:${String(n)}`), reset: () => calls.push('reset') },
    confirm: (_title, body, run) => { confirmed = body; run() },
    subscribe: () => () => {},
  }).render(el, { params: {}, navigate() {}, back: () => false })
  el.querySelector<HTMLButtonElement>('[data-skin="settings.button.reset-display"]')!.click()
  expect(confirmed).toContain('皮肤回到默认皮肤')
  expect(calls).toEqual(['theme:light', 'scale:100', 'screen:core:home=undefined', 'reset'])
})

it('在线输入框重画时保持 DOM 复用、草稿与焦点；退出登录后清空输入态', async () => {
  const el = document.createElement('div')
  document.body.append(el)
  nodes.push(el)
  let notifySettings!: () => void
  const onlineListeners = new Set<() => void>()
  let authed = false
  let accountId: string | undefined

  const onlineControl = {
    session: async () => ({ authenticated: authed, ...(accountId ? { accountId } : {}), vaultIsolation: 'host-native' as const, updatedAt: 1 }),
    activeRoute: async () => ({
      activeRouteId: 'main',
      activeBaseUrl: 'https://api.example.invalid',
      routes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
      activeTransport: 'builtin',
      vaultIsolation: 'host-native' as const,
      protocolVersion: 1 as const,
    }),
    transports: () => [{ name: 'builtin', label: '内置', builtin: true, supportsAccount: true }],
    pickedTransport: () => undefined,
    activeTransport: () => 'builtin',
    gachaRngs: () => [{ name: 'builtin', label: '内置', builtin: true }],
    pickedGachaRng: () => undefined,
    activeGachaRng: () => 'builtin',
    paymentProviders: () => [{ name: 'builtin', label: '内置', builtin: true, channelKind: 'host-loopback' as const }],
    pickedPaymentProvider: () => undefined,
    activePaymentProvider: () => 'builtin',
    login: async () => { authed = true; accountId = 'acc-1'; return { authenticated: true, accountId: 'acc-1', vaultIsolation: 'host-native' as const, updatedAt: 2 } },
    logout: async () => { authed = false; accountId = undefined; return { authenticated: false, vaultIsolation: 'host-native' as const, updatedAt: 3 } },
    subscribe: (listener: () => void) => {
      onlineListeners.add(listener)
      return () => onlineListeners.delete(listener)
    },
  } as unknown as Parameters<typeof settingsScreen>[0]['online'] extends infer O ? O extends { control: infer C } ? C : never : never

  const settings: PlaybackSettings = structuredClone({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } })
  const dispose = settingsScreen({
    ctx: () => undefined,
    settings: () => settings,
    theme: () => 'light',
    setTheme() {},
    scale: () => 100,
    setScale() {},
    scales: [100],
    screens: { screens: () => [], candidates: () => [], picked: () => undefined, resolve: () => undefined, choose() {}, source: () => undefined },
    languages: { available: async () => [], chosen: () => undefined, system: () => 'zh-CN', set() {} },
    skins: { list: () => [], chosen: () => undefined, active: () => undefined, choose() {}, reset() {} },
    confirm: (_t, _b, run) => run(),
    subscribe: (listener) => { notifySettings = listener; return () => {} },
    online: {
      control: onlineControl,
      transportSource: () => undefined,
      saveRoutePref: async () => undefined,
      saveTransportPref: async () => undefined,
    },
  }).render(el, { params: {}, navigate() {}, back: () => false })
  nodes.push({ remove: dispose } as unknown as Element)

  await new Promise((r) => setTimeout(r, 20))
  const userBefore = el.querySelector<HTMLInputElement>('[data-skin="settings.account.username"]')!
  const urlBefore = el.querySelector<HTMLInputElement>('[data-skin="settings.route.url"]')!
  urlBefore.value = 'https://draft.example.invalid'
  urlBefore.dispatchEvent(new Event('input'))
  userBefore.value = 'alice'
  userBefore.focus()

  // 后台触发整页 draw() 重画：同节点实例、在途 URL 草稿与输入焦点均保留
  notifySettings()
  expect(el.querySelector('[data-skin="settings.account.username"]')).toBe(userBefore)
  expect(document.activeElement).toBe(userBefore)
  expect(userBefore.value).toBe('alice')
  expect(urlBefore.value).toBe('https://draft.example.invalid')

  // 登录成功后再退出登录：前序账号输入的凭证草稿被清空
  el.querySelector<HTMLInputElement>('[data-skin="settings.account.password"]')!.value = 'secret'
  el.querySelector<HTMLButtonElement>('[data-skin="settings.account.login"]')!.click()
  await new Promise((r) => setTimeout(r, 20))
  el.querySelector<HTMLButtonElement>('[data-skin="settings.account.logout"]')!.click()
  await new Promise((r) => setTimeout(r, 20))
  expect(el.querySelector<HTMLInputElement>('[data-skin="settings.account.username"]')!.value).toBe('')
  expect(el.querySelector<HTMLInputElement>('[data-skin="settings.account.password"]')!.value).toBe('')
})

it('在线中心弹窗：退出或切换账号时清空上一账号的资料草稿与搜索框', async () => {
  const modalRoot = document.createElement('div')
  document.body.append(modalRoot)
  nodes.push(modalRoot)

  let authed = true
  let accountId: string | undefined = 'uid-1'
  let profileName = '旅人甲'
  const listeners = new Set<() => void>()

  const onlineControl = {
    session: async () => ({ authenticated: authed, ...(accountId ? { accountId } : {}), vaultIsolation: 'host-native' as const, updatedAt: 1 }),
    activeRoute: async () => ({
      activeRouteId: 'main',
      activeBaseUrl: 'https://api.example.invalid',
      routes: [],
      activeTransport: 'builtin',
      vaultIsolation: 'host-native' as const,
      protocolVersion: 1 as const,
    }),
    liveops: {
      schedule: { status: async () => ({ events: [], announcements: [] }) },
      mail: { list: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }) },
    },
    social: {
      profile: {
        mine: async () => (authed ? { accountId: accountId!, displayName: profileName, bio: '签名', updatedAt: 1, supports: [{ slotIndex: 0, unitId: 'demo.hero', label: '主力' }] } : undefined),
      },
      friends: {
        list: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
      },
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } as unknown as Parameters<typeof openOnlineHubModal>[0]['online']

  await openOnlineHubModal({
    online: onlineControl,
    addLog() {},
    openModal(_title, body, _actions, opts) {
      modalRoot.append(body)
      nodes.push({ remove: () => opts?.onClose?.() } as unknown as Element)
      return () => opts?.onClose?.()
    },
  }, 'social')

  const nameInput = modalRoot.querySelector<HTMLInputElement>('[data-skin="online-hub.profile.name"]')!
  const searchInput = modalRoot.querySelector<HTMLInputElement>('[data-skin="online-hub.social.search-input"]')!
  expect(nameInput.value).toBe('旅人甲')
  searchInput.value = '关键词'

  // 切换为另一账号：清空前一账号在输入控件留存的草稿并换填新账号资料
  accountId = 'uid-2'
  profileName = '旅人乙'
  for (const listener of listeners) listener()
  await new Promise((r) => setTimeout(r, 20))
  expect(nameInput.value).toBe('旅人乙')
  expect(searchInput.value).toBe('')

  // 退出登录：全部账号输入态清空
  authed = false
  accountId = undefined
  for (const listener of listeners) listener()
  await new Promise((r) => setTimeout(r, 20))
  expect(nameInput.value).toBe('')
  expect(modalRoot.querySelector<HTMLInputElement>('[data-skin="online-hub.profile.bio"]')!.value).toBe('')
  expect(modalRoot.querySelector<HTMLInputElement>('[data-skin="online-hub.profile.support-unit"]')!.value).toBe('')
})

it('外壳热更新按钮禁用、顶栏弹窗防重入与 settle dispose 守卫、切号未读清空及 Phase 5 弹窗并发／账号切换回归', async () => {
  // 1. mountShell：!onlineHasRoute 时禁用 hotfix.button.apply；双击异步顶栏不叠弹窗；direct A->B 切号清未读；dispose 后 settle 不开 GC
  const host = document.createElement('div')
  document.body.append(host)
  nodes.push(host)
  const shell = mountShell(host)
  const h = await startKernel({ surface: shell.surface, screens: shell.screens, asset: true, text: true, save: true })
  nodes.push({ remove: () => { shell.dispose(); void h.dispose() } } as unknown as Element)

  let routeGate: Promise<void> | undefined
  let hasRoute = false
  let unread = 5
  const onlineListeners = new Set<() => void>()
  const onlineStub = {
    activeRoute: async () => {
      if (routeGate) await routeGate
      return {
        activeRouteId: hasRoute ? 'main' : 'offline',
        ...(hasRoute ? { activeBaseUrl: 'https://api.example.invalid' } : {}),
        routes: hasRoute ? [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }] : [],
        activeTransport: 'builtin',
        vaultIsolation: 'host-native' as const,
        protocolVersion: 1 as const,
      }
    },
    session: async () => ({ authenticated: true, accountId: 'acc-1', vaultIsolation: 'host-native' as const, updatedAt: 1 }),
    transports: () => [{ name: 'builtin', label: '内置', builtin: true, supportsAccount: true }],
    pickedTransport: () => undefined,
    activeTransport: () => 'builtin',
    restoreTransport() {},
    gachaRngs: () => [{ name: 'builtin', label: '内置', builtin: true }],
    pickedGachaRng: () => undefined,
    activeGachaRng: () => 'builtin',
    restoreGachaRng() {},
    paymentProviders: () => [{ name: 'builtin', label: '内置', builtin: true, channelKind: 'host-loopback' as const }],
    pickedPaymentProvider: () => undefined,
    activePaymentProvider: () => 'builtin',
    restorePaymentProvider() {},
    hotfix: {
      status: async () => ({
        phase: 'ready' as const,
        releaseId: 'rel-1',
        pendingCount: 1,
        forbiddenCount: 0,
        signingListUpdated: false,
        tasks: [{ key: 'demo.pack@1.0.0', name: 'demo.pack', state: 'wait' as const, done: 0 }],
      }),
      check: async () => ({ phase: 'idle' as const, pendingCount: 0, forbiddenCount: 0, signingListUpdated: false, tasks: [] }),
      apply: async () => ({ applied: [], skipped: [], failed: [] }),
      cancel: async () => {},
      retry: async () => {},
      redownload: async () => {},
      verify: async () => {},
    },
    liveops: {
      schedule: { status: async () => ({ events: [], announcements: [] }), refresh: async () => ({ events: [], announcements: [] }) },
      mail: { list: async () => ({ total: unread, unreadCount: unread, unclaimedCount: 0, items: [] }), unreadCount: async () => unread, refresh: async () => ({ total: unread, unreadCount: unread, unclaimedCount: 0, items: [] }) },
    },
    social: {
      profile: { mine: async () => undefined },
      friends: { list: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }) },
    },
    gacha: {
      pools: { list: async () => ({ pools: [] }) },
      draw: { history: async () => ({ items: [] }) },
    },
    payment: {
      catalog: { products: async () => ({ products: [] }), balances: async () => ({ balances: [] }) },
      orders: { list: async () => ({ items: [] }) },
    },
    subscribe: (fn: () => void) => { onlineListeners.add(fn); return () => onlineListeners.delete(fn) },
  } as unknown as OnlineControl

  let openScan!: () => void
  const gcStub: SaveGcControl = {
    config: async () => ({ enabled: true, maxAgeDays: 30, maxBytes: 64 * 1024 * 1024, cooldownDays: 7 }),
    setConfig: async (p) => ({ enabled: p.enabled ?? true, maxAgeDays: 30, maxBytes: 64 * 1024 * 1024, cooldownDays: 7 }),
    resetConfig: async () => ({ enabled: true, maxAgeDays: 30, maxBytes: 64 * 1024 * 1024, cooldownDays: 7 }),
    scan: () => new Promise((resolve) => {
      openScan = () => resolve({
        config: { enabled: true, maxAgeDays: 30, maxBytes: 64 * 1024 * 1024, cooldownDays: 7 },
        totalOrphanBytes: 1024,
        batchDigest: 'b1',
        shouldPrompt: true,
        triggered: [{
          unitId: 'u', unitName: 'u', version: '1.0.0', blockId: 'b', summary: 's', bytes: 1024,
          firstWrittenAt: 1, lastClaimedAt: 1, cleanable: 'public', unitTotalBytes: 1024, reasons: ['age'], defaultChecked: true,
        }],
        all: [],
      })
    }),
    skipBatch: async () => ({ enabled: true, maxAgeDays: 30, maxBytes: 64 * 1024 * 1024, cooldownDays: 7 }),
    purge: async () => ({ purgedBlocks: 0, freedBytes: 0, blockIds: [], cleanedAt: 1 }),
    writePublicBlock: async () => {},
    readPublicBlock: async () => undefined,
  }

  const trust = {
    element: document.createElement('iframe'),
    binding: { signingList: async () => ({ expired: false }) },
    ui: { setTheme: async () => {}, back: async () => {}, manage: async () => {}, onActive: () => () => {} },
  } as unknown as TrustFrame

  shell.attach({
    context: h.root,
    control: h.control,
    trust,
    tier: 'web',
    picker: { pick: async () => null },
    build: { buildId: 'test', channel: 'debug' },
    online: onlineStub,
    gc: gcStub,
  })

  await vi.waitFor(() => expect(host.querySelector('[data-skin="hotfix.button.apply"]')).not.toBeNull())
  expect(host.querySelector<HTMLButtonElement>('[data-skin="hotfix.button.apply"]')!.disabled).toBe(true)
  hasRoute = true
  for (const fn of onlineListeners) fn()
  await vi.waitFor(() => expect(host.querySelector<HTMLButtonElement>('[data-skin="hotfix.button.apply"]')!.disabled).toBe(false))

  // 直接从 acc-1 切至 acc-2（authenticated: true）同步清零顶栏未读角标
  h.root.emit('account:on-login', { session: { authenticated: true, accountId: 'acc-1', vaultIsolation: 'host-native', updatedAt: 1 } } as never)
  await vi.waitFor(() => expect(host.querySelector('[data-skin="shell.capsule.online-hub.badge"]')?.textContent).toBe('5'))
  h.root.emit('account:on-login', { session: { authenticated: true, accountId: 'acc-2', vaultIsolation: 'host-native', updatedAt: 2 } } as never)
  expect(host.querySelector('[data-skin="shell.capsule.online-hub.badge"]')).toBeNull()

  // 双击顶栏异步弹窗只开启 1 层模态窗
  let releaseRoute!: () => void
  routeGate = new Promise<void>((r) => { releaseRoute = r })
  host.querySelector<HTMLButtonElement>('[data-skin="shell.capsule.gacha"]')!.click()
  host.querySelector<HTMLButtonElement>('[data-skin="shell.capsule.gacha"]')!.click()
  releaseRoute()
  routeGate = undefined
  await vi.waitFor(() => expect(host.querySelectorAll('.modal-mask')).toHaveLength(1))
  host.querySelector<HTMLButtonElement>('[data-skin="modal.button.close"]')!.click()
  expect(host.querySelectorAll('.modal-mask')).toHaveLength(0)

  // settle() 等待 gc.scan() 期间 shell.dispose()：不再开启 GC 弹窗
  shell.settle?.()
  await vi.waitFor(() => expect(openScan).toBeDefined())
  shell.dispose()
  openScan()
  await new Promise((r) => setTimeout(r, 20))
  expect(host.querySelector('.modal-mask')).toBeNull()

  // 2. openGachaModal：切号清除上次模拟抽卡结果
  const gachaHost = document.createElement('div')
  document.body.append(gachaHost)
  nodes.push(gachaHost)
  let gachaAccount = 'g-1'
  const gachaListeners = new Set<() => void>()
  await openGachaModal({
    online: {
      activeRoute: async () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
      session: async () => ({ authenticated: true, accountId: gachaAccount, vaultIsolation: 'host-native', updatedAt: 1 }),
      activeGachaRng: () => 'builtin',
      gacha: {
        pools: { list: async () => ({ pools: [{ poolId: 'p1', title: '测试池', kind: 'limited', rates: [], pityCount: 0, maxPity: 10, sparkPt: 0, exchangeItems: [] }] }) },
        draw: {
          history: async () => ({ items: [] }),
          simulate: async () => ({ poolId: 'p1', simulated: true, rngName: 'builtin', draws: [{ itemId: 's1', rarity: 'SSR', label: '稀世之剑', featured: true }], pity: { count: 1, maxPity: 10, sparkPt: 1 }, idempotencyKey: 'sim', drawnAt: 1 }),
        },
      },
      subscribe: (fn: () => void) => { gachaListeners.add(fn); return () => gachaListeners.delete(fn) },
    } as unknown as OnlineControl,
    addLog() {},
    openModal: (_t, body) => { gachaHost.append(body); return () => body.remove() },
  })
  gachaHost.querySelector<HTMLButtonElement>('[data-skin="gacha.draw.simulate"]')!.click()
  await vi.waitFor(() => expect(gachaHost.textContent).toContain('稀世之剑'))
  gachaAccount = 'g-2'
  for (const fn of gachaListeners) fn()
  await vi.waitFor(() => expect(gachaHost.textContent).not.toContain('稀世之剑'))

  // 3. openPaymentModal：切号清理实名/反馈/回调并清理终态 orderCallbackIds
  const payHost = document.createElement('div')
  document.body.append(payHost)
  nodes.push(payHost)
  let payAccount = 'p-1'
  let ordStatus: 'pending' | 'paid' = 'pending'
  const statusCalls: string[] = []
  const pollCalls: string[] = []
  const payListeners = new Set<() => void>()
  await openPaymentModal({
    online: {
      activeRoute: async () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
      session: async () => ({ authenticated: true, accountId: payAccount, vaultIsolation: 'host-native', updatedAt: 1 }),
      activePaymentProvider: () => 'builtin',
      paymentProviders: () => [{ name: 'builtin', label: '内置', builtin: true, channelKind: 'host-loopback' }],
      payment: {
        catalog: {
          products: async () => ({ products: [{ productId: 'g1', title: '礼袋', priceMinor: 600, currency: 'CNY', displayPrice: '¥6.00', grantItemId: 'gem', grantAmount: 60 }] }),
          balances: async () => ({ balances: [] }),
        },
        orders: {
          list: async () => ({ items: [{ orderId: 'o1', productId: 'g1', status: ordStatus, priceMinor: 600, currency: 'CNY', createdAt: 1, updatedAt: 1 }] }),
          checkout: async () => ({
            order: { orderId: 'o1', productId: 'g1', status: 'pending', priceMinor: 600, currency: 'CNY', createdAt: 1, updatedAt: 1 },
            callback: { callbackId: 'cb-1', callbackUrl: 'http://127.0.0.1:1/cb', callbackNonce: 'n', channelKind: 'host-loopback', expiresAt: 99999 },
          }),
          pollCheckout: async (cb: string) => { pollCalls.push(cb); return { callbackId: cb, orderId: 'o1', status: 'pending' } },
          status: async (id: string) => { statusCalls.push(id); return { orderId: id, productId: 'g1', status: 'paid', priceMinor: 600, currency: 'CNY', createdAt: 1, updatedAt: 2 } },
        },
      },
      subscribe: (fn: () => void) => { payListeners.add(fn); return () => payListeners.delete(fn) },
    } as unknown as OnlineControl,
    addLog() {},
    openModal: (_t, body) => { payHost.append(body); return () => body.remove() },
  })
  payHost.querySelector<HTMLButtonElement>('[data-skin="payment.product.buy"]')!.click()
  await vi.waitFor(() => expect(payHost.textContent).toContain('订单 o1 已发起'))
  // 订单经外部事件变为终态 paid -> 清除 orderCallbackIds，再点轮询走 orders.status 而非 pollCheckout
  ordStatus = 'paid'
  for (const fn of payListeners) fn()
  await vi.waitFor(() => expect(payHost.textContent).toContain('已完成（已发奖）'))
  payHost.querySelector<HTMLButtonElement>('[data-skin="payment.order.poll"]')!.click()
  await vi.waitFor(() => expect(statusCalls).toEqual(['o1']))
  expect(pollCalls).toEqual([])
  // 切换账号后清理前一账号反馈信息
  payAccount = 'p-2'
  for (const fn of payListeners) fn()
  await vi.waitFor(() => expect(payHost.querySelector('[data-skin="payment.feedback"]')!.getAttribute('hidden')).toBe(''))

  // 4. settingsScreen：切到离线时清除未脏路线 URL 草稿，卸载后异步完成不再重画脱离 DOM
  const settingsHost = document.createElement('div')
  document.body.append(settingsHost)
  nodes.push(settingsHost)
  let baseRoute: string | undefined = 'https://api.example.invalid'
  const ssListeners = new Set<() => void>()
  let releaseChoose!: () => void
  const chooseGate = new Promise<void>((r) => { releaseChoose = r })
  const disposeSettings = settingsScreen({
    ctx: () => undefined,
    settings: () => structuredClone({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } }),
    theme: () => 'light',
    setTheme() {},
    scale: () => 100,
    setScale() {},
    scales: [100],
    screens: { screens: () => [], candidates: () => [], picked: () => undefined, resolve: () => undefined, choose() {}, source: () => undefined },
    languages: { available: async () => [], chosen: () => undefined, system: () => 'zh-CN', set() {} },
    skins: { list: () => [], chosen: () => undefined, active: () => undefined, choose() {}, reset() {} },
    confirm: (_t, _b, run) => run(),
    subscribe: () => () => {},
    hostBackends: {
      candidates: () => [{ name: 'builtin', tier: 'web', builtin: true }],
      picked: () => undefined,
      active: () => 'builtin',
      source: () => undefined,
      choose: async () => { await chooseGate; return undefined },
    },
    online: {
      control: {
        session: async () => ({ authenticated: false, vaultIsolation: 'host-native', updatedAt: 1 }),
        activeRoute: async () => ({
          activeRouteId: baseRoute ? 'main' : 'offline',
          ...(baseRoute ? { activeBaseUrl: baseRoute } : {}),
          routes: baseRoute ? [{ id: 'main', label: '主线', baseUrl: baseRoute }] : [],
          activeTransport: 'builtin',
          vaultIsolation: 'host-native',
          protocolVersion: 1,
        }),
        transports: () => [{ name: 'builtin', label: '内置', builtin: true, supportsAccount: true }],
        pickedTransport: () => undefined,
        activeTransport: () => 'builtin',
        gachaRngs: () => [{ name: 'builtin', label: '内置', builtin: true }],
        pickedGachaRng: () => undefined,
        activeGachaRng: () => 'builtin',
        paymentProviders: () => [{ name: 'builtin', label: '内置', builtin: true, channelKind: 'host-loopback' }],
        pickedPaymentProvider: () => undefined,
        activePaymentProvider: () => 'builtin',
        subscribe: (fn: () => void) => { ssListeners.add(fn); return () => ssListeners.delete(fn) },
      } as unknown as OnlineControl,
      transportSource: () => undefined,
      saveRoutePref: async () => undefined,
      saveTransportPref: async () => undefined,
    },
  }).render(settingsHost, { params: {}, navigate() {}, back: () => false })
  await vi.waitFor(() => expect(settingsHost.querySelector<HTMLInputElement>('[data-skin="settings.route.url"]')!.value).toBe('https://api.example.invalid'))
  baseRoute = undefined
  for (const fn of ssListeners) fn()
  await vi.waitFor(() => expect(settingsHost.querySelector<HTMLInputElement>('[data-skin="settings.route.url"]')!.value).toBe(''))

  // 卸载期间异步 selectHost 完成不向 detached root 重建内容
  const hostRadio = settingsHost.querySelector<HTMLInputElement>('input[name="cs-host-backend"][value="builtin"]')!
  hostRadio.checked = true
  hostRadio.dispatchEvent(new Event('change'))
  const detachedRoot = settingsHost.firstElementChild!
  disposeSettings()
  detachedRoot.replaceChildren()
  releaseChoose()
  await new Promise((r) => setTimeout(r, 20))
  expect(detachedRoot.childElementCount).toBe(0)
})

it('外壳重挂载：launchModal 令牌防误解锁、showImport 迟到导入不入新宿主且 settle() 中途停止旧宿主巡检', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  nodes.push(host)
  const shell = mountShell(host)
  const h1 = await startKernel({ surface: shell.surface, screens: shell.screens, asset: true, text: true, save: true })
  const h2 = await startKernel({ surface: shell.surface, screens: shell.screens, asset: true, text: true, save: true })
  try {
    const trust = {
      element: document.createElement('iframe'),
      binding: { signingList: async () => ({ expired: false }) },
      ui: { setTheme: async () => {}, back: async () => {}, manage: async () => {}, onActive: () => () => {} },
    } as unknown as TrustFrame
    const makeOnline = (
      activeRoute: () => Promise<OnlineRouteSnapshot>,
      checkHotfix?: () => Promise<unknown>,
      listPools?: () => Promise<unknown>,
    ): OnlineControl => ({
      activeRoute,
      routes: async () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
      selectRoute: async () => { throw new Error('unused') },
      setCustomRoute: async () => { throw new Error('unused') },
      session: async () => ({ authenticated: false, vaultIsolation: 'host-native', updatedAt: 1 }),
      transports: () => [{ name: 'builtin', label: '内置', builtin: true, supportsAccount: true }],
      pickedTransport: () => undefined,
      activeTransport: () => 'builtin',
      restoreTransport() {},
      gachaRngs: () => [{ name: 'builtin', label: '内置', builtin: true }],
      pickedGachaRng: () => undefined,
      activeGachaRng: () => 'builtin',
      restoreGachaRng() {},
      paymentProviders: () => [{ name: 'builtin', label: '内置', builtin: true, channelKind: 'host-loopback' as const }],
      pickedPaymentProvider: () => undefined,
      activePaymentProvider: () => 'builtin',
      restorePaymentProvider() {},
      hotfix: {
        status: async () => ({ phase: 'idle' as const, pendingCount: 0, forbiddenCount: 0, signingListUpdated: false, tasks: [] }),
        check: checkHotfix ?? (async () => ({ phase: 'idle' as const, pendingCount: 0, forbiddenCount: 0, signingListUpdated: false, tasks: [] })),
        apply: async () => ({ applied: [], skipped: [], failed: [] }),
        cancel: async () => {},
        retry: async () => {},
        redownload: async () => {},
        verify: async () => {},
      },
      liveops: {
        schedule: { status: async () => ({ events: [], announcements: [] }), refresh: async () => ({ events: [], announcements: [] }) },
        mail: { list: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }), unreadCount: async () => 0, refresh: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }) },
      },
      social: { profile: { mine: async () => undefined }, friends: { list: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }) } },
      gacha: { pools: { list: listPools ?? (async () => ({ pools: [] })) }, draw: { history: async () => ({ items: [] }) } },
      payment: { catalog: { products: async () => ({ products: [] }), balances: async () => ({ balances: [] }) }, orders: { list: async () => ({ items: [] }) } },
      subscribe: () => () => {},
    } as unknown as OnlineControl)

    let rel1!: () => void
    let rel2!: () => void
    const gate1 = new Promise<void>((r) => { rel1 = r })
    const gate2 = new Promise<void>((r) => { rel2 = r })
    let openPackResolve!: (ref: { form: 'builtin'; source: { files: Record<string, Uint8Array> } }) => void
    let routeCalls2 = 0
    let settleHotfixCalls1 = 0
    let settleStarted = false
    let relSettleRoute!: () => void
    const settleRouteGate = new Promise<void>((r) => { relSettleRoute = r })

    const control1 = {
      ...h1.control,
      load: vi.fn(async () => []),
    }
    const control2 = {
      ...h2.control,
      load: vi.fn(async () => []),
    }

    // a1：先验证在同宿主下从已保存清单点「装载」（即使先调了 close()）正常进入 startImport
    shell.attach({
      context: h1.root,
      control: control1,
      trust,
      tier: 'web',
      picker: {
        pick: async () => null,
        list: async () => [{
          label: 'saved-ok',
          open: async () => ({ form: 'builtin', source: { files: {} } }),
        }],
      },
      build: { buildId: 'b1', channel: 'debug' },
    })
    host.querySelector<HTMLButtonElement>('[data-skin="shell.capsule.import"]')!.click()
    await vi.waitFor(() => expect(host.querySelector('[data-skin="import.pack.button"]')).not.toBeNull())
    host.querySelector<HTMLButtonElement>('[data-skin="import.pack.button"]')!.click()
    await vi.waitFor(() => expect(control1.load).toHaveBeenCalledTimes(1))

    // a1：重新挂入慢速 gacha、慢速 c.open() 及慢速 settle()，随后切换到 a2
    shell.attach({
      context: h1.root,
      control: control1,
      trust,
      tier: 'web',
      picker: {
        pick: async () => null,
        list: async () => [{
          label: 'stale-pack',
          open: () => new Promise((resolve) => { openPackResolve = resolve }),
        }],
      },
      build: { buildId: 'b1', channel: 'debug' },
      online: makeOnline(async () => {
        if (settleStarted) await settleRouteGate
        return { activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }
      }, async () => {
        settleHotfixCalls1++
        return { phase: 'idle' as const, pendingCount: 0, forbiddenCount: 0, signingListUpdated: false, tasks: [] }
      }, async () => {
        await gate1
        return { pools: [] }
      }),
    })
    host.querySelector<HTMLButtonElement>('[data-skin="shell.capsule.gacha"]')!.click()
    host.querySelector<HTMLButtonElement>('[data-skin="shell.capsule.import"]')!.click()
    await vi.waitFor(() => expect(host.querySelector('[data-skin="import.pack.button"]')).not.toBeNull())
    host.querySelector<HTMLButtonElement>('[data-skin="import.pack.button"]')!.click()
    settleStarted = true
    shell.settle?.()

    // 重挂载为 a2，在 a2 上点两次 gacha，期间先放行 a1 的弹窗
    shell.attach({
      context: h2.root,
      control: control2,
      trust,
      tier: 'web',
      picker: { pick: async () => null },
      build: { buildId: 'b2', channel: 'debug' },
      online: makeOnline(
        async () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
        undefined,
        async () => {
          routeCalls2++
          await gate2
          return { pools: [] }
        },
      ),
    })
    const gachaBtn2 = host.querySelector<HTMLButtonElement>('[data-skin="shell.capsule.gacha"]')!
    gachaBtn2.click()
    await vi.waitFor(() => expect(routeCalls2).toBe(1))
    rel1()
    await new Promise((r) => setTimeout(r, 15))
    gachaBtn2.click()
    expect(routeCalls2).toBe(1)

    openPackResolve({ form: 'builtin', source: { files: {} } })
    relSettleRoute()
    rel2()
    await vi.waitFor(() => expect(host.querySelectorAll('.modal-mask')).toHaveLength(1))
    expect(control2.load).not.toHaveBeenCalled()
    expect(settleHotfixCalls1).toBe(0)
    shell.dispose()
  } finally {
    await h1.dispose()
    await h2.dispose()
  }
})

it('H-17: 设置页无关重绘复用当次会话的 gc.scan() 快照，仅在配置修改或手动扫描时失效刷新', async () => {
  const el = document.createElement('div')
  document.body.append(el)
  nodes.push(el)
  let notifySettings!: () => void
  let gcCfg = { enabled: true, maxAgeDays: 30, maxBytes: 64 * 1024 * 1024, cooldownDays: 7 }
  const scanFn = vi.fn(async () => ({
    all: [],
    triggered: [],
    totalOrphanBytes: 0,
    shouldPrompt: false,
    evaluatedAt: Date.now(),
  }))
  const setConfigFn = vi.fn(async (patch: Partial<typeof gcCfg>) => {
    gcCfg = { ...gcCfg, ...patch }
    return gcCfg
  })
  const openGc = vi.fn()
  const gcControl: SaveGcControl = {
    config: async () => gcCfg,
    setConfig: setConfigFn,
    resetConfig: async () => { gcCfg = { enabled: true, maxAgeDays: 30, maxBytes: 64 * 1024 * 1024, cooldownDays: 7 }; return gcCfg },
    scan: scanFn,
    purge: async () => ({ purged: [], failed: [], freedBytes: 0 }),
    snooze: async () => {},
  }
  const settings: PlaybackSettings = structuredClone({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } })
  const dispose = settingsScreen({
    ctx: () => undefined,
    settings: () => settings,
    theme: () => 'light',
    setTheme() {},
    scale: () => 100,
    setScale() {},
    scales: [100],
    screens: { screens: () => [], candidates: () => [], picked: () => undefined, resolve: () => undefined, choose() {}, source: () => undefined },
    languages: { available: async () => [], chosen: () => undefined, system: () => 'zh-CN', set() {} },
    skins: { list: () => [], chosen: () => undefined, active: () => undefined, choose() {}, reset() {} },
    confirm: (_t, _b, run) => run(),
    subscribe: (listener) => { notifySettings = listener; return () => {} },
    gc: gcControl,
    openGc,
  }).render(el, { params: {}, navigate() {}, back: () => false })
  nodes.push({ remove: dispose } as unknown as Element)

  await vi.waitFor(() => expect(el.querySelector('[data-skin="settings.gc.toggle"]')).not.toBeNull())
  expect(scanFn).toHaveBeenCalledTimes(1)

  // 多次无关整页重绘均复用缓存，不重复触发 gc.scan()
  notifySettings()
  notifySettings()
  notifySettings()
  await new Promise((r) => setTimeout(r, 20))
  expect(scanFn).toHaveBeenCalledTimes(1)

  // 修改 GC 开关后失效缓存并重新扫描一次
  const toggle = el.querySelector<HTMLInputElement>('[data-skin="settings.gc.toggle"]')!
  toggle.click()
  await vi.waitFor(() => expect(scanFn).toHaveBeenCalledTimes(2))

  // 点击手工扫描按钮后失效缓存，下次重绘再刷新扫描
  el.querySelector<HTMLButtonElement>('[data-skin="settings.gc.button.scan"]')!.click()
  expect(openGc).toHaveBeenCalledTimes(1)
  notifySettings()
  await vi.waitFor(() => expect(scanFn).toHaveBeenCalledTimes(3))
})

it('M-2 & M-8: cloud 禁用保留本地包互通；外部切号清反馈与线路提示；登出→登录清在线中心草稿；音频已解锁零冗余定时器', async () => {
  // 1. M-2：cloud 未提供时仍展示导出／导入存档包按钮，不展示云同步按钮
  const el = document.createElement('div')
  document.body.append(el)
  nodes.push(el)
  const openExport = vi.fn()
  const openImport = vi.fn()
  let authed = false
  let accountId: string | undefined
  const onlineListeners = new Set<() => void>()
  const disposeSettings = settingsScreen({
    ctx: () => undefined,
    settings: () => structuredClone({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } }),
    theme: () => 'light',
    setTheme() {},
    scale: () => 100,
    setScale() {},
    scales: [100],
    screens: { screens: () => [], candidates: () => [], picked: () => undefined, resolve: () => undefined, choose() {}, source: () => undefined },
    languages: { available: async () => [], chosen: () => undefined, system: () => 'zh-CN', set() {} },
    skins: { list: () => [], chosen: () => undefined, active: () => undefined, choose() {}, reset() {} },
    confirm: (_t, _b, run) => run(),
    subscribe: () => () => {},
    openExport,
    openImport,
    online: {
      control: {
        session: async () => ({ authenticated: authed, ...(accountId ? { accountId } : {}), vaultIsolation: 'host-native' as const, updatedAt: 1 }),
        activeRoute: async () => ({
          activeRouteId: 'main',
          activeBaseUrl: 'https://api.example.invalid',
          routes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
          activeTransport: 'builtin',
          vaultIsolation: 'host-native' as const,
          protocolVersion: 1 as const,
        }),
        transports: () => [{ name: 'builtin', label: '内置', builtin: true, supportsAccount: true }],
        pickedTransport: () => undefined,
        activeTransport: () => 'builtin',
        gachaRngs: () => [{ name: 'builtin', label: '内置', builtin: true }],
        pickedGachaRng: () => undefined,
        activeGachaRng: () => 'builtin',
        paymentProviders: () => [{ name: 'builtin', label: '内置', builtin: true, channelKind: 'host-loopback' as const }],
        pickedPaymentProvider: () => undefined,
        activePaymentProvider: () => 'builtin',
        login: async () => { authed = true; accountId = 'acc-a'; return { authenticated: true, accountId: 'acc-a', vaultIsolation: 'host-native' as const, updatedAt: 2 } },
        selectRoute: async () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native' as const, protocolVersion: 1 as const }),
        subscribe: (fn: () => void) => { onlineListeners.add(fn); return () => onlineListeners.delete(fn) },
      } as unknown as OnlineControl,
      transportSource: () => undefined,
      saveRoutePref: async () => undefined,
      saveTransportPref: async () => undefined,
    },
  }).render(el, { params: {}, navigate() {}, back: () => false })
  nodes.push({ remove: disposeSettings } as unknown as Element)

  await vi.waitFor(() => expect(el.querySelector('[data-skin="settings.cloud.export"]')).not.toBeNull())
  expect(el.querySelector('[data-skin="settings.cloud.sync"]')).toBeNull()
  el.querySelector<HTMLButtonElement>('[data-skin="settings.cloud.export"]')!.click()
  el.querySelector<HTMLButtonElement>('[data-skin="settings.cloud.import"]')!.click()
  expect(openExport).toHaveBeenCalledTimes(1)
  expect(openImport).toHaveBeenCalledTimes(1)

  // 2. M-8：先等在线线路加载完毕后再登录产生 accountFeedback，外部切至 acc-b 时清空旧 accountFeedback
  await vi.waitFor(() => expect(el.querySelector<HTMLButtonElement>('[data-skin="settings.account.login"]')?.disabled).toBe(false))
  el.querySelector<HTMLButtonElement>('[data-skin="settings.account.login"]')!.click()
  await vi.waitFor(() => expect(el.textContent).toContain('登录成功：acc-a'))
  accountId = 'acc-b'
  for (const fn of onlineListeners) fn()
  await vi.waitFor(() => expect(el.textContent).toContain('acc-b'))
  expect(el.textContent).not.toContain('登录成功：acc-a')

  // 3. M-8：在线中心从登出态转为登录态也清空登出态草稿与旧提示
  const hubHost = document.createElement('div')
  document.body.append(hubHost)
  nodes.push(hubHost)
  let hubAuthed = false
  let hubAccount: string | undefined
  const hubListeners = new Set<() => void>()
  await openOnlineHubModal({
    online: {
      activeRoute: async () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
      session: async () => ({ authenticated: hubAuthed, ...(hubAccount ? { accountId: hubAccount } : {}), vaultIsolation: 'host-native', updatedAt: 1 }),
      liveops: {
        schedule: { status: async () => ({ events: [], announcements: [] }) },
        mail: { list: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }) },
      },
      social: {
        profile: { mine: async () => (hubAuthed ? { accountId: hubAccount!, displayName: '新旅人', bio: '', updatedAt: 1, supports: [] } : undefined) },
        friends: { list: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }) },
      },
      subscribe: (fn: () => void) => { hubListeners.add(fn); return () => hubListeners.delete(fn) },
    } as unknown as OnlineControl,
    addLog() {},
    openModal(_t, body, _a, opts) {
      hubHost.append(body)
      nodes.push({ remove: () => opts?.onClose?.() } as unknown as Element)
      return () => opts?.onClose?.()
    },
  }, 'social')
  const hubName = hubHost.querySelector<HTMLInputElement>('[data-skin="online-hub.profile.name"]')!
  const hubSearch = hubHost.querySelector<HTMLInputElement>('[data-skin="online-hub.social.search-input"]')!
  hubName.value = '登出态遗留草稿'
  hubSearch.value = '遗留搜索词'
  hubAuthed = true
  hubAccount = 'acc-new'
  for (const fn of hubListeners) fn()
  await vi.waitFor(() => expect(hubName.value).toBe('新旅人'))
  expect(hubSearch.value).toBe('')

  // 4. M-8：playback 在音频已解锁后收到点击／按键不调度任何 setTimeout
  const stageEl = document.createElement('div')
  const homeEl = document.createElement('div')
  document.body.append(stageEl, homeEl)
  nodes.push(stageEl, homeEl)
  const pCtx = new Context()
  pCtx.provide('script:vm', { notices: () => [], snapshot: () => undefined, stop: async () => {} })
  pCtx.provide('save:slots', { list: async () => [], save: async () => {}, load: async () => {} })
  pCtx.provide('script:graphs', { get: () => undefined })
  pCtx.provide('text:view', { setSpeed: () => {}, speed: () => 40, render: async () => {} })
  pCtx.provide('i18n:runtime', { notices: () => [], subscribe: () => () => {} })
  pCtx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
  const pb = mountPlayback(
    pCtx,
    stageEl,
    homeEl,
    () => () => {},
    { units: () => [] } as never,
    { open() {}, active: () => true, leave() {} },
  )
  nodes.push({ remove: () => pb.dispose() } as unknown as Element)
  pb.setPlaying(true)
  const timerSpy = vi.spyOn(globalThis, 'setTimeout')
  document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(timerSpy).not.toHaveBeenCalled()
  timerSpy.mockRestore()
})
