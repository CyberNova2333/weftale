// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 独立设置界面 core:settings（设计文稿附录 D Q73、Q74、Q86、Q88；Phase 3 设计稿「独立设置界面与皮肤选择」，2026-10-18 放行）。
// 由 Platform 以内置条目登记，画法在外壳；从主页经导航打开、返回键退栈。与播放中的设置抽屉共用同一份外壳本地设置，
// 声音与文字两组的设置项与抽屉共用（settingsRows）。含声音、文字（含界面语言）、画面（主题、缩放、界面实现）、剧情键盘、存储与清理、
// 下载线路与账号（随 Phase 5，此前置灰标「暂未提供」，Q40）。声音、文字、画面三组各有「恢复本组默认」，点击先确认。
import type { Context } from 'cordis'
import type { HostBackendCandidate, ScreenEntry } from '../core/platform/index'
import type { HostTier } from '../shared/host-types'
import type { OnlineControl } from '../core/online/index'
import type { AccountSessionSummary, OnlineRouteSnapshot, OnlineVaultIsolation } from '../shared/online-types'
import type { GcScanResult, SaveAutoQuickControl, SaveCloudControl, SaveGcControl } from '../core/save/index'
import { h, replace } from '../shared/dom'
import { formatBytes, formatTime } from '../shared/format'
import { createStoryKeyboard, storyKeyboardSection } from './story-keyboard'
import { resetSettings, settingsRows, type PlaybackSettings, type RowTexts } from './settings'

export type Theme = 'light' | 'dark'

/** 界面实现的候选（来自 ui:screen@1，Q74、Q86）。 */
export interface ScreenChoices {
  /** 有条目的全部界面名。 */
  screens(): string[]
  candidates(screen: string): Array<{ name: string; builtin: boolean; declared: boolean }>
  /** 用户记下的选择（可能已卸载，Q88）。 */
  picked(screen: string): string | undefined
  resolve(screen: string): { name: string } | undefined
  /** 用户改选；undefined 即「跟随默认」。由外壳长期保存。 */
  choose(screen: string, name: string | undefined): void
  /** 登记该实现的单元名；框架内置的为 undefined。 */
  source(name: string): string | undefined
}

export interface LanguageChoices {
  /** 已装载资源包的 lang 表实际提供的语言（Q88）。 */
  available(): Promise<string[]>
  /** 用户选定的语言；undefined 即「跟随系统」。 */
  chosen(): string | undefined
  /** 宿主报告的语言（Q51）。 */
  system(): string
  set(tag: string | undefined): void
}

/** 已登记的皮肤（ui:skins，Q74）。 */
export interface SkinChoices {
  /** 条目名与来源（来源取自控制面的 registrySources）。 */
  list(): Array<{ name: string; source: string }>
  /** 当前选中的皮肤名（没选过时为内置默认皮肤，Q92）；undefined 即内置样式。 */
  chosen(): string | undefined
  /** 实际套上的皮肤名（所选皮肤的单元已卸载时为 undefined）。 */
  active(): string | undefined
  /** 用户选皮肤；undefined 即显式选「内置样式（不换皮）」，此后不再回落默认皮肤（Q92）。 */
  choose(name: string | undefined): void
  /** 清掉记下的选择，回到首次启动时的状态：按 Q92 套用内置默认皮肤（Q95）。 */
  reset(): void
}

/** 第三方剧情输入方案（来自 input:scheme@1，§18 Platform、§28 Phase 4）。 */
export interface InputSchemeChoices {
  candidates(): Array<{ name: string; label?: string; builtin: boolean }>
  /** 用户记下的第三方方案名（使用内置方案时为 undefined；可能已卸载）。 */
  picked(): string | undefined
  /** 当前实际生效的方案名（回落时为 builtin）。 */
  active(): string
  /** 用户改选；undefined 或 builtin 切回内置方案。由外壳持久保存，失败返回错误提示。 */
  choose(name: string | undefined): Promise<string | undefined>
  /** 登记该方案的单元名；框架内置的为 undefined。 */
  source(name: string): string | undefined
}

/** 宿主后端实现位（来自 host:backend@1，§18 Platform、§28 Phase 4、TBD 6）。 */
export interface HostBackendChoices {
  candidates(): HostBackendCandidate[]
  /** 用户记下的选择：undefined 为跟随自动，'builtin' 为显式锁定内置宿主，其余为第三方后端名（可能已卸载）。 */
  picked(): string | undefined
  /** 当前实际生效的后端名（回落时为 builtin）。 */
  active(): string
  /** 用户改选；undefined 为跟随自动，'builtin' 为显式锁定内置宿主。由外壳严格事务持久保存，失败返回错误提示。 */
  choose(name: string | undefined): Promise<string | undefined>
  /** 登记该后端的单元名；框架内置的为 undefined。 */
  source(name: string): string | undefined
}

export interface OnlineSettingsBridge {
  readonly control: OnlineControl
  /** 登记该 net:transport@1 适配器的单元名；内置为 undefined。 */
  transportSource(name: string): string | undefined
  /** 登记该 gacha:rng@1 实现的单元名；内置为 undefined。 */
  gachaRngSource?(name: string): string | undefined
  /** 登记该 payment:provider@1 提供方的单元名；内置为 undefined。 */
  paymentProviderSource?(name: string): string | undefined
  /** 持久化用户输入的自定义线路地址（非敏感配置）；undefined 表示清除。 */
  saveRoutePref(baseUrl: string | undefined, routeId: string | undefined): Promise<string | undefined>
  /** 持久化用户选定的 net:transport@1 适配器；undefined 表示内置。 */
  saveTransportPref(name: string | undefined): Promise<string | undefined>
  /** 持久化用户选定的 gacha:rng@1 实现；undefined 表示内置。 */
  saveGachaRngPref?(name: string | undefined): Promise<string | undefined>
  /** 持久化用户选定的 payment:provider@1 提供方；undefined 表示内置。 */
  savePaymentProviderPref?(name: string | undefined): Promise<string | undefined>
}

export interface SettingsScreenDeps {
  skins: SkinChoices
  ctx(): Context | undefined
  settings(): PlaybackSettings | undefined
  theme(): Theme
  setTheme(theme: Theme): void
  scale(): number
  setScale(scale: number): void
  scales: readonly number[]
  screens: ScreenChoices
  /** 剧情输入方案（input:scheme@1）；外壳交入。 */
  inputSchemes?: InputSchemeChoices
  /** 宿主后端（host:backend@1）；外壳交入。 */
  hostBackends?: HostBackendChoices
  languages: LanguageChoices
  /** 二次确认（模态层），确认后执行。 */
  confirm(title: string, body: string, onConfirm: () => void, confirmLabel?: string): void
  /** 单元装卸等变化时重画；返回退订。 */
  subscribe(listener: () => void): () => void
  /** §20 孤儿清理封闭控制面及人工管理弹窗入口（仅内置外壳交入，扩展单元不可访问）。 */
  gc?: SaveGcControl
  openGc?(): void
  /** Q125 自动与快速存档封闭控制面（仅内置外壳交入，扩展单元不可访问）。 */
  autoQuick?: SaveAutoQuickControl
  /** §28 Phase 4 云存档控制面与跨端包互通入口（仅内置外壳交入）。 */
  cloud?: SaveCloudControl
  syncCloud?(): Promise<void>
  openConflicts?(): void
  openExport?(): void
  openImport?(): void
  /** §29 Phase 5 Online 线路、传输与账号封闭控制面（仅内置外壳交入）。 */
  online?: OnlineSettingsBridge
}

const SCREEN_TITLES: Readonly<Record<string, string>> = { 'core:home': '主页', 'core:settings': '设置', 'core:story': '剧情', 'core:explore': '地图', 'core:gallery': '图鉴', 'core:quests': '任务', 'core:shop': '商店' }

const TEXTS: RowTexts = {
  volumes: {
    master: { label: '主总音量 (Master)', hint: '全局音量总线控制' },
    bgm: { label: '背景音乐 (BGM)', hint: '剧情与场景音乐音量' },
    se: { label: '动作与界面音效 (SE)', hint: '点击、转场与剧情效果音' },
    voice: { label: '角色台词语音 (Voice)', hint: '台词角色配音通道' },
    ambient: { label: '环境声效 (Ambient)', hint: '风雨、机械轰鸣与氛围声' },
  },
  cps: { label: '逐字排印速率 (CPS)', hint: '0 ~ 120 字/秒，0 为瞬显' },
  instant: '立即显示',
  delay: { label: '自动播放等待延迟', hint: '台词结束后的驻留等待时间' },
  fastUnread: { label: '快进跳过未读剧本', hint: '默认关闭；开启后遇到未读剧本不自动停顿' },
}

const HOST_TIER_LABELS: Readonly<Record<HostTier, string>> = {
  web: '网页基线',
  'tauri-desktop': 'Tauri 桌面',
  'tauri-mobile': 'Tauri 移动',
}

