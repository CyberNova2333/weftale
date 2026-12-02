// Q125 存读档三页签、对话工具条「快存／快读」与 F5/F9 快捷键、轻量提示、快读确认、新周目槽位护栏与设置开关 UI/皮肤覆盖测试。
import '../../src/shell/shell.css'
import '../../src/shell/playback.css'
import '../../src/shell/screens.css'
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTO_SLOTS, DEFAULT_AUTO_SAVE_CONFIG, QUICK_SLOTS, type AutoSaveConfig, type SaveAutoQuickControl, type SaveSlotsService, type SlotSummary } from '../../src/core/save/index'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'
import { builtinRenderers } from '../../src/core/scriptplay/renderers'
import { h } from '../../src/shared/dom'
import { standardInputRoute } from '../../src/shared/input-route'
import { openInheritanceModal } from '../../src/shell/inheritance-modal'
import { mountPlayback } from '../../src/shell/playback'
import { DEFAULT_SETTINGS, type PlaybackSettings } from '../../src/shell/settings'
import { settingsScreen } from '../../src/shell/settings-screen'
import { skinCoverage } from '../helpers/skin-coverage'

const nodes: Element[] = []
afterEach(() => {
  for (const n of nodes.splice(0)) n.remove()
  vi.restoreAllMocks()
})

const expectCovered = (root: Element) => expect(skinCoverage(root)).toEqual({ missing: [], unknown: [] })

function makeModalHost(target: HTMLElement) {
  return (title: string, bodyNode: Node, actions?: (close: () => void) => Node[], opts?: { onClose?: () => void }) => {
    const dialog = document.createElement('div')
    dialog.className = 'modal'
    dialog.dataset.skin = 'modal.frame'
    const head = document.createElement('div')
    head.className = 'modal-head'
    head.dataset.skin = 'modal.head'
    const h2 = document.createElement('h2')
    h2.className = 'modal-title'
    h2.dataset.skin = 'modal.title'
    h2.textContent = title
    head.append(h2)
    const body = document.createElement('div')
    body.className = 'modal-body'
    body.dataset.skin = 'modal.body'
    body.append(bodyNode)
    const foot = document.createElement('div')
    foot.className = 'modal-foot'
    foot.dataset.skin = 'modal.foot'
    const close = () => {
      opts?.onClose?.()
      mask.remove()
    }
    if (actions) foot.append(...actions(close))
    dialog.append(head, body, foot)
    const mask = document.createElement('div')
    mask.className = 'modal-mask'
    mask.dataset.skin = 'modal.mask'
    mask.append(dialog)
    target.append(mask)
    return close
  }
}

