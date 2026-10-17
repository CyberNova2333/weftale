// 播放设置抽屉与本地设置（设计文稿附录 D Q58／Q65／Q67／Q69，doc-v1.58.0；agy Phase 2 设计稿 03 与修订说明-03）。只在网页端跑。
import '../../src/shell/playback.css'
import { Context } from 'cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, SETTINGS_KEY, applySettings, loadSettings, mountSettingsDrawer, saveSettings, type PlaybackSettings } from '../../src/shell/settings'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'

const stages: HTMLElement[] = []
afterEach(() => {
  for (const stage of stages.splice(0)) stage.remove()
  localStorage.removeItem(SETTINGS_KEY)
})

const memory = (initial?: string) => {
  let value = initial ?? null
  return { getItem: () => value, setItem: (_k: string, v: string) => { value = v }, read: () => value }
}

function setup(settings: PlaybackSettings = loadSettings(memory())) {
  const ctx = new Context()
  const volumes: string[] = []
  const speeds: number[] = []
  const policy = builtinAutoplay()
  ctx.provide('audio:mixer', { setVolume: (target: string, value: number) => void volumes.push(`${target}=${value}`), volumes: () => ({}), unlocked: () => true })
  ctx.provide('text:view', { setSpeed: (cps: number) => void speeds.push(cps), speed: () => 40, render: async () => {} })
  ctx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: policy }) })
  const stage = document.createElement('section')
  stage.className = 'playback-stage'
  stage.style.cssText = 'position:relative;width:1280px;height:800px'
  document.body.append(stage)
  stages.push(stage)
  const drawer = mountSettingsDrawer(ctx, stage, settings)
  return { ctx, stage, drawer, settings, volumes, speeds, policy }
}

const input = (stage: Element, id: string) => stage.querySelector<HTMLInputElement>(`#${id}`)!
const slide = (el: HTMLInputElement, value: number) => {
  el.value = String(value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('本地设置', () => {
  it('缺省值为 Q58 所定；逐项校验，不合格的项取缺省值', () => {
    expect(loadSettings(memory())).toEqual(DEFAULT_SETTINGS)
    const mixed = loadSettings(memory(JSON.stringify({ volumes: { master: 0.3, bgm: 2, voice: 'x' }, cps: 0, delayMs: 100, fastUnread: true })))
    expect(mixed).toEqual({ volumes: { master: 0.3, bgm: 1, se: 1, voice: 1, ambient: 1 }, cps: 0, delayMs: 1500, fastUnread: true })
    expect(loadSettings(memory('不是 JSON'))).toEqual(DEFAULT_SETTINGS)
    const store = memory()
    saveSettings({ ...DEFAULT_SETTINGS, cps: 75 }, store)
    expect(loadSettings(store).cps).toBe(75)
  })

  it('启动时交给各服务：五条音量、逐字速度、自动等待与快进跳未读', () => {
    const t = setup()
    applySettings(t.ctx, { volumes: { master: 0.5, bgm: 0.4, se: 0.3, voice: 0.2, ambient: 0.1 }, cps: 80, delayMs: 2500, fastUnread: true })
    expect(t.volumes).toEqual(['master=0.5', 'bgm=0.4', 'se=0.3', 'voice=0.2', 'ambient=0.1'])
    expect(t.speeds).toEqual([80])
    expect(t.policy.get()).toMatchObject({ delayMs: 2500, fastUnread: true, mode: 'off' })
  })
})

describe('设置抽屉', () => {
  it('打开即聚焦关闭按钮；拖动即生效并保存；Esc 关闭并把焦点还给打开它的元素', () => {
    const t = setup()
    const opener = document.createElement('button')
    t.stage.append(opener)
    opener.focus()
    t.drawer.open()
    expect(t.drawer.isOpen()).toBe(true)
    expect(document.activeElement?.classList.contains('settings-close')).toBe(true)
    slide(input(t.stage, 'settings-volume-voice'), 35)
    expect(t.volumes).toEqual(['voice=0.35'])
    expect(t.stage.querySelector('#settings-volume-voice-value')!.textContent).toBe('35%')
    slide(input(t.stage, 'settings-delay'), 3200)
    expect(t.policy.get().delayMs).toBe(3200)
    expect(t.stage.querySelector('#settings-delay-value')!.textContent).toBe('3.2 秒')
    input(t.stage, 'settings-fast-unread').click()
    expect(t.policy.get().fastUnread).toBe(true)
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!)).toMatchObject({ volumes: { voice: 0.35 }, delayMs: 3200, fastUnread: true })
    t.stage.querySelector('.settings-drawer')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(t.drawer.isOpen()).toBe(false)
    expect(document.activeElement).toBe(opener)
  })

  it('逐字速度拖到 0 显示「立即显示」并勾上；先调到 75 再勾选、取消，回到 75；原本为 0 时取消勾选回到 40', () => {
    const t = setup()
    t.drawer.open()
    const cps = input(t.stage, 'settings-cps')
    const instant = input(t.stage, 'settings-instant')
    const label = t.stage.querySelector('#settings-cps-value')!
    slide(cps, 0)
    expect(label.textContent).toBe('立即显示')
    expect(instant.checked).toBe(true)
    slide(cps, 75)
    expect(label.textContent).toBe('75 字/秒')
    expect(instant.checked).toBe(false)
    instant.click()
    expect(cps.value).toBe('0')
    instant.click()
    expect(cps.value).toBe('75')
    expect(t.speeds).toEqual([0, 75, 0, 75])

    const zero = setup({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes }, cps: 0 })
    zero.drawer.open()
    expect(input(zero.stage, 'settings-instant').checked).toBe(true)
    input(zero.stage, 'settings-instant').click()
    expect(input(zero.stage, 'settings-cps').value).toBe('40')
  })

  it('横屏桌面抽屉宽 420 px、各项不经滚动可见；滑块与开关可点区域不小于 44 px', () => {
    const t = setup()
    t.drawer.open()
    const drawer = t.stage.querySelector<HTMLElement>('.settings-drawer')!
    expect(drawer.getBoundingClientRect().width).toBe(420)
    const body = drawer.querySelector<HTMLElement>('.settings-body')!
    expect(body.scrollHeight).toBeLessThanOrEqual(body.clientHeight)
    for (const range of drawer.querySelectorAll<HTMLElement>('.settings-range')) expect(range.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    for (const label of drawer.querySelectorAll<HTMLElement>('.settings-check-label, .settings-toggle-row')) expect(label.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
  })
})
