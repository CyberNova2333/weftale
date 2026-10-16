import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { builtinRenderers } from '../../src/core/scriptplay/renderers'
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
    harness.surface.querySelector<HTMLElement>('.mr-dialog-view')!.click()
    await Promise.resolve()
    expect(finished).toBe(false)
    await ready()
    expect(document.activeElement?.classList.contains('mr-dialog-view')).toBe(true)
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
    expect(buttons.filter((button) => button.disabled)).toHaveLength(3)
    expect(harness.surface.textContent).toContain('音频暂未提供')
    buttons.find((button) => button.textContent === '存读档')!.click()
    key(harness.surface.querySelector('.mr-dialog-view')!, 'Escape')
    expect(requests).toEqual(['save', 'menu'])
    buttons.find((button) => button.textContent === '隐藏')!.click()
    expect(harness.surface.querySelector<HTMLElement>('.mr-dialog-panel')!.hidden).toBe(true)
    await ready()
    harness.surface.querySelector<HTMLElement>('.mr-dialog-view')!.click()
    expect(harness.surface.querySelector<HTMLElement>('.mr-dialog-panel')!.hidden).toBe(false)
    harness.surface.querySelector<HTMLElement>('.mr-dialog-view')!.click()
    await Promise.resolve()
    expect(finished).toBe(false)
    await ready()
    harness.surface.querySelector<HTMLElement>('.mr-dialog-view')!.click()
    await pending
  })

  it('外壳被 inert 锁定时不推进；语言变更重新绘制，停止立即清理', async () => {
    const harness = setup()
    const pending = harness.renderers.dialog.say({ text: '台词', speaker: '' }, harness.controller.signal).catch((error: Error) => error.name)
    await ready()
    expect(harness.surface.querySelector('.mr-speaker')).toBeNull()
    harness.root.inert = true
    harness.surface.querySelector<HTMLElement>('.mr-dialog-view')!.click()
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

  it('同一播放区中的抽屉不触发对话或选项快捷键', async () => {
    const harness = setup()
    const pending = harness.renderers.choice.choose({ options: [{ text: '选择', enabled: true }] }, harness.controller.signal).catch((error: Error) => error.name)
    await ready()
    const drawer = document.createElement('aside')
    harness.surface.append(drawer)
    key(drawer, '1')
    drawer.click()
    expect(harness.surface.querySelector('.mr-choice-view')).not.toBeNull()
    harness.controller.abort()
    expect(await pending).toBe('AbortError')
  })
})