describe('存读档弹窗三页签与新周目槽位护栏', () => {
  it('切换 手动／自动／快速 三页签、自动禁手动覆盖、按最新时间倒序置顶且全通过皮肤覆盖检查', async () => {
    const ctx = new Context()
    ctx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
    ctx.provide('text:view', { setSpeed: () => {}, speed: () => 40, render: async () => {} })
    ctx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: builtinAutoplay() }) })
    ctx.provide('script:vm', {
      snapshot: () => ({ position: { graph: 'demo:g', node: 'n1', pc: 0 }, flags: {}, rng: 1, visited: [] }),
      stop: async () => {},
      notices: () => [],
    })
    ctx.provide('script:graphs', { ids: () => [], get: () => undefined })
    ctx.provide('i18n:runtime', { subscribe: () => () => {}, language: () => 'zh-CN', setLanguage: () => {}, notices: () => [] })

    const records: SlotSummary[] = [
      { slot: '01', savedAt: 1000, position: { graph: 'demo:g', node: 'manual', pc: 0 }, units: [] },
      { slot: 'auto-02', savedAt: 2000, position: { graph: 'demo:g', node: 'auto-older', pc: 0 }, units: [] },
      { slot: 'auto-05', savedAt: 5000, position: { graph: 'demo:g', node: 'auto-newer', pc: 0 }, units: [] },
      { slot: 'quick-01-sync-1', savedAt: 6000, position: { graph: 'demo:g', node: 'quick-sync', pc: 0 }, units: [] },
      { slot: 'quick-02', savedAt: 3000, position: { graph: 'demo:g', node: 'quick-2', pc: 0 }, units: [] },
    ]
    const savedCalls: string[] = []
    ctx.provide('save:slots', {
      list: async () => [...records],
      save: async (slot: string) => {
        savedCalls.push(slot)
        const next: SlotSummary = { slot, savedAt: 7000, position: { graph: 'demo:g', node: 'saved', pc: 0 }, units: [] }
        records.push(next)
        return next
      },
      load: async (slot: string) => ({ slot, missingUnits: [] }),
      remove: async () => {},
      previewInheritance: async () => [{ id: 'demo:ng', title: '重开', chapter: 'demo:ch1', kept: [], skipped: [], blocked: [], token: 'tok', cycle: { kind: 'inherit', count: 1 } }],
      inherit: async () => { throw new Error('unused') },
    } satisfies SaveSlotsService)

    const stage = h('div', { style: 'width: 1200px; height: 760px; position: relative;' })
    const home = h('div')
    const modalHost = h('div', { style: 'width: 1200px; height: 760px; position: relative;' })
    document.body.append(stage, home, modalHost)
    nodes.push(stage, home, modalHost)

    const pb = mountPlayback(
      ctx,
      stage,
      home,
      makeModalHost(modalHost),
      { units: () => [], subscribe: () => () => {} } as never,
      { open: () => {}, active: () => false, leave: () => {} },
    )
    pb.setPlaying(true)
    pb.showSaves()

    await vi.waitFor(() => expect(modalHost.textContent).toContain('01 · 已有存档'))
    const manualTab = modalHost.querySelector('[data-skin="save.tab.manual"]') as HTMLButtonElement
    const autoTab = modalHost.querySelector('[data-skin="save.tab.auto"]') as HTMLButtonElement
    const quickTab = modalHost.querySelector('[data-skin="save.tab.quick"]') as HTMLButtonElement
    expect(manualTab.classList.contains('active')).toBe(true)
    expect(autoTab.textContent).toContain(`2/${AUTO_SLOTS.length}`)
    expect(quickTab.textContent).toContain(`2/${QUICK_SLOTS.length}`)
    expectCovered(modalHost)

    // 切到「自动」页签：auto-05 较新应排第一、auto-02 第二，且整页无任何 save.button.write
    autoTab.click()
    const autoCards = [...modalHost.querySelectorAll('.save-card h3')].map((el) => el.textContent)
    expect(autoCards[0]).toContain('自动 05 · 已有存档')
    expect(autoCards[1]).toContain('自动 02 · 已有存档')
    expect(autoCards.length).toBe(AUTO_SLOTS.length)
    expect(modalHost.querySelectorAll('[data-skin="save.button.write"]').length).toBe(0)
    expect(modalHost.querySelectorAll('[data-skin="save.button.load"]').length).toBe(2)
    expect(modalHost.querySelectorAll('[data-skin="save.button.inherit"]').length).toBe(2)
    expectCovered(modalHost)

    // 切到「快速」页签：同步副本排最前，保留写/覆盖与读档/继承按钮
    quickTab.click()
    const quickCards = [...modalHost.querySelectorAll('.save-card h3')].map((el) => el.textContent)
    expect(quickCards[0]).toContain('快速 01（同步副本 1） · 已有存档')
    expect(quickCards[1]).toContain('快速 02 · 已有存档')
    expect(modalHost.querySelectorAll('[data-skin="save.button.write"]').length).toBe(quickCards.length)
    expectCovered(modalHost)

    // 从快速页签选择一个空快速槽写入 quick-01
    const quick01Card = [...modalHost.querySelectorAll('.save-card')].find((c) => c.textContent?.includes('快速 01 · 空槽位'))!
    ;(quick01Card.querySelector('[data-skin="save.button.write"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(savedCalls).toEqual(['quick-01']))

    // 验证新周目弹窗禁止目标选择 auto-* / quick-*
    const inheritHost = h('div')
    document.body.append(inheritHost)
    nodes.push(inheritHost)
    await openInheritanceModal(
      makeModalHost(inheritHost),
      ctx.get('save:slots') as SaveSlotsService,
      'auto-05',
      ['01', 'auto-05'],
      () => {},
    )
    const targetInput = inheritHost.querySelector('[data-skin="save.inheritance.target"]') as HTMLInputElement
    const confirmBtn = inheritHost.querySelector('[data-skin="modal.button.confirm"]') as HTMLButtonElement
    targetInput.value = 'auto-06'
    targetInput.dispatchEvent(new Event('input'))
    expect(confirmBtn.disabled).toBe(true)
    expect(inheritHost.textContent).toContain('目标槽不能选择自动存档或快速存档槽')
    targetInput.value = 'quick-03'
    targetInput.dispatchEvent(new Event('input'))
    expect(confirmBtn.disabled).toBe(true)
    targetInput.value = '03'
    targetInput.dispatchEvent(new Event('input'))
    expect(confirmBtn.disabled).toBe(false)

    pb.dispose()
  })
})

