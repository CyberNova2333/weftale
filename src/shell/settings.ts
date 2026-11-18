// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 播放设置抽屉（设计文稿附录 D Q58／Q59／Q65／Q67／Q69，doc-v1.58.0；agy Phase 2 设计稿 03，修订 03 放行）。
// 声音与文字两组的设置项由 settingsRows 构造，独立设置界面 core:settings 共用（Q74、Q86）。
// 抽屉是播放区的侧边抽屉（竖屏自底部升起），开合不暂停剧情与 BGM；拖动即生效，无确认按钮。
// 五条音量、逐字速度、自动等待与快进跳未读一并长期保存在外壳本地设置，启动时按它调用各服务（Q58、Q65、Q67）。
import type { Context } from 'cordis'
import { h } from '../shared/dom'
import type { MixerService, VolumeTarget } from '../core/audio/index'
import type { TextViewService } from '../core/text/index'
import type { AutoplayPolicy } from '../core/scriptplay/index'
import type { ImplSlot } from '../shared/slots'

export const SETTINGS_KEY = 'adv.shell.playback'
const VOLUME_TARGETS: ReadonlyArray<[VolumeTarget, string]> = [
  ['master', '总音量 Master'], ['bgm', '背景音乐 BGM'], ['se', '动作音效 SE'], ['voice', '角色语音 Voice'], ['ambient', '环境声 Ambient'],
]
const CPS_MAX = 120
const DELAY = { min: 500, max: 5000, step: 100 }

export interface PlaybackSettings {
  volumes: Record<VolumeTarget, number>
  cps: number
  delayMs: number
  fastUnread: boolean
}

/** 缺省值（Q58）：音量全 100%、逐字 40 字／秒、自动等待 1500 ms、快进不跳未读。 */
export const DEFAULT_SETTINGS: Readonly<PlaybackSettings> = Object.freeze({
  volumes: Object.freeze({ master: 1, bgm: 1, se: 1, voice: 1, ambient: 1 }),
  cps: 40,
  delayMs: 1500,
  fastUnread: false,
})

const inRange = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max

/** 读本地设置：逐项校验，不合格的项取缺省值。 */
export function loadSettings(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): PlaybackSettings {
  let raw: Partial<PlaybackSettings> = {}
  try {
    const text = storage?.getItem(SETTINGS_KEY)
    if (text) raw = JSON.parse(text) as Partial<PlaybackSettings>
  } catch {
    raw = {}
  }
  const volumes = { ...DEFAULT_SETTINGS.volumes }
  for (const [target] of VOLUME_TARGETS) {
    const v = (raw.volumes as Record<string, unknown> | undefined)?.[target]
    if (inRange(v, 0, 1)) volumes[target] = v
  }
  return {
    volumes,
    cps: inRange(raw.cps, 0, CPS_MAX) ? raw.cps : DEFAULT_SETTINGS.cps,
    delayMs: inRange(raw.delayMs, DELAY.min, DELAY.max) ? raw.delayMs : DEFAULT_SETTINGS.delayMs,
    fastUnread: typeof raw.fastUnread === 'boolean' ? raw.fastUnread : DEFAULT_SETTINGS.fastUnread,
  }
}

export function saveSettings(settings: PlaybackSettings, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // 存不了只影响下次启动
  }
}

interface Services {
  mixer?: MixerService
  text?: TextViewService
  policy?: AutoplayPolicy
}
const services = (ctx: Context): Services => ({
  mixer: ctx.get('audio:mixer') as MixerService | undefined,
  text: ctx.get('text:view') as TextViewService | undefined,
  policy: (ctx.get('autoplay:policy@1') as ImplSlot<AutoplayPolicy> | undefined)?.current()?.impl,
})

/** 把设置交给各服务；某个服务不在场即跳过该项。 */
export function applySettings(ctx: Context, settings: PlaybackSettings): void {
  const { mixer, text, policy } = services(ctx)
  if (mixer) for (const [target] of VOLUME_TARGETS) mixer.setVolume(target, settings.volumes[target])
  text?.setSpeed(settings.cps)
  policy?.set({ delayMs: settings.delayMs, fastUnread: settings.fastUnread })
}

export interface SettingsDrawer {
  open(): void
  close(): void
  toggle(): void
  isOpen(): boolean
}

/** 各设置项的文案：抽屉与独立设置界面各按自己的设计稿，控件与行为共用（Q74「复用设置抽屉各项」）。 */
export interface RowTexts {
  volumes: Readonly<Record<VolumeTarget, { label: string; hint?: string }>>
  cps: { label: string; hint?: string }
  instant: string
  delay: { label: string; hint?: string }
  fastUnread: { label: string; hint?: string; check?: string }
}

