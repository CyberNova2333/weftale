// §20 孤儿垃圾清理弹窗（gc-modal）与设置「存储与清理」页交互及皮肤覆盖测试（只在浏览器跑）。
import '../../src/shell/shell.css'
import '../../src/shell/screens.css'
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockId } from '../../src/core/save/data'
import { DEFAULT_GC_CONFIG, type GcConfig, type GcPurgeResult, type GcScanResult } from '../../src/core/save/gc'
import type { SaveGcControl } from '../../src/core/save/index'
import { mountShell } from '../../src/shell/index'
import { openGcModal } from '../../src/shell/gc-modal'
import { settingsScreen } from '../../src/shell/settings-screen'
import { DEFAULT_SETTINGS, type PlaybackSettings } from '../../src/shell/settings'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'
import { skinCoverage } from '../helpers/skin-coverage'
import { h } from '../../src/shared/dom'
import { startKernel, type Harness } from '../helpers/kernel-harness'

const harnesses: Harness[] = []
const nodes: Element[] = []
afterEach(async () => {
  for (const n of nodes.splice(0)) n.remove()
  while (harnesses.length) await harnesses.pop()!.dispose()
})

function mockGcControl(initialConfig: Partial<GcConfig> = {}) {
  let cfg: GcConfig = { ...DEFAULT_GC_CONFIG, ...initialConfig }
  const publicId = blockId('public', 'explore-cache', 'atlas')
  const closedId = blockId('indexeddb', 'slot-1', 'story')
  const scanResult: GcScanResult = {
    config: cfg,
    totalOrphanBytes: 70 * 1024 * 1024 + 2048,
    batchDigest: 'sha256:testbatch',
    shouldPrompt: cfg.enabled,
    triggered: [
      {
        unitId: 'cache.mod',
        unitName: '缓存插件显示名',
        version: '1.0.0',
        blockId: publicId,
        summary: '可清理数据块 explore-cache:atlas',
        bytes: 70 * 1024 * 1024,
        firstWrittenAt: 1000,
        lastClaimedAt: 2000,
        cleanable: 'public',
        unitTotalBytes: 70 * 1024 * 1024,
        reasons: ['size'],
        defaultChecked: true,
      },
      {
        unitId: 'story.dlc',
        unitName: '外传剧情扩展包',
        version: '2.0.0',
        blockId: closedId,
        summary: '存档槽「slot-1」的「story」进度块',
        bytes: 2048,
        firstWrittenAt: 1000,
        lastClaimedAt: 2000,
        cleanable: 'closed',
        unitTotalBytes: 2048,
        reasons: ['age'],
        defaultChecked: false,
      },
    ],
    all: [],
  }
  ;(scanResult as { all: GcScanResult['all'] }).all = [...scanResult.triggered]
  const skipBatch = vi.fn(async () => cfg)
  const purge = vi.fn(async (blockIds: readonly string[]): Promise<GcPurgeResult> => ({
    purgedBlocks: blockIds.length,
    freedBytes: 2048,
    blockIds: [...blockIds],
    cleanedAt: Date.now(),
  }))
  const control: SaveGcControl = {
    config: async () => cfg,
    setConfig: async (patch) => { cfg = { ...cfg, ...patch }; return cfg },
    resetConfig: async () => { cfg = { ...DEFAULT_GC_CONFIG }; return cfg },
    scan: async () => ({ ...scanResult, config: cfg }),
    skipBatch,
    purge,
    writePublicBlock: async () => { throw new Error('unused') },
    readPublicBlock: async () => undefined,
  }
  return { control, skipBatch, purge, publicId, closedId, scanResult }
}

