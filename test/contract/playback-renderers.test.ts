import { standardInputRoute } from '../../src/shared/input-route'
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { builtinRenderers } from '../../src/core/scriptplay/renderers'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'
import type { IrText } from '../../src/shared/ir'

const roots: HTMLElement[] = []
const stops: AbortController[] = []
afterEach(() => {
  for (const controller of stops.splice(0)) controller.abort()
  for (const root of roots.splice(0)) root.remove()
  vi.useRealTimers()
})

function setup() {
  vi.useFakeTimers()
  const root = document.createElement('div')
  const surface = document.createElement('section')
  root.append(surface)
  document.body.append(root)
  roots.push(root)
  const ctx = new Context()
  const listeners = new Set<() => void>()
  let language = 'one'
  ctx.provide('input:route', standardInputRoute)
  ctx.provide('platform:host', { surface: () => surface })
  ctx.provide('text:view', { render: async (text: IrText, target: Element) => {
    target.textContent = `${language}:${typeof text === 'string' ? text : Array.isArray(text) ? text.map((run) => run.text).join('') : text.key}`
  } })
  ctx.provide('i18n:runtime', { subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) } })
  const controller = new AbortController()
  stops.push(controller)
  return { root, surface, ctx, controller, renderers: builtinRenderers(ctx), listeners,
    language: () => { language = 'two'; for (const listener of listeners) listener() } }
}

const ready = () => vi.advanceTimersByTimeAsync(151)
const key = (target: Element, value: string, shiftKey = false) => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true }))

