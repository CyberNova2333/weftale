// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 双指轻点返回首批：覆盖只读路由判定、手势时长／位移／间距／多指／取消与层级边界，以及外壳剧情、抽屉、弹窗与信任页隔离。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STORY_INPUT_EVENT, isEditing, readInput, standardInputRoute, type InputTarget } from '../../src/shared/input-route'
import { bindTwoFingerTap } from '../../src/shell/two-finger-tap'
import { mountShell } from '../../src/shell/index'
import type { TrustFrame } from '../../src/host/shared/trust-frame'
import { startKernel } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
})

interface PointSpec {
  id: number
  target: EventTarget
  x: number
  y: number
}

function makeTouch(spec: PointSpec): Touch {
  if (typeof Touch === 'function') {
    try {
      return new Touch({
        identifier: spec.id,
        target: spec.target,
        clientX: spec.x,
        clientY: spec.y,
        pageX: spec.x,
        pageY: spec.y,
        screenX: spec.x,
        screenY: spec.y,
      })
    } catch {
      // WebKitGTK／WKWebView 暴露 Touch 接口但不允许直接构造，回落为同形状触点对象。
    }
  }
  return {
    identifier: spec.id,
    target: spec.target,
    clientX: spec.x,
    clientY: spec.y,
    pageX: spec.x,
    pageY: spec.y,
    screenX: spec.x,
    screenY: spec.y,
    radiusX: 0,
    radiusY: 0,
    rotationAngle: 0,
    force: 1,
  } as Touch
}

function dispatchTouch(
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  target: EventTarget,
  touches: PointSpec[],
  changed: PointSpec[],
  options: { timeStamp?: number; cancelable?: boolean } = {},
) {
  const active = touches.map(makeTouch)
  const delta = changed.map(makeTouch)
  const cancelable = options.cancelable ?? type !== 'touchcancel'
  let event: Event | undefined
  if (typeof TouchEvent === 'function') {
    try {
      event = new TouchEvent(type, {
        bubbles: true,
        cancelable,
        touches: active,
        changedTouches: delta,
        targetTouches: active.filter(t => t.target === target),
      })
    } catch {
      // 同上：WebKit 不允许直接构造 TouchEvent 时回落为带触点列表的真实 DOM 事件。
    }
  }
  if (!event) {
    event = new Event(type, { bubbles: true, cancelable })
    Object.defineProperties(event, {
      touches: { value: active },
      changedTouches: { value: delta },
      targetTouches: { value: active.filter(t => t.target === target) },
    })
  }
  if (options.timeStamp !== undefined) {
    Object.defineProperty(event, 'timeStamp', { configurable: true, value: options.timeStamp })
  }
  target.dispatchEvent(event)
  return event
}

function twoFingerTap(
  a: { target: EventTarget; x: number; y: number },
  b: { target: EventTarget; x: number; y: number },
  options: { start?: number; end?: number; staggered?: boolean } = {},
) {
  const start = options.start ?? 1000
  const end = options.end ?? start + 80
  const p1: PointSpec = { id: 1, ...a }
  const p2: PointSpec = { id: 2, ...b }
  if (options.staggered) {
    dispatchTouch('touchstart', p1.target, [p1], [p1], { timeStamp: start })
    dispatchTouch('touchstart', p2.target, [p1, p2], [p2], { timeStamp: start + 20 })
    const up1 = dispatchTouch('touchend', p1.target, [p2], [p1], { timeStamp: end - 20 })
    const up2 = dispatchTouch('touchend', p2.target, [], [p2], { timeStamp: end })
    return [up1, up2]
  }
  dispatchTouch('touchstart', p1.target, [p1, p2], [p1, p2], { timeStamp: start })
  const up = dispatchTouch('touchend', p1.target, [], [p1, p2], { timeStamp: end })
  return [up]
}

it('输入路由将双指轻点解释为返回，不接收坐标也不受其他信号名伪造', () => {
  for (const target of ['story', 'choice', 'option', 'back', 'control'] as const) {
    expect(standardInputRoute.resolve(target, { type: 'two-finger-tap' })).toEqual({ type: 'back' })
  }
  expect(standardInputRoute.resolve('invalid' as InputTarget, { type: 'two-finger-tap' })).toBeUndefined()
  const ev = new CustomEvent(STORY_INPUT_EVENT, { detail: { type: 'two-finger-tap' }, cancelable: true })
  expect(readInput(standardInputRoute, 'story', ev)).toEqual({ type: 'back' })
  ev.preventDefault()
  expect(readInput(standardInputRoute, 'story', ev)).toBeUndefined()
  expect(readInput(standardInputRoute, 'story', new CustomEvent(STORY_INPUT_EVENT, { detail: { type: 'click' } }))).toBeUndefined()
})

