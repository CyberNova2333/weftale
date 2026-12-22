// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置外壳（设计文稿 §24 Platform 交付，附录 D Q40／Q41；agy 设计稿 01／02／04／05，Phase 0 已放行）。
// 由 boot 挂载并交给它装卸载控制面（L11）；它不是根插件、不进 ctx，扩展单元拿不到它。
// 外壳不判断运行环境：选包方式、宿主档位都由 boot 交入。
import './shell.css'
import './playback.css'
import './translate.css'
import type { Context } from 'cordis'
import { mountPlayback, type StoryNavigation } from './playback'
import { homeScreen } from './home'
import { settingsScreen, type Theme } from './settings-screen'
import type { SkinEngine } from './skin-engine'
import type { SkinEntry } from '../shared/skin'
import { mountScreenHost, type ScreenHost } from './screen-host'
import { createDayNightMini } from './day-night-mini'
import './screens.css'
import './battle.css'
import './explore.css'
import './growth.css'
import './collection.css'
import type { mountTranslateBoard } from './translate'
import { STORY_INPUT_EVENT, isEditing, readInput, repeatedActivation, standardInputRoute, type InputSignal, type InputRoute, type MultiTouchGesture } from '../shared/input-route'
import { createStoryKeyboard } from './story-keyboard'
import { createInputSchemePreference } from './input-scheme'
import { createHostBackendPreference } from './host-backend'
import { createOnlinePreference } from './online-pref'
import type { StoryKeys } from '../shared/story-keys'
import { bindStoryTouchGestures } from './touch-gestures'
import { bindStandardGamepad } from './gamepad'
import { h, replace } from '../shared/dom'
import { formatTime } from '../shared/format'
import { GENERIC_MESSAGES, type PendingCode, type RejectCode } from '../shared/codes'
import type { BuildChannel } from '../shared/rpm'
import type { HostTier } from '../shared/host-types'
import type { KernelControl } from '../core/kernel/index'
import type { TranslateControl } from '../core/translate/index'
import type { HotfixStatusSnapshot, OnlineControl } from '../core/online/index'
import type { SaveAutoQuickControl, SaveCloudControl, SaveGcControl } from '../core/save/index'
import type { LoadOutcome, PackSourceRef, ReportEntry } from '../core/kernel/loader'
import { openGcModal } from './gc-modal'
import type { CloudUiDeps } from './cloud-modal'
import type { TrustFrame } from '../host/shared/trust-frame'
import { renderDock, renderSlot, type SlotModel } from './overlay'
import type { HostBackendCandidate, NavigatorService, ScreenEntry } from '../core/platform/index'
import type { FlowService } from '../core/scriptplay/index'
import type { I18nService, TextViewService } from '../core/text/index'

declare const __ADV_PROFILE_SKINS__: boolean
declare const __ADV_PROFILE_ONLINE__: boolean
declare const __ADV_PROFILE_CLOUD_SAVE__: boolean
declare const __ADV_PROFILE_TRANSLATION__: boolean

const SKINS_ENABLED = typeof __ADV_PROFILE_SKINS__ !== 'undefined' ? __ADV_PROFILE_SKINS__ : true
const ONLINE_ENABLED = typeof __ADV_PROFILE_ONLINE__ !== 'undefined' ? __ADV_PROFILE_ONLINE__ : true
const CLOUD_SAVE_ENABLED = typeof __ADV_PROFILE_CLOUD_SAVE__ !== 'undefined' ? __ADV_PROFILE_CLOUD_SAVE__ : true
const TRANSLATION_ENABLED = typeof __ADV_PROFILE_TRANSLATION__ !== 'undefined' ? __ADV_PROFILE_TRANSLATION__ : true

export interface PackChoice {
  label: string
  open(): Promise<PackSourceRef>
}

/** 由 boot 按运行环境提供的选包方式；外壳只调用。 */
export interface PackPicker {
  /** 弹出选择器；用户取消返回 null。须在点击事件里同步调用，以保留用户激活。 */
  pick(form: 'directory' | 'zip'): Promise<{ label: string; ref: PackSourceRef } | null>
  /** 宿主固定目录中的包（Tauri 的 packs/）；不支持时缺省。 */
  list?(): Promise<PackChoice[]>
}

export interface ShellAttach {
  /** 仅编辑器入口构建并传入的内置草稿面板。 */
  editorDraftPanel?: HTMLElement & { setActive(active: boolean): void }
  context: Context
  control: KernelControl
  trust: TrustFrame
  build: { buildId: string; channel: BuildChannel }
  tier: HostTier
  picker: PackPicker
  /** §20 孤儿清理封闭控制面（仅 boot 传入，不进入 ctx）。 */
  gc?: SaveGcControl
  /** §28 云存档控制面（仅 boot 传入，关闭 cloudSave 时为 undefined）。 */
  cloud?: SaveCloudControl
  /** 本地跨端存档包导出／导入控制面（独立于云同步开关，关闭 cloudSave 时仍可用于本地换机互通）。 */
  saveBundle?: SaveCloudControl
  /** Q125 自动与快速存档控制面（仅 boot 传入，不进入 ctx）。 */
  autoQuick?: SaveAutoQuickControl
  /** §29 Phase 5 Online 线路、传输与账号封闭控制面（仅 boot 传入，不进入 ctx）。 */
  online?: OnlineControl
  /** 本次在线翻译的封闭控制面，仅由 boot 交入。 */
  translation?: TranslateControl
}

export interface Shell {
  storyKeys(): StoryKeys
  surface: HTMLElement
  /** 内置界面（core:home 等，Q74、Q86）：由 boot 交给 Platform 以内置条目登记，画法在外壳。 */
  screens: ReadonlyArray<{ readonly name: string; readonly entry: ScreenEntry }>
  setOfflineStatus(status: string): void
  setBootState(state: string, detail?: string): void
  attach(a: ShellAttach): void
  /** BS1–BS3：在全部扩展装载及首帧绘制完成后触发 boot:settled 后台巡检。 */
  settle?(): void
  /** 撤销外壳已安装的监听器与手柄轮询并摘除根节点（可重复调用）。 */
  dispose(): void
}

const THEME_KEY = 'adv.shell.theme'
const SCALE_KEY = 'adv.shell.scale'
const SCALES = [90, 100, 110, 125]
/** 用户为各界面选用的实现（Q86、Q88）：界面名 → 实现名；「跟随默认」即不记。 */
const SCREENS_KEY = 'adv.shell.screens'
/** 用户选定的界面语言（Q88）；不记即「跟随系统」。 */
const LANGUAGE_KEY = 'adv.shell.language'
/** 用户选用的皮肤名（Q74、Q92）：不记即套用内置包的默认皮肤，记空串即显式选「内置样式（不换皮）」。 */
const SKIN_KEY = 'adv.shell.skin'
const LANGUAGE_TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/
const LANG_FILE = /^assets\/[^/]+\/lang\/([^/]+)\.json$/
const LOG_LIMIT = 300
const TIER_LABEL: Readonly<Record<HostTier, string>> = { web: '网页', 'tauri-desktop': 'Tauri 桌面', 'tauri-mobile': 'Tauri 移动' }
const KIND_LABEL: Readonly<Record<string, string>> = { datapack: '数据包', resourcepack: '资源包', plugin: '插件', mod: 'Mod' }

const message = (code: string): string => GENERIC_MESSAGES[code as RejectCode | PendingCode] ?? '未知原因'
const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const store = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // 存不了只影响下次启动的偏好
  }
}
const unstore = (key: string) => {
  try {
    localStorage.removeItem(key)
  } catch {
    // 同上
  }
}
/** 读记下的界面实现选择：只收「界面名 → 实现名」的字符串表，其余丢弃（写法由 ScreenSlot.restore 再核对）。 */
const storedPicks = (): Record<string, string> => {
  try {
    const raw: unknown = JSON.parse(stored(SCREENS_KEY) ?? '{}')
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'))
  } catch {
    return {}
  }
}

