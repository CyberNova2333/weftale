// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 剧情多指手势扩展契约（设计文稿 §18 Platform、§28 Phase 4，doc-v1.128.0）：
// 覆盖双指上滑（历史）、双指下滑（隐藏／恢复对话框）、双指右滑（自动播放 AUTO）、双指长按（切换快进 SKIP）、
// 三指轻点（隐藏／恢复对话框）的阈值边界、捏合缩放保护、纯剧情台词态隔离（弹窗／抽屉／分支选项／编辑区／非剧情／独立信任页），
// 以及经只读 input:route 与第三方 input:scheme@1 的信号冻结、重映射、屏蔽与目标清洗。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  STORY_INPUT_EVENT,
  createSchemeInputRoute,
  isEditing,
  readInput,
  sanitizeInputAction,
  standardInputRoute,
  type InputAction,
  type InputSignal,
  type InputTarget,
  type MultiTouchGesture,
} from '../../src/shared/input-route'
import type { InputSchemeSlot } from '../../src/core/platform/index'
import type { AutoplayPolicy } from '../../src/core/scriptplay/autoplay'
import type { ImplSlot } from '../../src/shared/slots'
import { bindStoryTouchGestures } from '../../src/shell/touch-gestures'
import { createStoryKeyboard } from '../../src/shell/story-keyboard'
import { createInputSchemePreference } from '../../src/shell/input-scheme'
import { createHostBackendPreference } from '../../src/shell/host-backend'
import { mountShell } from '../../src/shell/index'
import type { TrustFrame } from '../../src/host/shared/trust-frame'
import { startKernel } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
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
      // WebKitGTK／WKWebView 不允许直接构造 Touch，回落为同形状触点对象。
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
        targetTouches: active.filter((t) => t.target === target),
      })
    } catch {
      // WebKit 不允许直接构造 TouchEvent 时回落为真实 DOM 事件。
    }
  }
  if (!event) {
    event = new Event(type, { bubbles: true, cancelable })
    Object.defineProperties(event, {
      touches: { value: active },
      changedTouches: { value: delta },
      targetTouches: { value: active.filter((t) => t.target === target) },
    })
  }
  if (options.timeStamp !== undefined) {
    Object.defineProperty(event, 'timeStamp', { configurable: true, value: options.timeStamp })
  }
  target.dispatchEvent(event)
  return event
}

function twoFingerSwipe(
  target: EventTarget,
  dx: number,
  dy: number,
  options: { start?: number; end?: number; spanDelta?: number; x1?: number; y1?: number; x2?: number; y2?: number; staggered?: boolean } = {},
) {
  const start = options.start ?? 1000
  const end = options.end ?? start + 180
  const mid = Math.round((start + end) / 2)
  const x1 = options.x1 ?? 120
  const y1 = options.y1 ?? 240
  const x2 = options.x2 ?? 220
  const y2 = options.y2 ?? 240
  const halfSpan = (options.spanDelta ?? 0) / 2
  const a0: PointSpec = { id: 1, target, x: x1, y: y1 }
  const b0: PointSpec = { id: 2, target, x: x2, y: y2 }
  const aMid: PointSpec = { id: 1, target, x: x1 + dx / 2 - halfSpan / 2, y: y1 + dy / 2 }
  const bMid: PointSpec = { id: 2, target, x: x2 + dx / 2 + halfSpan / 2, y: y2 + dy / 2 }
  const aEnd: PointSpec = { id: 1, target, x: x1 + dx - halfSpan, y: y1 + dy }
  const bEnd: PointSpec = { id: 2, target, x: x2 + dx + halfSpan, y: y2 + dy }

  dispatchTouch('touchstart', target, [a0, b0], [a0, b0], { timeStamp: start })
  dispatchTouch('touchmove', target, [aMid, bMid], [aMid, bMid], { timeStamp: mid })
  dispatchTouch('touchmove', target, [aEnd, bEnd], [aEnd, bEnd], { timeStamp: end - 10 })
  if (options.staggered) {
    const up1 = dispatchTouch('touchend', target, [bEnd], [aEnd], { timeStamp: end - 5 })
    const up2 = dispatchTouch('touchend', target, [], [bEnd], { timeStamp: end })
    return [up1, up2]
  }
  return [dispatchTouch('touchend', target, [], [aEnd, bEnd], { timeStamp: end })]
}