describe('§20 孤儿垃圾清理 UI 与设置页集成（Q121）', () => {
  it('默认仅勾选 public 候选，closed 默认不勾选；须经二次确认才清理并覆盖皮肤名检查', async () => {
    const layer = document.createElement('div')
    document.body.append(layer)
    nodes.push(layer)

    const { control, purge, skipBatch, closedId, publicId } = mockGcControl()
    const dialogs: HTMLElement[] = []
    const openModal = (title: string, body: Node, actions: (close: () => void) => Node[] = () => []) => {
      const close = () => { dialog.remove() }
      const dialog = h('div', { class: 'modal gc-dialog', role: 'dialog', 'aria-label': title, 'data-skin': 'modal.frame' },
        h('div', { class: 'modal-head', 'data-skin': 'modal.head' }, h('h2', { class: 'modal-title', 'data-skin': 'modal.title' }, title)),
        h('div', { class: 'modal-body', 'data-skin': 'modal.body' }, body),
        h('div', { class: 'modal-foot', 'data-skin': 'modal.foot' }, ...actions(close)))
      layer.append(dialog)
      dialogs.push(dialog)
      return close
    }
    const confirms: Array<{ title: string; body: string; run: () => void }> = []
    const confirm = (title: string, body: string, run: () => void) => { confirms.push({ title, body, run }) }

    await openGcModal({ gc: control, openModal, confirm, addLog() {} })
    const modal = dialogs[0]!
    expect(skinCoverage(modal)).toEqual({ missing: [], unknown: [] })
    expect(modal.textContent).toContain('缓存插件显示名')
    expect(modal.textContent).toContain('外传剧情扩展包')
    expect(modal.textContent).toContain('空间超限候选')
    expect(modal.textContent).toContain('超时候选')
    expect(modal.textContent).toContain('受保护进度块 · 默认未勾选')

    const checkboxes = [...modal.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(checkboxes.map((c) => c.checked)).toEqual([true, false])

    // 取消 public 后勾选 closed，点击清理仅触发二次确认，尚未真实清理
    checkboxes[0]!.click()
    checkboxes[1]!.click()
    modal.querySelector<HTMLButtonElement>('[data-skin="gc.button.purge"]')!.click()
    expect(purge).not.toHaveBeenCalled()
    expect(confirms).toHaveLength(1)
    expect(confirms[0]!.body).toContain('受保护进度块（closed）')

    confirms[0]!.run()
    await vi.waitFor(() => expect(purge).toHaveBeenCalledWith([closedId], { confirmed: true }))

    // 跳过按钮调用 skipBatch
    await openGcModal({ gc: control, openModal, confirm, addLog() {} })
    dialogs[1]!.querySelector<HTMLButtonElement>('[data-skin="gc.button.skip"]')!.click()
    await vi.waitFor(() => expect(skipBatch).toHaveBeenCalledWith('sha256:testbatch'))
    expect(publicId).toBeTruthy()
  })

  it('独立设置「存储与清理」分组显示配置、关闭风险提示与完整皮肤覆盖', async () => {
    const el = document.createElement('div')
    el.style.cssText = 'width: 1280px; height: 800px; position: relative;'
    document.body.append(el)
    nodes.push(el)

    const ctx = new Context()
    ctx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
    ctx.provide('text:view', { setSpeed: () => {}, speed: () => 40, render: async () => {} })
    ctx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: builtinAutoplay() }) })
    const settings: PlaybackSettings = structuredClone({ ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } })
    const { control } = mockGcControl({ enabled: false })
    const openGc = vi.fn()

    settingsScreen({
      ctx: () => ctx,
      settings: () => settings,
      theme: () => 'light',
      setTheme() {},
      scale: () => 100,
      setScale() {},
      scales: [90, 100, 110, 125],
      screens: { screens: () => ['core:home'], candidates: () => [{ name: 'core:home', builtin: true, declared: false }], picked: () => undefined, resolve: (s) => ({ name: s }), choose() {}, source: () => undefined },
      languages: { available: async () => [], chosen: () => undefined, system: () => 'zh-CN', set() {} },
      skins: { list: () => [], chosen: () => undefined, active: () => undefined, choose() {}, reset() {} },
      confirm(_t, _b, run) { run() },
      subscribe: () => () => {},
      gc: control,
      openGc,
    }).render(el, { params: {}, navigate() {}, back: () => false })

    await vi.waitFor(() => expect(el.textContent).toContain('孤儿数据将无限累积'))
    expect(skinCoverage(el)).toEqual({ missing: [], unknown: [] })

    el.querySelector<HTMLButtonElement>('[data-skin="settings.gc.button.scan"]')!.click()
    expect(openGc).toHaveBeenCalledTimes(1)
  })

  it('shell.settle() 在首帧就绪后异步触发并防疲劳（BS1–BS4）', async () => {
    const el = document.createElement('div')
    document.body.append(el)
    nodes.push(el)

    const shell = mountShell(el)
    const harness = await startKernel({
      asset: true,
      text: true,
      save: true,
      surface: shell.surface,
      screens: shell.screens,
    })
    harnesses.push(harness)
    const { control, skipBatch } = mockGcControl()
    shell.attach({
      context: harness.root,
      control: harness.control,
      trust: {
        binding: {
          signingList: async () => ({ publishers: [], revoked: [], expired: false }),
          updateSigningList: async () => false,
          snapshot: async () => ({ trusted: [], consents: [], revoked: [], unverifiedCount: 0, schema: 1 } as never),
          decide: async () => 'declined',
        },
        ui: {
          setTheme: async () => {},
          manage: async () => {},
          back: async () => {},
          onActive: () => () => {},
        },
        dispose: () => {},
      },
      build: { buildId: 'test', channel: 'debug' },
      tier: 'web',
      picker: { pick: async () => null },
      gc: control,
    })
    shell.setBootState('ready')
    shell.settle?.()

    await vi.waitFor(() => expect(el.querySelector('[data-skin="gc.frame"]')).not.toBeNull())
    expect(el.querySelector('[data-skin="gc.frame"]')?.textContent).toContain('缓存插件显示名')
    el.querySelector<HTMLButtonElement>('[data-skin="gc.button.skip"]')!.click()
    await vi.waitFor(() => expect(skipBatch).toHaveBeenCalledWith('sha256:testbatch'))
    // 同一实例再次 settle 不重复弹出
    shell.settle?.()
    await new Promise((r) => setTimeout(r, 20))
    expect(el.querySelectorAll('[data-skin="gc.frame"]')).toHaveLength(0)
  })
})
