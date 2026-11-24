// 内置界面的皮肤名覆盖（设计文稿附录 D Q85）：逐个挂载内置界面，带交互或带边框背景的元素都须有登记过的皮肤名，
// 以后新增控件不登记即失败。各界面依赖较重的（对话框、历史、离线翻译看板）在各自的用例里画好后调用同一个检查。只在网页端跑。
import { standardInputRoute } from '../../src/shared/input-route'
import '../../src/shell/shell.css'
import '../../src/shell/playback.css'
import '../../src/shell/screens.css'
import { Context } from 'cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { skinCoverage } from '../helpers/skin-coverage'
import { homeScreen } from '../../src/shell/home'
import { settingsScreen } from '../../src/shell/settings-screen'
import { DEFAULT_SETTINGS, mountSettingsDrawer, type PlaybackSettings } from '../../src/shell/settings'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'
import { mountShell } from '../../src/shell/index'
import { openOnlineHubModal } from '../../src/shell/online-hub-modal'
import { builtinRenderers } from '../../src/core/scriptplay/renderers'
import { builtinHistoryView } from '../../src/core/scriptplay/history-view'
import { HistoryLog } from '../../src/core/scriptplay/history'

const nodes: Element[] = []
afterEach(() => { for (const n of nodes.splice(0)) n.remove() })
const host = () => {
  const el = document.createElement('div')
  el.style.cssText = 'width: 1280px; height: 800px; position: relative;'
  document.body.append(el)
  nodes.push(el)
  return el
}
const services = () => {
  const ctx = new Context()
  const policy = builtinAutoplay()
  ctx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
  ctx.provide('text:view', { setSpeed: () => {}, speed: () => 40, render: async () => {} })
  ctx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: policy }) })
  return ctx
}
const settings = (): PlaybackSettings => structuredClone({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } })
const expectCovered = (root: Element) => expect(skinCoverage(root)).toEqual({ missing: [], unknown: [] })