export function mountShell(
  host: HTMLElement,
  storyKeyboard = createStoryKeyboard(),
  inputScheme = createInputSchemePreference(),
  hostBackend = createHostBackendPreference(),
  onlinePref = createOnlinePreference(),
): Shell {
  let theme: Theme = stored(THEME_KEY) === 'dark'
    ? 'dark'
    : (stored(THEME_KEY) === 'light'
      ? 'light'
      : ((typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light'))
  let scale = Number(stored(SCALE_KEY)) || 100
  if (Number.isNaN(scale) || scale < 50 || scale > 200) scale = 100
  let offlineStatus = ''
  let onlineRouteLabel = '离线'
  let onlineHasRoute = false
  let onlineMailUnread = 0
  let routeBadgeGen = 0
  let hotfixStateGen = 0
  let mailUnreadGen = 0
  let hotfixStatus: HotfixStatusSnapshot | undefined
  let hotfixPreviousPercent: number | undefined
  let hotfixBusy = false
  let bootState = 'verifying'
  let attached: ShellAttach | undefined
  let adjudicating = false
  let importing = 0
  let seq = 0
  const tasks: SlotModel[] = []
  const log: Array<{ at: number; text: string; error?: boolean }> = []
  let seenObservations = 0
  const seenDeprecatedKeys = new Set<string>()
  const formatDeprecatedAudit = (r: ReportEntry) =>
    `审计（已弃用实现位）：${r.unitId} 注册了 ${r.target ?? ''}${r.deprecatedSince ? `（自 ${r.deprecatedSince} 起弃用）` : ''}${r.replacedBy ? `，建议迁移至 ${r.replacedBy}` : ''}`
  const syncDeprecatedAudits = (entries: readonly ReportEntry[]) => {
    for (const r of entries) {
      if (r.code !== 'AUDIT_DEPRECATED_SLOT') continue
      const k = `${r.at}:${r.unitId}:${r.target ?? ''}:${r.action ?? ''}`
      if (seenDeprecatedKeys.has(k)) continue
      seenDeprecatedKeys.add(k)
      addLog(formatDeprecatedAudit(r))
    }
  }
  let expired = false
  let playback: ReturnType<typeof mountPlayback> | undefined
  let translateBoard: ReturnType<typeof mountTranslateBoard> | undefined
  let screenHost: ScreenHost | undefined
  // 内置主页等界面在单元装卸、语言切换后重画
  const screenListeners = new Set<() => void>()
  const screensChanged = () => {
    for (const listener of [...screenListeners]) listener()
    skins?.place()
  }

  const addLog = (text: string, error = false) => {
    log.push({ at: Date.now(), text, error })
    if (log.length > LOG_LIMIT) log.splice(0, log.length - LOG_LIMIT)
    renderTopbar()
  }

  // —— 骨架 ——
  const topbar = h('div', { class: 'topbar', role: 'toolbar', 'aria-label': '外壳操作', 'data-skin': 'shell.topbar' })
  const meta = h('dl', { class: 'meta-list' })
  const left = h('aside', { class: 'pane-left', 'data-skin': 'shell.pane.left' })
  const phase = h('div', { class: 'phase', 'aria-live': 'polite', 'data-skin': 'shell.phase' })
  const hotfixBar = h('div', { class: 'hotfix-bar', 'data-skin': 'hotfix.bar' })
  const slots = h('ul', { class: 'slots', 'data-skin': 'shell.slots' })
  const dock = h('div', { class: 'dock', 'data-skin': 'dock.frame' })
  const footer = h('div', { class: 'footer', 'data-skin': 'shell.footer' })
  // 界面容器（Q74）：core:home、core:settings 等挂在这里；栈底之上的界面左上角有返回胶囊（Phase 3 设计稿 03 §3.1）
  const screenBar = h('div', { class: 'screen-bar', hidden: true })
  const screenArea = h('section', { class: 'screen-area', 'aria-label': '界面' })
  const main = h('main', { class: 'main' }, h('div', { class: 'card', 'data-skin': 'shell.card' }, left, h('section', { class: 'pane-right', 'data-skin': 'shell.pane.right' }, phase, screenBar, screenArea, hotfixBar, slots, dock)))
  const surface = h('section', { class: 'playback-stage', hidden: true, 'aria-label': '剧本播放区', 'data-skin': 'playback.stage' })
  // core:story 的容器（播放区即其容器，Q74）：演出与对话框照旧画在播放区里，这个空容器只供界面容器撤换
  const storyArea = h('div', { class: 'story-area', hidden: true })
  surface.append(storyArea)
  const shell = h('div', { class: 'app-shell', 'data-skin': 'shell.frame' },
    topbar,
    main, surface,
    footer)
  const modalLayer = h('div', {})
  const root = h('div', { id: 'adv-shell' }, shell, modalLayer)
  host.prepend(root)

  const applyTheme = () => {
    document.documentElement.classList.toggle('theme-dark', theme === 'dark')
    void attached?.trust.ui.setTheme(theme).catch(() => addLog('信任页未能切换主题', true))
  }
  const applyScale = () => {
    shell.style.setProperty('zoom', String(scale / 100))
  }
  const onVisibility = () => root.classList.toggle('perf-frozen', document.hidden)
  document.addEventListener('visibilitychange', onVisibility)
  const colorScheme = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : undefined
  const onColorScheme = (e: MediaQueryListEvent) => { setTheme(e.matches ? 'dark' : 'light') }
  colorScheme?.addEventListener('change', onColorScheme)

  // —— 常规模态层（Layer 2） ——
  const modals: Array<{ mask: HTMLElement; close: () => void }> = []
  const activeRoute = (): InputRoute => (attached ? attached.context.get('input:route') as InputRoute | undefined : undefined) ?? standardInputRoute
  // 启动期间也能关闭日志等弹窗；就绪后由 Cordis 上的 Platform 服务解释动作。
  const isBack = (event: Event) => {
    const route = screenHost?.current()?.name === 'core:story' && !isEditing(event.target) ? activeRoute() : standardInputRoute
    return readInput(route, event.type === 'click' ? 'back' : 'control', event)?.type === 'back'
  }
  const trustVisible = () => adjudicating || root.inert || attached?.trust.element?.hasAttribute('data-adv-trust-active') === true
  // bare：不画标题栏与按钮行，容器整个交给调用方画（history:view@1，Q65）；遮罩、焦点与 Esc 仍归外壳
  const openModal = (title: string, body: Node, actions: (close: () => void) => Node[] = (close) => [h('button', { class: 'btn', type: 'button', 'data-skin': 'modal.button.close', onclick: (ev: Event) => { if (isBack(ev)) close() } }, '关闭')], options: { className?: string; onClose?: () => void; bare?: boolean } = {}) => {
    const opener = document.activeElement as HTMLElement | null
    const close = () => {
      const index = modals.findIndex((entry) => entry.mask === mask)
      if (index < 0) return
      touch.cancel()
      modals.splice(index, 1)
      options.onClose?.()
      document.removeEventListener('keydown', handleKey, true)
      mask.remove()
      shell.inert = modals.length > 0
      if (modals.length) modals[modals.length - 1]!.mask.inert = false
      if (opener?.isConnected && !opener.closest('[inert]')) opener.focus()
      gamepad.sync()
    }
    const foot = h('div', { class: 'modal-foot', 'data-skin': 'modal.foot' }, ...(options.bare ? [] : actions(close)))
    const handleKey = (ev: KeyboardEvent) => {
      if (trustVisible() || modals[modals.length - 1]?.mask !== mask) return
      if (repeatedActivation(ev) && (ev.target as Element)?.closest?.('button')) { ev.preventDefault(); return }
      if (isBack(ev)) { ev.preventDefault(); ev.stopImmediatePropagation(); close(); return }
      if (ev.key === 'Tab') {
        const targets = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, input, select, [tabindex="0"]')].filter((item) => !item.closest('[hidden]'))
        if (!targets.length) return
        const index = targets.indexOf(document.activeElement as HTMLElement)
        if (ev.shiftKey && index <= 0) { ev.preventDefault(); targets[targets.length - 1]!.focus() }
        else if (!ev.shiftKey && (index < 0 || index === targets.length - 1)) { ev.preventDefault(); targets[0]!.focus() }
      }
    }
    const dialog = options.bare
      ? h('div', { class: `modal modal-bare ${options.className ?? ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, 'data-skin': 'modal.frame' }, body)
      : h('div', {
        class: options.className ? `modal ${options.className}` : 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, 'data-skin': 'modal.frame',
      }, h('div', { class: 'modal-head', 'data-skin': 'modal.head' }, h('h2', { class: 'modal-title', 'data-skin': 'modal.title' }, title)), h('div', { class: 'modal-body', 'data-skin': 'modal.body' }, body), foot)
    const mask = h('div', { class: 'modal-mask', 'data-skin': 'modal.mask', onclick: (ev: Event) => { if (!adjudicating && modals.at(-1)?.mask === mask && ev.target === mask && isBack(ev)) close() } }, dialog)
    for (const modal of modals) modal.mask.inert = true
    touch.cancel()
    modals.push({ mask, close })
    shell.inert = true
    document.addEventListener('keydown', handleKey, true)
    modalLayer.appendChild(mask)
    foot.querySelector('button')?.focus()
    return close
  }

  const showLog = () => {
    const a = attached
    const report = a?.control.report() ?? []
    const deprecatedAudits = report.filter((r) => r.code === 'AUDIT_DEPRECATED_SLOT')
    const items = log.slice().reverse().map((e) => h('li', { 'data-skin': 'shell.log.entry' }, h('time', {}, formatTime(e.at) ?? ''), h('span', { class: e.error ? 'err' : '' }, e.text)))
    openModal(`运行日志（最近 ${LOG_LIMIT} 条）`, h('div', {},
      // 审计记录（Q98／TBD 20：trusted 写边与已弃用实现位注册）不是拒绝，分开计
      a && h('p', { class: 'note' }, `准入拒绝 ${report.filter((r) => !r.code.startsWith('AUDIT_')).length} 条 · 审计记录 ${report.filter((r) => r.code.startsWith('AUDIT_')).length} 条 · 观测记录 ${a.control.observations().length} 条（观测只是留痕，不代表已阻止）`),
      deprecatedAudits.length
        ? h('ul', { class: 'log-list', 'aria-label': '已弃用实现位审计' },
          ...deprecatedAudits.slice().reverse().map((r) => h('li', { 'data-skin': 'shell.log.entry' }, h('time', {}, formatTime(r.at) ?? ''), h('span', {}, formatDeprecatedAudit(r)))))
        : undefined,
      items.length ? h('ul', { class: 'log-list' }, ...items) : h('p', { class: 'note' }, '暂无日志')))
  }

  const startImport = (label: string, ref: PackSourceRef, owner = attached) => {
    const a = owner
    if (!a || disposed || attached !== a) return
    const key = `import-${++seq}`
    tasks.unshift({ key, name: label, state: 'verifying', meta: '扩展单元', detail: '正在解析清单并核验' })
    importing++
    addLog(`开始装载：${label}`)
    render()
    a.control.load(ref).then(
      (outcomes) => finishImport(key, label, outcomes, a),
      () => finishImport(key, label, [{ status: 'rejected', code: 'GUARD_INDETERMINATE' }], a),
    )
  }

  const finishImport = (key: string, label: string, outcomes: LoadOutcome[], owner: ShellAttach) => {
    if (disposed || attached !== owner) return
    importing--
    const at = tasks.findIndex((t) => t.key === key)
    const units = owner.control.units() ?? []
    // 装载成功的单元出现在下方的已装载列表里；任务槽只留下被拒的结果
    const results: SlotModel[] = []
    outcomes.forEach((o, i) => {
      if (o.status === 'loaded') {
        const info = units.find((u) => u.id === o.id)
        addLog(`已装载：${info?.name ?? o.id}（${KIND_LABEL[o.kind] ?? o.kind}）`)
        return
      }
      addLog(`拒绝装载：${o.id ?? label}（${o.code}：${message(o.code)}）`, true)
      results.push({ key: `${key}-${i}`, name: o.id ?? label, state: 'error-fatal', meta: '未装载', detail: `${o.code}：${message(o.code)}` })
    })
    if (at >= 0) tasks.splice(at, 1, ...results)
    render()
  }

  const showImport = () => {
    const a = attached
    if (!a) return
    const list = h('div', {})
    let modalClosed = false
    const close = openModal('离线导入扩展单元', h('div', {},
      h('p', { class: 'note' }, '选择一个包目录或 ZIP 文件。每个单元都会先经准入判定；需要你确认时会弹出独立的信任页。'),
      list), (closeModal) => [
      h('button', { class: 'btn', type: 'button', 'data-skin': 'modal.button.cancel', onclick: closeModal }, '取消'),
      h('button', { class: 'btn', type: 'button', 'data-skin': 'modal.button.pick-zip', onclick: () => pick('zip', closeModal) }, '选择 ZIP 文件…'),
      h('button', { class: 'btn primary', type: 'button', 'data-skin': 'modal.button.pick-directory', onclick: () => pick('directory', closeModal) }, '选择目录…'),
    ], { onClose: () => { modalClosed = true } })
    function pick(form: 'directory' | 'zip', closeModal: () => void) {
      a!.picker.pick(form).then((picked) => {
        if (disposed || attached !== a || modalClosed || !picked) return
        closeModal()
        startImport(picked.label, picked.ref)
      }, (e: unknown) => {
        if (disposed || attached !== a || modalClosed) return
        replace(list, h('p', { class: 'note' }, `无法打开选择器：${e instanceof Error ? e.message : '当前平台不支持'}`))
      })
    }
    if (a.picker.list) {
      replace(list, h('p', { class: 'note' }, '正在读取已保存的包…'))
      a.picker.list().then((choices) => {
        if (disposed || attached !== a || modalClosed) return
        replace(list, choices.length === 0
          ? h('p', { class: 'note' }, '没有已保存的包。')
          : h('ul', { class: 'pack-list' }, ...choices.map((c) => h('li', {},
            h('span', {}, c.label),
            h('button', {
              class: 'btn', type: 'button', 'data-skin': 'import.pack.button',
              onclick: () => {
                close()
                c.open().then(
                  (ref) => {
                    if (disposed || attached !== a) return
                    startImport(c.label, ref, a)
                  },
                  () => {
                    if (!disposed && attached === a) addLog(`无法打开：${c.label}`, true)
                  },
                )
              },
            }, '装载')))))
      }, () => {
        if (disposed || attached !== a || modalClosed) return
        replace(list, h('p', { class: 'note' }, '读取应用数据目录失败。'))
      })
    }
  }

  // —— 导航（Q73、Q74、Q84、Q89） ——
  const navigator = () => attached?.context.get('ui:navigator') as NavigatorService | undefined
  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
  const reportScreenError = (error: unknown) => {
    addLog(`界面未能打开：${errorText(error)}`, true)
    openModal('界面未能打开', h('p', {}, errorText(error)))
  }
  const storyNavigation: StoryNavigation = {
    open(params) {
      try {
        navigator()?.open('core:story', params)
      } catch (error) {
        reportScreenError(error)
      }
    },
    active: () => screenHost?.current()?.name === 'core:story',
    leave() {
      if (screenHost?.current()?.name === 'core:story') navigator()?.back()
    },
  }
  /** 栈底之上、剧情之外的界面显示返回胶囊（栈底与剧情里没有：剧情经菜单「返回主页」退出）。 */
  const renderScreenBar = () => {
    const current = screenHost?.current()
    // 剧情与战斗里没有返回胶囊：剧情经菜单「返回主页」退出，战斗打完点「继续」退回（Q96）
    const show = !!screenHost && !screenHost.atBottom() && current?.name !== 'core:story' && current?.name !== 'core:battle'
    screenBar.hidden = !show
    replace(screenBar, show && h('button', { class: 'capsule nav-back', type: 'button', 'data-skin': 'navigator.back', onclick: (ev: Event) => { if (isBack(ev)) navigator()?.back() } }, '← 返回'))
  }
  // 返回键（Esc；Android 物理返回键由宿主合成同一个 Esc）：模态层先关自身（各自在捕获阶段处理）；剧情里由对话框与菜单处理（Q69）；
  // 其余界面在栈底之上即退栈，栈底静默吸收（Q84）
  // 准入裁决或信任管理页显示期间外壳整体 inert，真实按键落在信任页里；落到外壳文档的 Esc（Android 返回键合成的那次）
  // 在这里截住、转给信任页，效果同在信任页里按 Esc（裁决页即拒绝、管理页即关闭，Q95），底下的剧情、菜单与导航栈不动
  const onTrustBackKey = (ev: KeyboardEvent) => {
    if (!trustVisible()) return
    const systemBack = readInput(standardInputRoute, 'control', ev)?.type === 'back'
    if (!systemBack) {
      if (ev.target instanceof Node && root.contains(ev.target)) ev.stopImmediatePropagation()
      return
    }
    ev.preventDefault()
    ev.stopImmediatePropagation()
    attached?.trust.ui.back().catch((error: unknown) => addLog(`返回键未能转给信任页：${error instanceof Error ? error.message : String(error)}`, true))
  }
  const onDrawerKey = (ev: KeyboardEvent) => {
    if (ev.defaultPrevented || !root.isConnected || trustVisible() || modals.length || !storyNavigation.active() || !playback?.topDrawer()) return
    if (isBack(ev)) {
      ev.preventDefault()
      ev.stopImmediatePropagation()
      playback.closeTopDrawer()
    } else if (ev.target instanceof Node && surface.contains(ev.target) && !(ev.target instanceof Element && ev.target.closest('.settings-drawer, .degrade-drawer'))) {
      ev.stopImmediatePropagation()
      ev.preventDefault()
    }
  }
  const onScreenBackKey = (ev: KeyboardEvent) => {
    if (trustVisible() || !screenHost || modals.length > 0 || !isBack(ev)) return
    // 剧情里由对话框与菜单处理；战斗里由战斗界面开关菜单、不退出战斗（Q96）
    if (screenHost.current()?.name === 'core:story' || screenHost.current()?.name === 'core:battle') return
    ev.preventDefault()
    if (!screenHost.atBottom()) navigator()?.back()
  }
  document.addEventListener('keydown', onTrustBackKey, true)
  document.addEventListener('keydown', onDrawerKey, true)
  document.addEventListener('keydown', onScreenBackKey)

  // 一次外壳输入只投递给最上层。双指轻点与手柄返回优先处理顶层弹窗和抽屉；
  // 其余五项剧情多指手势仅在纯剧情台词态（无弹窗、无抽屉、非选项、非信任页、非编辑区）投递。
  const STORY_ONLY_GESTURES: ReadonlySet<string> = new Set([
    'three-finger-tap',
    'two-finger-long-press',
    'two-finger-swipe-up',
    'two-finger-swipe-down',
    'two-finger-swipe-right',
  ])
  function deliver(signal: Extract<InputSignal, { type: 'gamepad' | MultiTouchGesture }>) {
    if (!root.isConnected || trustVisible()) return
    const modal = modals.at(-1)
    if (modal || playback?.topDrawer()) {
      if (STORY_ONLY_GESTURES.has(signal.type)) return
      const route = storyNavigation.active() ? activeRoute() : standardInputRoute
      if (route.resolve('control', signal)?.type === 'back') {
        if (modal) modal.close()
        else { playback?.closeTopDrawer(); gamepad.sync() }
      }
      return
    }
    if (screenHost?.current()?.name === 'core:battle' && signal.type === 'gamepad' && standardInputRoute.resolve('control', signal)?.type === 'back') {
      document.dispatchEvent(new CustomEvent(STORY_INPUT_EVENT, { detail: signal, cancelable: true }))
      return
    }
    if (storyNavigation.active() && !surface.hidden && !surface.closest('[inert], [hidden]')) {
      if (STORY_ONLY_GESTURES.has(signal.type) && surface.querySelector('.adv-choice-view')) return
      surface.dispatchEvent(new CustomEvent(STORY_INPUT_EVENT, { detail: signal, cancelable: true }))
    }
  }
  const gamepad = bindStandardGamepad({ isBlocked: trustVisible, onButton: button => deliver({ type: 'gamepad', button }) })
  const touch = bindStoryTouchGestures(root, target => {
    if (!storyNavigation.active() || trustVisible() || isEditing(target)) return
    const modal = modals.at(-1)?.mask
    if (modal) return modal.contains(target) ? modal : undefined
    if (!surface.hidden && !surface.closest('[inert], [hidden]') && surface.contains(target)) return playback?.topDrawer() ?? surface
  }, gesture => deliver({ type: gesture }))
  const attachCleanups: Array<() => void> = []
  let disposed = false

  // 内置主页（Q74、Q84）：由 boot 交给 Platform 以内置条目登记
  const home = homeScreen({
    flow: () => attached?.context.get('script:flow') as FlowService | undefined,
    text: () => attached?.context.get('text:view') as TextViewService | undefined,
    chapterSources(ids) {
      const a = attached
      if (!a) return []
      return [...new Set(ids.flatMap((id) => a.control.registrySources('script:chapters', id).map((s) => s.name)))]
    },
    subscribe(listener) {
      screenListeners.add(listener)
      return () => void screenListeners.delete(listener)
    },
    openSaves: () => playback?.showSaves(),
    openImport: () => showImport(),
    openTrust: () => { void attached?.trust.ui.manage().catch(() => addLog('信任页未能打开撤销入口', true)) },
    report: reportScreenError,
  })

  // 界面实现位（Q74）：外壳持控制面，代用户选择、长期保存选择（Q86、Q88）
  interface ScreenSlotView {
    resolve(screen: string): { name: string; impl: ScreenEntry; builtin: boolean } | undefined
    candidates(screen: string): Array<{ name: string; builtin: boolean; declared: boolean }>
    picked(screen: string): string | undefined
    choose(screen: string, name: string | undefined): void
    restore(screen: string, name: string): void
    names(): string[]
    get(name: string): ScreenEntry | undefined
  }
  const screenSlot = () => attached?.context.get('ui:screen@1') as ScreenSlotView | undefined
  interface InputSchemeSlotView {
    candidates(): Array<{ name: string; label?: string; builtin: boolean }>
    picked(): string | undefined
    current(): { name: string } | undefined
    has(name: string): boolean
    select(name: string | undefined): void
    restore(name: string | undefined): void
    subscribe(listener: () => void): () => void
  }
  const inputSchemeSlot = () => attached?.context.get('input:scheme@1') as InputSchemeSlotView | undefined
  let schemeTouched = false
  interface HostBackendSlotView {
    candidates(): HostBackendCandidate[]
    picked(): string | undefined
    current(hostTier?: string): { name: string } | undefined
    has(name: string): boolean
    select(name: string | undefined): void
    restore(name: string | undefined): void
    subscribe(listener: () => void): () => void
  }
  const hostBackendSlot = () => attached?.context.get('host:backend@1') as HostBackendSlotView | undefined
  let hostTouched = false
  const i18n = () => attached?.context.get('i18n:runtime') as I18nService | undefined
  const systemLanguage = () => (attached?.context.get('platform:host') as { language(): string } | undefined)?.language() ?? 'und'
  /** 二次确认（Q86「恢复本组默认」及 §20.8 GC3 不可逆操作）。 */
  const confirmAction = (title: string, body: string, onConfirm: () => void, confirmLabel = '确认恢复') => openModal(title, h('p', {}, body), (close) => [
    h('button', { class: 'btn', type: 'button', 'data-skin': 'modal.button.cancel', onclick: close }, '取消'),
    h('button', { class: 'btn primary', type: 'button', 'data-skin': 'modal.button.confirm', onclick: () => { close(); onConfirm() } }, confirmLabel),
  ])
  const cloudUi = (): CloudUiDeps | undefined => attached?.cloud
    ? {
        cloud: attached.cloud,
        openModal,
        confirm: confirmAction,
        addLog,
        onChanged: screensChanged,
      }
    : undefined
  const bundleUi = (): CloudUiDeps | undefined => {
    const target = attached?.saveBundle ?? attached?.cloud
    return target
      ? {
          cloud: target,
          openModal,
          confirm: confirmAction,
          addLog,
          onChanged: screensChanged,
        }
      : undefined
  }
  const inflightModals = new Map<string, symbol>()
  const launchModal = (key: string, openFn: (a: ShellAttach) => Promise<void>) => {
    const a = attached
    if (!a || disposed || inflightModals.has(key)) return
    const token = Symbol(key)
    inflightModals.set(key, token)
    void openFn(a).catch((error: unknown) => {
      if (!disposed && attached === a) addLog(`打开弹窗失败：${errorText(error)}`, true)
    }).finally(() => {
      if (inflightModals.get(key) === token) inflightModals.delete(key)
    })
  }
  const openGc = (options?: { manual?: boolean; initialScan?: Awaited<ReturnType<SaveGcControl['scan']>> }) => {
    launchModal('gc', async (a) => {
      const gc = a.gc
      if (!gc) return
      await openGcModal({
        gc,
        dismissRemote: (id) => attached?.cloud ? attached.cloud.dismissTombstone(id) : Promise.resolve(),
        openModal,
        confirm: confirmAction,
        addLog,
        onChanged: screensChanged,
        shouldOpen: () => !disposed && attached === a,
      }, options)
    })
  }
  let settledTriggered = false
  let onlineInitPromise: Promise<void> | undefined
  let onlineTouched = { route: false, transport: false, gachaRng: false, paymentProvider: false }
  // 皮肤（Q74、Q85）：用户选用的皮肤名长期保存；所属单元卸载即回到内置样式，再装载即恢复
  let skins: SkinEngine | undefined
  const skinRegistry = () => attached?.context.get('ui:skins') as { ids(): string[]; get(id: string): SkinEntry | undefined } | undefined
  const skinEntries = () => {
    const registry = skinRegistry()
    return registry ? registry.ids().map((id) => ({ id, entry: registry.get(id)! })).filter((e) => e.entry) : []
  }
  /** 内置包登记的默认皮肤：ui:skins 条目里局部名为 default 的那一个（Q92）。 */
  const defaultSkin = () => skinEntries().find((e) => e.id.endsWith(':default'))?.entry.name
  /** 外壳记下的选择：null 未选过、'' 显式不换皮、其余为皮肤名。 */
  const skinRecord = () => stored(SKIN_KEY)
  const applySkin = () => {
    const record = skinRecord()
    const name = record === null ? defaultSkin() : record === '' ? undefined : record
    const available = name !== undefined && skinEntries().some((e) => e.entry.name === name)
    void skins?.apply(available ? name : undefined).then(() => screensChanged())
  }

  // 独立设置界面（Q86）：由 boot 交给 Platform 以内置条目登记
  const settingsEntry = settingsScreen({
    skins: {
      list: () => (SKINS_ENABLED ? skinEntries().map(({ id, entry }) => ({
        name: entry.name,
        source: (attached?.control.registrySources('ui:skins', id) ?? []).map((s) => `${s.name} ${s.version}`).join('、'),
      })) : []),
      // 未选过时按内置默认皮肤显示为已选中（Q92）；显式选「不换皮」记空串，此后不再回落默认皮肤
      chosen: () => {
        if (!SKINS_ENABLED) return undefined
        const record = skinRecord()
        return record === '' ? undefined : record ?? defaultSkin()
      },
      active: () => (SKINS_ENABLED ? skins?.current() : undefined),
      choose(name) {
        if (!SKINS_ENABLED) return
        if (name === undefined) store(SKIN_KEY, '')
        else store(SKIN_KEY, name)
        applySkin()
      },
      reset() {
        if (!SKINS_ENABLED) return
        unstore(SKIN_KEY)
        applySkin()
      },
    },
    ctx: () => attached?.context,
    settings: () => playback?.settings,
    theme: () => theme,
    setTheme,
    scale: () => scale,
    setScale,
    scales: SCALES,
    screens: {
      screens() {
        const slot = screenSlot()
        return slot ? [...new Set(slot.names().map((n) => slot.get(n)?.screen).filter((s): s is string => typeof s === 'string'))] : []
      },
      candidates: (screen) => screenSlot()?.candidates(screen) ?? [],
      picked: (screen) => screenSlot()?.picked(screen),
      resolve: (screen) => screenSlot()?.resolve(screen),
      choose(screen, name) {
        const slot = screenSlot()
        if (!slot) return
        const picks = storedPicks()
        if (name === undefined) {
          slot.choose(screen, undefined)
          delete picks[screen]
        } else {
          slot.choose(screen, name)
          picks[screen] = name
        }
        store(SCREENS_KEY, JSON.stringify(picks))
        screenHost?.sync()
      },
      source: (name) => attached?.control.implSource('ui:screen@1', name)?.name,
    },
    inputSchemes: {
      candidates: () => inputSchemeSlot()?.candidates() ?? [],
      picked: () => inputSchemeSlot()?.picked(),
      active: () => inputSchemeSlot()?.current()?.name ?? 'builtin',
      source: (name) => attached?.control.implSource('input:scheme@1', name)?.name,
      async choose(name) {
        const slot = inputSchemeSlot()
        if (!slot) return '输入方案服务尚未就绪。'
        const next = name === undefined || name === 'builtin' ? undefined : name
        if (next !== undefined && !slot.has(next)) return '所选输入方案当前未装载，请重新选择。'
        schemeTouched = true
        const error = await inputScheme.save(next)
        if (error) return error
        const latest = inputSchemeSlot()
        if (!latest) return undefined
        if (next === undefined || latest.has(next)) latest.select(next)
        else latest.restore(next)
        return undefined
      },
    },
    hostBackends: {
      candidates: () => hostBackendSlot()?.candidates() ?? [],
      picked: () => hostBackendSlot()?.picked(),
      active: () => hostBackendSlot()?.current(attached?.tier)?.name ?? 'builtin',
      source: (name) => attached?.control.implSource('host:backend@1', name)?.name,
      async choose(name) {
        const slot = hostBackendSlot()
        if (!slot) return '宿主后端服务尚未就绪。'
        if (name !== undefined && !slot.has(name)) return '所选宿主后端当前未装载，请重新选择。'
        hostTouched = true
        const error = await hostBackend.save(name)
        if (error) return error
        const latest = hostBackendSlot()
        if (!latest) return undefined
        if (name === undefined || latest.has(name)) latest.select(name)
        else latest.restore(name)
        return undefined
      },
    },
    languages: {
      async available() {
        const list = attached?.context.get('asset:list') as ((prefix: string) => string[] | Promise<string[]>) | undefined
        const paths = list ? await list('assets/') : []
        return [...new Set(paths.map((p) => LANG_FILE.exec(p)?.[1]).filter((t): t is string => !!t && LANGUAGE_TAG.test(t)))].sort()
      },
      chosen: () => {
        const tag = stored(LANGUAGE_KEY)
        return tag && LANGUAGE_TAG.test(tag) ? tag : undefined
      },
      system: systemLanguage,
      set(tag) {
        if (tag === undefined) unstore(LANGUAGE_KEY)
        else store(LANGUAGE_KEY, tag)
        try {
          i18n()?.setLanguage(tag ?? systemLanguage())
        } catch (error) {
          addLog(`界面语言未能切换：${errorText(error)}`, true)
        }
      },
    },
    confirm: confirmAction,
    subscribe(listener) {
      screenListeners.add(listener)
      return () => void screenListeners.delete(listener)
    },
    get gc() {
      return attached?.gc
    },
    openGc: () => openGc({ manual: true }),
    get cloud() {
      return attached?.cloud
    },
    get autoQuick() {
      return attached?.autoQuick
    },
    syncCloud: () => {
      if (!CLOUD_SAVE_ENABLED) return Promise.resolve()
      const ui = cloudUi()
      return ui ? import('./cloud-modal').then(({ triggerCloudSync }) => triggerCloudSync(ui)) : Promise.resolve()
    },
    openConflicts: () => {
      if (!CLOUD_SAVE_ENABLED) return
      const ui = cloudUi()
      if (ui) void import('./cloud-modal').then(({ openConflictModal }) => openConflictModal(ui, { manual: true }))
    },
    openExport: () => {
      const ui = bundleUi()
      if (ui) void import('./cloud-modal').then(({ downloadSaveBundle }) => downloadSaveBundle(ui)).catch((e: unknown) => addLog(`导出存档包失败：${errorText(e)}`, true))
    },
    openImport: () => {
      const ui = bundleUi()
      if (ui) void import('./cloud-modal').then(({ openImportBundleModal }) => openImportBundleModal(ui))
    },
    get online() {
      const control = attached?.online
      if (!control) return undefined
      return {
        control,
        transportSource: (name: string) => attached?.control.implSource('net:transport@1', name)?.name,
        gachaRngSource: (name: string) => attached?.control.implSource('gacha:rng@1', name)?.name,
        paymentProviderSource: (name: string) => attached?.control.implSource('payment:provider@1', name)?.name,
        saveRoutePref: (baseUrl: string | undefined, routeId: string | undefined) => {
          onlineTouched.route = true
          return onlinePref.save({ customBaseUrl: baseUrl, routeId })
        },
        saveTransportPref: (name: string | undefined) => {
          onlineTouched.transport = true
          return onlinePref.save({ transport: name })
        },
        saveGachaRngPref: (name: string | undefined) => {
          onlineTouched.gachaRng = true
          return onlinePref.save({ gachaRng: name })
        },
        savePaymentProviderPref: (name: string | undefined) => {
          onlineTouched.paymentProvider = true
          return onlinePref.save({ paymentProvider: name })
        },
      }
    },
  }, storyKeyboard)

  const showExpired = () => openModal('官方签名清单已过期', h('div', {},
    h('p', {}, '当前未能取得更新的官方签名清单。框架继续沿用本地已核验的清单：清单内的发布者照常装载，清单外的发布者仍需你在信任页确认。'),
    h('p', { class: 'note' }, '请检查网络连接后重启应用以重试更新。')))

  const showScaleModal = () => {
    let currentScale = scale
    const slider = h('input', {
      type: 'range',
      class: 'scale-slider',
      min: '75',
      max: '150',
      step: '5',
      value: String(currentScale),
      'aria-label': '显示比例滑动条',
      'data-skin': 'scale.modal.slider',
    }) as HTMLInputElement

    const valueDisplay = h('button', {
      class: 'scale-val-btn',
      type: 'button',
      title: '点击重置为 100%',
      'data-skin': 'scale.modal.button',
      onclick: () => update(100),
    }, `${currentScale}%`)

    const update = (val: number) => {
      currentScale = Math.min(150, Math.max(75, Math.round(val / 5) * 5))
      slider.value = String(currentScale)
      valueDisplay.textContent = `${currentScale}%`
      setScale(currentScale)
    }

    slider.oninput = () => update(Number(slider.value))

    const stepBtn = (label: string, title: string, fn: () => void) =>
      h('button', {
        class: 'scale-step-btn',
        type: 'button',
        title,
        'data-skin': 'scale.modal.button',
        onclick: fn,
      }, label)

    const btnMin = stepBtn('<<', '缩放到最小值 (75%)', () => update(75))
    const btnDown = stepBtn('−', '缩小 5%', () => update(currentScale - 5))
    const btnUp = stepBtn('+', '放大 5%', () => update(currentScale + 5))
    const btnMax = stepBtn('>>', '缩放到最大值 (150%)', () => update(150))

    const controlsRow = h('div', { class: 'scale-controls-row' },
      btnMin,
      btnDown,
      valueDisplay,
      btnUp,
      btnMax,
    )

    const content = h('div', { class: 'scale-modal-content' },
      h('p', { class: 'scale-modal-hint' }, '拖动滑块或使用微调按钮，调整客户端整体显示与文字排印字号：'),
      h('div', { class: 'scale-slider-track-wrap' }, slider),
      controlsRow,
    )

    openModal('界面显示比例与字号', content, (closeModal) => [
      h('button', {
        class: 'btn',
        type: 'button',
        'data-skin': 'modal.button.close',
        onclick: () => { update(100); },
      }, '重置 100%'),
      h('button', {
        class: 'btn primary',
        type: 'button',
        'data-skin': 'modal.button.confirm',
        onclick: closeModal,
      }, '完成'),
    ], { className: 'scale-modal' })
  }

  // —— 渲染 ——
  function renderTopbar() {
    const a = attached
    const capsule = (skin: string, label: string, onclick: (() => void) | undefined, extra: Record<string, string | boolean | undefined> = {}, ...children: Node[]) =>
      h('button', { class: `capsule ${extra.class ?? ''}`, type: 'button', disabled: !onclick, onclick, title: extra.title, 'data-skin': `shell.capsule.${skin}` }, label, ...children)
    replace(topbar,
      capsule('log', '日志', showLog, {}, h('span', { class: 'count', 'data-skin': 'shell.capsule.count' }, String(log.length))),
      capsule('import', '离线导入', a ? showImport : undefined),
      TRANSLATION_ENABLED && capsule('translate', '翻译', translateBoard ? () => translateBoard!.open() : undefined, { title: '把游戏资源翻译成框架的数据包与资源包' }),
      capsule('trust', '信任管理', a ? () => { void a.trust.ui.manage().catch(() => addLog('信任页未能打开撤销入口', true)) } : undefined),
      // 顶栏线路胶囊（Phase 5 第 1 批解锁；未挂载 Online 控制面时保持置灰）
      ONLINE_ENABLED && capsule(
        'route',
        a?.online ? `线路：${onlineRouteLabel}` : '线路（暂未提供）',
        a?.online ? () => {
          const nav = navigator()
          if (nav) nav.open('core:settings', { group: 'route' })
        } : undefined,
        { title: a?.online ? '配置在线服务线路与网络传输适配器' : '下载线路随 Phase 5 提供' },
      ),
      ONLINE_ENABLED && capsule(
        'online-hub',
        a?.online ? '在线中心' : '在线中心（暂未提供）',
        a?.online ? () => {
          launchModal('online-hub', async (cur) => {
            const { openOnlineHubModal } = await import('./online-hub-modal')
            if (disposed || attached !== cur || !cur.online) return
            return openOnlineHubModal({
              online: cur.online,
              openModal,
              addLog,
              onChanged: screensChanged,
              shouldOpen: () => !disposed && attached === cur,
            })
          })
        } : undefined,
        { title: a?.online ? '查看活动日程、公告、邮箱与好友社交' : '在线中心随 Phase 5 第 3 批提供' },
        ...(a?.online && onlineMailUnread > 0
          ? [h('span', { class: 'count', 'data-skin': 'shell.capsule.online-hub.badge' }, String(onlineMailUnread))]
          : []),
      ),
      ONLINE_ENABLED && capsule(
        'gacha',
        a?.online ? '扭蛋' : '扭蛋（暂未提供）',
        a?.online ? () => {
          launchModal('gacha', async (cur) => {
            const { openGachaModal } = await import('./gacha-modal')
            if (disposed || attached !== cur || !cur.online) return
            return openGachaModal({
              online: cur.online,
              openModal,
              addLog,
              onChanged: screensChanged,
              shouldOpen: () => !disposed && attached === cur,
            })
          })
        } : undefined,
        { title: a?.online ? '查看扭蛋卡池概率公示、保底／天井兑换与本地模拟抽卡' : '扭蛋随 Online 提供' },
      ),
      ONLINE_ENABLED && capsule(
        'payment',
        a?.online ? '商城' : '商城（暂未提供）',
        a?.online ? () => {
          launchModal('payment', async (cur) => {
            const { openPaymentModal } = await import('./payment-modal')
            if (disposed || attached !== cur || !cur.online) return
            return openPaymentModal({
              online: cur.online,
              openModal,
              addLog,
              onChanged: screensChanged,
              shouldOpen: () => !disposed && attached === cur,
              onOpenAccountSettings: () => {
                const nav = navigator()
                if (nav) nav.open('core:settings', { group: 'account' })
              },
            })
          })
        } : undefined,
        { title: a?.online ? '查看在售商品、在线余额与宿主持有凭据支付订单' : '商城随 Online 提供' },
      ),
      expired && capsule('trust-warning', '⚠ 签名清单已过期 · 沿用本地清单', showExpired, { class: 'warning' }),
      h('span', { class: 'spacer' }),
      capsule('scale', `Aa ${scale}%`, showScaleModal, { title: '调整显示比例与字号' }),
      capsule('theme', theme === 'dark' ? '深色' : '浅色', () => setTheme(theme === 'dark' ? 'light' : 'dark'), { title: '切换浅色／深色' }, createDayNightMini(theme === 'dark')))
  }
  // 顶栏胶囊与独立设置界面共用（Q86：同一份外壳本地设置）
  function setScale(value: number) {
    scale = value
    store(SCALE_KEY, String(scale))
    applyScale()
    renderTopbar()
    screensChanged()
  }
  function setTheme(value: Theme) {
    theme = value
    store(THEME_KEY, theme)
    applyTheme()
    renderTopbar()
    screensChanged()
  }

  function renderLeft() {
    const a = attached
    const units = a?.control.units() ?? []
    const item = (key: string, k: string, v: string, optional = false) => [
      h('dt', { class: optional ? 'optional' : '', 'data-skin': `shell.meta.label.${key}` }, k),
      h('dd', { class: optional ? 'optional' : '', 'data-skin': `shell.meta.value.${key}` }, v)]
    replace(meta,
      ...item('tier', '运行环境', a ? TIER_LABEL[a.tier] : '检测中'),
      ...(offlineStatus ? item('offline', '离线启动', offlineStatus) : []),
      ...item('channel', '构建渠道', a ? (a.build.channel === 'debug' ? '调试（debug）' : '发布（release）') : '—', true),
      ...item('build', '构建标识', a?.build.buildId ?? '—', true),
      ...item('units', '已装载扩展单元', a ? `${units.length} 个` : '—'),
      ...item('signing', '官方签名清单', a ? (expired ? '已过期，沿用本地清单' : '有效') : '—', true),
      ...item('trust', '信任存储', '独立源隔离（外壳不可读写）', true))
    replace(left,
      h('div', { class: 'brand', 'data-skin': 'shell.brand' },
        h('div', { class: 'brand-icon', 'aria-hidden': 'true', 'data-skin': 'shell.brand.icon' }, h('img', { src: new URL('brand/weftale.png', document.baseURI).href, alt: '' })),
        h('div', {}, h('div', { class: 'brand-title', 'data-skin': 'shell.brand.text' }, 'Weftale · 织叙'), h('div', { class: 'brand-sub', 'data-skin': 'shell.brand.sub' }, '通用 ADV 框架'))),
      h('button', { class: 'capsule meta-toggle', type: 'button', 'data-skin': 'shell.capsule.meta', onclick: () => left.classList.toggle('open') },
        `运行环境：${a ? TIER_LABEL[a.tier] : '检测中'} · 已装载 ${units.length} 项`),
      meta)
  }

  function renderPhase() {
    let title: string
    let detail: string
    let tone = ''
    if (bootState.startsWith('refused:')) {
      const code = bootState.slice('refused:'.length)
      title = '已拒绝启动'
      detail = `${code}：${message(code)}。为保护你的设备，未加载任何根插件。`
      tone = 'danger'
    } else if (bootState === 'verifying') {
      title = '正在校验产物'
      detail = '核对根插件名单与内核入口'
    } else if (bootState === 'loading') {
      title = '正在装载根插件'
      detail = '根插件逐个经准入判定'
    } else if (adjudicating) {
      title = '正在等待独立信任页裁决…'
      detail = '请在弹出的安全确认窗口中审阅扩展身份与权限'
      tone = 'pending'
    } else if (importing > 0) {
      title = '正在装载扩展单元'
      detail = `${importing} 项进行中`
    } else {
      title = '框架就绪'
      detail = '可经「离线导入」装载扩展单元。'
    }
    phase.className = `phase ${tone}`
    replace(phase, h('h1', { class: 'phase-title', 'data-skin': 'shell.phase.title' }, title), h('p', { class: 'phase-detail', 'data-skin': 'shell.phase.detail' }, detail))
  }

  function runHotfixTask(label: string, fn: (online: OnlineControl) => Promise<void>) {
    const a = attached
    if (!a?.online || hotfixBusy) return
    hotfixBusy = true
    addLog(label)
    renderHotfixBar()
    void fn(a.online)
      .then(async () => {
        if (disposed || attached !== a) return
        const gen = ++hotfixStateGen
        const st = await a.online!.hotfix.status()
        if (disposed || attached !== a || gen !== hotfixStateGen) return
        if (st.releaseId !== hotfixStatus?.releaseId) hotfixPreviousPercent = undefined
        hotfixStatus = st
        const view = await a.trust.binding.signingList().catch(() => undefined)
        if (!disposed && attached === a && view) expired = view.expired
      })
      .catch((error: unknown) => {
        if (!disposed) addLog(`热更新操作未完成：${errorText(error)}`, true)
      })
      .finally(() => {
        hotfixBusy = false
        if (!disposed && attached === a) render()
      })
  }

  function renderHotfixBar() {
    const a = attached
    const online = a?.online
    const st = hotfixStatus
    const isDownloading = st?.phase === 'downloading'
    const hasActionable = Boolean(st && st.tasks.some((t) => t.state === 'wait' || t.state === 'error-retry'))
    let summaryText: string
    if (!online) {
      summaryText = '热更新：启动中…'
    } else if (!onlineHasRoute) {
      summaryText = '热更新：未配置在线线路（离线模式，仅可更新可变扩展包）'
    } else if (st?.phase === 'checking') {
      summaryText = '热更新：正在检查清单与官方签名清单…'
    } else if (isDownloading) {
      summaryText = `热更新：正在下载并核验（批次 ${st?.releaseId ?? '默认'}）`
    } else if (st?.error) {
      summaryText = `热更新异常：${st.error}`
    } else if (st && st.pendingCount > 0) {
      summaryText = `热更新：发现 ${st.pendingCount} 项待更新包（批次 ${st.releaseId ?? '默认'}）${st.forbiddenCount > 0 ? ` · 已拦截 ${st.forbiddenCount} 项越权条目` : ''}`
    } else if (st?.checkedAt) {
      summaryText = `热更新：已是最新（批次 ${st.releaseId ?? '默认'}）${st.signingListUpdated ? ' · 签名清单已同步' : ''}${st.forbiddenCount > 0 ? ` · 已拦截 ${st.forbiddenCount} 项越权条目` : ''}`
    } else {
      summaryText = `热更新：当前线路「${onlineRouteLabel}」就绪`
    }

    const controls: Node[] = [
      h('span', { class: 'hotfix-summary', 'data-skin': 'hotfix.summary' }, summaryText),
      h('button', {
        class: 'slot-btn',
        type: 'button',
        disabled: !online || !onlineHasRoute || hotfixBusy || isDownloading,
        'data-skin': 'hotfix.button.check',
        onclick: () => runHotfixTask('正在检查远端热更新与签名清单…', async (o) => {
          const next = await o.hotfix.check()
          addLog(`热更新检查完成（批次 ${next.releaseId ?? '默认'}）：待更新 ${next.pendingCount} 项${next.forbiddenCount > 0 ? `，拦截 ${next.forbiddenCount} 项越权条目` : ''}`)
        }),
      }, '检查更新'),
    ]
    if (online && hasActionable && !isDownloading) {
      controls.push(h('button', {
        class: 'slot-btn primary',
        type: 'button',
        disabled: !onlineHasRoute || hotfixBusy,
        'data-skin': 'hotfix.button.apply',
        onclick: () => runHotfixTask('开始下载并应用热更新…', async (o) => {
          const res = await o.hotfix.apply()
          addLog(`热更新应用完成：成功 ${res.applied.length} 项、跳过 ${res.skipped.length} 项、失败 ${res.failed.length} 项`, res.failed.length > 0)
        }),
      }, '立即更新'))
    }
    if (online && isDownloading) {
      controls.push(h('button', {
        class: 'slot-btn danger',
        type: 'button',
        'data-skin': 'hotfix.button.cancel',
        onclick: () => {
          addLog('正在取消热更新下载…')
          void online.hotfix.cancel()
        },
      }, '取消更新'))
    }
    replace(hotfixBar, ...controls)
  }

  function renderSlots() {
    const a = attached
    const shown = tasks.map((t) => (adjudicating && t.state === 'verifying' ? { ...t, state: 'pending-adjudication' as const } : t))
    const hotfixSlots: SlotModel[] = (hotfixStatus?.tasks ?? []).map((t) => ({
      key: t.key,
      name: t.name,
      state: adjudicating && t.state === 'verifying' ? 'pending-adjudication' : t.state,
      done: t.done,
      ...(t.total !== undefined ? { total: t.total } : {}),
      ...(t.speed !== undefined ? { speed: t.speed } : {}),
      ...(t.sampledSeconds !== undefined ? { sampledSeconds: t.sampledSeconds } : {}),
      ...(t.detail !== undefined ? { detail: t.detail } : {}),
    }))
    const loaded = a?.control.units() ?? []
    const unitSlots = loaded.map((u): SlotModel => ({
      key: `unit-${u.id}`, name: `${u.name}（${u.id}@${u.version}）`, state: 'complete', meta: KIND_LABEL[u.kind] ?? u.kind,
      detail: `已通过准入并装载${u.signed ? '' : ' · 未签名，名称未经核验'}`,
    }))
    const items = [
      ...hotfixSlots.map((s) => renderSlot(s, {
        retry: (key) => runHotfixTask(`正在重试热更新：${key}`, async (o) => { await o.hotfix.retry(key) }),
        redownload: (key) => runHotfixTask(`正在重下热更新：${key}`, async (o) => { await o.hotfix.redownload(key) }),
        verify: (key) => runHotfixTask(`正在核验热更新：${key}`, async (o) => { await o.hotfix.verify(key) }),
        extra: (slot) => (slot.state === 'running' || slot.state === 'wait'
          ? h('button', {
            class: 'slot-btn',
            type: 'button',
            'data-skin': 'slots.item.button',
            onclick: () => { void a?.online?.hotfix.cancel(slot.key) },
          }, '取消')
          : undefined),
      })),
      ...shown.map((s) => renderSlot(s)),
      ...unitSlots.map((s) => renderSlot(s, {
        extra: (slot) => h('button', {
          class: 'slot-btn', type: 'button', 'data-skin': 'slots.item.button',
          onclick: () => {
            const id = slot.key.slice('unit-'.length)
            void a!.control.unload(id).then(() => addLog(`已卸载：${id}`))
          },
        }, '卸载'),
      })),
    ]
    if (items.length === 0) replace(slots, h('li', { class: 'slots-empty', 'data-skin': 'slots.empty' }, a ? '尚未装载扩展单元。' : '启动中…'))
    else replace(slots, ...items)
    hotfixPreviousPercent = renderDock(dock, {
      slots: hotfixSlots,
      previousPercent: hotfixPreviousPercent,
      speed: hotfixStatus?.speed,
      sampledSeconds: hotfixStatus?.sampledSeconds,
    })
  }

  function renderFooter() {
    const a = attached
    replace(footer,
      h('span', { 'data-skin': 'shell.footer.text.trust' }, '信任存储：独立源隔离 · 安全确认只在独立信任页内完成'),
      h('span', { 'data-skin': 'shell.footer.text.build' }, a ? `构建 ${a.build.channel} · ${a.build.buildId}` : ''))
  }

  function render() {
    renderTopbar()
    renderLeft()
    renderPhase()
    renderHotfixBar()
    renderSlots()
    renderFooter()
  }

  applyTheme()
  applyScale()
  render()

  return {
    surface, storyKeys: storyKeyboard.current,
    screens: [{ name: 'core:home', entry: home }, { name: 'core:settings', entry: settingsEntry }],
    setOfflineStatus(status) {
      offlineStatus = status
      renderLeft()
    },
    setBootState(state, detail) {
      if (state === bootState && detail === undefined) return
      bootState = state
      addLog(
        state.startsWith('refused:')
          ? `拒绝启动：${state.slice(8)}（${message(state.slice(8))}）${detail ? `｜${detail}` : ''}`
          : `启动阶段：${state}`,
        state.startsWith('refused:'),
      )
      render()
    },
    attach(a) {
      if (disposed) return
      for (const cleanup of attachCleanups.splice(0)) cleanup()
      attached = a
      seenDeprecatedKeys.clear()
      syncDeprecatedAudits(a.control.report())
      if (a.editorDraftPanel) {
        const panel = a.editorDraftPanel
        main.prepend(panel)
        panel.setActive(true)
        attachCleanups.push(() => { panel.setActive(false); panel.remove() })
      }
      playback = mountPlayback(a.context, surface, main, openModal, a.control, storyNavigation, cloudUi, () => attached?.autoQuick, bundleUi)
      attachCleanups.push(() => { playback?.dispose(); playback = undefined })
      if (TRANSLATION_ENABLED) {
        void import('./translate').then(({ mountTranslateBoard }) => {
          if (disposed || attached !== a) return
          const board = translateBoard = mountTranslateBoard({ context: a.context, control: a.control, translation: a.translation, tier: a.tier, picker: a.picker, openModal, addLog, startImport: (label, ref) => startImport(label, ref, a) })
          attachCleanups.push(() => { void board.dispose().catch(error => addLog(`结束翻译会话失败：${String(error)}`, true)) })
          renderTopbar()
        }).catch((error: unknown) => {
          if (!disposed && attached === a) addLog(`加载翻译面板失败：${errorText(error)}`, true)
        })
      }
      onlineInitPromise = undefined
      onlineTouched = { route: false, transport: false, gachaRng: false, paymentProvider: false }
      routeBadgeGen++
      hotfixStateGen++
      mailUnreadGen++
      inflightModals.clear()
      attachCleanups.push(() => { translateBoard = undefined; onlineInitPromise = undefined; inflightModals.clear(); importing = 0 })
      // 界面容器：以内置主页为栈底打开（Q74）；切换界面语言后主页按当前语言重画
      const screens = screenSlot()!
      // 设回长期保存的界面实现选择（Q88：所选实现此时可尚未登记，登记即生效）与界面语言
      for (const [screen, impl] of Object.entries(storedPicks())) {
        try {
          screens.restore(screen, impl)
        } catch {
          // 写法不合格的记录丢弃
        }
      }
      const schemes = inputSchemeSlot()
      schemeTouched = false
      const applySavedScheme = () => {
        if (attached !== a || schemeTouched) return
        const saved = inputScheme.current()
        if (!saved) return
        try {
          schemes?.restore(saved)
        } catch {
          // 写法不合格的记录丢弃
        }
      }
      applySavedScheme()
      void inputScheme.ready.then(applySavedScheme)
      const offSchemes = schemes?.subscribe(screensChanged)
      if (offSchemes) attachCleanups.push(offSchemes)
      const hosts = hostBackendSlot()
      hostTouched = false
      const applySavedHost = () => {
        if (attached !== a || hostTouched) return
        const saved = hostBackend.current()
        if (saved === undefined) return
        try {
          hosts?.restore(saved)
        } catch {
          // 写法不合格的记录丢弃
        }
      }
      applySavedHost()
      void hostBackend.ready.then(applySavedHost)
      const offHosts = hosts?.subscribe(screensChanged)
      if (offHosts) attachCleanups.push(offHosts)
      if (ONLINE_ENABLED && a.online) {
        const online = a.online
        const syncRouteBadge = () => {
          const gen = ++routeBadgeGen
          void online.activeRoute().then((snap) => {
            if (disposed || attached !== a || gen !== routeBadgeGen) return
            const active = snap.routes.find((r) => r.id === snap.activeRouteId)
            onlineRouteLabel = active ? active.label : '离线'
            onlineHasRoute = Boolean(snap.activeBaseUrl)
            renderTopbar()
            renderHotfixBar()
          }).catch(() => {})
        }
        const syncHotfixState = () => {
          const gen = ++hotfixStateGen
          void online.hotfix.status().then((st) => {
            if (disposed || attached !== a || gen !== hotfixStateGen) return
            if (st.releaseId !== hotfixStatus?.releaseId) hotfixPreviousPercent = undefined
            hotfixStatus = st
            renderHotfixBar()
            renderSlots()
          }).catch(() => {})
        }
        const syncMailUnread = () => {
          const gen = ++mailUnreadGen
          void online.liveops.mail.unreadCount().then((n) => {
            if (disposed || attached !== a || gen !== mailUnreadGen || n === onlineMailUnread) return
            onlineMailUnread = n
            renderTopbar()
          }).catch(() => {})
        }
        const applySavedOnline = async () => {
          if (attached !== a) return
          const saved = onlinePref.current()
          if (!onlineTouched.transport && saved.transport) {
            try {
              online.restoreTransport(saved.transport)
            } catch {
              // 忽略非法记录
            }
          }
          if (!onlineTouched.gachaRng && saved.gachaRng) {
            try {
              online.restoreGachaRng(saved.gachaRng)
            } catch {
              // 忽略非法记录
            }
          }
          if (!onlineTouched.paymentProvider && saved.paymentProvider) {
            try {
              online.restorePaymentProvider(saved.paymentProvider)
            } catch {
              // 忽略非法记录
            }
          }
          if (!onlineTouched.route && saved.customBaseUrl) {
            await online.setCustomRoute(saved.customBaseUrl, saved.customLabel).then(syncRouteBadge).catch(() => {})
          } else {
            syncRouteBadge()
          }
        }
        syncHotfixState()
        syncMailUnread()
        onlineInitPromise = onlinePref.ready.then(() => applySavedOnline()).catch(() => {})
        attachCleanups.push(online.subscribe(() => {
          syncRouteBadge()
          syncHotfixState()
          syncMailUnread()
          screensChanged()
        }))
        let lastMailAuth: boolean | undefined
        let lastMailAccountId: string | undefined
        attachCleanups.push(a.context.on('account:on-login', (ev) => {
          if (disposed || attached !== a) return
          const authed = ev.session.authenticated === true
          const nextId = authed ? ev.session.accountId : undefined
          const changed = !authed || (lastMailAuth === true && lastMailAccountId !== nextId)
          lastMailAuth = authed
          lastMailAccountId = nextId
          if (changed) {
            mailUnreadGen++
            if (onlineMailUnread !== 0) {
              onlineMailUnread = 0
              renderTopbar()
            }
          }
        }))
        attachCleanups.push(a.context.on('liveops:on-event', (ev) => {
          if (disposed || attached !== a) return
          mailUnreadGen++
          if (ev.unreadCount !== onlineMailUnread) {
            onlineMailUnread = ev.unreadCount
            renderTopbar()
          }
        }))
        attachCleanups.push(a.context.on('update:on-progress', (ev) => {
          if (disposed || attached !== a) return
          hotfixStateGen++
          if (ev.status.releaseId !== hotfixStatus?.releaseId) hotfixPreviousPercent = undefined
          hotfixStatus = ev.status
          renderHotfixBar()
          renderSlots()
        }))
      }
      const language = stored(LANGUAGE_KEY)
      if (language && LANGUAGE_TAG.test(language)) {
        try {
          i18n()?.setLanguage(language)
        } catch {
          // 设不上即按宿主语言
        }
      }
      const nav = navigator()
      if (nav) {
        screenHost = mountScreenHost({
          navigator: nav,
          resolve: (screen) => screens.resolve(screen),
          container: (screen) => (screen === 'core:story' ? storyArea : screenArea),
          mounted(state) {
            touch.cancel()
            playback?.setPlaying(state.name === 'core:story')
            if (a.editorDraftPanel) {
              a.editorDraftPanel.hidden = state.name !== 'core:home'
              a.editorDraftPanel.setActive(!a.editorDraftPanel.hidden)
            }
            // 独立设置界面铺满主卡片，外壳常驻区暂时隐去（Phase 3 设计稿修订 06：避免两层侧栏挤压）
            shell.classList.toggle('screen-settings', state.name === 'core:settings')
            // 战斗界面同样铺满主卡片（Q96）
            shell.classList.toggle('screen-battle', state.name === 'core:battle')
            shell.classList.toggle('screen-explore', state.name === 'core:explore')
            shell.classList.toggle('screen-growth', state.name === 'core:growth')
            shell.classList.toggle('screen-collection', ['core:gallery', 'core:quests', 'core:shop'].includes(state.name))
            renderScreenBar()
            skins?.place()
            gamepad.sync()
          },
          failed: (error) => reportScreenError(error),
        }, { screen: 'core:home' })
        attachCleanups.push(() => { screenHost?.dispose(); screenHost = undefined })
        renderScreenBar()
      }
      const offI18n = (a.context.get('i18n:runtime') as I18nService | undefined)?.subscribe(screensChanged)
      if (offI18n) attachCleanups.push(offI18n)
      if (SKINS_ENABLED) {
        // 皮肤引擎：内置包已装载（boot 在 attach 之前装），按记下的名字套用
        const acquire = a.context.get('asset:acquire') as (vpath: string, opts: { as: 'json' | 'texture' }) => Promise<{ value: unknown }>
        const release = a.context.get('asset:release') as (handle: unknown) => void
        void import('./skin-engine').then(({ createSkinEngine }) => {
          if (disposed || attached !== a) return
          skins = createSkinEngine({
            entries: () => skinEntries().map((e) => e.entry),
            acquire: (vpath, as) => acquire(vpath, { as }),
            release: (handle) => release(handle),
            degrade: (note) => addLog(`皮肤：${note}`, true),
          })
          attachCleanups.push(() => { skins?.dispose(); skins = undefined })
          applySkin()
        }).catch((error: unknown) => {
          if (!disposed && attached === a) addLog(`加载皮肤引擎失败：${errorText(error)}`, true)
        })
        const onResize = () => skins?.place()
        window.addEventListener('resize', onResize)
        attachCleanups.push(() => window.removeEventListener('resize', onResize))
      }
      applyTheme()
      attachCleanups.push(a.trust.ui.onActive((active) => {
        touch.cancel()
        adjudicating = active
        root.inert = active
        shell.classList.toggle('state-adjudicating', active)
        gamepad.sync()
        render()
      }))
      attachCleanups.push(a.control.subscribe(() => {
        // 装载结果由导入流程记日志；这里补记已弃用实现位审计与观测（观测只是留痕，不代表已阻止）
        syncDeprecatedAudits(a.control.report())
        const obs = a.control.observations()
        for (const o of obs.slice(seenObservations)) addLog(o.kind === 'dynamic-code' ? `观测：动态代码被拦截（${o.name}）` : `观测：根之外出现子树（${o.name}）`, true)
        seenObservations = obs.length
        render()
        playback?.refresh()
        // 单元装卸可能改变章节、生效的界面实现（注册＋选择，Q74）与可用的皮肤
        screenHost?.sync()
        if (SKINS_ENABLED) applySkin()
      }))
      a.trust.binding.signingList().then((v) => {
        if (disposed || attached !== a) return
        expired = v.expired
        render()
      }, () => {
        if (!disposed && attached === a) addLog('读取官方签名清单失败', true)
      })
      gamepad.sync()
      render()
    },
    dispose() {
      if (disposed) return
      disposed = true
      routeBadgeGen++
      hotfixStateGen++
      mailUnreadGen++
      inflightModals.clear()
      gamepad.dispose()
      touch.dispose()
      while (modals.length) modals[modals.length - 1]!.close()
      for (const cleanup of attachCleanups.splice(0)) cleanup()
      document.removeEventListener('visibilitychange', onVisibility)
      colorScheme?.removeEventListener('change', onColorScheme)
      document.removeEventListener('keydown', onTrustBackKey, true)
      document.removeEventListener('keydown', onDrawerKey, true)
      document.removeEventListener('keydown', onScreenBackKey)
      root.remove()
    },
    settle() {
      if (settledTriggered) return
      settledTriggered = true
      const a = attached
      if (!a || disposed) return
      const cloud = a.cloud
      const online = a.online
      const gc = a.gc
      const alive = () => !disposed && attached === a
      void (async () => {
        if (CLOUD_SAVE_ENABLED && cloud) {
          try {
            const sync = await cloud.syncNow()
            if (!alive()) return
            if (sync.status === 'synced') addLog(`云存档启动同步完成：推送 ${sync.pushed}、拉取 ${sync.pulled}`)
            else if (sync.status === 'conflict') addLog(`云存档同步检测到 ${sync.conflicts} 项冲突，请在「存读档」或「存储与清理」中裁决`, true)
            else if (sync.status === 'error') addLog(`启动期云同步跳过：${sync.error ?? '未知错误'}`, true)
            if (sync.pulled > 0 || sync.conflicts > 0 || sync.remoteTombstonesPending > 0) screensChanged()
          } catch (error: unknown) {
            if (!alive()) return
            addLog(`启动期云同步跳过：${errorText(error)}`, true)
          }
        }
        if (!alive()) return
        if (ONLINE_ENABLED) {
          // BS2（doc-v1.131.0）：先等待本机在线线路与适配器偏好恢复完成，再在已配置在线线路时执行启动静默巡检；离线零请求
          if (onlineInitPromise) await onlineInitPromise
          if (!alive()) return
          if (online) {
            try {
              const routeSnap = await online.activeRoute()
              if (!alive()) return
              if (routeSnap.activeBaseUrl) {
                const st = await online.hotfix.check({ silentOffline: true })
                if (!alive()) return
                hotfixStateGen++
                hotfixStatus = st
                if (st.signingListUpdated) {
                  const view = await a.trust.binding.signingList().catch(() => undefined)
                  if (!alive()) return
                  if (view) expired = view.expired
                  addLog('启动期已自动同步并验签最新官方签名清单')
                }
                if (st.pendingCount > 0) {
                  addLog(`检测到 ${st.pendingCount} 项可用热更新（批次 ${st.releaseId ?? '默认'}），可在下载浮层点击「立即更新」`)
                }
                if (st.forbiddenCount > 0) {
                  addLog(`热更新安全守卫已拦截 ${st.forbiddenCount} 项越权条目`, true)
                }
                const sched = await online.liveops.schedule.refresh({ silentOffline: true }).catch(() => undefined)
                if (!alive()) return
                if (sched && sched.events.length > 0) {
                  const activeCount = sched.events.filter((e) => e.status === 'active').length
                  if (activeCount > 0) addLog(`当前有 ${activeCount} 项在线活动进行中，可打开顶栏「在线中心」查看`)
                }
                const sess = await online.session().catch(() => undefined)
                if (!alive()) return
                if (sess?.authenticated) {
                  const mail = await online.liveops.mail.refresh({ silentOffline: true }).catch(() => undefined)
                  if (!alive()) return
                  if (mail) {
                    mailUnreadGen++
                    onlineMailUnread = mail.unreadCount
                  }
                }
                if (!alive()) return
                render()
              }
            } catch (error: unknown) {
              if (!alive()) return
              addLog(`启动期在线巡检已跳过：${errorText(error)}`, true)
            }
          }
        }
        if (gc) {
          const scan = await gc.scan()
          if (!alive()) return
          if (scan.shouldPrompt) openGc({ manual: false, initialScan: scan })
        }
      })().catch((error: unknown) => {
        if (!alive()) return
        addLog(`启动期孤儿扫描已安全跳过：${errorText(error)}`, true)
      })
    },
  }
}