describe('对话工具条、F5/F9 快捷键、轻提示与快读确认', () => {
  it('点击工具条「快存／快读」与按 F5/F9 触发快存 toast、快读取消与确认读档续播', async () => {
    const stage = h('div', { class: 'playback-stage', 'data-skin': 'playback.stage', style: 'width: 1280px; height: 720px; position: relative;' })
    const home = h('div')
    const modalHost = h('div', { style: 'width: 1280px; height: 720px; position: relative;' })
    document.body.append(stage, home, modalHost)
    nodes.push(stage, home, modalHost)

    const ctx = new Context()
    ctx.provide('input:route', standardInputRoute)
    ctx.provide('platform:host', { surface: () => stage })
    ctx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
    ctx.provide('text:view', { setSpeed: () => {}, speed: () => 0, render: async (txt: unknown, target: Element) => { target.textContent = String(txt) } })
    ctx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: builtinAutoplay() }) })
    ctx.provide('script:graphs', { ids: () => [], get: () => undefined })
    ctx.provide('i18n:runtime', { subscribe: () => () => {}, language: () => 'zh-CN', setLanguage: () => {}, notices: () => [] })

    let quickSummary: SlotSummary | undefined
    const events: string[] = []
    ctx.provide('script:vm', {
      snapshot: () => ({ position: { graph: 'demo:g', node: 'n1', pc: 0 }, flags: {}, rng: 1, visited: [] }),
      stop: async () => { events.push('stop') },
      notices: () => [],
    })
    ctx.provide('save:slots', {
      list: async () => (quickSummary ? [quickSummary] : []),
      save: async () => { throw new Error('unused') },
      load: async (slot: string) => { events.push(`load:${slot}`); return { slot, missingUnits: [] } },
      remove: async () => {},
      previewInheritance: async () => [],
      inherit: async () => { throw new Error('unused') },
    } satisfies SaveSlotsService)

    const aq: SaveAutoQuickControl = {
      config: async () => ({ ...DEFAULT_AUTO_SAVE_CONFIG }),
      setConfig: async (p) => ({ ...DEFAULT_AUTO_SAVE_CONFIG, ...p }),
      resetConfig: async () => ({ ...DEFAULT_AUTO_SAVE_CONFIG }),
      latestQuick: async () => quickSummary,
      quickSave: async () => {
        events.push('quickSave')
        quickSummary = { slot: 'quick-01', savedAt: 1_700_000_000_000, position: { graph: 'demo:g', node: 'n1', pc: 0 }, units: [] }
        return quickSummary
      },
      quickLoad: async () => ({ slot: 'quick-01', missingUnits: [] }),
      triggerAutoSave: async () => undefined,
    }

    const pb = mountPlayback(
      ctx,
      stage,
      home,
      makeModalHost(modalHost),
      { units: () => [], subscribe: () => () => {} } as never,
      { open: (p) => events.push(`open:${JSON.stringify(p)}`), active: () => true, leave: () => events.push('leave') },
      undefined,
      () => aq,
    )
    pb.setPlaying(true)

    const renderers = builtinRenderers(ctx, { autoplay: () => builtinAutoplay() })
    const sayAbort = new AbortController()
    void renderers.dialog.say({ speaker: '甲', text: '测试台词' }, sayAbort.signal).catch(() => {})
    await new Promise((r) => setTimeout(r, 180))

    expectCovered(stage)
    const qsaveBtn = stage.querySelector('[data-skin="dialog.tool.qsave"]') as HTMLButtonElement
    const qloadBtn = stage.querySelector('[data-skin="dialog.tool.qload"]') as HTMLButtonElement
    expect(qsaveBtn).not.toBeNull()
    expect(qloadBtn).not.toBeNull()

    // 尚无快存时点「快读」弹出 toast，不弹阻塞弹窗
    qloadBtn.click()
    const toast = stage.querySelector('[data-skin="playback.toast"]') as HTMLElement
    await vi.waitFor(() => expect(toast.hidden).toBe(false))
    expect(toast.textContent).toContain('尚未创建快速存档')
    expectCovered(stage)

    // 点击「快存」静默写盘并刷新 toast
    qsaveBtn.click()
    await vi.waitFor(() => expect(toast.textContent).toContain('已快速存档 · 快速 01'))
    expect(events).toEqual(['quickSave'])

    // 按 F9 打开确认模态并取消，保留当前进度
    stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'F9', bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(modalHost.textContent).toContain('确认快速读取'))
    expect(modalHost.textContent).toContain('快速 01')
    expectCovered(modalHost)
    ;(modalHost.querySelector('[data-skin="modal.button.cancel"]') as HTMLButtonElement).click()
    expect(events).toEqual(['quickSave'])

    // 切换分支选择态按 F5／F9 同样可用
    sayAbort.abort()
    const choiceAbort = new AbortController()
    void renderers.choice.choose({ prompt: '请选择', options: [{ text: '左转', enabled: true }] }, choiceAbort.signal).catch(() => {})
    await new Promise((r) => setTimeout(r, 180))
    stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'F5', bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(events).toEqual(['quickSave', 'quickSave']))

    // 按 F9 并点击确认快速读取 -> leave + stop + load + open({ resume: true })
    stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'F9', bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(modalHost.textContent).toContain('确认快速读取'))
    ;(modalHost.querySelector('[data-skin="modal.button.load"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(events).toContain('open:{"resume":true}'))
    expect(events.slice(2)).toEqual(['leave', 'stop', 'load:quick-01', 'open:{"resume":true}'])

    choiceAbort.abort()
    pb.dispose()
  })
})