describe('内置界面的皮肤名覆盖', () => {
  it('外壳（启动中：顶栏、左栏运行信息、启动状态、任务槽、停靠栏、底栏）', () => {
    const el = host()
    mountShell(el)
    expectCovered(el)
  })
  it('内置主页：有章节、空状态', () => {
    const chapter = (id: string, available: boolean) => ({ id, chapter: { title: id, entry: id }, available })
    for (const chapters of [[chapter('demo:a', true), chapter('demo:b', false)], []]) {
      const el = host()
      homeScreen({
        flow: () => ({ chapters: () => chapters }) as never, text: () => undefined, chapterSources: () => ['示例包'],
        subscribe: () => () => {}, openSaves() {}, openImport() {}, openTrust() {}, report() {},
      }).render(el, { params: {}, navigate() {}, back: () => false })
      expectCovered(el)
    }
  })
  it('独立设置界面：含界面实现（两个实现＋一个已卸载）与皮肤卡', () => {
    const el = host()
    const ctx = services()
    settingsScreen({
      ctx: () => ctx, settings, theme: () => 'light', setTheme() {}, scale: () => 100, setScale() {}, scales: [90, 100, 110, 125],
      screens: {
        screens: () => ['core:home', 'core:story'],
        candidates: (s) => (s === 'core:home' ? [{ name: 'core:home', builtin: true, declared: false }, { name: 'demo.home-alt', builtin: false, declared: true }] : [{ name: 'core:story', builtin: false, declared: false }]),
        picked: (s) => (s === 'core:story' ? 'demo.story-gone' : undefined),
        resolve: (s) => ({ name: s }), choose() {}, source: () => '示例包',
      },
      inputSchemes: {
        candidates: () => [{ name: 'builtin', label: '内置方案', builtin: true }, { name: 'demo.zx', label: 'ZX 方案', builtin: false }],
        picked: () => 'demo.gone',
        active: () => 'builtin',
        choose: async () => undefined,
        source: () => '示例输入插件',
      },
      hostBackends: {
        candidates: () => [
          { name: 'builtin', tier: 'web', builtin: true },
          { name: 'demo.alt', tier: 'web', builtin: false, tiers: ['web'] },
        ],
        picked: () => 'demo.host-gone',
        active: () => 'builtin',
        choose: async () => undefined,
        source: () => '示例宿主插件',
      },
      languages: { available: async () => ['en'], chosen: () => undefined, system: () => 'zh-CN', set() {} },
      skins: { list: () => [{ name: '夜色', source: '示例包 1.0.0' }], chosen: () => '夜色', active: () => '夜色', choose() {}, reset() {} },
      online: {
        control: {
          session: async () => ({ authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 1 }),
          realnameStatus: async () => ({ status: 'unverified' }),
          routes: async () => [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid', region: 'global', latencyMs: 42 }],
          activeRoute: async () => ({
            activeRouteId: 'main',
            activeBaseUrl: 'https://api.example.invalid',
            routes: [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid', region: 'global', latencyMs: 42 }],
            activeTransport: 'builtin',
            vaultIsolation: 'isolated-origin',
            protocolVersion: 1,
          }),
          login: async () => ({ authenticated: true, accountId: 'u1', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
          logout: async () => ({ authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 3 }),
          refresh: async () => ({ authenticated: true, accountId: 'u1', vaultIsolation: 'isolated-origin', updatedAt: 4 }),
          issueTransfer: async () => ({ transferCode: 'TRF-1', expiresAt: 100 }),
          redeemTransfer: async () => ({ authenticated: true, accountId: 'u1', vaultIsolation: 'isolated-origin', updatedAt: 5 }),
          submitRealname: async () => ({ status: 'verified' }),
          selectRoute: async () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'isolated-origin', protocolVersion: 1 }),
          setCustomRoute: async () => ({ activeRouteId: 'custom', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'isolated-origin', protocolVersion: 1 }),
          setRoutes: () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'isolated-origin', protocolVersion: 1 }),
          transports: () => [{ name: 'builtin', label: '内置', builtin: true, supportsAccount: true }, { name: 'demo.net', label: '自定义传输', builtin: false, supportsAccount: true }],
          pickedTransport: () => 'demo.net-gone',
          activeTransport: () => 'builtin',
          selectTransport() {},
          restoreTransport() {},
          subscribe: () => () => {},
          hotfix: {
            status: async () => ({ phase: 'idle', pendingCount: 0, completedCount: 0, failedCount: 0, forbiddenCount: 0, tasks: [] }),
            manifest: async () => undefined,
            tasks: async () => [],
            check: async () => ({ phase: 'complete', pendingCount: 0, completedCount: 0, failedCount: 0, forbiddenCount: 0, tasks: [] }),
            apply: async () => ({ applied: [], skipped: [], failed: [] }),
            cancel: async () => {},
            retry: async () => ({ applied: [], skipped: [], failed: [] }),
            redownload: async () => ({ applied: [], skipped: [], failed: [] }),
            verify: async () => ({ applied: [], skipped: [], failed: [] }),
            syncSigningList: async () => ({ updated: false }),
          },
          liveops: {
            schedule: {
              events: async () => [],
              activeEvents: async () => [],
              announcements: async () => [],
              status: async () => ({ events: [], announcements: [] }),
              refresh: async () => ({ events: [], announcements: [] }),
              markAnnouncementRead: async () => false,
            },
            mail: {
              list: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
              unreadCount: async () => 0,
              refresh: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
              markRead: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
              claim: async () => ({ claimedIds: [], attachments: [], idempotencyKey: 'k' }),
              claimAll: async () => ({ claimedIds: [], attachments: [], idempotencyKey: 'k' }),
              deleteRead: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
            },
          },
          social: {
            friends: {
              list: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              requests: async () => ({ incoming: [], outgoing: [] }),
              blocked: async () => [],
              refresh: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              search: async () => [],
              sendRequest: async () => undefined,
              respondRequest: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              removeFriend: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              block: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              unblock: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
            },
            profile: {
              mine: async () => undefined,
              get: async () => undefined,
              supports: async () => [],
              refresh: async () => undefined,
              updateProfile: async () => ({ accountId: 'u1', displayName: '旅人', updatedAt: 1, supports: [] }),
              setSupports: async () => [],
            },
          },
        },
        transportSource: () => '示例网络插件',
        saveRoutePref: async () => undefined,
        saveTransportPref: async () => undefined,
      },
      confirm() {}, subscribe: () => () => {},
    }).render(el, { params: {}, navigate() {}, back: () => false })
    expectCovered(el)
  })
  it('独立设置界面（已登录账号态全皮肤覆盖）', async () => {
    const el = host()
    const ctx = services()
    settingsScreen({
      ctx: () => ctx, settings, theme: () => 'light', setTheme() {}, scale: () => 100, setScale() {}, scales: [90, 100, 110, 125],
      screens: { screens: () => [], candidates: () => [], picked: () => undefined, resolve: () => undefined, choose() {}, source: () => undefined },
      languages: { available: async () => [], chosen: () => undefined, system: () => 'zh-CN', set() {} },
      skins: { list: () => [], chosen: () => undefined, active: () => undefined, choose() {}, reset() {} },
      online: {
        control: {
          session: async () => ({ authenticated: true, accountId: 'uid-99', displayName: '织叙旅人', expiresAt: 1890000000, realname: { status: 'verified', ageBracket: 'adult' }, vaultIsolation: 'host-native', updatedAt: 1 }),
          realnameStatus: async () => ({ status: 'verified', ageBracket: 'adult' }),
          routes: async () => [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid' }],
          activeRoute: async () => ({
            activeRouteId: 'main',
            activeBaseUrl: 'https://api.example.invalid',
            routes: [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid' }],
            activeTransport: 'builtin',
            vaultIsolation: 'host-native',
            protocolVersion: 1,
          }),
          login: async () => ({ authenticated: true, accountId: 'uid-99', vaultIsolation: 'host-native', updatedAt: 2 }),
          logout: async () => ({ authenticated: false, vaultIsolation: 'host-native', updatedAt: 3 }),
          refresh: async () => ({ authenticated: true, accountId: 'uid-99', vaultIsolation: 'host-native', updatedAt: 4 }),
          issueTransfer: async () => ({ transferCode: 'TRF-99', expiresAt: 1890000000 }),
          redeemTransfer: async () => ({ authenticated: true, accountId: 'uid-99', vaultIsolation: 'host-native', updatedAt: 5 }),
          submitRealname: async () => ({ status: 'verified', ageBracket: 'adult' }),
          selectRoute: async () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
          setCustomRoute: async () => ({ activeRouteId: 'custom', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
          setRoutes: () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
          transports: () => [{ name: 'builtin', label: '内置', builtin: true, supportsAccount: true }],
          pickedTransport: () => undefined,
          activeTransport: () => 'builtin',
          selectTransport() {},
          restoreTransport() {},
          subscribe: () => () => {},
          hotfix: {
            status: async () => ({ phase: 'idle', pendingCount: 0, completedCount: 0, failedCount: 0, forbiddenCount: 0, tasks: [] }),
            manifest: async () => undefined,
            tasks: async () => [],
            check: async () => ({ phase: 'complete', pendingCount: 0, completedCount: 0, failedCount: 0, forbiddenCount: 0, tasks: [] }),
            apply: async () => ({ applied: [], skipped: [], failed: [] }),
            cancel: async () => {},
            retry: async () => ({ applied: [], skipped: [], failed: [] }),
            redownload: async () => ({ applied: [], skipped: [], failed: [] }),
            verify: async () => ({ applied: [], skipped: [], failed: [] }),
            syncSigningList: async () => ({ updated: false }),
          },
          liveops: {
            schedule: {
              events: async () => [],
              activeEvents: async () => [],
              announcements: async () => [],
              status: async () => ({ events: [], announcements: [] }),
              refresh: async () => ({ events: [], announcements: [] }),
              markAnnouncementRead: async () => false,
            },
            mail: {
              list: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
              unreadCount: async () => 0,
              refresh: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
              markRead: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
              claim: async () => ({ claimedIds: [], attachments: [], idempotencyKey: 'k' }),
              claimAll: async () => ({ claimedIds: [], attachments: [], idempotencyKey: 'k' }),
              deleteRead: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
            },
          },
          social: {
            friends: {
              list: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              requests: async () => ({ incoming: [], outgoing: [] }),
              blocked: async () => [],
              refresh: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              search: async () => [],
              sendRequest: async () => undefined,
              respondRequest: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              removeFriend: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              block: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
              unblock: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
            },
            profile: {
              mine: async () => undefined,
              get: async () => undefined,
              supports: async () => [],
              refresh: async () => undefined,
              updateProfile: async () => ({ accountId: 'uid-99', displayName: '织叙旅人', updatedAt: 1, supports: [] }),
              setSupports: async () => [],
            },
          },
        },
        transportSource: () => undefined,
        saveRoutePref: async () => undefined,
        saveTransportPref: async () => undefined,
      },
      confirm() {}, subscribe: () => () => {},
    }).render(el, { params: { group: 'account' }, navigate() {}, back: () => false })
    await new Promise((r) => setTimeout(r, 20))
    expectCovered(el)
  })
  it('播放中的设置抽屉', () => {
    const stage = host()
    mountSettingsDrawer(services(), stage, settings()).open()
    expectCovered(stage)
  })
  it('内置对话框（带说话人与语音）与选项（含不可选的提示）', async () => {
    const surface = host()
    const ctx = new Context()
    ctx.provide('input:route', standardInputRoute)
    ctx.provide('platform:host', { surface: () => surface })
    ctx.provide('text:view', { speed: () => 0, render: async (text: unknown, target: Element) => { target.textContent = String(text) } })
    ctx.provide('i18n:runtime', { subscribe: () => () => {} })
    const renderers = builtinRenderers(ctx)
    const stop = new AbortController()
    void renderers.dialog.say({ speaker: '甲', text: '台词', voice: 'assets/demo/voice/a.ogg' }, stop.signal).catch(() => {})
    await new Promise((r) => setTimeout(r, 30))
    expectCovered(surface)
    stop.abort()
    const pick = new AbortController()
    void renderers.choice.choose({ prompt: '去哪', options: [{ text: '左', enabled: true }, { text: '锁', enabled: false, hint: '需要钥匙' }] }, pick.signal).catch(() => {})
    await new Promise((r) => setTimeout(r, 30))
    expectCovered(surface)
    pick.abort()
  })
  it('内置历史面板（台词、旁白、语音重播、空状态）', async () => {
    const el = host()
    const ctx = new Context()
    ctx.provide('text:view', { render: async (text: unknown, target: Element) => { target.textContent = String(text) } })
    ctx.provide('i18n:runtime', { subscribe: () => () => {} })
    const log = new HistoryLog()
    log.push({ at: { graph: 'demo:a', node: 'n', pc: 0 }, line: { text: '旁白' } })
    log.push({ at: { graph: 'demo:a', node: 'n', pc: 1 }, line: { speaker: '甲', text: '台词', voice: 'assets/demo/voice/a.ogg' } })
    builtinHistoryView(ctx, log).render(el, { close() {} })
    await new Promise((r) => setTimeout(r, 30))
    expectCovered(el)
    const empty = host()
    builtinHistoryView(ctx, new HistoryLog()).render(empty, { close() {} })
    await new Promise((r) => setTimeout(r, 30))
    expectCovered(empty)
  })
  it('在线中心弹窗（活动与公告／邮箱／社交与名片三页签全皮肤覆盖）', async () => {
    const el = host()
    const mountModal = (title: string, bodyNode: Node, actions: (close: () => void) => Node[], opts?: { className?: string }) => {
      const dialog = document.createElement('div')
      dialog.className = opts?.className ? `modal ${opts.className}` : 'modal'
      dialog.setAttribute('data-skin', 'modal.frame')
      const head = document.createElement('div')
      head.className = 'modal-head'
      head.setAttribute('data-skin', 'modal.head')
      const h2 = document.createElement('h2')
      h2.className = 'modal-title'
      h2.setAttribute('data-skin', 'modal.title')
      h2.textContent = title
      head.append(h2)
      const body = document.createElement('div')
      body.className = 'modal-body'
      body.setAttribute('data-skin', 'modal.body')
      body.append(bodyNode)
      const foot = document.createElement('div')
      foot.className = 'modal-foot'
      foot.setAttribute('data-skin', 'modal.foot')
      foot.append(...actions(() => mask.remove()))
      dialog.append(head, body, foot)
      const mask = document.createElement('div')
      mask.className = 'modal-mask'
      mask.setAttribute('data-skin', 'modal.mask')
      mask.append(dialog)
      el.append(mask)
      return () => mask.remove()
    }
    const stubControl: Parameters<typeof openOnlineHubModal>[0]['online'] = {
      session: async () => ({ authenticated: true, accountId: 'uid-99', displayName: '织叙旅人', vaultIsolation: 'host-native', updatedAt: 1 }),
      realnameStatus: async () => ({ status: 'verified' }),
      routes: async () => [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid' }],
      activeRoute: async () => ({
        activeRouteId: 'main',
        activeBaseUrl: 'https://api.example.invalid',
        routes: [{ id: 'main', label: '主线路', baseUrl: 'https://api.example.invalid' }],
        activeTransport: 'builtin',
        vaultIsolation: 'host-native',
        protocolVersion: 1,
      }),
      login: async () => ({ authenticated: true, accountId: 'uid-99', vaultIsolation: 'host-native', updatedAt: 1 }),
      logout: async () => ({ authenticated: false, vaultIsolation: 'host-native', updatedAt: 2 }),
      refresh: async () => ({ authenticated: true, accountId: 'uid-99', vaultIsolation: 'host-native', updatedAt: 3 }),
      issueTransfer: async () => ({ transferCode: 'T', expiresAt: 10 }),
      redeemTransfer: async () => ({ authenticated: true, accountId: 'uid-99', vaultIsolation: 'host-native', updatedAt: 4 }),
      submitRealname: async () => ({ status: 'verified' }),
      selectRoute: async () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
      setCustomRoute: async () => ({ activeRouteId: 'custom', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
      setRoutes: () => ({ activeRouteId: 'main', activeBaseUrl: 'https://api.example.invalid', routes: [], activeTransport: 'builtin', vaultIsolation: 'host-native', protocolVersion: 1 }),
      transports: () => [{ name: 'builtin', label: '内置', builtin: true, supportsAccount: true }],
      pickedTransport: () => undefined,
      activeTransport: () => 'builtin',
      selectTransport() {},
      restoreTransport() {},
      subscribe: () => () => {},
      hotfix: {
        status: async () => ({ phase: 'idle', pendingCount: 0, completedCount: 0, failedCount: 0, forbiddenCount: 0, tasks: [] }),
        manifest: async () => undefined,
        tasks: async () => [],
        check: async () => ({ phase: 'complete', pendingCount: 0, completedCount: 0, failedCount: 0, forbiddenCount: 0, tasks: [] }),
        apply: async () => ({ applied: [], skipped: [], failed: [] }),
        cancel: async () => {},
        retry: async () => ({ applied: [], skipped: [], failed: [] }),
        redownload: async () => ({ applied: [], skipped: [], failed: [] }),
        verify: async () => ({ applied: [], skipped: [], failed: [] }),
        syncSigningList: async () => ({ updated: false }),
      },
      liveops: {
        schedule: {
          events: async () => [{ id: 'ev-1', title: '限时活动', summary: '活动说明', startAt: 1000, endAt: 2_000_000_000_000, status: 'active' }],
          activeEvents: async () => [],
          announcements: async () => [{ id: 'ann-1', title: '维护公告', body: '公告正文', publishedAt: 1000, pinned: true, read: false }],
          status: async () => ({
            syncedAt: 1000,
            events: [{ id: 'ev-1', title: '限时活动', summary: '活动说明', startAt: 1000, endAt: 2_000_000_000_000, status: 'active' }],
            announcements: [{ id: 'ann-1', title: '维护公告', body: '公告正文', publishedAt: 1000, pinned: true, read: false }],
          }),
          refresh: async () => ({ events: [], announcements: [] }),
          markAnnouncementRead: async () => true,
        },
        mail: {
          list: async () => ({
            total: 1,
            unreadCount: 1,
            unclaimedCount: 1,
            items: [{
              mailId: 'm-1',
              title: '欢迎补给',
              body: '附赠道具',
              sender: '运营组',
              sentAt: 1000,
              read: false,
              claimed: false,
              attachments: [{ itemId: 'gem', kind: 'currency', amount: 10, label: '结晶' }],
            }],
          }),
          unreadCount: async () => 1,
          refresh: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
          markRead: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
          claim: async () => ({ claimedIds: ['m-1'], attachments: [], idempotencyKey: 'k' }),
          claimAll: async () => ({ claimedIds: [], attachments: [], idempotencyKey: 'k' }),
          deleteRead: async () => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] }),
        },
      },
      social: {
        friends: {
          list: async () => ({
            friends: [{ accountId: 'f-1', displayName: '好友甲', addedAt: 1000, supports: [{ slotIndex: 0, unitId: 'demo.hero', label: '主力' }] }],
            incoming: [{ requestId: 'r-1', direction: 'incoming', accountId: 'u-2', displayName: '来信旅人', message: '加个好友', createdAt: 1000 }],
            outgoing: [{ requestId: 'r-2', direction: 'outgoing', accountId: 'u-3', displayName: '去信旅人', createdAt: 1000 }],
            blocked: [{ accountId: 'b-1', displayName: '屏蔽者', blockedAt: 1000 }],
          }),
          requests: async () => ({ incoming: [], outgoing: [] }),
          blocked: async () => [],
          refresh: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
          search: async () => [{ accountId: 'u-4', displayName: '检索旅人', bio: '简介', updatedAt: 1000, supports: [] }],
          sendRequest: async () => undefined,
          respondRequest: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
          removeFriend: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
          block: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
          unblock: async () => ({ friends: [], incoming: [], outgoing: [], blocked: [] }),
        },
        profile: {
          mine: async () => ({ accountId: 'uid-99', displayName: '织叙旅人', bio: '签名', updatedAt: 1000, supports: [{ slotIndex: 0, unitId: 'demo.hero', label: '主力' }] }),
          get: async () => undefined,
          supports: async () => [],
          refresh: async () => undefined,
          updateProfile: async () => ({ accountId: 'uid-99', displayName: '织叙旅人', updatedAt: 1000, supports: [] }),
          setSupports: async () => [],
        },
      },
    }
    await openOnlineHubModal({ online: stubControl, openModal: mountModal, addLog() {} }, 'liveops')
    expectCovered(el)
    ;(el.querySelector('[data-skin="online-hub.tab.mail"]') as HTMLButtonElement).click()
    await new Promise((r) => setTimeout(r, 15))
    expectCovered(el)
    ;(el.querySelector('[data-skin="online-hub.tab.social"]') as HTMLButtonElement).click()
    await new Promise((r) => setTimeout(r, 15))
    const searchInput = el.querySelector('[data-skin="online-hub.social.search-input"]') as HTMLInputElement
    searchInput.value = '旅人'
    ;(el.querySelector('[data-skin="online-hub.social.search-btn"]') as HTMLButtonElement).click()
    await new Promise((r) => setTimeout(r, 30))
    expectCovered(el)
  })
})
