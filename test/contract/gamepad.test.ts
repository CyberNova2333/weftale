// 标准手柄输入：快照由测试提供，采样、剧情渲染、焦点与模态层使用实际实现。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindStandardGamepad } from '../../src/shell/gamepad'
import { mountShell } from '../../src/shell/index'
import type { TrustFrame } from '../../src/host/shared/trust-frame'
import { startKernel } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import { frameSource } from '../helpers/animation-frames'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
})

function controller() {
  const frames = frameSource()
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }))
  const pad = { id: '标准手柄夹具', index: 0, connected: true, mapping: 'standard', buttons }
  const read = vi.fn(() => pad.connected ? [pad] : [null])
  const saved = Object.getOwnPropertyDescriptor(navigator, 'getGamepads')
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: read })
  cleanup.push(() => {
    frames.restore()
    if (saved) Object.defineProperty(navigator, 'getGamepads', saved)
    else Reflect.deleteProperty(navigator, 'getGamepads')
  })
  function sample(...held: number[]) {
    for (const [i, button] of buttons.entries()) button.pressed = held.includes(i)
    frames.at(performance.now())
  }
  function connection(connected: boolean) {
    pad.connected = connected
    const ev = new Event(connected ? 'gamepadconnected' : 'gamepaddisconnected')
    Object.defineProperty(ev, 'gamepad', { value: pad })
    window.dispatchEvent(ev)
  }
  return { pad, read, frames, sample, connection, press(button: number) { sample(); sample(button) } }
}

