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
})