const VAULT_ISOLATION_LABELS: Readonly<Record<OnlineVaultIsolation, string>> = {
  'host-native': '原生宿主隔离（Tauri Rust 凭据保险库 · 令牌原文不进入 WebView）',
  'isolated-origin': '独立源隔离（浏览器独立信任页源 IndexedDB · 主壳不可读写）',
  'external-adapter': '第三方传输适配（已选用扩展适配器 · 不接触内置保险库令牌）',
  unsupported: '不支持持久化（当前无独立源保险库 · 按 R2 拒绝将凭据落盘主壳存储）',
}

const REALNAME_LABELS: Readonly<Record<string, string>> = {
  unverified: '未实名',
  pending: '审核中',
  verified: '已实名',
  rejected: '未通过',
}

type Group = 'keyboard' | 'audio' | 'text' | 'display' | 'storage' | 'platform' | 'route' | 'account'
const baseNav = (hasOnline: boolean): ReadonlyArray<[Group, string, boolean]> => [
  ['audio', '声音通道', true], ['text', '文字与阅读', true], ['display', '画面与皮肤', true],
  ['keyboard', '剧情键盘', true], ['storage', '存储与清理', true], ['platform', '宿主与平台', true],
  ['route', '下载线路', hasOnline], ['account', '账号', hasOnline],
]

const languageName = (tag: string) => {
  try {
    const name = new Intl.DisplayNames(['zh-CN'], { type: 'language' }).of(tag)
    return name && name !== tag ? `${name} (${tag})` : tag
  } catch {
    return tag
  }
}

