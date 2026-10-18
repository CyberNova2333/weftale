// 独立设置界面「画面」组的恢复默认（附录 D Q86、Q92、Q95）：回到首次启动时的状态——皮肤清掉记录、按 Q92 套默认皮肤，
// 不记成「显式选了内置样式」；界面实现回到「跟随默认」，主题与缩放回到浅色、100%。只在网页端跑。
import { Context } from 'cordis'
import { afterEach, expect, it } from 'vitest'
import { settingsScreen } from '../../src/shell/settings-screen'
import { DEFAULT_SETTINGS, type PlaybackSettings } from '../../src/shell/settings'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'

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