describe.skipIf(typeof document === 'undefined')('内置播放渲染器', () => {
  it('台词等待推进；150 毫秒防连击，结束后清理界面与语言订阅', async () => {
    const harness = setup()
    let finished = false
    const pending = harness.renderers.dialog.say({ text: '<b>纯文本</b>' }, harness.controller.signal).then(() => { finished = true })
    harness.surface.querySelector<HTMLElement>('.adv-dialog-view')!.click()
    await Promise.resolve()
    expect(finished).toBe(false)
    await ready()
    expect(document.activeElement?.classList.contains('adv-dialog-view')).toBe(true)
    expect(harness.surface.querySelector('b')).toBeNull()
    key(document.activeElement!, ' ')
    await pending
    expect(harness.surface.childElementCount).toBe(0)
    expect(harness.listeners.size).toBe(0)
  })

  it('只发 Cordis 界面请求；隐藏后的首次点击只恢复，不推进', async () => {
    const harness = setup()
    const requests: string[] = []
    harness.ctx.on('platform:on-ui-request', ({ view }) => { requests.push(view) })
    let finished = false
    const pending = harness.renderers.dialog.say({ text: '台词', voice: 'assets/demo/voice.ogg' }, harness.controller.signal).then(() => { finished = true })
    await ready()
    const buttons = [...harness.surface.querySelectorAll('button')]
    // 工具条含六个基础按钮与 Q125 快存／快读按钮；没有自动策略时 AUTO／SKIP 置灰
    expect(buttons.map((button) => button.textContent)).toEqual(['AUTO', 'SKIP', 'LOG', '快存', '快读', '存读档', '隐藏', '设置'])
    expect(buttons.filter((button) => button.disabled).map((button) => button.textContent)).toEqual(['AUTO', 'SKIP'])
    expect(harness.surface.textContent).toContain('音频暂未提供')
    buttons.find((button) => button.textContent === '快存')!.click()
    buttons.find((button) => button.textContent === '快读')!.click()
    buttons.find((button) => button.textContent === '存读档')!.click()
    buttons.find((button) => button.textContent === 'LOG')!.click()
    buttons.find((button) => button.textContent === '设置')!.click()
    key(harness.surface.querySelector('.adv-dialog-view')!, 'Escape')
    key(harness.surface.querySelector('.adv-dialog-view')!, 'l')
    expect(requests).toEqual(['quick-save', 'quick-load', 'save', 'history', 'settings', 'menu', 'history'])
    buttons.find((button) => button.textContent === '隐藏')!.click()
    expect(harness.surface.querySelector<HTMLElement>('.adv-dialog-panel')!.hidden).toBe(true)
    // 隐藏时按 Esc 只恢复显示，不发菜单请求（设计稿 03 §3.2 第二级、Q84）
    key(harness.surface.querySelector<HTMLElement>('.adv-dialog-view')!, 'Escape')
    expect(harness.surface.querySelector<HTMLElement>('.adv-dialog-panel')!.hidden).toBe(false)
    expect(requests).toEqual(['quick-save', 'quick-load', 'save', 'history', 'settings', 'menu', 'history'])
    buttons.find((button) => button.textContent === '隐藏')!.click()
    expect(harness.surface.querySelector<HTMLElement>('.adv-dialog-panel')!.hidden).toBe(true)
    await ready()
    harness.surface.querySelector<HTMLElement>('.adv-dialog-view')!.click()
    expect(harness.surface.querySelector<HTMLElement>('.adv-dialog-panel')!.hidden).toBe(false)
    harness.surface.querySelector<HTMLElement>('.adv-dialog-view')!.click()
    await Promise.resolve()
    expect(finished).toBe(false)
    await ready()
    harness.surface.querySelector<HTMLElement>('.adv-dialog-view')!.click()
    await pending
  })

  it('外壳被 inert 锁定时不推进；语言变更重新绘制，停止立即清理', async () => {
    const harness = setup()
    const pending = harness.renderers.dialog.say({ text: '台词', speaker: '' }, harness.controller.signal).catch((error: Error) => error.name)
    await ready()
    expect(harness.surface.querySelector('.adv-speaker')).toBeNull()
    harness.root.inert = true
    harness.surface.querySelector<HTMLElement>('.adv-dialog-view')!.click()
    expect(harness.surface.childElementCount).toBe(1)
    harness.language()
    await ready()
    expect(harness.surface.textContent).toContain('two:台词')
    harness.controller.abort()
    expect(await pending).toBe('AbortError')
    expect(harness.surface.childElementCount).toBe(0)
    expect(harness.listeners.size).toBe(0)
  })

  it('选项跳过禁用项导航，禁用数字键和背景点击不能选中；允许数字直达', async () => {
    const harness = setup()
    let result: number | undefined
    const pending = harness.renderers.choice.choose({ prompt: '去哪', options: [
      { text: '左', enabled: true }, { text: '锁', enabled: false, hint: '需要钥匙' }, { text: '右', enabled: true },
    ] }, harness.controller.signal).then((picked) => { result = picked })
    await ready()
    const buttons = [...harness.surface.querySelectorAll('button')]
    expect(document.activeElement).toBe(buttons[0])
    key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(buttons[2])
    key(document.activeElement!, 'Tab')
    expect(document.activeElement).toBe(buttons[0])
    key(document.activeElement!, '2')
    harness.surface.click()
    await Promise.resolve()
    expect(result).toBeUndefined()
    expect(buttons[1]!.textContent).toContain('需要钥匙')
    key(document.activeElement!, '3')
    await pending
    expect(result).toBe(2)
  })

  it('触摸抬起和指针抬起都等待点击，返回按钮与 Esc 都只交给当前剧情', async () => {
    const h = setup()
    const bar = document.createElement('div')
    bar.className = 'playback-bar'
    const back = document.createElement('button')
    back.dataset.input = 'back'
    bar.append(back)
    h.surface.prepend(bar)
    const requests: string[] = []
    h.ctx.on('platform:on-ui-request', r => { requests.push(r.view) })
    const pending = h.renderers.dialog.say({ text: '等待点击' }, h.controller.signal)
    await ready()
    const body = h.surface.querySelector<HTMLElement>('.adv-dialog-text')!
    for (const type of ['touchend', 'pointerup']) body.dispatchEvent(new Event(type, { bubbles: true }))
    back.click()
    key(back, 'Escape')
    expect(requests).toEqual(['menu', 'menu'])
    expect(body.isConnected).toBe(true)
    h.root.inert = true
    back.click()
    body.click()
    expect(requests).toHaveLength(2)
    expect(body.isConnected).toBe(true)
    h.root.inert = false
    body.click()
    await pending
    back.click()
    expect(requests).toHaveLength(2)
  })

  it.each(['Enter', ' '])('焦点选项接收 %j 一次；已消费的按键、长按与输入法不选分支', async value => {
    const h = setup()
    const pending = h.renderers.choice.choose({ options: [
      { text: '左', enabled: true }, { text: '右', enabled: true },
    ] }, h.controller.signal)
    await ready()
    const button = h.surface.querySelectorAll('button')[1]!
    button.focus()
    for (const init of [{ repeat: true }, { isComposing: true }, { ctrlKey: true }, {}]) {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: value, ...init })
      if (!Object.keys(init).length) event.preventDefault()
      expect(button.dispatchEvent(event)).toBe(false)
      expect(button.isConnected).toBe(true)
    }
    expect(key(button, value)).toBe(false)
    expect(await pending).toBe(1)
  })

  it('同一播放区中的抽屉不触发对话或选项快捷键', async () => {
    const harness = setup()
    const pending = harness.renderers.choice.choose({ options: [{ text: '选择', enabled: true }] }, harness.controller.signal).catch((error: Error) => error.name)
    await ready()
    const drawer = document.createElement('aside')
    harness.surface.append(drawer)
    key(drawer, '1')
    drawer.click()
    expect(harness.surface.querySelector('.adv-choice-view')).not.toBeNull()
    harness.controller.abort()
    expect(await pending).toBe('AbortError')
  })
})