export function settingsScreen(deps: SettingsScreenDeps, keyboard = createStoryKeyboard()): ScreenEntry {
  return {
    screen: 'core:settings',
    render(container, screenCtx) {
      let disposed = false
      const keyboardGroup = storyKeyboardSection(keyboard)
      const schemeHost = deps.inputSchemes ? h('div', { class: 'cs-row cs-impl cs-input-scheme' }) : undefined
      if (schemeHost) keyboardGroup.append(schemeHost)
      let schemeBusy = false
      let schemeStatus = ''
      const renderInputSchemes = () => {
        if (!schemeHost || !deps.inputSchemes) return
        const choices = deps.inputSchemes
        const candidates = choices.candidates()
        const picked = choices.picked()
        const activeName = choices.active()
        const thirdParty = candidates.filter((c) => !c.builtin)
        const unloaded = picked !== undefined && !candidates.some((c) => c.name === picked)
        const summary = unloaded
          ? `所选方案「${picked}」所属插件已卸载，暂按内置方案与上方剧情键盘响应；重新装载该插件后自动恢复。`
          : activeName !== 'builtin'
            ? `当前按第三方方案解释剧情输入；上方剧情键盘设置已保留，切回内置方案后立即恢复。系统 Esc、编辑区与独立信任页始终受保护。`
            : '当前使用内置方案与上方剧情键盘。第三方插件登记新方案后不会自动替换，需由你在此手动选用。'
        const selectScheme = async (value: string | undefined) => {
          if (schemeBusy || disposed) return
          schemeBusy = true
          schemeStatus = '正在保存输入方案…'
          renderInputSchemes()
          const error = await choices.choose(value)
          schemeBusy = false
          if (disposed || !root.isConnected) return
          schemeStatus = error ?? (value === undefined ? '已切换为内置方案，剧情键盘设置已生效。' : '输入方案已保存并生效。')
          draw()
        }
        const option = (
          value: string | undefined,
          labelNodes: Array<Node | false>,
          checked: boolean,
          disabled = false,
        ) => h('label', { class: 'cs-radio', 'data-skin': 'settings.scheme.opt' },
          h('input', {
            type: 'radio',
            name: 'cs-input-scheme',
            value: value ?? 'builtin',
            checked,
            disabled: schemeBusy || disabled,
            'data-skin': 'settings.scheme.radio',
            onchange: () => { void selectScheme(value) },
          }),
          ...labelNodes)
        replace(schemeHost,
          h('div', {},
            h('span', { class: 'settings-label', 'data-skin': 'settings.label.input-scheme' }, '剧情输入方案（input:scheme@1）'),
            h('p', { class: 'settings-hint' }, summary)),
          h('fieldset', { class: 'cs-impl-screen', 'data-skin': 'settings.scheme.list' },
            h('legend', {}, '输入解释方案'),
            option(undefined, [
              h('span', { class: 'cs-impl-name' }, '内置方案'),
              activeName === 'builtin' && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
              h('span', { class: 'cs-impl-source' }, '登记单元：框架内置 · 使用上方剧情键盘'),
            ], picked === undefined),
            ...thirdParty.map((c) => option(c.name, [
              h('span', { class: 'cs-impl-name' }, c.label ? `${c.label}（${c.name}）` : c.name),
              activeName === c.name && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
              h('span', { class: 'cs-impl-source' }, `登记单元：${choices.source(c.name) ?? '扩展单元'}`),
            ], picked === c.name)),
            unloaded && option(picked, [
              h('span', { class: 'cs-impl-name' }, picked),
              h('span', { class: 'cs-tag warn', 'data-skin': 'settings.tag.unloaded' }, '已卸载'),
            ], true, true)),
          schemeStatus && h('p', { class: 'settings-hint', role: 'status' }, schemeStatus))
      }
      const root = h('div', { class: 'cs-screen', 'data-skin': 'settings.frame' })
      ;(container as HTMLElement).append(root)
      const requestedGroup = screenCtx?.params?.group
      let active: Group = requestedGroup === 'route' || requestedGroup === 'account' || requestedGroup === 'storage' || requestedGroup === 'platform' || requestedGroup === 'keyboard' || requestedGroup === 'display' || requestedGroup === 'text'
        ? requestedGroup
        : 'audio'
      const sections = new Map<Group, HTMLElement>()

      const groupHead = (group: Group, title: string, hint: string, reset?: { title: string; body: string; run: () => void }) => h('div', { class: 'cs-group-head', 'data-skin': 'settings.group.head' },
        h('h2', { class: 'cs-group-title' }, title),
        h('span', { class: 'cs-group-hint' }, hint),
        reset && h('button', {
          class: 'cs-reset', type: 'button', 'data-skin': `settings.button.reset-${group}`,
          onclick: () => deps.confirm(reset.title, reset.body, () => { reset.run(); draw() }),
        }, '↺ 恢复本组默认'))

      const audio = (ctx: Context, settings: PlaybackSettings, rows: ReturnType<typeof settingsRows>) => h('section', { class: 'cs-group', 'data-skin': 'settings.group.audio', 'aria-label': '声音' },
        groupHead('audio', '音频通道混音平衡', '实时生效 · 默认全量 100%', {
          title: '确认恢复「声音通道」默认设置', body: '确定将主总音量、BGM、音效、语音和环境音全部重置为默认值（100%）吗？',
          run: () => resetSettings(ctx, settings, 'audio'),
        }),
        rows.mixerMissing && h('p', { class: 'note' }, '音频暂不可用'),
        ...rows.volumes)

      const language = () => {
        const select = h('select', {
          class: 'cs-select', id: 'cs-language', 'data-skin': 'settings.select.lang',
          onchange: () => deps.languages.set(select.value === '' ? undefined : select.value),
        }, h('option', { value: '', 'data-skin': 'settings.lang.opt.system' }, `跟随系统（默认）· ${deps.languages.system()}`))
        const chosen = deps.languages.chosen()
        void deps.languages.available().then((tags) => {
          if (disposed || !select.isConnected) return
          for (const tag of new Set([...tags, ...(chosen ? [chosen] : [])])) select.append(h('option', { value: tag, 'data-skin': 'settings.lang.opt' }, languageName(tag)))
          select.value = chosen ?? ''
        })
        return h('div', { class: 'settings-row cs-row' },
          h('label', { class: 'settings-label', for: 'cs-language', 'data-skin': 'settings.label.lang' }, '界面语言'),
          h('span', { class: 'settings-hint' }, '按语言取用剧本与扩展单元提供的文本（lang 表）；外壳自身的界面文字不随之切换'),
          select)
      }

      const text = (ctx: Context, settings: PlaybackSettings, rows: ReturnType<typeof settingsRows>) => h('section', { class: 'cs-group', 'data-skin': 'settings.group.text', 'aria-label': '文字' },
        groupHead('text', '文字排印与自动推进', 'CPS 默认 40 · 自动等待 1.5s', {
          title: '确认恢复「文字与阅读」默认设置', body: '确定将逐字速率恢复为 40 字/秒、自动等待 1.5 秒、快进不跳过未读，界面语言回到跟随系统吗？',
          run: () => { resetSettings(ctx, settings, 'text'); deps.languages.set(undefined) },
        }),
        language(),
        ...rows.reading)

      const choiceButtons = <T extends string | number>(items: ReadonlyArray<[T, string, string]>, current: T, set: (value: T) => void) =>
        h('div', { class: 'cs-choices', role: 'group' }, ...items.map(([value, label, skin]) => h('button', {
          class: `cs-choice${value === current ? ' active' : ''}`, type: 'button', 'aria-pressed': String(value === current), 'data-skin': skin,
          onclick: () => { set(value); draw() },
        }, label)))

      const implementations = () => {
        const shown = deps.screens.screens().filter((screen) => {
          const candidates = deps.screens.candidates(screen)
          const picked = deps.screens.picked(screen)
          // 只列有两个以上实现的界面；所选实现已卸载的照常列出（Q86、Q88）
          return candidates.length >= 2 || (picked !== undefined && !candidates.some((c) => c.name === picked))
        })
        if (shown.length === 0) return undefined
        return h('div', { class: 'cs-row cs-impl' },
          h('div', {}, h('span', { class: 'settings-label', 'data-skin': 'settings.label.impl' }, '界面实现'),
            h('p', { class: 'settings-hint' }, '同一界面有多个实现时选用哪一个；所选长期保存，所选实现卸载即回落')),
          ...shown.map((screen) => {
            const candidates = deps.screens.candidates(screen)
            const picked = deps.screens.picked(screen)
            const unloaded = picked !== undefined && !candidates.some((c) => c.name === picked)
            const name = `cs-impl-${screen}`
            const option = (value: string | undefined, label: Array<Node | false>, skin: string, checked: boolean) => h('label', { class: 'cs-radio', 'data-skin': skin },
              h('input', { type: 'radio', name, checked, 'data-skin': 'settings.impl.radio', onchange: () => { deps.screens.choose(screen, value); draw() } }), ...label)
            const resolved = deps.screens.resolve(screen)?.name
            return h('fieldset', { class: 'cs-impl-screen', 'data-skin': 'settings.impl.screen' },
              h('legend', {}, `${SCREEN_TITLES[screen] ?? screen}（${screen}）`),
              option(undefined, [h('span', {}, '跟随默认')], 'settings.impl.opt.default', picked === undefined),
              ...candidates.map((c) => option(c.name, [
                h('span', { class: 'cs-impl-name' }, c.builtin ? '内置' : c.name),
                c.declared && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.declared' }, '由数据包指定'),
                h('span', { class: 'cs-impl-source' }, `登记单元：${c.builtin ? '框架内置' : deps.screens.source(c.name) ?? '框架内置'}`),
              ], 'settings.impl.opt', picked === c.name)),
              unloaded && option(picked, [h('span', { class: 'cs-impl-name' }, picked), h('span', { class: 'cs-tag warn', 'data-skin': 'settings.tag.unloaded' }, '已卸载')], 'settings.impl.opt', true),
              h('p', { class: 'settings-hint' }, unloaded
                ? '所选实现已卸载，暂按默认显示；重新装载后恢复。'
                : `当前生效：${picked === undefined ? '跟随默认，' : ''}${resolved === undefined ? '无' : candidates.find((c) => c.name === resolved)?.builtin ? '内置' : resolved}`))
          }))
      }

      // 皮肤选择（Q74、Q85）：内置样式＋已登记的皮肤；所选皮肤的单元卸载时标出并按内置样式显示
      const skinList = () => {
        const chosen = deps.skins.chosen()
        const active = deps.skins.active()
        const card = (name: string | undefined, title: string, source: string, missing = false) => {
          const checked = name === chosen
          return h('button', {
            class: `cs-skin${checked ? ' active' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(checked), 'data-skin': 'settings.skin.card',
            onclick: () => { deps.skins.choose(name); draw() },
          }, h('span', { class: 'cs-skin-name' }, title),
          h('span', { class: 'cs-impl-source' }, source),
          checked && h('span', { class: `cs-tag${missing ? ' warn' : ''}`, 'data-skin': missing ? 'settings.tag.unloaded' : 'settings.tag.active' }, missing ? '所属单元已卸载 · 暂按内置样式' : '当前已生效'))
        }
        const listed = deps.skins.list()
        return h('div', { class: 'cs-row cs-skin-row' },
          h('div', {}, h('span', { class: 'settings-label', 'data-skin': 'settings.label.skin' }, '界面皮肤'),
            h('p', { class: 'settings-hint' }, '换皮可改设计变量、九宫格与控件属性（controls.json）；焦点框与 44×44 可点区域不变')),
          h('div', { class: 'cs-skins', role: 'radiogroup', 'aria-label': '界面皮肤' },
            card(undefined, '内置样式（不换皮）', '来源：框架内置'),
            ...listed.map((s) => card(s.name, s.name, `来源：${s.source || '（未取到来源）'}`)),
            chosen !== undefined && !listed.some((s) => s.name === chosen) && card(chosen, chosen, '来源：所属单元已卸载', true)),
          active === undefined && chosen !== undefined && listed.some((s) => s.name === chosen) && h('p', { class: 'settings-hint' }, '皮肤未能套用，已按内置样式显示；详见日志。'))
      }

      const display = () => h('section', { class: 'cs-group', 'data-skin': 'settings.group.display', 'aria-label': '画面' },
        groupHead('display', '视觉画面、缩放与皮肤', '默认浅色', {
          title: '确认恢复「画面与皮肤」默认设置', body: '确定将主题恢复为浅色、缩放恢复为 100%，皮肤回到默认皮肤，界面实现全部回到「跟随默认」吗？',
          run: () => {
            deps.setTheme('light')
            deps.setScale(100)
            for (const screen of deps.screens.screens()) deps.screens.choose(screen, undefined)
            deps.skins.reset()
          },
        }),
        h('div', { class: 'settings-row cs-row' },
          h('span', { class: 'settings-label', 'data-skin': 'settings.label.theme' }, '应用外观主题'),
          h('span', { class: 'settings-hint' }, '首次打开默认浅色'),
          choiceButtons<Theme>([['light', '浅色明朗（默认）', 'settings.theme.opt.light'], ['dark', '深色夜间', 'settings.theme.opt.dark']], deps.theme(), deps.setTheme)),
        h('div', { class: 'settings-row cs-row' },
          h('span', { class: 'settings-label', 'data-skin': 'settings.label.scale' }, '界面缩放比例'),
          h('span', { class: 'settings-hint' }, '沿用外壳的界面缩放档位'),
          choiceButtons<number>(deps.scales.map((s) => [s, s === 100 ? '100%（默认）' : `${s}%`, `settings.scale.opt.p${s}`]), deps.scale(), deps.setScale)),
        skinList(),
        implementations())

      type GcSnapshot = readonly [
        Awaited<ReturnType<SaveGcControl['config']>>,
        { scan: GcScanResult | undefined; scanError: string | undefined },
      ]
      let gcSnapshotPromise: Promise<GcSnapshot> | undefined
      const invalidateGcSnapshot = () => { gcSnapshotPromise = undefined }
      const loadGcSnapshot = (gc: SaveGcControl): Promise<GcSnapshot> => {
        if (!gcSnapshotPromise) {
          const scanState = gc.scan().then(
            (scan) => ({ scan, scanError: undefined as string | undefined }),
            (err: unknown) => ({ scan: undefined as GcScanResult | undefined, scanError: err instanceof Error ? err.message : String(err) }),
          )
          const pending: Promise<GcSnapshot> = Promise.all([gc.config(), scanState])
          gcSnapshotPromise = pending
          void pending.catch(() => {
            if (gcSnapshotPromise === pending) gcSnapshotPromise = undefined
          })
        }
        return gcSnapshotPromise
      }

      const storageGroup = () => {
        const gc = deps.gc
        const autoQuick = deps.autoQuick
        const section = h('section', { class: 'cs-group', 'data-skin': 'settings.group.storage', 'aria-label': '存储与清理' },
          groupHead('storage', '自动存档与存储清理', '自动存档按场景与分支本机轮转 · 孤儿关闭仅停提示仍继续记录', (gc || autoQuick) ? {
            title: '确认恢复「存储与清理」默认设置',
            body: gc && autoQuick
              ? '确定将自动存档全部恢复开启，并将孤儿清理恢复为：开启自动提醒、30 天未认领阈值、64 MiB 空间阈值与 7 天提醒冷却吗？'
              : autoQuick
                ? '确定恢复开启自动存档总开关、进入新场景与分支选择前触发吗？'
                : '确定恢复为：开启自动提醒、30 天未认领阈值、64 MiB 空间阈值与 7 天提醒冷却吗？',
            run: () => {
              invalidateGcSnapshot()
              void Promise.all([
                gc ? gc.resetConfig() : Promise.resolve(),
                autoQuick ? autoQuick.resetConfig() : Promise.resolve(),
              ]).then(() => { if (!disposed && root.isConnected) draw() })
            },
          } : undefined))

        if (autoQuick) {
          const autoBox = h('div', { class: 'cs-autosave-body', 'data-skin': 'settings.autosave.body' },
            h('p', { class: 'note' }, '正在读取自动存档设置…'))
          section.append(autoBox)
          void autoQuick.config().then((cfg) => {
            if (disposed || !section.isConnected) return
            const masterToggle = h('input', {
              type: 'checkbox',
              id: 'cs-autosave-enabled',
              class: 'cs-gc-check',
              checked: cfg.enabled,
              'data-skin': 'settings.autosave.toggle',
              onchange: () => {
                void autoQuick.setConfig({ enabled: masterToggle.checked }).then(() => {
                  if (!disposed && root.isConnected) draw()
                })
              },
            }) as HTMLInputElement
            const sceneToggle = h('input', {
              type: 'checkbox',
              id: 'cs-autosave-scene',
              class: 'cs-gc-check',
              checked: cfg.onSceneEnter,
              disabled: !cfg.enabled,
              'data-skin': 'settings.autosave.scene',
              onchange: () => {
                void autoQuick.setConfig({ onSceneEnter: sceneToggle.checked }).then(() => {
                  if (!disposed && root.isConnected) draw()
                })
              },
            }) as HTMLInputElement
            const choiceToggle = h('input', {
              type: 'checkbox',
              id: 'cs-autosave-choice',
              class: 'cs-gc-check',
              checked: cfg.onBeforeChoice,
              disabled: !cfg.enabled,
              'data-skin': 'settings.autosave.choice',
              onchange: () => {
                void autoQuick.setConfig({ onBeforeChoice: choiceToggle.checked }).then(() => {
                  if (!disposed && root.isConnected) draw()
                })
              },
            }) as HTMLInputElement
            replace(autoBox,
              h('div', { class: 'settings-row cs-row' },
                h('label', { class: 'settings-label', for: 'cs-autosave-enabled' }, '开启自动存档'),
                h('span', { class: 'settings-hint' }, '滚动保留 10 个本机自动存档槽（不入云同步 · 失败不打断剧情）'),
                masterToggle),
              h('div', { class: 'settings-row cs-row' },
                h('label', { class: 'settings-label', for: 'cs-autosave-scene' }, '进入新场景／节点时自动存档'),
                h('span', { class: 'settings-hint' }, '进入剧本节点时同步捕获画面与进度并异步写盘'),
                sceneToggle),
              h('div', { class: 'settings-row cs-row' },
                h('label', { class: 'settings-label', for: 'cs-autosave-choice' }, '进入分支选择前自动存档'),
                h('span', { class: 'settings-hint' }, '出现选项前保存当前状态（与节点入口同状态时自动去重）'),
                choiceToggle))
          }).catch(() => {
            if (disposed || !section.isConnected) return
            replace(autoBox, h('p', { class: 'note' }, '读取自动存档设置失败'))
          })
        }

        const body = h('div', { class: 'cs-gc-body' }, h('p', { class: 'note' }, gc ? '正在读取孤儿清理配置…' : '当前运行未挂载存档清理控制面'))
        section.append(body)

        const cloud = deps.cloud
        if (cloud) {
          const cloudBox = h('div', { class: 'cs-cloud-body', 'data-skin': 'settings.cloud.body' },
            h('p', { class: 'note' }, '正在读取云存档与跨端同步状态…'))
          section.append(cloudBox)
          void cloud.status().then((st) => {
            if (!section.isConnected) return
            const connText = st.connected ? `已连接（${st.backendName}）` : '离线队列模式（本地存储仍完整记录同步日志）'
            const lastText = st.lastSyncedAt > 0 ? (formatTime(st.lastSyncedAt) ?? String(st.lastSyncedAt)) : '尚未同步'
            replace(cloudBox,
              h('div', { class: 'settings-row cs-row' },
                h('span', { class: 'settings-label' }, '云存档与离线同步队列'),
                h('span', { class: 'settings-hint' },
                  `${connText} · 设备 ${st.deviceId} · 待推 ${st.queuedCount} · 冲突 ${st.conflictCount} · 跨端建议 ${st.pendingTombstoneCount} · 上次 ${lastText}`),
                h('div', { class: 'cloud-actions-row' },
                  h('button', {
                    class: 'btn',
                    type: 'button',
                    disabled: !deps.syncCloud,
                    'data-skin': 'settings.cloud.sync',
                    onclick: () => { void deps.syncCloud?.().then(() => { if (!disposed && root.isConnected) draw() }) },
                  }, st.queuedCount > 0 ? `立即云同步（${st.queuedCount}）` : '立即云同步'),
                  h('button', {
                    class: 'btn',
                    type: 'button',
                    disabled: !deps.openConflicts || st.conflictCount === 0,
                    'data-skin': 'settings.cloud.conflicts',
                    onclick: () => deps.openConflicts?.(),
                  }, st.conflictCount > 0 ? `裁决冲突 (${st.conflictCount})…` : '无待裁决冲突'))))
          }).catch(() => {
            if (!section.isConnected) return
            replace(cloudBox, h('p', { class: 'note' }, '读取云存档状态失败'))
          })
        }

        // 本地跨端存档包导出／导入独立于云存档开关，单机封闭构建仍可用于本地换机互通（M-2）
        if (deps.openExport || deps.openImport) {
          section.append(
            h('div', { class: 'settings-row cs-row' },
              h('span', { class: 'settings-label' }, 'Web ↔ Tauri 跨端存档包互通'),
              h('span', { class: 'settings-hint' }, '导入支持 SHA-256 完整性校验，冲突槽默认另存为副本，绝不静默覆盖'),
              h('div', { class: 'cloud-actions-row' },
                h('button', {
                  class: 'btn',
                  type: 'button',
                  disabled: !deps.openExport,
                  'data-skin': 'settings.cloud.export',
                  onclick: () => deps.openExport?.(),
                }, '导出存档包…'),
                h('button', {
                  class: 'btn',
                  type: 'button',
                  disabled: !deps.openImport,
                  'data-skin': 'settings.cloud.import',
                  onclick: () => deps.openImport?.(),
                }, '导入存档包…'))))
        }

        if (!gc) return section

        // 复用当次设置页会话的 GC 扫描快照，避免无关 draw() 重绘反复触发全量 gc.scan()（H-17）
        void loadGcSnapshot(gc).then(([cfg, { scan, scanError }]) => {
          if (!section.isConnected) return
          const MIB = 1024 * 1024
          const statusText = scanError
            ? `归属登记校验失败（按 fail-closed 禁止清理）：${scanError}`
            : `当前已记录孤儿块 ${scan!.all.length} 项（达阈值候选 ${scan!.triggered.length} 项），总占用 ${formatBytes(scan!.totalOrphanBytes) ?? `${scan!.totalOrphanBytes} B`}`

          const updateGcConfig = (patch: Parameters<SaveGcControl['setConfig']>[0]) => {
            invalidateGcSnapshot()
            void gc.setConfig(patch).then(() => { if (!disposed && root.isConnected) draw() })
          }

          const toggle = h('input', {
            type: 'checkbox',
            id: 'cs-gc-enabled',
            class: 'cs-gc-check',
            checked: cfg.enabled,
            'data-skin': 'settings.gc.toggle',
            onchange: () => updateGcConfig({ enabled: toggle.checked }),
          })

          const ageChoices: ReadonlyArray<[number, string, string]> = [
            [7, '7 天', 'settings.gc.age'],
            [14, '14 天', 'settings.gc.age'],
            [30, '30 天（默认）', 'settings.gc.age'],
            [90, '90 天', 'settings.gc.age'],
          ]
          const sizeChoices: ReadonlyArray<[number, string, string]> = [
            [16 * MIB, '16 MiB', 'settings.gc.bytes'],
            [64 * MIB, '64 MiB（默认）', 'settings.gc.bytes'],
            [256 * MIB, '256 MiB', 'settings.gc.bytes'],
            [1024 * MIB, '1 GiB', 'settings.gc.bytes'],
          ]
          const cooldownChoices: ReadonlyArray<[number, string, string]> = [
            [0, '同批只提示一次', 'settings.gc.cooldown'],
            [7, '每 7 天（默认）', 'settings.gc.cooldown'],
            [30, '每 30 天', 'settings.gc.cooldown'],
          ]

          replace(body,
            h('div', { class: 'settings-row cs-row' },
              h('label', { class: 'settings-label', for: 'cs-gc-enabled' }, '启动后自动提醒孤儿数据'),
              h('span', { class: 'settings-hint' }, '每次完成首帧渲染（boot:settled）后异步检查一次'),
              toggle),
            !cfg.enabled && h('p', { class: 'cs-gc-warning', 'data-skin': 'settings.gc.warning' }, '孤儿自动提醒已关闭：孤儿标记仍继续记录，若不手动清理，孤儿数据将无限累积。'),
            h('div', { class: 'settings-row cs-row' },
              h('span', { class: 'settings-label' }, '孤儿时长阈值'),
              h('span', { class: 'settings-hint' }, '自最后一次认领起算'),
              choiceButtons(ageChoices, cfg.maxAgeDays, (maxAgeDays) => updateGcConfig({ maxAgeDays }))),
            h('div', { class: 'settings-row cs-row' },
              h('span', { class: 'settings-label' }, '空间占用阈值'),
              h('span', { class: 'settings-hint' }, '单单元孤儿累计字节达到上限时列入候选'),
              choiceButtons(sizeChoices, cfg.maxBytes, (maxBytes) => updateGcConfig({ maxBytes }))),
            h('div', { class: 'settings-row cs-row' },
              h('span', { class: 'settings-label' }, '提醒冷却频率'),
              h('span', { class: 'settings-hint' }, '用户暂不处理后在冷却期内不重复打扰'),
              choiceButtons(cooldownChoices, cfg.cooldownDays, (cooldownDays) => updateGcConfig({ cooldownDays }))),
            h('div', { class: 'settings-row cs-row' },
              h('span', { class: 'settings-label' }, '手工检查与清除'),
              h('span', { class: 'settings-hint' }, statusText),
              h('button', {
                class: 'btn',
                type: 'button',
                disabled: !deps.openGc,
                'data-skin': 'settings.gc.button.scan',
                onclick: () => {
                  invalidateGcSnapshot()
                  deps.openGc?.()
                },
              }, '立即扫描并管理孤儿数据…')))
        }).catch(() => {
          if (!section.isConnected) return
          replace(body, h('p', { class: 'note' }, '读取孤儿清理状态失败'))
        })
        return section
      }

      const placeholder = (group: 'route' | 'account', title: string) => h('section', { class: 'cs-group disabled', 'data-skin': `settings.group.${group}`, 'aria-label': title, 'aria-disabled': 'true' },
        h('div', { class: 'cs-group-head', 'data-skin': 'settings.group.head' }, h('h2', { class: 'cs-group-title' }, title), h('span', { class: 'cs-tag warn', 'data-skin': 'settings.tag.unavailable' }, '暂未提供')))

      // —— Phase 5 第 1 批：下载线路、网络传输（net:transport@1）与账号（account:auth） ——
      let onlineBusy = false
      let routeStatus = ''
      let routeInputDraft = ''
      let routeInputDirty = false
      let routeSnapshot: OnlineRouteSnapshot | undefined
      let accountSession: AccountSessionSummary | undefined
      let accountFeedback = ''
      let transferResult = ''
      let lastAuthState: boolean | undefined
      let lastAccountId: string | undefined
      let onlineGen = 0

      // 在界面重画期间复用在线文本输入框，避免后台刷新触发 draw() 时丢失焦距与在途输入
      const urlInput = h('input', {
        type: 'url',
        class: 'cs-input',
        placeholder: 'https://api.example.invalid',
        'aria-label': '在线服务线路地址',
        'data-skin': 'settings.route.url',
        oninput: () => {
          routeInputDirty = true
          routeInputDraft = urlInput.value
        },
      }) as HTMLInputElement
      const userInput = h('input', {
        type: 'text', class: 'cs-input', placeholder: '账号', autocomplete: 'username',
        'aria-label': '登录账号', 'data-skin': 'settings.account.username',
      }) as HTMLInputElement
      const passInput = h('input', {
        type: 'password', class: 'cs-input', placeholder: '密码（直传宿主保险库）', autocomplete: 'off',
        'aria-label': '登录密码', 'data-skin': 'settings.account.password',
      }) as HTMLInputElement
      const trfCodeInput = h('input', {
        type: 'text', class: 'cs-input', placeholder: '一次性引继码', autocomplete: 'off',
        'aria-label': '引继码', 'data-skin': 'settings.account.transfer-code',
      }) as HTMLInputElement
      const trfPassInput = h('input', {
        type: 'password', class: 'cs-input', placeholder: '引继密码', autocomplete: 'off',
        'aria-label': '引继密码', 'data-skin': 'settings.account.transfer-pass',
      }) as HTMLInputElement
      const issuePassInput = h('input', {
        type: 'password', class: 'cs-input', placeholder: '设定本次引继密码（不落盘本地）', autocomplete: 'off',
        'aria-label': '签发引继密码', 'data-skin': 'settings.account.transfer-pass',
      }) as HTMLInputElement
      const rnNameInput = h('input', {
        type: 'text', class: 'cs-input', placeholder: '实名姓名（直传远端不落盘）', autocomplete: 'off',
        'aria-label': '实名姓名', 'data-skin': 'settings.account.realname-name',
      }) as HTMLInputElement
      const rnIdInput = h('input', {
        type: 'password', class: 'cs-input', placeholder: '证件号码（直传远端不落盘）', autocomplete: 'off',
        'aria-label': '证件号码', 'data-skin': 'settings.account.realname-id',
      }) as HTMLInputElement
      const persistentOnlineInputs = [urlInput, userInput, passInput, trfCodeInput, trfPassInput, issuePassInput, rnNameInput, rnIdInput] as const

      const syncAccountInputCleanup = (
        sess: AccountSessionSummary | undefined,
        opts?: { preserveAccountFeedback?: boolean; preserveRouteStatus?: boolean },
      ) => {
        const authed = sess?.authenticated === true
        const nextId = authed ? sess?.accountId : undefined
        if (lastAuthState !== undefined && (authed !== lastAuthState || (authed && lastAccountId !== nextId))) {
          userInput.value = ''
          passInput.value = ''
          trfCodeInput.value = ''
          trfPassInput.value = ''
          issuePassInput.value = ''
          rnNameInput.value = ''
          rnIdInput.value = ''
          transferResult = ''
          if (!opts?.preserveAccountFeedback) accountFeedback = ''
          if (!opts?.preserveRouteStatus) routeStatus = ''
        }
        lastAuthState = authed
        lastAccountId = nextId
      }

      const refreshOnlineState = () => {
        const bridge = deps.online
        if (!bridge || disposed) return
        const gen = ++onlineGen
        void Promise.all([
          bridge.control.activeRoute().catch(() => undefined),
          bridge.control.session().catch(() => undefined),
        ]).then(([snap, sess]) => {
          if (disposed || gen !== onlineGen) return
          routeSnapshot = snap
          accountSession = sess
          syncAccountInputCleanup(sess)
          if (!routeInputDirty) {
            routeInputDraft = snap?.activeBaseUrl ?? ''
            urlInput.value = routeInputDraft
          }
          if (root.isConnected) draw()
        })
      }

      const routeGroup = () => {
        const bridge = deps.online
        if (!bridge) return placeholder('route', '资源下载线路偏好')
        const snap = routeSnapshot
        const candidates = bridge.control.transports()
        const pickedTransport = bridge.control.pickedTransport()
        const activeTransport = bridge.control.activeTransport()
        const thirdPartyTransports = candidates.filter((c) => !c.builtin)
        const unloadedTransport = pickedTransport !== undefined && !candidates.some((c) => c.name === pickedTransport)
        urlInput.disabled = onlineBusy
        if (!routeInputDirty && !onlineBusy) urlInput.value = routeInputDraft || snap?.activeBaseUrl || ''

        const runRouteTask = async (label: string, fn: () => Promise<void>) => {
          if (onlineBusy || disposed) return
          onlineBusy = true
          routeStatus = label
          draw()
          try {
            await fn()
            const gen = ++onlineGen
            const [snap, sess] = await Promise.all([
              bridge.control.activeRoute(),
              bridge.control.session(),
            ])
            if (!disposed && gen === onlineGen) {
              routeSnapshot = snap
              accountSession = sess
              syncAccountInputCleanup(sess, { preserveRouteStatus: true })
            }
          } catch (error) {
            if (!disposed) routeStatus = error instanceof Error ? error.message : String(error)
          } finally {
            onlineBusy = false
            if (!disposed && root.isConnected) draw()
          }
        }

        const section = h('section', { class: 'cs-group', 'data-skin': 'settings.group.route', 'aria-label': '下载线路' },
          groupHead('route', '下载线路与网络传输', `开放协议 v${snap?.protocolVersion ?? 1} · 离线时单机功能照常可用`))

        const statusSummary = snap?.activeBaseUrl
          ? `当前线路：${snap.routes.find((r) => r.id === snap.activeRouteId)?.label ?? snap.activeRouteId}（${snap.activeBaseUrl}）`
          : '当前处于离线模式（未配置在线线路，单机与离线导入照常运行）'

        section.append(
          h('div', { class: 'cs-row cs-impl' },
            h('div', {},
              h('span', { class: 'settings-label' }, '在线服务线路（https）'),
              h('p', { class: 'settings-hint', 'data-skin': 'settings.route.status' }, routeStatus || statusSummary)),
            h('div', { class: 'cs-online-form' },
              urlInput,
              h('div', { class: 'cs-online-actions' },
                h('button', {
                  class: 'btn primary',
                  type: 'button',
                  disabled: onlineBusy,
                  'data-skin': 'settings.route.save',
                  onclick: () => {
                    void runRouteTask('正在校验并应用线路…', async () => {
                      const next = await bridge.control.setCustomRoute(urlInput.value.trim() || undefined)
                      routeInputDraft = next.activeBaseUrl ?? ''
                      routeInputDirty = false
                      urlInput.value = routeInputDraft
                      const err = await bridge.saveRoutePref(next.activeBaseUrl, next.activeRouteId)
                      routeStatus = err ?? (next.activeBaseUrl ? `已切换到线路：${next.activeBaseUrl}` : '已切回离线模式')
                    })
                  },
                }, '应用线路'),
                h('button', {
                  class: 'btn',
                  type: 'button',
                  disabled: onlineBusy || !snap?.activeBaseUrl,
                  'data-skin': 'settings.route.clear',
                  onclick: () => {
                    void runRouteTask('正在切回离线模式…', async () => {
                      await bridge.control.setCustomRoute(undefined)
                      await bridge.control.selectRoute(undefined)
                      routeInputDraft = ''
                      routeInputDirty = false
                      urlInput.value = ''
                      await bridge.saveRoutePref(undefined, undefined)
                      routeStatus = '已切回离线模式'
                    })
                  },
                }, '切回离线'),
                h('button', {
                  class: 'btn',
                  type: 'button',
                  disabled: onlineBusy || !snap?.activeBaseUrl,
                  'data-skin': 'settings.route.probe',
                  onclick: () => {
                    void runRouteTask('正在向服务端探测线路（GET /v1/routes）…', async () => {
                      const fetched = await bridge.control.routes({ remote: true })
                      routeStatus = `探测成功，服务端返回 ${fetched.length} 条可用线路`
                    })
                  },
                }, '探测线路'),
                h('button', {
                  class: 'btn',
                  type: 'button',
                  disabled: onlineBusy || !snap?.activeBaseUrl,
                  'data-skin': 'settings.route.check-hotfix',
                  onclick: () => {
                    void runRouteTask('正在检查远端热更新与签名清单…', async () => {
                      const st = await bridge.control.hotfix.check()
                      const signNote = st.signingListUpdated ? ' · 官方签名清单已同步' : ''
                      const forbidNote = st.forbiddenCount > 0 ? ` · 已拦截 ${st.forbiddenCount} 项越权条目` : ''
                      routeStatus = st.pendingCount > 0
                        ? `发现 ${st.pendingCount} 项可更新包（批次 ${st.releaseId ?? '默认'}），请返回外壳下载浮层点击「立即更新」${signNote}${forbidNote}`
                        : `当前已是最新（批次 ${st.releaseId ?? '默认'}）${signNote}${forbidNote}`
                    })
                  },
                }, '检查更新与签名清单')))))

        if (snap && snap.routes.length > 0) {
          section.append(
            h('fieldset', { class: 'cs-impl-screen', 'data-skin': 'settings.route.list' },
              h('legend', {}, '已发现与已配置线路'),
              ...snap.routes.map((r) => h('label', { class: 'cs-radio', 'data-skin': 'settings.route.opt' },
                h('input', {
                  type: 'radio',
                  name: 'cs-online-route',
                  value: r.id,
                  checked: snap.activeRouteId === r.id,
                  disabled: onlineBusy,
                  'data-skin': 'settings.route.radio',
                  onchange: () => {
                    void runRouteTask(`正在切换线路「${r.label}」…`, async () => {
                      const next = await bridge.control.selectRoute(r.id)
                      routeInputDraft = next.activeBaseUrl ?? ''
                      routeInputDirty = false
                      urlInput.value = routeInputDraft
                      await bridge.saveRoutePref(next.activeBaseUrl, next.activeRouteId)
                      routeStatus = `已切换至线路：${r.label}`
                    })
                  },
                }),
                h('span', { class: 'cs-impl-name' }, r.label),
                snap.activeRouteId === r.id && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
                h('span', { class: 'cs-impl-source' }, `${r.baseUrl}${r.region ? ` · ${r.region}` : ''}${r.latencyMs !== undefined ? ` · ${r.latencyMs} ms` : ''}`)))))
        }

        const transportOpt = (
          value: string | undefined,
          labelNodes: Array<Node | false>,
          checked: boolean,
          disabled = false,
        ) => h('label', { class: 'cs-radio', 'data-skin': 'settings.transport.opt' },
          h('input', {
            type: 'radio',
            name: 'cs-online-transport',
            value: value ?? 'builtin',
            checked,
            disabled: onlineBusy || disabled,
            'data-skin': 'settings.transport.radio',
            onchange: () => {
              void runRouteTask('正在保存网络传输适配器选择…', async () => {
                const err = await bridge.saveTransportPref(value)
                if (err) {
                  routeStatus = err
                  return
                }
                bridge.control.selectTransport(value)
                routeStatus = value ? `已切换至第三方传输适配器：${value}` : '已切回框架内置传输（宿主持有凭据保险库）'
              })
            },
          }),
          ...labelNodes)

        section.append(
          h('div', { class: 'cs-row cs-impl' },
            h('div', {},
              h('span', { class: 'settings-label' }, '网络传输适配器（net:transport@1）'),
              h('p', { class: 'settings-hint' }, '注册第三方适配器不会自动替换内置传输；第三方适配器拿不到内置凭据保险库的令牌。')),
            h('fieldset', { class: 'cs-impl-screen', 'data-skin': 'settings.transport.list' },
              h('legend', {}, '传输实现'),
              transportOpt(undefined, [
                h('span', { class: 'cs-impl-name' }, '框架内置传输（宿主持有凭据保险库）'),
                activeTransport === 'builtin' && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
                h('span', { class: 'cs-impl-source' }, '登记单元：框架内置 · 开放 REST/JSON v1 协议'),
              ], pickedTransport === undefined),
              ...thirdPartyTransports.map((c) => transportOpt(c.name, [
                h('span', { class: 'cs-impl-name' }, c.label ? `${c.label}（${c.name}）` : c.name),
                activeTransport === c.name && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
                h('span', { class: 'cs-impl-source' }, `登记单元：${bridge.transportSource(c.name) ?? '扩展单元'}${c.supportsAccount ? ' · 含账号适配' : ' · 仅公开请求'}`),
              ], pickedTransport === c.name)),
              unloadedTransport && transportOpt(pickedTransport, [
                h('span', { class: 'cs-impl-name' }, pickedTransport),
                h('span', { class: 'cs-tag warn', 'data-skin': 'settings.tag.unloaded' }, '已卸载'),
              ], true, true))))

        const rngCandidates = bridge.control.gachaRngs()
        const pickedRng = bridge.control.pickedGachaRng()
        const activeRng = bridge.control.activeGachaRng()
        const thirdPartyRngs = rngCandidates.filter((c) => !c.builtin)
        const unloadedRng = pickedRng !== undefined && !rngCandidates.some((c) => c.name === pickedRng)
        const rngOpt = (
          value: string | undefined,
          labelNodes: Array<Node | false>,
          checked: boolean,
          disabled = false,
        ) => h('label', { class: 'cs-radio', 'data-skin': 'settings.gacha.rng.opt' },
          h('input', {
            type: 'radio',
            name: 'cs-online-gacha-rng',
            value: value ?? 'builtin',
            checked,
            disabled: onlineBusy || disabled,
            'data-skin': 'settings.gacha.rng.radio',
            onchange: () => {
              void runRouteTask('正在保存扭蛋模拟随机实现选择…', async () => {
                const err = bridge.saveGachaRngPref ? await bridge.saveGachaRngPref(value) : undefined
                if (err) {
                  routeStatus = err
                  return
                }
                bridge.control.selectGachaRng(value)
                routeStatus = value ? `已切换模拟随机实现：${value}` : '已切回框架内置模拟随机实现'
              })
            },
          }),
          ...labelNodes)

        section.append(
          h('div', { class: 'cs-row cs-impl' },
            h('div', {},
              h('span', { class: 'settings-label' }, '扭蛋模拟随机实现（gacha:rng@1）'),
              h('p', { class: 'settings-hint' }, '仅用于本地模拟抽卡预览，绝不替代服务端真实抽卡判定。')),
            h('fieldset', { class: 'cs-impl-screen', 'data-skin': 'settings.gacha.rng.list' },
              h('legend', {}, '模拟随机实现'),
              rngOpt(undefined, [
                h('span', { class: 'cs-impl-name' }, '框架内置模拟随机实现'),
                activeRng === 'builtin' && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
                h('span', { class: 'cs-impl-source' }, '登记单元：框架内置'),
              ], pickedRng === undefined),
              ...thirdPartyRngs.map((c) => rngOpt(c.name, [
                h('span', { class: 'cs-impl-name' }, c.label ? `${c.label}（${c.name}）` : c.name),
                activeRng === c.name && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
                h('span', { class: 'cs-impl-source' }, `登记单元：${bridge.gachaRngSource?.(c.name) ?? '扩展单元'}`),
              ], pickedRng === c.name)),
              unloadedRng && rngOpt(pickedRng, [
                h('span', { class: 'cs-impl-name' }, pickedRng),
                h('span', { class: 'cs-tag warn', 'data-skin': 'settings.tag.unloaded' }, '已卸载'),
              ], true, true))))

        const payCandidates = bridge.control.paymentProviders()
        const pickedPay = bridge.control.pickedPaymentProvider()
        const activePay = bridge.control.activePaymentProvider()
        const thirdPartyPay = payCandidates.filter((c) => !c.builtin)
        const unloadedPay = pickedPay !== undefined && !payCandidates.some((c) => c.name === pickedPay)
        const payOpt = (
          value: string | undefined,
          labelNodes: Array<Node | false>,
          checked: boolean,
          disabled = false,
        ) => h('label', { class: 'cs-radio', 'data-skin': 'settings.payment.provider.opt' },
          h('input', {
            type: 'radio',
            name: 'cs-online-payment-provider',
            value: value ?? 'builtin',
            checked,
            disabled: onlineBusy || disabled,
            'data-skin': 'settings.payment.provider.radio',
            onchange: () => {
              void runRouteTask('正在保存支付提供方选择…', async () => {
                const err = bridge.savePaymentProviderPref ? await bridge.savePaymentProviderPref(value) : undefined
                if (err) {
                  routeStatus = err
                  return
                }
                bridge.control.selectPaymentProvider(value)
                routeStatus = value ? `已切换支付提供方：${value}（不访问内置保险库）` : '已切回框架内置支付通道'
              })
            },
          }),
          ...labelNodes)

        section.append(
          h('div', { class: 'cs-row cs-impl' },
            h('div', {},
              h('span', { class: 'settings-label' }, '支付提供方（payment:provider@1）'),
              h('p', { class: 'settings-hint' }, '第三方提供方仅由用户手动选用且严禁读取内置凭据保险库或宿主回调秘钥。')),
            h('fieldset', { class: 'cs-impl-screen', 'data-skin': 'settings.payment.provider.list' },
              h('legend', {}, '支付通道实现'),
              payOpt(undefined, [
                h('span', { class: 'cs-impl-name' }, '框架内置支付通道（宿主持有凭据）'),
                activePay === 'builtin' && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
                h('span', { class: 'cs-impl-source' }, '登记单元：框架内置'),
              ], pickedPay === undefined),
              ...thirdPartyPay.map((c) => payOpt(c.name, [
                h('span', { class: 'cs-impl-name' }, c.label ? `${c.label}（${c.name}）` : c.name),
                activePay === c.name && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
                h('span', { class: 'cs-impl-source' }, `登记单元：${bridge.paymentProviderSource?.(c.name) ?? '扩展单元'} · ${c.channelKind}`),
              ], pickedPay === c.name)),
              unloadedPay && payOpt(pickedPay, [
                h('span', { class: 'cs-impl-name' }, pickedPay),
                h('span', { class: 'cs-tag warn', 'data-skin': 'settings.tag.unloaded' }, '已卸载'),
              ], true, true))))

        return section
      }

      const accountGroup = () => {
        const bridge = deps.online
        if (!bridge) return placeholder('account', '账号')
        const sess = accountSession
        const isolation = sess?.vaultIsolation ?? routeSnapshot?.vaultIsolation ?? 'unsupported'
        const authenticated = sess?.authenticated === true
        const hasRoute = Boolean(routeSnapshot?.activeBaseUrl)
        const rnLabel = sess?.realname ? (REALNAME_LABELS[sess.realname.status] ?? sess.realname.status) : '未实名'

        const runAccountTask = async (label: string, fn: () => Promise<void>) => {
          if (onlineBusy || disposed) return
          onlineBusy = true
          accountFeedback = label
          draw()
          try {
            await fn()
            const gen = ++onlineGen
            const [sess, snap] = await Promise.all([
              bridge.control.session(),
              bridge.control.activeRoute(),
            ])
            if (!disposed && gen === onlineGen) {
              accountSession = sess
              syncAccountInputCleanup(accountSession, { preserveAccountFeedback: true })
              routeSnapshot = snap
            }
          } catch (error) {
            if (!disposed) accountFeedback = error instanceof Error ? error.message : String(error)
          } finally {
            onlineBusy = false
            if (!disposed && root.isConnected) draw()
          }
        }

        const section = h('section', { class: 'cs-group', 'data-skin': 'settings.group.account', 'aria-label': '账号' },
          groupHead('account', '账号与宿主持有凭据', '密码、令牌与证件号直达宿主保险库，绝不写入主壳存储'))

        section.append(
          h('div', { class: 'cs-row cs-impl' },
            h('div', {},
              h('span', { class: 'settings-label' }, '凭据隔离边界'),
              h('p', { class: 'settings-hint', 'data-skin': 'settings.account.isolation' }, VAULT_ISOLATION_LABELS[isolation])),
            h('p', { class: 'settings-hint', 'data-skin': 'settings.account.summary' }, authenticated
              ? `已登录账号：${sess?.displayName ? `${sess.displayName}（${sess.accountId}）` : (sess?.accountId ?? '未知')} · 实名状态：${rnLabel}${sess?.expiresAt ? ` · 有效期至 ${formatTime(sess.expiresAt * 1000) ?? String(sess.expiresAt)}` : ''}`
              : '当前未登录（单机阅读、离线导入与本地存档不受影响）')))

        if (!authenticated) {
          userInput.disabled = onlineBusy
          passInput.disabled = onlineBusy
          trfCodeInput.disabled = onlineBusy
          trfPassInput.disabled = onlineBusy

          section.append(
            h('div', { class: 'cs-row cs-impl' },
              h('span', { class: 'settings-label' }, '账号密码登录'),
              h('div', { class: 'cs-online-form' },
                userInput,
                passInput,
                h('div', { class: 'cs-online-actions' },
                  h('button', {
                    class: 'btn primary',
                    type: 'button',
                    disabled: onlineBusy || !hasRoute,
                    'data-skin': 'settings.account.login',
                    onclick: () => {
                      const username = userInput.value.trim()
                      const password = passInput.value
                      passInput.value = ''
                      void runAccountTask('正在经宿主保险库登录…', async () => {
                        const s = await bridge.control.login({ username, password })
                        accountFeedback = `登录成功：${s.displayName ?? s.accountId ?? '已登录'}`
                      })
                    },
                  }, '登录')))),
            h('div', { class: 'cs-row cs-impl' },
              h('span', { class: 'settings-label' }, '跨端引继码登录'),
              h('div', { class: 'cs-online-form' },
                trfCodeInput,
                trfPassInput,
                h('div', { class: 'cs-online-actions' },
                  h('button', {
                    class: 'btn',
                    type: 'button',
                    disabled: onlineBusy || !hasRoute,
                    'data-skin': 'settings.account.transfer-redeem',
                    onclick: () => {
                      const transferCode = trfCodeInput.value.trim()
                      const transferPassword = trfPassInput.value
                      trfPassInput.value = ''
                      void runAccountTask('正在核销引继码…', async () => {
                        const s = await bridge.control.redeemTransfer({ transferCode, transferPassword })
                        accountFeedback = `引继登录成功：${s.displayName ?? s.accountId ?? '已登录'}`
                      })
                    },
                  }, '引继码登录')))))
        } else {
          issuePassInput.disabled = onlineBusy
          rnNameInput.disabled = onlineBusy
          rnIdInput.disabled = onlineBusy

          section.append(
            h('div', { class: 'cs-row cs-impl' },
              h('span', { class: 'settings-label' }, '会话管理'),
              h('div', { class: 'cs-online-actions' },
                h('button', {
                  class: 'btn',
                  type: 'button',
                  disabled: onlineBusy || !hasRoute,
                  'data-skin': 'settings.account.refresh',
                  onclick: () => {
                    void runAccountTask('正在刷新宿主持有会话…', async () => {
                      await bridge.control.refresh()
                      accountFeedback = '会话已刷新（新令牌保留在宿主保险库）'
                    })
                  },
                }, '刷新会话'),
                h('button', {
                  class: 'btn',
                  type: 'button',
                  disabled: onlineBusy,
                  'data-skin': 'settings.account.logout',
                  onclick: () => deps.confirm('确认退出登录', '确定退出当前账号并清空本地宿主持有的会话令牌吗？', () => {
                    void runAccountTask('正在退出并清空宿主保险库…', async () => {
                      await bridge.control.logout()
                      transferResult = ''
                      accountFeedback = '已退出登录并清空本地凭据保险库'
                    })
                  }, '退出登录'),
                }, '退出登录'))),
            h('div', { class: 'cs-row cs-impl' },
              h('span', { class: 'settings-label' }, '签发跨端引继码'),
              h('div', { class: 'cs-online-form' },
                issuePassInput,
                h('div', { class: 'cs-online-actions' },
                  h('button', {
                    class: 'btn',
                    type: 'button',
                    disabled: onlineBusy || !hasRoute,
                    'data-skin': 'settings.account.transfer-issue',
                    onclick: () => {
                      const transferPassword = issuePassInput.value
                      issuePassInput.value = ''
                      void runAccountTask('正在签发引继码…', async () => {
                        const res = await bridge.control.issueTransfer({ transferPassword })
                        transferResult = `已签发引继码：${res.transferCode}${res.expiresAt ? `（有效期至 ${formatTime(res.expiresAt * 1000) ?? String(res.expiresAt)}）` : ''}`
                        accountFeedback = '引继码签发成功，请妥善记录'
                      })
                    },
                  }, '签发引继码'))),
              transferResult && h('p', { class: 'settings-hint', 'data-skin': 'settings.account.transfer-result' }, transferResult)),
            h('div', { class: 'cs-row cs-impl' },
              h('span', { class: 'settings-label' }, '实名核验'),
              h('div', { class: 'cs-online-form' },
                rnNameInput,
                rnIdInput,
                h('div', { class: 'cs-online-actions' },
                  h('button', {
                    class: 'btn',
                    type: 'button',
                    disabled: onlineBusy || !hasRoute,
                    'data-skin': 'settings.account.realname-sync',
                    onclick: () => {
                      void runAccountTask('正在同步实名核验状态…', async () => {
                        const rn = await bridge.control.realnameStatus({ remote: true })
                        accountFeedback = `实名状态：${REALNAME_LABELS[rn.status] ?? rn.status}`
                      })
                    },
                  }, '同步实名状态'),
                  h('button', {
                    class: 'btn primary',
                    type: 'button',
                    disabled: onlineBusy || !hasRoute,
                    'data-skin': 'settings.account.realname-submit',
                    onclick: () => {
                      const legalName = rnNameInput.value.trim()
                      const idNumber = rnIdInput.value.trim()
                      rnNameInput.value = ''
                      rnIdInput.value = ''
                      void runAccountTask('正在提交实名核验…', async () => {
                        const rn = await bridge.control.submitRealname({ legalName, idNumber })
                        accountFeedback = `实名核验已提交，当前状态：${REALNAME_LABELS[rn.status] ?? rn.status}`
                      })
                    },
                  }, '提交实名核验')))))
        }

        if (accountFeedback) {
          section.append(h('p', { class: 'settings-hint', role: 'status', 'data-skin': 'settings.account.feedback' }, accountFeedback))
        }
        return section
      }

      let hostBusy = false
      let hostStatus = ''
      const platformGroup = () => {
        const section = h('section', { class: 'cs-group', 'data-skin': 'settings.group.platform', 'aria-label': '宿主与平台' },
          groupHead('platform', '宿主后端与运行平台', '仅影响后续新装载与新作业 · 已装载单元不迁移'))
        const choices = deps.hostBackends
        if (!choices) {
          section.append(h('p', { class: 'note' }, '当前运行未挂载宿主后端切换入口'))
          return section
        }
        const candidates = choices.candidates()
        const picked = choices.picked()
        const activeName = choices.active()
        const builtinCandidate = candidates.find((c) => c.builtin)
        const thirdParty = candidates.filter((c) => !c.builtin)
        const unloaded = picked !== undefined && picked !== 'builtin' && !candidates.some((c) => c.name === picked)
        const summary = unloaded
          ? `所选宿主后端「${picked}」所属插件已卸载，当前回落内置宿主（不转由其他带能力档后端顶替）；重新装载该插件后自动恢复。`
          : picked === 'builtin'
            ? '已显式锁定内置宿主，忽略第三方后端的能力档自动匹配；切换仅影响后续新装载与新作业。'
            : picked !== undefined
              ? `当前显式使用第三方宿主后端「${activeName}」；已装载单元保留原能力对象不迁移。`
              : activeName === 'builtin'
                ? '当前为「跟随自动」模式（优先级：用户显式选择 ＞ 能力档位匹配 ＞ 内置默认），不接受数据包自动声明切换。'
                : `当前为「跟随自动」模式，按能力档位自动启用了「${activeName}」；可手动切回内置宿主锁定。`
        const selectHost = async (value: string | undefined) => {
          if (hostBusy || disposed) return
          hostBusy = true
          hostStatus = '正在保存宿主后端选择…'
          draw()
          const error = await choices.choose(value)
          hostBusy = false
          if (disposed || !root.isConnected) return
          hostStatus = error ?? (value === undefined
            ? '已切换为跟随自动，后续新装载生效。'
            : value === 'builtin'
              ? '已锁定内置宿主，后续新装载生效。'
              : '宿主后端选择已保存并生效，仅影响后续新装载。')
          draw()
        }
        const option = (
          value: string | undefined,
          radioValue: string,
          labelNodes: Array<Node | false>,
          checked: boolean,
          disabled = false,
        ) => h('label', { class: 'cs-radio', 'data-skin': 'settings.host.opt' },
          h('input', {
            type: 'radio',
            name: 'cs-host-backend',
            value: radioValue,
            checked,
            disabled: hostBusy || disabled,
            'data-skin': 'settings.host.radio',
            onchange: () => { void selectHost(value) },
          }),
          ...labelNodes)
        section.append(
          h('div', { class: 'cs-row cs-impl cs-host-backend' },
            h('div', {},
              h('span', { class: 'settings-label', 'data-skin': 'settings.label.host-backend' }, '宿主后端（host:backend@1）'),
              h('p', { class: 'settings-hint' }, summary)),
            h('fieldset', { class: 'cs-impl-screen', 'data-skin': 'settings.host.list' },
              h('legend', {}, '宿主能力与模块执行后端'),
              option(undefined, '', [
                h('span', { class: 'cs-impl-name' }, '跟随自动（能力档位匹配 ＞ 内置）'),
                h('span', { class: 'cs-impl-source' }, '不接受数据包自动声明 · 仅按能力档或回落内置'),
              ], picked === undefined),
              option('builtin', 'builtin', [
                h('span', { class: 'cs-impl-name' }, `内置宿主（${HOST_TIER_LABELS[builtinCandidate?.tier ?? 'web']}）`),
                activeName === 'builtin' && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
                h('span', { class: 'cs-impl-source' }, '登记单元：框架内置 · 显式选用时忽略能力档自动匹配'),
              ], picked === 'builtin'),
              ...thirdParty.map((c) => option(c.name, c.name, [
                h('span', { class: 'cs-impl-name' }, `${c.name}（${HOST_TIER_LABELS[c.tier]}）`),
                activeName === c.name && h('span', { class: 'cs-tag', 'data-skin': 'settings.tag.active' }, '当前已生效'),
                h('span', { class: 'cs-impl-source' }, `登记单元：${choices.source(c.name) ?? '扩展单元'}${c.tiers?.length ? ` · 声明档位：${c.tiers.map((t) => HOST_TIER_LABELS[t]).join(' / ')}` : ''}`),
              ], picked === c.name)),
              unloaded && option(picked, picked, [
                h('span', { class: 'cs-impl-name' }, picked),
                h('span', { class: 'cs-tag warn', 'data-skin': 'settings.tag.unloaded' }, '已卸载'),
              ], true, true)),
            hostStatus && h('p', { class: 'settings-hint', role: 'status' }, hostStatus)))
        return section
      }

      function draw() {
        // 整体重画时保留内容区的滚动位置与持久在线输入框的焦点/光标
        const scrolled = root.querySelector('.cs-content')?.scrollTop ?? 0
        const activeEl = root.contains(root.ownerDocument.activeElement) ? root.ownerDocument.activeElement : null
        const focusedInput = persistentOnlineInputs.find((input) => input === activeEl)
        const selStart = focusedInput?.selectionStart ?? null
        const selEnd = focusedInput?.selectionEnd ?? null
        const ctx = deps.ctx()
        const settings = deps.settings()
        sections.clear()
        const body: HTMLElement[] = []
        if (ctx && settings) {
          const rows = settingsRows(ctx, settings, TEXTS, 'cs')
          body.push(audio(ctx, settings, rows), text(ctx, settings, rows))
        } else body.push(h('p', { class: 'note' }, '设置暂不可用：框架尚未就绪'))
        renderInputSchemes()
        body.push(display(), keyboardGroup, storageGroup(), platformGroup(), routeGroup(), accountGroup())
        for (const el of body) {
          const group = (el.getAttribute('data-skin') ?? '').replace('settings.group.', '') as Group
          if (group) sections.set(group, el)
        }
        const navItems = baseNav(Boolean(deps.online))
        replace(root,
          h('div', { class: 'cs-head', 'data-skin': 'settings.head' }, h('h1', { class: 'cs-title', 'data-skin': 'settings.title' }, '系统偏好与设置')),
          h('div', { class: 'cs-body' },
            h('nav', { class: 'cs-nav', 'aria-label': '设置分组' }, ...navItems.map(([group, label, enabled]) => h('button', {
              class: `cs-nav-item${group === active ? ' active' : ''}`, type: 'button', 'data-skin': `settings.nav.${group}`,
              'aria-current': group === active ? 'true' : undefined, disabled: !enabled,
              onclick: () => {
                active = group
                for (const item of root.querySelectorAll('.cs-nav-item')) item.classList.toggle('active', item.getAttribute('data-skin') === `settings.nav.${group}`)
                sections.get(group)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
              },
            }, label, !enabled && h('span', { class: 'cs-tag warn', 'data-skin': 'settings.tag.unavailable' }, '暂未提供')))),
            h('div', { class: 'cs-content' }, ...body)))
        root.querySelector('.cs-content')!.scrollTop = scrolled
        if (focusedInput && focusedInput.isConnected && !focusedInput.disabled) {
          focusedInput.focus({ preventScroll: true })
          if (selStart !== null && selEnd !== null) {
            try { focusedInput.setSelectionRange(selStart, selEnd) } catch { /* url 等输入类型可能不支持选区恢复 */ }
          }
        }
      }
      draw()
      refreshOnlineState()
      const unsubscribe = deps.subscribe(draw)
      const unsubscribeOnline = deps.online?.control.subscribe(() => refreshOnlineState())
      return () => {
        disposed = true
        unsubscribe()
        unsubscribeOnline?.()
        root.remove()
      }
    },
  }
}