describe.skipIf(typeof document === 'undefined')('双指轻点手势边界', () => {
  function mountFixture() {
    const root = document.createElement('div')
    const area = document.createElement('div')
    const other = document.createElement('div')
    const button = document.createElement('button')
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    const textNode = document.createTextNode('编辑中')
    editable.append(textNode)
    area.append(button, editable)
    root.append(area, other)
    document.body.append(root)
    cleanup.push(() => root.remove())
    let activeLayer: Element | undefined = area
    const back = vi.fn()
    const binding = bindTwoFingerTap(root, target => {
      if (isEditing(target)) return undefined
      return activeLayer && activeLayer.contains(target) ? activeLayer : undefined
    }, back)
    cleanup.push(binding.dispose)
    return { root, area, other, button, editable, textNode, back, binding, setLayer(next: Element | undefined) { activeLayer = next } }
  }

  it('同时或分先后抬指在 399ms／8px 边界内触发一次，400ms 与超出 8px 或间距变化均不触发', () => {
    const f = mountFixture()
    // 同批落下与抬指，恰为 399ms
    const [upExact] = twoFingerTap({ target: f.area, x: 100, y: 100 }, { target: f.area, x: 200, y: 100 }, { start: 1000, end: 1399 })
    expect(upExact!.defaultPrevented).toBe(true)
    expect(f.back).toHaveBeenCalledTimes(1)

    // 分先后落下与抬指：第一指抬起不触发，第二指抬起才触发，两次均阻止兼容 click
    const p1 = { id: 1, target: f.area, x: 100, y: 100 }
    const p2 = { id: 2, target: f.area, x: 200, y: 100 }
    dispatchTouch('touchstart', f.area, [p1], [p1], { timeStamp: 2000 })
    dispatchTouch('touchstart', f.area, [p1, p2], [p2], { timeStamp: 2020 })
    const firstUp = dispatchTouch('touchend', f.area, [p2], [p1], { timeStamp: 2100 })
    expect(firstUp.defaultPrevented).toBe(true)
    expect(f.back).toHaveBeenCalledTimes(1)
    const secondUp = dispatchTouch('touchend', f.area, [], [p2], { timeStamp: 2150 })
    expect(secondUp.defaultPrevented).toBe(true)
    expect(f.back).toHaveBeenCalledTimes(2)

    // 每指移动恰为 8px、间距变化为 0：允许
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 3000 })
    const p1m = { ...p1, x: 108 }
    const p2m = { ...p2, x: 208 }
    dispatchTouch('touchmove', f.area, [p1m, p2m], [p1m, p2m], { timeStamp: 3040 })
    dispatchTouch('touchend', f.area, [], [p1m, p2m], { timeStamp: 3080 })
    expect(f.back).toHaveBeenCalledTimes(3)

    // 每指外移 4px，两指间距变化恰为 8px：允许
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 4000 })
    const p1s = { ...p1, x: 96 }
    const p2s = { ...p2, x: 204 }
    dispatchTouch('touchmove', f.area, [p1s, p2s], [p1s, p2s], { timeStamp: 4040 })
    dispatchTouch('touchend', f.area, [], [p1s, p2s], { timeStamp: 4080 })
    expect(f.back).toHaveBeenCalledTimes(4)

    // 400ms 边界：拒绝，仍阻止兼容 click
    const [up400] = twoFingerTap({ target: f.area, x: 100, y: 100 }, { target: f.area, x: 200, y: 100 }, { start: 5000, end: 5400 })
    expect(up400!.defaultPrevented).toBe(true)
    expect(f.back).toHaveBeenCalledTimes(4)

    // 单指位移 > 8px（8.5px）：拒绝
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 6000 })
    const p1Over = { ...p1, x: 108.5 }
    dispatchTouch('touchmove', f.area, [p1Over, p2], [p1Over], { timeStamp: 6040 })
    const upOver = dispatchTouch('touchend', f.area, [], [p1Over, p2], { timeStamp: 6080 })
    expect(upOver.defaultPrevented).toBe(true)
    expect(f.back).toHaveBeenCalledTimes(4)

    // 单指位移各 5px（均 <= 8px）但两指间距变化 10px（> 8px）：拒绝
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 7000 })
    const p1Pinch = { ...p1, x: 95 }
    const p2Pinch = { ...p2, x: 205 }
    dispatchTouch('touchmove', f.area, [p1Pinch, p2Pinch], [p1Pinch, p2Pinch], { timeStamp: 7040 })
    const upPinch = dispatchTouch('touchend', f.area, [], [p1Pinch, p2Pinch], { timeStamp: 7080 })
    expect(upPinch.defaultPrevented).toBe(true)
    expect(f.back).toHaveBeenCalledTimes(4)
  })

  it('滑动或捏合后回到起点、依次单点、三指、再落指、取消、不可取消抬指、层级切换与窗口失焦均不触发', () => {
    const f = mountFixture()
    const p1 = { id: 1, target: f.area, x: 100, y: 100 }
    const p2 = { id: 2, target: f.area, x: 200, y: 100 }
    const p3 = { id: 3, target: f.area, x: 300, y: 100 }

    // 滑动后回到起点
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 1000 })
    dispatchTouch('touchmove', f.area, [{ ...p1, x: 120 }, { ...p2, x: 220 }], [{ ...p1, x: 120 }, { ...p2, x: 220 }], { timeStamp: 1040 })
    dispatchTouch('touchmove', f.area, [p1, p2], [p1, p2], { timeStamp: 1080 })
    const upSlideReturn = dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 1120 })
    expect(upSlideReturn.defaultPrevented).toBe(true)

    // 捏合后回到起点
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 2000 })
    dispatchTouch('touchmove', f.area, [{ ...p1, x: 94 }, { ...p2, x: 206 }], [{ ...p1, x: 94 }, { ...p2, x: 206 }], { timeStamp: 2040 })
    dispatchTouch('touchmove', f.area, [p1, p2], [p1, p2], { timeStamp: 2080 })
    const upPinchReturn = dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 2120 })
    expect(upPinchReturn.defaultPrevented).toBe(true)

    // 依次单点不触发，也不阻止单指点击
    dispatchTouch('touchstart', f.area, [p1], [p1], { timeStamp: 3000 })
    const single1 = dispatchTouch('touchend', f.area, [], [p1], { timeStamp: 3030 })
    dispatchTouch('touchstart', f.area, [p2], [p2], { timeStamp: 3060 })
    const single2 = dispatchTouch('touchend', f.area, [], [p2], { timeStamp: 3090 })
    expect(single1.defaultPrevented).toBe(false)
    expect(single2.defaultPrevented).toBe(false)

    // 三指同时或追加
    dispatchTouch('touchstart', f.area, [p1, p2, p3], [p1, p2, p3], { timeStamp: 4000 })
    const upThree = dispatchTouch('touchend', f.area, [], [p1, p2, p3], { timeStamp: 4080 })
    expect(upThree.defaultPrevented).toBe(true)
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 5000 })
    dispatchTouch('touchstart', f.area, [p1, p2, p3], [p3], { timeStamp: 5030 })
    dispatchTouch('touchend', f.area, [], [p1, p2, p3], { timeStamp: 5080 })

    // 双指抬起一指后再落指
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 6000 })
    dispatchTouch('touchend', f.area, [p2], [p1], { timeStamp: 6030 })
    dispatchTouch('touchstart', f.area, [p2, p1], [p1], { timeStamp: 6060 })
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 6100 })

    // touchcancel 中断
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 7000 })
    dispatchTouch('touchcancel', f.area, [], [p1, p2], { timeStamp: 7040 })

    // touchend cancelable=false（浏览器已接管滚动或缩放）
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 8000 })
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 8080, cancelable: false })

    // 中途切换层级
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 9000 })
    f.setLayer(f.other)
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 9080 })
    f.setLayer(f.area)

    // 跨层双指（一指在区域内、一指在区域外）
    dispatchTouch('touchstart', f.area, [p1, { id: 2, target: f.other, x: 200, y: 100 }], [p1, { id: 2, target: f.other, x: 200, y: 100 }], { timeStamp: 10000 })
    dispatchTouch('touchend', f.area, [], [p1, { id: 2, target: f.other, x: 200, y: 100 }], { timeStamp: 10080 })

    // 窗口失焦、pagehide 与切后台
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 11000 })
    window.dispatchEvent(new Event('blur'))
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 11080 })

    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 12000 })
    window.dispatchEvent(new Event('pagehide'))
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 12080 })

    const hidden = vi.spyOn(document, 'hidden', 'get')
    hidden.mockReturnValue(false)
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 13000 })
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 13080 })
    hidden.mockReturnValue(false)

    // 编辑区文本节点不识别也不阻止默认行为
    const [upEdit] = twoFingerTap({ target: f.textNode, x: 100, y: 100 }, { target: f.textNode, x: 160, y: 100 }, { start: 14000, end: 14080 })
    expect(upEdit!.defaultPrevented).toBe(false)

    expect(f.back).not.toHaveBeenCalled()

    // 子元素自身失焦不误取消有效的双指轻点
    f.button.focus()
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 15000 })
    f.button.blur()
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 15080 })
    expect(f.back).toHaveBeenCalledTimes(1)

    // 卸载后不再监听也不阻止默认行为
    f.binding.dispose()
    const [afterDispose] = twoFingerTap({ target: f.area, x: 100, y: 100 }, { target: f.area, x: 200, y: 100 }, { start: 16000, end: 16080 })
    expect(afterDispose!.defaultPrevented).toBe(false)
    expect(f.back).toHaveBeenCalledTimes(1)
  })
})