describe.skipIf(typeof document === 'undefined')('标准手柄首批', () => {
  it('按住只消费一次，接入时已按住的按钮必须松开；同帧返回优先', () => {
    const device = controller()
    device.sample(0)
    const onButton = vi.fn()
    const binding = bindStandardGamepad({ onButton, isBlocked: () => false })
    cleanup.push(binding.dispose)
    window.dispatchEvent(new Event('focus'))
    device.sample(0)
    device.press(0)
    device.sample(0)
    device.press(1)
    device.sample()
    device.sample(0, 1)
    device.connection(false)
    device.sample(13)
    device.connection(true)
    device.sample(13)
    device.press(13)
    expect(onButton.mock.calls.flat()).toEqual([0, 1, 1, 13])
    binding.dispose()
    device.connection(true)
    expect(device.frames.callbacks.size).toBe(0)
  })

  it('失焦、后台与信任层恢复时重置按键，屏蔽期间不会推进', () => {
    const device = controller()
    let blocked = false
    const onButton = vi.fn()
    const binding = bindStandardGamepad({ onButton, isBlocked: () => blocked })
    cleanup.push(binding.dispose)
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('blur'))
    device.sample(0)
    window.dispatchEvent(new Event('focus'))
    device.sample(0)
    const visible = vi.spyOn(document, 'hidden', 'get')
    visible.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    device.sample(1)
    visible.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    device.sample(1)
    blocked = true
    binding.sync()
    device.sample(13)
    blocked = false
    binding.sync()
    device.sample(13)
    expect(onButton).not.toHaveBeenCalled()
    device.press(13)
    expect(onButton.mock.calls.flat()).toEqual([13])
  })

  it('非标准映射、空设备列表与受限 API 均不启动逐帧读取', () => {
    const device = controller()
    device.pad.mapping = ''
    const onButton = vi.fn()
    const binding = bindStandardGamepad({ onButton, isBlocked: () => false })
    cleanup.push(binding.dispose)
    window.dispatchEvent(new Event('focus'))
    device.press(0)
    expect(device.frames.callbacks.size).toBe(0)
    device.connection(false)
    expect(device.frames.callbacks.size).toBe(0)
    device.read.mockImplementation(() => { throw new DOMException('当前宿主禁止使用手柄', 'SecurityError') })
    binding.sync()
    const calls = device.read.mock.calls.length
    device.press(0)
    expect(device.read).toHaveBeenCalledTimes(calls)
    expect(onButton).not.toHaveBeenCalled()
  })

  it('外壳连接真实剧情：推进、跳过禁用项、确认分支；弹窗与信任页隔离', async () => {
    const device = controller()
    const host = document.createElement('div')
    document.body.append(host)
    cleanup.push(() => host.remove())
    const shell = mountShell(host)
    const h = await startKernel({ surface: shell.surface, screens: shell.screens, scriptplay: true, text: true, save: true })
    cleanup.push(h.dispose, shell.dispose)
    const frame = document.createElement('iframe')
    let active!: (value: boolean) => void
    const trustBack = vi.fn()
    const trust = {
      element: frame,
      binding: { signingList: async () => ({ expired: false }) },
      ui: {
        setTheme: async () => {}, back: trustBack,
        onActive(listener: typeof active) { active = listener; return () => {} },
      },
    } as unknown as TrustFrame
    const say = (text: string) => ({ op: 'core:say', args: { text } })
    const graph = {
      ir: '1.0', id: 'demo:pad', entry: 'start',
      nodes: {
        start: { body: [say('在路口等候'), { op: 'core:choice', args: {
          options: [{ text: '左', edge: 'a' }, { text: '关闭', edge: 'b' }, { text: '右', edge: 'c' }],
        } }] }, left: { body: [say('向左走')] }, right: { body: [say('向右走')] },
      },
      edges: [{ id: 'a', from: 'start', to: 'left' },
        { id: 'b', from: 'start', to: 'left', when: { flag: 'demo:key', op: 'set' }, unmet: 'disable', unmetText: '需要钥匙' },
        { id: 'c', from: 'start', to: 'right' }],
    }
    const files = await makeUnit({ ...baseManifest, id: 'demo.pad', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
      'data/script/graphs/demo/pad.json': JSON.stringify({ value: graph }),
      'data/script/chapters/demo/pad.json': JSON.stringify({ value: { title: '手柄测试', entry: 'demo:pad' } }),
    })
    const result = await h.control.load({ form: 'builtin', source: { files } })
    expect(result[0]?.status).toBe('loaded')
    shell.attach({ context: h.root, control: h.control, trust, tier: 'web', picker: { pick: async () => null }, build: { buildId: 'test', channel: 'debug' } })
    window.dispatchEvent(new Event('focus'))
    const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!
    await vi.waitFor(() => expect(host.querySelector('.home-chapter button')).toBeTruthy())
    button('.home-chapter button').click()
    const line = () => host.querySelector('.adv-dialog-text')?.textContent
    await vi.waitFor(() => expect(line()).toBe('在路口等候'))
    const ready = () => new Promise(resolve => setTimeout(resolve, 170))
    await ready()
    device.press(1)
    expect(host.querySelector('.modal-mask')).toBeTruthy()
    device.sample(1)
    device.press(0)
    expect(host.querySelector('.modal-mask')).toBeTruthy()
    device.press(1)
    expect(host.querySelector('.modal-mask')).toBeNull()
    expect(line()).toBe('在路口等候')
    active(true)
    device.press(1)
    device.press(0)
    active(false)
    device.sample(0)
    expect(trustBack).not.toHaveBeenCalled()
    expect(line()).toBe('在路口等候')
    await ready()
    device.press(0)
    await vi.waitFor(() => expect(host.querySelectorAll('.adv-choice-option')).toHaveLength(3))
    await ready()
    const choices = host.querySelectorAll<HTMLButtonElement>('.adv-choice-option')
    expect(choices[1]!.disabled).toBe(true)
    choices[0]!.blur()
    device.press(12)
    expect(document.activeElement).toBe(choices[2])
    choices[2]!.blur()
    device.press(13)
    expect(document.activeElement).toBe(choices[0])
    device.press(13)
    expect(document.activeElement).toBe(choices[2])
    device.press(13)
    expect(document.activeElement).toBe(choices[0])
    device.press(12)
    expect(document.activeElement).toBe(choices[2])
    device.press(0)
    await vi.waitFor(() => expect(line()).toBe('向右走'))
    device.sample(0)
    expect(line()).toBe('向右走')
  })
})