function threeFingerTap(
  target: EventTarget,
  options: { start?: number; end?: number; staggered?: boolean } = {},
) {
  const start = options.start ?? 1000
  const end = options.end ?? start + 90
  const p1: PointSpec = { id: 1, target, x: 100, y: 200 }
  const p2: PointSpec = { id: 2, target, x: 180, y: 200 }
  const p3: PointSpec = { id: 3, target, x: 260, y: 200 }
  if (options.staggered) {
    dispatchTouch('touchstart', target, [p1], [p1], { timeStamp: start })
    dispatchTouch('touchstart', target, [p1, p2], [p2], { timeStamp: start + 15 })
    dispatchTouch('touchstart', target, [p1, p2, p3], [p3], { timeStamp: start + 30 })
    const u1 = dispatchTouch('touchend', target, [p2, p3], [p1], { timeStamp: end - 20 })
    const u2 = dispatchTouch('touchend', target, [p3], [p2], { timeStamp: end - 10 })
    const u3 = dispatchTouch('touchend', target, [], [p3], { timeStamp: end })
    return [u1, u2, u3]
  }
  dispatchTouch('touchstart', target, [p1, p2, p3], [p1, p2, p3], { timeStamp: start })
  return [dispatchTouch('touchend', target, [], [p1, p2, p3], { timeStamp: end })]
}

describe('多指手势只读输入路由与第三方方案清洗边界', () => {
  it('内置路由仅在 story 目标解释五项新增多指手势，第三方方案仅收冻结无坐标信号且越界动作被清洗', () => {
    const expectedStory: ReadonlyArray<[MultiTouchGesture, InputAction]> = [
      ['two-finger-tap', { type: 'back' }],
      ['two-finger-swipe-up', { type: 'history' }],
      ['two-finger-swipe-down', { type: 'toggle-hide' }],
      ['two-finger-swipe-right', { type: 'toggle-auto' }],
      ['two-finger-long-press', { type: 'toggle-fast' }],
      ['three-finger-tap', { type: 'toggle-hide' }],
    ]
    for (const [gesture, action] of expectedStory) {
      expect(standardInputRoute.resolve('story', { type: gesture })).toEqual(action)
      expect(readInput(standardInputRoute, 'story', new CustomEvent(STORY_INPUT_EVENT, { detail: { type: gesture }, cancelable: true }))).toEqual(action)
      for (const other of ['choice', 'option', 'back', 'control'] as const) {
        expect(standardInputRoute.resolve(other, { type: gesture })).toEqual(gesture === 'two-finger-tap' ? { type: 'back' } : undefined)
      }
      expect(standardInputRoute.resolve('bad' as InputTarget, { type: gesture })).toBeUndefined()
    }

    // 越界目标动作清洗：history / toggle-* 仅允许 story 目标
    for (const act of ['history', 'toggle-hide', 'toggle-auto', 'toggle-fast'] as const) {
      expect(sanitizeInputAction('story', { type: act, extra: 1 })).toEqual({ type: act })
      for (const other of ['choice', 'option', 'back', 'control'] as const) {
        expect(sanitizeInputAction(other, { type: act })).toBeUndefined()
      }
    }

    // 第三方方案：收到冻结无坐标信号，可重映射／屏蔽；非法目标输出退化为 undefined；Esc 与返回按钮始终保底
    const seen: InputSignal[] = []
    const route = createSchemeInputRoute(
      () => ({
        name: 'demo.gestures',
        impl: {
          resolve(target, signal) {
            seen.push(signal)
            expect(Object.isFrozen(signal)).toBe(true)
            expect(Object.keys(signal)).toEqual(['type'])
            if (signal.type === 'two-finger-swipe-up') return { type: 'toggle-auto' }
            if (signal.type === 'three-finger-tap') return undefined
            if (signal.type === 'two-finger-long-press') return target === 'choice' ? { type: 'history' } : { type: 'toggle-hide' }
            return undefined
          },
        },
      }),
      standardInputRoute,
    )
    expect(route.resolve('story', { type: 'two-finger-swipe-up', clientX: 99, touches: [] } as unknown as InputSignal)).toEqual({ type: 'toggle-auto' })
    expect(route.resolve('story', { type: 'three-finger-tap' })).toBeUndefined()
    expect(route.resolve('choice', { type: 'two-finger-long-press' })).toBeUndefined()
    expect(route.resolve('story', { type: 'two-finger-long-press' })).toEqual({ type: 'toggle-hide' })
    expect(route.resolve('control', { type: 'key', key: 'Escape' })).toEqual({ type: 'back' })
    expect(route.resolve('back', { type: 'click' })).toEqual({ type: 'back' })
    expect(seen.map((s) => s.type)).toEqual(['two-finger-swipe-up', 'three-finger-tap', 'two-finger-long-press', 'two-finger-long-press'])
  })
})