describe.skipIf(typeof document === 'undefined')('外壳剧情与独立信任页双指轻点返回', () => {
  it('覆盖剧情隐藏对话／自动播放／菜单／抽屉／弹窗返回顺序、选项保留、非剧情排除与信任页隔离', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    cleanup.push(() => host.remove())
    const shell = mountShell(host)
    const h = await startKernel({ surface: shell.surface, screens: shell.screens, scriptplay: true, text: true, save: true })
    cleanup.push(h.dispose, shell.dispose)
    const frame = document.createElement('iframe')
    let setTrustActive!: (value: boolean) => void
    const trustBack = vi.fn(async () => {})
    const trust = {
      element: frame,
      binding: { signingList: async () => ({ expired: false }) },
      ui: {
        setTheme: async () => {},
        back: trustBack,
        onActive(listener: typeof setTrustActive) { setTrustActive = listener; return () => {} },
      },
    } as unknown as TrustFrame

    const say = (text: string) => ({ op: 'core:say', args: { text } })
    const graph = {
      ir: '1.0',
      id: 'demo:touch',
      entry: 'start',
      nodes: {
        start: {
          body: [
            say('第一句台词'),
            {
              op: 'core:choice',
              args: {
                prompt: '决定方向',
                options: [
                  { text: '向北', edge: 'north' },
                  { text: '封锁', edge: 'locked' },
                  { text: '向南', edge: 'south' },
                ],
              },
            },
          ],
        },
        north: { body: [say('北侧路口')] },
        south: { body: [say('南侧路口')] },
      },
      edges: [
        { id: 'north', from: 'start', to: 'north' },
        { id: 'locked', from: 'start', to: 'north', when: { flag: 'demo:pass', op: 'set' }, unmet: 'disable', unmetText: '缺少通行证' },
        { id: 'south', from: 'start', to: 'south' },
      ],
    }
    const files = await makeUnit({ ...baseManifest, id: 'demo.touch', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
      'data/script/graphs/demo/touch.json': JSON.stringify({ value: graph }),
      'data/script/chapters/demo/touch.json': JSON.stringify({ value: { title: '触控验证', entry: 'demo:touch' } }),
    })
    expect((await h.control.load({ form: 'builtin', source: { files } }))[0]?.status).toBe('loaded')
    shell.attach({ context: h.root, control: h.control, trust, tier: 'web', picker: { pick: async () => null }, build: { buildId: 'test', channel: 'debug' } })

    const button = (sel: string) => host.querySelector<HTMLButtonElement>(sel)!
    await vi.waitFor(() => expect(host.querySelector('.home-chapter button')).toBeTruthy())

    // 非剧情界面（主页及主页弹窗）不识别双指轻点，也不阻止默认 touchend
    button('[data-skin="shell.capsule.log"]').click()
    const homeModal = host.querySelector<HTMLElement>('.modal-mask')!
    expect(homeModal).toBeTruthy()
    const [homeUp] = twoFingerTap({ target: homeModal, x: 100, y: 100 }, { target: homeModal, x: 200, y: 100 }, { start: 1000, end: 1080 })
    expect(homeUp!.defaultPrevented).toBe(false)
    expect(host.querySelector('.modal-mask')).toBe(homeModal)
    button('[data-skin="modal.button.close"]').click()
    expect(host.querySelector('.modal-mask')).toBeNull()

    // 进入剧情
    button('.home-chapter button').click()
    const line = () => host.querySelector('.adv-dialog-text')?.textContent
    const ready = () => new Promise(resolve => setTimeout(resolve, 180))
    await vi.waitFor(() => expect(line()).toBe('第一句台词'))
    await ready()

    const stage = shell.surface
    const dialogPanel = () => host.querySelector<HTMLElement>('.adv-dialog-panel')!

    // 1. 对话框隐藏 -> 双指轻点先恢复对话框，不打开菜单、不推进台词
    const hideBtn = [...host.querySelectorAll<HTMLButtonElement>('.adv-tool')].find(b => b.textContent?.includes('隐藏'))!
    hideBtn.click()
    expect(dialogPanel().hidden).toBe(true)
    twoFingerTap({ target: stage, x: 120, y: 120 }, { target: stage, x: 240, y: 120 }, { start: 2000, end: 2080, staggered: true })
    expect(dialogPanel().hidden).toBe(false)
    expect(host.querySelector('.modal-mask')).toBeNull()
    expect(line()).toBe('第一句台词')

    // 2. 自动播放开启 -> 双指轻点先停止自动播放，不打开菜单、不推进台词
    const autoBtn = host.querySelector<HTMLButtonElement>('.adv-tool-auto')!
    autoBtn.click()
    expect(autoBtn.getAttribute('aria-pressed')).toBe('true')
    twoFingerTap({ target: stage, x: 120, y: 120 }, { target: stage, x: 240, y: 120 }, { start: 3000, end: 3080 })
    expect(autoBtn.getAttribute('aria-pressed')).toBe('false')
    expect(host.querySelector('.modal-mask')).toBeNull()
    expect(line()).toBe('第一句台词')

    // 3. 普通状态 -> 双指轻点只打开一次播放菜单，台词停在原句
    twoFingerTap({ target: dialogPanel(), x: 120, y: 120 }, { target: dialogPanel(), x: 240, y: 120 }, { start: 4000, end: 4080 })
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(1)
    expect(line()).toBe('第一句台词')

    // 4. 播放菜单打开后再叠加运行日志弹窗（两层弹窗）-> 双指轻点先关顶层，再关底层，剧情停在原句
    button('[data-skin="shell.capsule.log"]').click()
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(2)
    const topMask = () => host.querySelectorAll<HTMLElement>('.modal-mask')[host.querySelectorAll('.modal-mask').length - 1]!
    twoFingerTap({ target: topMask(), x: 120, y: 120 }, { target: topMask(), x: 240, y: 120 }, { start: 5000, end: 5080 })
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(1)
    expect(line()).toBe('第一句台词')
    twoFingerTap({ target: topMask(), x: 120, y: 120 }, { target: topMask(), x: 240, y: 120 }, { start: 6000, end: 6080 })
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(0)
    expect(line()).toBe('第一句台词')

    // 5. 打开播放抽屉（先降级抽屉再设置抽屉）：输入滑块不触发双指轻点，非编辑区先关顶层抽屉再关下层抽屉
    button('[data-skin="playback.button.degrade"]').click()
    expect(host.querySelector('.degrade-drawer')).toBeTruthy()
    button('[data-skin="playback.button.menu"]').click()
    button('[data-skin="modal.button.settings"]').click()
    const settingsDrawer = host.querySelector<HTMLElement>('.settings-drawer')!
    expect(settingsDrawer).toBeTruthy()
    const rangeInput = settingsDrawer.querySelector<HTMLInputElement>('input[type="range"]')!
    const [sliderUp] = twoFingerTap({ target: rangeInput, x: 100, y: 100 }, { target: rangeInput, x: 180, y: 100 }, { start: 7000, end: 7080 })
    expect(sliderUp!.defaultPrevented).toBe(false)
    expect(host.querySelector('.settings-drawer')).toBeTruthy()

    const drawerTitle = settingsDrawer.querySelector<HTMLElement>('.settings-title')!
    twoFingerTap({ target: drawerTitle, x: 100, y: 100 }, { target: drawerTitle, x: 180, y: 100 }, { start: 8000, end: 8080 })
    expect(host.querySelector('.settings-drawer')).toBeNull()
    expect(host.querySelector('.degrade-drawer')).toBeTruthy()
    expect(line()).toBe('第一句台词')

    const degradeDrawer = host.querySelector<HTMLElement>('.degrade-drawer')!
    twoFingerTap({ target: degradeDrawer, x: 100, y: 100 }, { target: degradeDrawer, x: 180, y: 100 }, { start: 9000, end: 9080 })
    expect(host.querySelector('.degrade-drawer')).toBeNull()
    expect(line()).toBe('第一句台词')

    // 6. 中途弹出菜单时（层级变化），正在进行的双指触摸取消，不会顺手关掉新弹窗
    const p1 = { id: 1, target: dialogPanel(), x: 120, y: 120 }
    const p2 = { id: 2, target: dialogPanel(), x: 240, y: 120 }
    dispatchTouch('touchstart', dialogPanel(), [p1, p2], [p1, p2], { timeStamp: 10000 })
    button('[data-skin="playback.button.menu"]').click()
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(1)
    dispatchTouch('touchend', dialogPanel(), [], [p1, p2], { timeStamp: 10080 })
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(1)
    twoFingerTap({ target: topMask(), x: 120, y: 120 }, { target: topMask(), x: 240, y: 120 }, { start: 10500, end: 10580 })
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(0)

    // 7. 独立信任页显示期间及中途打开时，双指轻点不批准、不关闭、不透传到底层剧情
    dispatchTouch('touchstart', dialogPanel(), [p1, p2], [p1, p2], { timeStamp: 11000 })
    setTrustActive(true)
    dispatchTouch('touchend', dialogPanel(), [], [p1, p2], { timeStamp: 11080 })
    twoFingerTap({ target: stage, x: 120, y: 120 }, { target: stage, x: 240, y: 120 }, { start: 11500, end: 11580 })
    expect(trustBack).not.toHaveBeenCalled()
    expect(host.querySelector('.modal-mask')).toBeNull()
    expect(line()).toBe('第一句台词')
    setTrustActive(false)

    // 8. 恢复后下一次单指点击仍可正常推进进入分支选项
    await ready()
    dialogPanel().click()
    await vi.waitFor(() => expect(host.querySelectorAll('.adv-choice-option')).toHaveLength(3))
    await ready()

    // 9. 分支界面：双指轻点打开菜单且原选项保留，再次双指轻点关闭菜单，随后单指点击仍可选中分支
    const choices = () => [...host.querySelectorAll<HTMLButtonElement>('.adv-choice-option')]
    expect(choices()[1]!.disabled).toBe(true)
    const [choiceUp] = twoFingerTap(
      { target: choices()[0]!, x: 120, y: 160 },
      { target: choices()[2]!, x: 220, y: 160 },
      { start: 12000, end: 12080 },
    )
    expect(choiceUp!.defaultPrevented).toBe(true)
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(1)
    expect(choices()).toHaveLength(3)

    twoFingerTap({ target: topMask(), x: 120, y: 120 }, { target: topMask(), x: 240, y: 120 }, { start: 13000, end: 13080 })
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(0)
    expect(choices()).toHaveLength(3)

    // 超时取消的双指在选项上仍阻止兼容 click，不误选分支
    const [cancelledChoiceUp] = twoFingerTap(
      { target: choices()[0]!, x: 120, y: 160 },
      { target: choices()[2]!, x: 220, y: 160 },
      { start: 14000, end: 14450 },
    )
    expect(cancelledChoiceUp!.defaultPrevented).toBe(true)
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(0)
    expect(choices()).toHaveLength(3)

    // 下一次单指点击正常选中「向南」
    choices()[2]!.click()
    await vi.waitFor(() => expect(line()).toBe('南侧路口'))
  })
})