describe.skipIf(typeof document === 'undefined')('工具条的自动与快进（设计稿 02，Q65）', () => {
  function withPolicy() {
    const harness = setup()
    const policy = builtinAutoplay()
    const renderers = builtinRenderers(harness.ctx, { autoplay: () => policy })
    return { ...harness, policy, renderers }
  }
  const tool = (surface: Element, name: string) => surface.querySelector<HTMLButtonElement>(`.adv-tool-${name}`)!

  it('AUTO／SKIP 改策略模式并互斥高亮；Esc 先停自动／快进，都没开时才请外壳开菜单；A／S 快捷键同样切换', async () => {
    const harness = withPolicy()
    const requests: string[] = []
    harness.ctx.on('platform:on-ui-request', ({ view }) => { requests.push(view) })
    const pending = harness.renderers.dialog.say({ text: '台词' }, harness.controller.signal).catch((error: Error) => error.name)
    await ready()
    const view = harness.surface.querySelector<HTMLElement>('.adv-dialog-view')!
    expect(tool(harness.surface, 'auto').disabled).toBe(false)
    tool(harness.surface, 'auto').click()
    expect(harness.policy.get().mode).toBe('auto')
    expect(tool(harness.surface, 'auto').classList.contains('active')).toBe(true)
    expect(tool(harness.surface, 'auto').textContent).toBe('AUTO · 播中')
    expect(harness.surface.querySelector('.adv-dialog-advance')!.textContent).toBe('自动推进中')
    key(view, 'Escape')
    expect(harness.policy.get().mode).toBe('off')
    expect(requests).toEqual([])
    key(view, 'a')
    expect(harness.policy.get().mode).toBe('auto')
    key(view, 'A')
    expect(harness.policy.get().mode).toBe('off')
    key(view, 'Escape')
    expect(requests).toEqual(['menu'])
    harness.policy.set({ mode: 'off', delayMs: 5000 })
    tool(harness.surface, 'fast').click()
    // 快进中台词画好即推进
    expect(await pending).toBeUndefined()
    expect(harness.policy.get().mode).toBe('fast')
  })

  it('快进因未读停下：这一句的说话人旁标出未读，并在对话框上方说明为什么停；下一句不再标', async () => {
    const harness = withPolicy()
    harness.policy.set({ mode: 'fast' })
    // VM 在交台词前以 unread 切回 off（Q65）
    harness.policy.set({ mode: 'off' }, 'unread')
    const first = harness.renderers.dialog.say({ speaker: '甲', text: '未读的一句' }, harness.controller.signal)
    await ready()
    expect(harness.surface.querySelector('.adv-unread-badge')!.textContent).toBe('★ 未读新台词')
    expect(harness.surface.querySelector('.adv-unread-notice')!.textContent).toContain('快进已自动停止')
    harness.surface.querySelector<HTMLElement>('.adv-dialog-view')!.click()
    await first
    const second = harness.renderers.dialog.say({ speaker: '甲', text: '下一句' }, harness.controller.signal).catch((error: Error) => error.name)
    await ready()
    expect(harness.surface.querySelector('.adv-unread-badge')).toBeNull()
    expect(harness.surface.querySelector('.adv-unread-notice')).toBeNull()
    harness.controller.abort()
    expect(await second).toBe('AbortError')
  })
})