describe.skipIf(typeof document === 'undefined')('多指手势识别器阈值、捏合保护与生命周期边界', () => {
  function mountFixture() {
    const root = document.createElement('div')
    const area = document.createElement('div')
    const other = document.createElement('div')
    const editable = document.createElement('input')
    area.append(editable)
    root.append(area, other)
    document.body.append(root)
    cleanup.push(() => root.remove())
    let activeLayer: Element | undefined = area
    const gestures: MultiTouchGesture[] = []
    const binding = bindStoryTouchGestures(
      root,
      (target) => (isEditing(target) ? undefined : (activeLayer?.contains(target) ? activeLayer : undefined)),
      (g) => gestures.push(g),
    )
    cleanup.push(binding.dispose)
    return { root, area, other, editable, gestures, binding, setLayer: (next: Element | undefined) => { activeLayer = next } }
  }

  it('识别双指上／下／右滑、双指长按（含实时定时且抬指不二次触发）与三指轻点，并拒收捏合缩放／斜拖／慢拖／四指等无效手势', () => {
    const f = mountFixture()

    // 1. 双指上滑（恰 48px）、双指下滑（分先后抬指）、双指右滑（48px）均各触发一次；左滑忽略
    twoFingerSwipe(f.area, 0, -48, { start: 1000, end: 1180 })
    twoFingerSwipe(f.area, 0, 56, { start: 2000, end: 2200, staggered: true })
    twoFingerSwipe(f.area, 48, 0, { start: 3000, end: 3180 })
    twoFingerSwipe(f.area, -80, 0, { start: 4000, end: 4180 })
    expect(f.gestures).toEqual(['two-finger-swipe-up', 'two-finger-swipe-down', 'two-finger-swipe-right'])
    f.gestures.length = 0

    // 2. 滑动拒收边界：距离不足 47px、慢拖 801ms、斜向拖动（侧移比 0.8 > 0.55）、单指不动、捏合缩放（spanDelta 25 > 24 与 > 0.35 * 主位移）、滑出折返
    twoFingerSwipe(f.area, 0, -47, { start: 5000, end: 5150 })
    twoFingerSwipe(f.area, 0, -80, { start: 6000, end: 6801 })
    twoFingerSwipe(f.area, 40, -50, { start: 7000, end: 7150 })
    twoFingerSwipe(f.area, 0, -60, { start: 8000, end: 8150, spanDelta: 25 })
    twoFingerSwipe(f.area, 0, -48, { start: 8500, end: 8650, spanDelta: 20 }) // 20 > 48 * 0.35 (16.8)
    // 纯双指捏合（反向外扩）
    const p1 = { id: 1, target: f.area, x: 140, y: 200 }
    const p2 = { id: 2, target: f.area, x: 200, y: 200 }
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 9000 })
    dispatchTouch('touchmove', f.area, [{ ...p1, x: 90 }, { ...p2, x: 250 }], [{ ...p1, x: 90 }, { ...p2, x: 250 }], { timeStamp: 9080 })
    dispatchTouch('touchend', f.area, [], [{ ...p1, x: 90 }, { ...p2, x: 250 }], { timeStamp: 9120 })
    // 一指不动、一指下滑 80px
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 10000 })
    dispatchTouch('touchmove', f.area, [p1, { ...p2, y: 280 }], [{ ...p2, y: 280 }], { timeStamp: 10080 })
    dispatchTouch('touchend', f.area, [], [p1, { ...p2, y: 280 }], { timeStamp: 10120 })
    // 滑出后折返起点
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 11000 })
    dispatchTouch('touchmove', f.area, [{ ...p1, y: 120 }, { ...p2, y: 120 }], [{ ...p1, y: 120 }, { ...p2, y: 120 }], { timeStamp: 11060 })
    dispatchTouch('touchmove', f.area, [p1, p2], [p1, p2], { timeStamp: 11100 })
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 11140 })
    expect(f.gestures).toEqual([])

    // 3. 三指轻点（同时与分先后）触发一次；超时 400ms、位移超 8px、任意两指间距超 8px、四指、抬指再落均拒收
    threeFingerTap(f.area, { start: 12000, end: 12399 })
    threeFingerTap(f.area, { start: 13000, end: 13120, staggered: true })
    threeFingerTap(f.area, { start: 14000, end: 14400 })
    // 三指间距变化 10px（每指外移 5px）
    const t1 = { id: 1, target: f.area, x: 100, y: 200 }
    const t2 = { id: 2, target: f.area, x: 180, y: 200 }
    const t3 = { id: 3, target: f.area, x: 260, y: 200 }
    dispatchTouch('touchstart', f.area, [t1, t2, t3], [t1, t2, t3], { timeStamp: 15000 })
    dispatchTouch('touchmove', f.area, [{ ...t1, x: 95 }, t2, { ...t3, x: 265 }], [{ ...t1, x: 95 }, { ...t3, x: 265 }], { timeStamp: 15050 })
    dispatchTouch('touchend', f.area, [], [{ ...t1, x: 95 }, t2, { ...t3, x: 265 }], { timeStamp: 15100 })
    // 四指同时落下
    const t4 = { id: 4, target: f.area, x: 340, y: 200 }
    dispatchTouch('touchstart', f.area, [t1, t2, t3, t4], [t1, t2, t3, t4], { timeStamp: 16000 })
    dispatchTouch('touchend', f.area, [], [t1, t2, t3, t4], { timeStamp: 16080 })
    // 三指抬一指后再落指
    dispatchTouch('touchstart', f.area, [t1, t2, t3], [t1, t2, t3], { timeStamp: 17000 })
    dispatchTouch('touchend', f.area, [t2, t3], [t1], { timeStamp: 17030 })
    dispatchTouch('touchstart', f.area, [t1, t2, t3], [t1], { timeStamp: 17060 })
    dispatchTouch('touchend', f.area, [], [t1, t2, t3], { timeStamp: 17100 })
    expect(f.gestures).toEqual(['three-finger-tap', 'three-finger-tap'])
    f.gestures.length = 0

    // 4. 双指长按：399ms 为 two-finger-tap，400ms 合成时间戳为 two-finger-long-press；实时定时 400ms 触发一次且抬指不二次触发
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 18000 })
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 18399 })
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 19000 })
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 19400 })
    expect(f.gestures).toEqual(['two-finger-tap', 'two-finger-long-press'])
    f.gestures.length = 0

    vi.useFakeTimers()
    // 真实 Chromium／Android WebView 在被动监听下 touchstart.cancelable 为 false，仍须于 400ms 触发一次长按
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 20000, cancelable: false })
    vi.advanceTimersByTime(399)
    expect(f.gestures).toEqual([])
    vi.advanceTimersByTime(1)
    expect(f.gestures).toEqual(['two-finger-long-press'])
    const upAfterHold = dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 20520 })
    expect(upAfterHold.defaultPrevented).toBe(true)
    expect(f.gestures).toEqual(['two-finger-long-press'])

    // 真实 Chromium／Android WebView 在被动 touchmove 位移后 touchend.cancelable 为 false，未滚动且未缩放时双指上滑仍可识别；
    // 若祖先容器已发生滚动则交还浏览器，拒收滑动
    f.gestures.length = 0
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 20600, cancelable: false })
    dispatchTouch('touchmove', f.area, [{ ...p1, y: 120 }, { ...p2, y: 120 }], [{ ...p1, y: 120 }, { ...p2, y: 120 }], { timeStamp: 20680, cancelable: false })
    dispatchTouch('touchend', f.area, [], [{ ...p1, y: 120 }, { ...p2, y: 120 }], { timeStamp: 20740, cancelable: false })
    expect(f.gestures).toEqual(['two-finger-swipe-up'])

    f.gestures.length = 0
    const scroller = document.createElement('div')
    scroller.style.cssText = 'height: 80px; overflow: auto;'
    scroller.append(Object.assign(document.createElement('div'), { style: 'height: 400px;' }))
    f.area.append(scroller)
    const s1 = { id: 1, target: scroller, x: 100, y: 200 }
    const s2 = { id: 2, target: scroller, x: 180, y: 200 }
    dispatchTouch('touchstart', scroller, [s1, s2], [s1, s2], { timeStamp: 20800, cancelable: false })
    scroller.scrollTop = 40
    dispatchTouch('touchmove', scroller, [{ ...s1, y: 120 }, { ...s2, y: 120 }], [{ ...s1, y: 120 }, { ...s2, y: 120 }], { timeStamp: 20880, cancelable: false })
    dispatchTouch('touchend', scroller, [], [{ ...s1, y: 120 }, { ...s2, y: 120 }], { timeStamp: 20940, cancelable: false })
    expect(f.gestures).toEqual([])
    scroller.remove()

    // 失焦或编辑区取消长按定时器且编辑区不阻止默认事件
    f.gestures.length = 0
    dispatchTouch('touchstart', f.area, [p1, p2], [p1, p2], { timeStamp: 21000 })
    window.dispatchEvent(new Event('blur'))
    vi.advanceTimersByTime(500)
    dispatchTouch('touchend', f.area, [], [p1, p2], { timeStamp: 21500 })
    const [editUp] = twoFingerSwipe(f.editable, 0, -80, { start: 22000, end: 22150 })
    expect(editUp!.defaultPrevented).toBe(false)
    expect(f.gestures).toEqual([])
  })
})