const DRAWER_TEXTS: RowTexts = {
  volumes: Object.fromEntries(VOLUME_TARGETS.map(([t, label]) => [t, { label }])) as RowTexts['volumes'],
  cps: { label: '逐字速率（CPS）' },
  instant: '立即显示',
  delay: { label: '自动播放等待' },
  fastUnread: { label: '快进跳过未读剧本', hint: '默认关闭：遇到未读台词自动停顿' },
}

/** 滑块拇指的皮肤名（伪元素上没法挂属性，由皮肤引擎经轨道的 data-skin-thumb 找到）。 */
const INSTANCE: Readonly<Record<VolumeTarget | 'cps' | 'delay', string>> = { master: 'master', bgm: 'bgm', se: 'se', voice: 'voice', ambient: 'ambient', cps: 'cps', delay: 'auto-delay' }

/**
 * 声音与文字两组的设置项（抽屉与独立设置界面共用）：改动即交给服务并长期保存。
 * idPrefix 区分两处同时存在时的元素 id。
 */
export function settingsRows(ctx: Context, settings: PlaybackSettings, texts: RowTexts, idPrefix: string) {
  const { mixer, text, policy } = services(ctx)
  // 勾选「立即显示」前的速度，取消勾选时回到它；原本就是 0 则回到缺省 40（修订说明-03 第 5 条）
  let beforeInstant = settings.cps || DEFAULT_SETTINGS.cps
  const commit = () => saveSettings(settings)
  const percent = (v: number) => `${Math.round(v * 100)}%`
  const cpsLabel = (cps: number) => (cps === 0 ? '立即显示' : `${cps} 字/秒`)
  const delayLabel = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`
  const label = (id: string, inst: string, t: { label: string; hint?: string }) => [
    h('label', { class: 'settings-label', for: id, 'data-skin': `settings.label.${inst}` }, t.label),
    t.hint !== undefined && h('span', { class: 'settings-hint' }, t.hint),
  ]

  const slider = (attrs: { inst: string; t: { label: string; hint?: string }; id: string; min: number; max: number; step?: number; value: number; text: string; disabled?: boolean }, onInput: (value: number, output: HTMLElement) => void) => {
    const output = h('span', { class: 'settings-value', id: `${attrs.id}-value`, 'data-skin': `settings.value.${attrs.inst}` }, attrs.text)
    const input = h('input', {
      type: 'range', class: 'settings-range', id: attrs.id, min: attrs.min, max: attrs.max, step: attrs.step ?? 1, value: attrs.value,
      'aria-describedby': `${attrs.id}-value`, disabled: attrs.disabled,
      'data-skin': `settings.range.track.${attrs.inst}`, 'data-skin-thumb': `settings.range.thumb.${attrs.inst}`,
      oninput: () => onInput(Number(input.value), output),
    })
    return { row: h('div', { class: 'settings-row' }, ...label(attrs.id, attrs.inst, attrs.t), output, input), input, output }
  }

  const volumes = VOLUME_TARGETS.map(([target]) => slider({
    inst: INSTANCE[target], t: texts.volumes[target], id: `${idPrefix}-volume-${target}`, min: 0, max: 100,
    value: Math.round(settings.volumes[target] * 100), text: percent(settings.volumes[target]), disabled: !mixer,
  }, (value, output) => {
    settings.volumes[target] = value / 100
    output.textContent = percent(settings.volumes[target])
    mixer?.setVolume(target, settings.volumes[target])
    commit()
  }).row)

  const cps = slider({ inst: INSTANCE.cps, t: texts.cps, id: `${idPrefix}-cps`, min: 0, max: CPS_MAX, value: settings.cps, text: cpsLabel(settings.cps), disabled: !text }, (value, output) => {
    settings.cps = value
    if (value > 0) beforeInstant = value
    output.textContent = cpsLabel(value)
    instant.checked = value === 0
    text?.setSpeed(value)
    commit()
  })
  const instant = h('input', {
    type: 'checkbox', class: 'settings-check', id: `${idPrefix}-instant`, checked: settings.cps === 0, disabled: !text, 'data-skin': 'settings.check.instant-print',
    onchange: () => {
      const value = instant.checked ? 0 : beforeInstant
      settings.cps = value
      cps.input.value = String(value)
      cps.output.textContent = cpsLabel(value)
      text?.setSpeed(value)
      commit()
    },
  })
  const delay = slider({
    inst: INSTANCE.delay, t: texts.delay, id: `${idPrefix}-delay`, min: DELAY.min, max: DELAY.max, step: DELAY.step, value: settings.delayMs, text: delayLabel(settings.delayMs), disabled: !policy,
  }, (value, output) => {
    settings.delayMs = value
    output.textContent = delayLabel(value)
    services(ctx).policy?.set({ delayMs: value })
    commit()
  })
  const fastUnread = h('input', {
    type: 'checkbox', role: 'switch', class: 'settings-switch', id: `${idPrefix}-fast-unread`, checked: settings.fastUnread, disabled: !policy, 'data-skin': 'settings.switch.fast-unread',
    onchange: () => {
      settings.fastUnread = fastUnread.checked
      services(ctx).policy?.set({ fastUnread: settings.fastUnread })
      commit()
    },
  })
  return {
    mixerMissing: !mixer,
    volumes,
    reading: [
      cps.row,
      h('label', { class: 'settings-check-label', for: `${idPrefix}-instant` }, instant, texts.instant),
      delay.row,
      h('div', { class: 'settings-row settings-toggle-row' },
        ...label(`${idPrefix}-fast-unread`, 'fast-unread', texts.fastUnread),
        texts.fastUnread.check !== undefined
          ? h('label', { class: 'settings-check-label', for: `${idPrefix}-fast-unread` }, fastUnread, texts.fastUnread.check)
          : fastUnread),
    ],
  }
}

/** 把一组设置恢复为已定默认值并交给各服务（Q86「恢复本组默认」）。 */
export function resetSettings(ctx: Context, settings: PlaybackSettings, group: 'audio' | 'text'): void {
  if (group === 'audio') settings.volumes = { ...DEFAULT_SETTINGS.volumes }
  else Object.assign(settings, { cps: DEFAULT_SETTINGS.cps, delayMs: DEFAULT_SETTINGS.delayMs, fastUnread: DEFAULT_SETTINGS.fastUnread })
  applySettings(ctx, settings)
  saveSettings(settings)
}

export function mountSettingsDrawer(ctx: Context, stage: HTMLElement, settings: PlaybackSettings): SettingsDrawer {
  let drawer: HTMLElement | undefined
  let opener: HTMLElement | null = null

  function render(): HTMLElement {
    const rows = settingsRows(ctx, settings, DRAWER_TEXTS, 'settings')
    const volumes = h('section', { class: 'settings-group settings-volumes', 'aria-label': '音频通道音量', 'data-skin': 'settings.group.audio' },
      h('h3', { class: 'settings-group-title' }, '音频通道音量（0–100%，默认 100%）'),
      rows.mixerMissing && h('p', { class: 'note' }, '音频暂不可用'),
      ...rows.volumes)
    const reading = h('section', { class: 'settings-group settings-reading', 'aria-label': '逐字速度与自动、快进', 'data-skin': 'settings.group.text' },
      h('h3', { class: 'settings-group-title' }, '文本逐字速率与自动／快进策略'),
      ...rows.reading)

    const root = h('aside', {
      class: 'settings-drawer', role: 'region', 'aria-label': '声音与排版设置', 'data-skin': 'settings.frame',
      onkeydown: (event: Event) => {
        if ((event as KeyboardEvent).key !== 'Escape') return
        event.stopPropagation()
        api.close()
      },
    },
    h('div', { class: 'settings-head', 'data-skin': 'settings.head' },
      h('h2', { class: 'settings-title', 'data-skin': 'settings.title' }, '声音与排版设置'),
      h('button', { class: 'settings-close', type: 'button', 'aria-label': '关闭设置', 'data-skin': 'settings.close', onclick: () => api.close() }, '✕')),
    h('div', { class: 'settings-body' }, volumes, reading))
    return root
  }

  const api: SettingsDrawer = {
    open() {
      if (drawer?.isConnected) return
      opener = document.activeElement as HTMLElement | null
      drawer = render()
      stage.append(drawer)
      stage.classList.add('settings-open')
      drawer.querySelector<HTMLElement>('.settings-close')?.focus()
    },
    close() {
      if (!drawer) return
      drawer.remove()
      drawer = undefined
      stage.classList.remove('settings-open')
      if (opener?.isConnected && !opener.closest('[inert]')) opener.focus()
      opener = null
    },
    toggle() { if (api.isOpen()) api.close(); else api.open() },
    isOpen: () => drawer?.isConnected === true,
  }
  return api
}