describe('独立设置界面「存储与清理」自动存档开关联动与恢复默认', () => {
  it('切换总开关禁用子开关并支持恢复本组默认，通过皮肤覆盖检查', async () => {
    const el = h('div', { style: 'width: 1200px; height: 800px; position: relative;' })
    document.body.append(el)
    nodes.push(el)

    const ctx = new Context()
    ctx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
    ctx.provide('text:view', { setSpeed: () => {}, speed: () => 40, render: async () => {} })
    ctx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: builtinAutoplay() }) })

    let cfg: AutoSaveConfig = { ...DEFAULT_AUTO_SAVE_CONFIG }
    const autoQuick: SaveAutoQuickControl = {
      config: async () => ({ ...cfg }),
      setConfig: async (patch) => {
        cfg = { ...cfg, ...patch }
        return { ...cfg }
      },
      resetConfig: async () => {
        cfg = { ...DEFAULT_AUTO_SAVE_CONFIG }
        return { ...cfg }
      },
      quickSave: async () => { throw new Error('unused') },
      quickLoad: async () => { throw new Error('unused') },
      latestQuick: async () => undefined,
      triggerAutoSave: async () => undefined,
    }

    settingsScreen({
      skins: { list: () => [], chosen: () => undefined, active: () => undefined, choose: () => {}, reset: () => {} },
      ctx: () => ctx,
      settings: () => structuredClone({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } }) as PlaybackSettings,
      theme: () => 'light',
      setTheme: () => {},
      scale: () => 100,
      setScale: () => {},
      scales: [90, 100, 110, 125],
      screens: { screens: () => [], candidates: () => [], picked: () => undefined, resolve: () => undefined, choose: () => {}, source: () => undefined },
      languages: { available: async () => [], chosen: () => undefined, system: () => 'zh-CN', set: () => {} },
      confirm: (_t, _b, run) => run(),
      subscribe: () => () => {},
      autoQuick,
    }).render(el, { params: { group: 'storage' }, navigate: () => {}, back: () => false })

    await vi.waitFor(() => expect(el.querySelector('[data-skin="settings.autosave.toggle"]')).not.toBeNull())
    expectCovered(el)

    const master = el.querySelector('[data-skin="settings.autosave.toggle"]') as HTMLInputElement
    const scene = el.querySelector('[data-skin="settings.autosave.scene"]') as HTMLInputElement
    const choice = el.querySelector('[data-skin="settings.autosave.choice"]') as HTMLInputElement
    expect(master.checked).toBe(true)
    expect(scene.disabled).toBe(false)
    expect(choice.disabled).toBe(false)

    // 关闭总开关后，两个子开关随重绘禁用
    master.checked = false
    master.dispatchEvent(new Event('change'))
    await vi.waitFor(() => expect((el.querySelector('[data-skin="settings.autosave.scene"]') as HTMLInputElement).disabled).toBe(true))
    expect(cfg.enabled).toBe(false)
    expect((el.querySelector('[data-skin="settings.autosave.choice"]') as HTMLInputElement).disabled).toBe(true)
    expectCovered(el)

    // 点击「恢复本组默认」恢复全开启
    ;(el.querySelector('[data-skin="settings.button.reset-storage"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect((el.querySelector('[data-skin="settings.autosave.toggle"]') as HTMLInputElement).checked).toBe(true))
    expect(cfg).toEqual(DEFAULT_AUTO_SAVE_CONFIG)
    expectCovered(el)
  })
})