describe.skipIf(typeof document === 'undefined')('外壳剧情多指手势端到端与安全隔离', () => {
  it('覆盖上滑历史／下滑与三指隐藏／右滑自动／长按快进、弹窗抽屉选项信任页隔离，以及第三方方案重映射与屏蔽', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    cleanup.push(() => host.remove())

    const keyboard = createStoryKeyboard({ read: async () => undefined, write: async () => {} })
    const schemePref = createInputSchemePreference({ read: async () => undefined, write: async () => {} })
    const hostPref = createHostBackendPreference({ read: async () => undefined, write: async () => {} })
    await Promise.all([keyboard.ready, schemePref.ready, hostPref.ready])

    const shell = mountShell(host, keyboard, schemePref, hostPref)
    const h = await startKernel({
      surface: shell.surface,
      screens: shell.screens,
      storyKeys: shell.storyKeys,
      scriptplay: true,
      text: true,
      save: true,
    })
    cleanup.push(h.dispose, shell.dispose)

    const frame = document.createElement('iframe')
    let setTrustActive!: (value: boolean) => void
    const trustBack = vi.fn(async () => false)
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
      id: 'demo:gestures',
      entry: 'start',
      nodes: {
        start: {
          body: [
            say('第一句台词'),
            say('第二句台词'),
            {
              op: 'core:choice',
              args: {
                prompt: '决定方向',
                options: [
                  { text: '甲方向', edge: 'a' },
                  { text: '乙方向', edge: 'b' },
                ],
              },
            },
          ],
        },
        a: { body: [say('甲终点')] },
        b: { body: [say('乙终点')] },
      },
      edges: [
        { id: 'a', from: 'start', to: 'a' },
        { id: 'b', from: 'start', to: 'b' },
      ],
    }
    const storyFiles = await makeUnit({ ...baseManifest, id: 'demo.gestures', kind: 'datapack', ir: '^1' }, {
      'data/script/graphs/demo/gestures.json': JSON.stringify({ value: graph }),
      'data/script/chapters/demo/gestures.json': JSON.stringify({ value: { title: '多指章节', entry: 'demo:gestures' } }),
    })
    expect((await h.control.load({ form: 'builtin', source: { files: storyFiles } }))[0]?.status).toBe('loaded')

    shell.attach({
      context: h.root,
      control: h.control,
      trust,
      tier: 'web',
      picker: { pick: async () => null },
      build: { buildId: 'test', channel: 'debug' },
    })

    const btn = (sel: string) => host.querySelector<HTMLButtonElement>(sel)!
    await vi.waitFor(() => expect(host.querySelector('.home-chapter button')).toBeTruthy())

    // 非剧情界面（主页）完全忽略多指手势且不阻止 touchend
    const [homeSwipe] = twoFingerSwipe(host.querySelector('.home-chapter')!, 0, -80, { start: 500, end: 680 })
    expect(homeSwipe!.defaultPrevented).toBe(false)
    expect(host.querySelector('.modal-mask')).toBeNull()

    // 进入剧情
    btn('.home-chapter button').click()
    const line = () => host.querySelector('.adv-dialog-text')?.textContent
    const dialogPanel = () => host.querySelector<HTMLElement>('.adv-dialog-panel')!
    const ready = () => new Promise((r) => setTimeout(r, 180))
    await vi.waitFor(() => expect(line()).toBe('第一句台词'))
    await ready()

    const stage = shell.surface
    const autoplay = () => (h.root.get('autoplay:policy@1') as ImplSlot<AutoplayPolicy>).current()?.impl

    // 1. 双指向上滑 → 打开历史模态；弹窗打开期间再次上滑不叠加弹窗；双指轻点关闭历史并停在原句
    twoFingerSwipe(dialogPanel(), 0, -80, { start: 1000, end: 1180 })
    await vi.waitFor(() => expect(host.querySelector('.history-modal')).toBeTruthy())
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(1)
    twoFingerSwipe(host.querySelector('.modal-mask')!, 0, -80, { start: 1300, end: 1480 })
    expect(host.querySelectorAll('.modal-mask')).toHaveLength(1)
    // 用双指轻点关闭历史模态
    const h1 = { id: 1, target: host.querySelector('.modal-mask')!, x: 120, y: 120 }
    const h2 = { id: 2, target: host.querySelector('.modal-mask')!, x: 220, y: 120 }
    dispatchTouch('touchstart', h1.target, [h1, h2], [h1, h2], { timeStamp: 1600 })
    dispatchTouch('touchend', h1.target, [], [h1, h2], { timeStamp: 1680 })
    expect(host.querySelector('.modal-mask')).toBeNull()
    expect(line()).toBe('第一句台词')

    // 2. 双指向下滑 → 隐藏对话框（不推进）；再下滑 → 恢复对话框（不推进）
    twoFingerSwipe(dialogPanel(), 0, 80, { start: 2000, end: 2180 })
    expect(dialogPanel().hidden).toBe(true)
    expect(line()).toBe('第一句台词')
    twoFingerSwipe(stage, 0, 80, { start: 2300, end: 2480 })
    expect(dialogPanel().hidden).toBe(false)
    expect(line()).toBe('第一句台词')

    // 3. 三指轻点 → 隐藏对话框（不推进）；再三指轻点 → 恢复对话框（不推进）
    threeFingerTap(dialogPanel(), { start: 3000, end: 3120, staggered: true })
    expect(dialogPanel().hidden).toBe(true)
    expect(line()).toBe('第一句台词')
    threeFingerTap(stage, { start: 3300, end: 3420 })
    expect(dialogPanel().hidden).toBe(false)
    expect(line()).toBe('第一句台词')

    // 4. 双指向右滑 → 切换自动播放 AUTO 开／关
    twoFingerSwipe(dialogPanel(), 80, 0, { start: 4000, end: 4180 })
    expect(autoplay()?.get().mode).toBe('auto')
    expect(host.querySelector('.adv-tool-auto')?.getAttribute('aria-pressed')).toBe('true')
    twoFingerSwipe(dialogPanel(), 80, 0, { start: 4300, end: 4480 })
    expect(autoplay()?.get().mode).toBe('off')
    expect(host.querySelector('.adv-tool-auto')?.getAttribute('aria-pressed')).toBe('false')

    // 5. 播放抽屉打开时，五项新增手势被隔离（不隐藏对话、不开历史、不改 AUTO）
    btn('[data-skin="dialog.tool.settings"]').click()
    await vi.waitFor(() => expect(host.querySelector('.settings-drawer')).toBeTruthy())
    const drawerTitle = host.querySelector<HTMLElement>('.settings-drawer .settings-title')!
    twoFingerSwipe(drawerTitle, 0, -80, { start: 5000, end: 5180 })
    twoFingerSwipe(drawerTitle, 0, 80, { start: 5300, end: 5480 })
    twoFingerSwipe(drawerTitle, 80, 0, { start: 5600, end: 5780 })
    threeFingerTap(drawerTitle, { start: 5900, end: 6000 })
    expect(host.querySelector('.history-modal')).toBeNull()
    expect(dialogPanel().hidden).toBe(false)
    expect(autoplay()?.get().mode).toBe('off')
    // 双指轻点仍可关闭抽屉
    dispatchTouch('touchstart', drawerTitle, [{ id: 1, target: drawerTitle, x: 100, y: 100 }, { id: 2, target: drawerTitle, x: 180, y: 100 }], [{ id: 1, target: drawerTitle, x: 100, y: 100 }, { id: 2, target: drawerTitle, x: 180, y: 100 }], { timeStamp: 6200 })
    dispatchTouch('touchend', drawerTitle, [], [{ id: 1, target: drawerTitle, x: 100, y: 100 }, { id: 2, target: drawerTitle, x: 180, y: 100 }], { timeStamp: 6280 })
    expect(host.querySelector('.settings-drawer')).toBeNull()

    // 6. 独立信任页可见期间，五项新增手势全部隔离、不透传不批准
    setTrustActive(true)
    twoFingerSwipe(stage, 0, -80, { start: 7000, end: 7180 })
    twoFingerSwipe(stage, 0, 80, { start: 7300, end: 7480 })
    twoFingerSwipe(stage, 80, 0, { start: 7600, end: 7780 })
    threeFingerTap(stage, { start: 7900, end: 8000 })
    expect(trustBack).not.toHaveBeenCalled()
    expect(host.querySelector('.history-modal')).toBeNull()
    expect(dialogPanel().hidden).toBe(false)
    expect(autoplay()?.get().mode).toBe('off')
    setTrustActive(false)

    // 7. 第三方 input:scheme@1 可重映射与屏蔽多指手势（不收坐标）：上滑改为切换 AUTO，三指轻点屏蔽
    const keys = await newKeyPair()
    const schemeFiles = await makeUnit({
      ...baseManifest,
      id: 'demo.gesture-scheme',
      name: '手势改写方案',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['platform@1'],
      caps: [],
      budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
      registers: [{ slot: 'input:scheme@1', name: 'demo.gesture-scheme' }],
      writes: { hooks: [], intercepts: [], isolateProvides: [] },
    }, {
      'code/index.js': `
        export const inject = ['input:scheme@1']
        export function apply(ctx) {
          ctx['input:scheme@1'].register('demo.gesture-scheme', {
            label: '手势改写方案',
            resolve(target, signal) {
              if (signal.type === 'two-finger-swipe-up') return { type: 'toggle-auto' }
              if (signal.type === 'three-finger-tap') return undefined
              if (signal.type === 'two-finger-swipe-down') return { type: 'confirm', index: 0 }
              return undefined
            },
          })
        }
      `,
    }, keys)
    expect((await h.control.load({ form: 'builtin', source: { files: schemeFiles } }))[0]).toMatchObject({ status: 'loaded' })
    const schemeSlot = h.root.get('input:scheme@1') as InputSchemeSlot
    schemeSlot.select('demo.gesture-scheme')

    twoFingerSwipe(dialogPanel(), 0, -80, { start: 8500, end: 8680 })
    expect(host.querySelector('.history-modal')).toBeNull()
    expect(autoplay()?.get().mode).toBe('auto')
    twoFingerSwipe(dialogPanel(), 0, -80, { start: 8800, end: 8980 })
    expect(autoplay()?.get().mode).toBe('off')
    threeFingerTap(dialogPanel(), { start: 9100, end: 9200 })
    expect(dialogPanel().hidden).toBe(false)

    // 切回 builtin 并验证双指长按（≥ 400ms）切换快进 SKIP 且推进至分支界面（快进遇选项自动停），分支界面隔离全部五项新增手势
    schemeSlot.select('builtin')
    autoplay()?.set({ fastUnread: true })
    const lp1 = { id: 1, target: dialogPanel(), x: 120, y: 200 }
    const lp2 = { id: 2, target: dialogPanel(), x: 220, y: 200 }
    dispatchTouch('touchstart', dialogPanel(), [lp1, lp2], [lp1, lp2], { timeStamp: 10000 })
    const lpUp = dispatchTouch('touchend', dialogPanel(), [], [lp1, lp2], { timeStamp: 10420 })
    expect(lpUp.defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(host.querySelectorAll('.adv-choice-option')).toHaveLength(2))
    await ready()

    // 分支选项界面：即使换回把下滑映射为 confirm 的第三方方案，五项新增手势也不进入分支选择
    schemeSlot.select('demo.gesture-scheme')
    const choiceBtns = [...host.querySelectorAll<HTMLButtonElement>('.adv-choice-option')]
    twoFingerSwipe(choiceBtns[0]!, 0, 80, { start: 11000, end: 11180 })
    twoFingerSwipe(choiceBtns[0]!, 0, -80, { start: 11300, end: 11480 })
    threeFingerTap(choiceBtns[0]!, { start: 11600, end: 11700 })
    expect(host.querySelectorAll('.adv-choice-option')).toHaveLength(2)
    expect(host.querySelector('.history-modal')).toBeNull()
  })
})
