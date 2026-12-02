// §28 Phase 4 云同步冲突裁决、跨端存档包导入与 TBD 22 远端建议 UI及皮肤覆盖测试（仅在浏览器端运行）。
import '../../src/shell/shell.css'
import '../../src/shell/playback.css'
import '../../src/shell/screens.css'
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockId } from '../../src/core/save/data'
import { DEFAULT_GC_CONFIG, type GcScanResult } from '../../src/core/save/gc'
import type { CloudConflictRecord, SaveCloudControl, SaveGcControl } from '../../src/core/save/index'
import { encodeSaveBundle } from '../../src/core/save/cloud'
import { mountShell } from '../../src/shell/index'
import { openConflictModal, openImportBundleModal } from '../../src/shell/cloud-modal'
import { openGcModal } from '../../src/shell/gc-modal'
import { mountPlayback } from '../../src/shell/playback'
import { settingsScreen } from '../../src/shell/settings-screen'
import { DEFAULT_SETTINGS, type PlaybackSettings } from '../../src/shell/settings'
import { builtinAutoplay } from '../../src/core/scriptplay/autoplay'
import { skinCoverage } from '../helpers/skin-coverage'
import { h } from '../../src/shared/dom'

const nodes: Element[] = []
afterEach(() => {
  for (const n of nodes.splice(0)) n.remove()
  vi.restoreAllMocks()
})

const expectCovered = (root: Element) => expect(skinCoverage(root)).toEqual({ missing: [], unknown: [] })

function makeCloudControl(initialConflicts: CloudConflictRecord[] = []): SaveCloudControl & {
  resolveMock: ReturnType<typeof vi.fn>
  importMock: ReturnType<typeof vi.fn>
  dismissMock: ReturnType<typeof vi.fn>
} {
  let list = [...initialConflicts]
  const resolveMock = vi.fn(async (slot: string, resolution: 'keep-local' | 'use-remote' | 'keep-both') => {
    list = list.filter((c) => c.slot !== slot)
    return { slot, resolution, ...(resolution === 'keep-both' ? { copySlot: `${slot}-sync-1` } : {}), conflictResolved: true as const }
  })
  const importMock = vi.fn(async (text: string) => {
    const parsed = JSON.parse(text)
    if (!parsed.digest || parsed.digest === 'sha256:bad') throw new Error('存档包摘要校验失败')
    return { importedSlots: [], skippedSlots: [], copySlots: ['01-sync-1'], conflicts: [] }
  })
  const dismissMock = vi.fn(async () => {})
  return {
    status: async () => ({
      connected: true,
      backendName: 'mock.cloud',
      deviceId: 'dev-ui-test',
      lastSyncedAt: 1700000000000,
      cursor: 'c1',
      queuedCount: 2,
      conflictCount: list.length,
      pendingTombstoneCount: 1,
    }),
    conflicts: async () => list,
    queue: async () => [],
    pendingTombstones: async () => [],
    exportBundle: async () => encodeSaveBundle([]),
    importBundle: importMock,
    syncNow: async () => ({
      status: list.length > 0 ? 'conflict' : 'synced',
      pushed: 0,
      pulled: 0,
      conflicts: list.length,
      orphanTombstonesQueued: 0,
      remoteTombstonesPending: 0,
      ignoredClaimedTombstones: 0,
      syncedAt: Date.now(),
    }),
    resolveConflict: resolveMock,
    dismissTombstone: dismissMock,
    resolveMock,
    importMock,
    dismissMock,
  }
}

const sampleConflict: CloudConflictRecord = {
  slot: '01',
  detectedAt: 1700000001000,
  baseRevision: 1,
  local: {
    revision: 2,
    digest: 'sha256:' + 'a'.repeat(64),
    updatedAt: 1700000002000,
    deleted: false,
    record: { format: 1, slot: '01', savedAt: 1700000002000, position: { chapter: 'c1', graph: 'demo:g', node: 'n2', pc: 0 }, flags: {}, rng: 1, visited: [], units: [] },
  },
  remote: {
    slot: '01',
    revision: 3,
    digest: 'sha256:' + 'b'.repeat(64),
    updatedAt: 1700000003000,
    deleted: false,
    deviceId: 'dev-remote',
    record: { format: 1, slot: '01', savedAt: 1700000003000, position: { chapter: 'c1', graph: 'demo:g', node: 'n3', pc: 0 }, flags: {}, rng: 2, visited: [], units: [] },
  },
  orderKey: 'remote-newer-or-tied',
}

describe('§28 云同步与跨端存档包内置外壳 UI 与皮肤覆盖', () => {
  it('冲突裁决弹窗展示两侧并支持 keep-both / use-remote 二次确认，全控件通过 skinCoverage', async () => {
    const modalHost = document.createElement('div')
    document.body.append(modalHost)
    nodes.push(modalHost)

    const confirmCalls: Array<{ title: string; run: () => void }> = []
    const openModal = (title: string, body: Node, actions?: (close: () => void) => Node[]) => {
      const box = h('div', { class: 'modal', 'data-skin': 'modal.frame' }, h('h2', {}, title), body, h('div', { class: 'modal-actions' }, ...(actions ? actions(() => box.remove()) : [])))
      modalHost.append(box)
      return () => box.remove()
    }
    const cloud = makeCloudControl([structuredClone(sampleConflict)])
    const logs: string[] = []
    await openConflictModal({
      cloud,
      openModal,
      confirm: (title, _b, onConfirm) => { confirmCalls.push({ title, run: onConfirm }) },
      addLog: (t) => logs.push(t),
    }, { manual: true })

    expect(modalHost.querySelector('[data-skin="cloud.conflict.frame"]')).not.toBeNull()
    expect(modalHost.textContent).toContain('dev-remote')
    expectCovered(modalHost)

    const keepBothBtn = modalHost.querySelector('[data-skin="cloud.conflict.keep-both"]') as HTMLButtonElement
    keepBothBtn.click()
    await vi.waitFor(() => expect(cloud.resolveMock).toHaveBeenCalledWith('01', 'keep-both'))
    expect(logs.some((l) => l.includes('01-sync-1'))).toBe(true)

    // 再测试 use-remote 须触发 confirm 二次确认
    const cloud2 = makeCloudControl([structuredClone(sampleConflict)])
    await openConflictModal({
      cloud: cloud2,
      openModal,
      confirm: (title, _b, onConfirm) => { confirmCalls.push({ title, run: onConfirm }) },
      addLog: (t) => logs.push(t),
    }, { manual: true })
    const useRemoteBtn = modalHost.querySelector('[data-skin="cloud.conflict.use-remote"]') as HTMLButtonElement
    useRemoteBtn.click()
    expect(cloud2.resolveMock).not.toHaveBeenCalled()
    expect(confirmCalls).toHaveLength(1)
    confirmCalls[0]!.run()
    await vi.waitFor(() => expect(cloud2.resolveMock).toHaveBeenCalledWith('01', 'use-remote'))
  })

  it('跨端存档包导入弹窗拦截错误 JSON 并在通过后完成导入，全控件通过 skinCoverage', async () => {
    const modalHost = document.createElement('div')
    document.body.append(modalHost)
    nodes.push(modalHost)

    const openModal = (title: string, body: Node, actions?: (close: () => void) => Node[]) => {
      const box = h('div', { class: 'modal', 'data-skin': 'modal.frame' }, h('h2', {}, title), body, h('div', { class: 'modal-actions' }, ...(actions ? actions(() => box.remove()) : [])))
      modalHost.append(box)
      return () => box.remove()
    }
    const cloud = makeCloudControl()
    openImportBundleModal({
      cloud,
      openModal,
      confirm: (_t, _b, run) => run(),
      addLog: () => {},
    })
    expectCovered(modalHost)

    const textarea = modalHost.querySelector('[data-skin="cloud.import.textarea"]') as HTMLTextAreaElement
    const applyBtn = modalHost.querySelector('[data-skin="cloud.import.apply"]') as HTMLButtonElement
    textarea.value = JSON.stringify({ digest: 'sha256:bad' })
    applyBtn.click()
    await vi.waitFor(() => expect(modalHost.querySelector<HTMLElement>('[data-skin="cloud.warning"]')?.hidden).toBe(false))

    textarea.value = (await encodeSaveBundle([])).json
    applyBtn.click()
    await vi.waitFor(() => expect(cloud.importMock).toHaveBeenCalledTimes(2))
  })

  it('GC 弹窗渲染「另一设备清理建议」且 closed 项绝不默认勾选，支持忽略跨端建议并全覆盖皮肤名', async () => {
    const el = document.createElement('div')
    document.body.append(el)
    nodes.push(el)
    const sh = mountShell(el)
    void sh

    const modalHost = document.createElement('div')
    document.body.append(modalHost)
    nodes.push(modalHost)
    const openModal = (title: string, body: Node, actions?: (close: () => void) => Node[]) => {
      const box = h('div', { class: 'modal', 'data-skin': 'modal.frame' }, h('h2', {}, title), body, h('div', { class: 'modal-actions' }, ...(actions ? actions(() => box.remove()) : [])))
      modalHost.append(box)
      return () => box.remove()
    }

    const closedBlock = blockId('indexeddb', '01', 'mod')
    const scan: GcScanResult = {
      config: DEFAULT_GC_CONFIG,
      totalOrphanBytes: 512,
      batchDigest: 'sha256:' + 'c'.repeat(64),
      shouldPrompt: true,
      triggered: [{
        unitId: 'mod.remote',
        unitName: '远端卸载扩展',
        version: '1.0.0',
        blockId: closedBlock,
        summary: '存档槽「01」的「mod」进度块',
        bytes: 512,
        firstWrittenAt: 100,
        lastClaimedAt: 200,
        cleanable: 'closed',
        unitTotalBytes: 512,
        reasons: [],
        defaultChecked: false,
        remoteSuggested: true,
        remoteTombstoneId: 'tomb-1',
      }],
      all: [],
    }
    ;(scan as { all: GcScanResult['all'] }).all = [...scan.triggered]
    const dismissRemote = vi.fn(async () => {})
    const gc: SaveGcControl = {
      config: async () => DEFAULT_GC_CONFIG,
      setConfig: async () => DEFAULT_GC_CONFIG,
      resetConfig: async () => DEFAULT_GC_CONFIG,
      scan: async () => scan,
      skipBatch: async () => DEFAULT_GC_CONFIG,
      purge: async () => ({ purgedBlocks: 0, freedBytes: 0, blockIds: [], cleanedAt: 0 }),
      writePublicBlock: async () => { throw new Error('unused') },
      readPublicBlock: async () => undefined,
    }
    await openGcModal({ gc, dismissRemote, openModal, confirm: (_t, _b, r) => r(), addLog: () => {} }, { initialScan: scan })

    expect(modalHost.querySelector('[data-skin="gc.tag.remote"]')?.textContent).toContain('另一设备清理建议')
    expect((modalHost.querySelector('[data-skin="gc.item.checkbox"]') as HTMLInputElement).checked).toBe(false)
    expect((modalHost.querySelector('[data-skin="gc.button.purge"]') as HTMLButtonElement).disabled).toBe(true)
    expectCovered(modalHost)

    ;(modalHost.querySelector('[data-skin="gc.button.dismiss-remote"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(dismissRemote).toHaveBeenCalledWith('tomb-1'))
  })

  it('独立设置存储区与存读档弹窗完整展示云同步／副本槽且保留「暂未提供」占位，全通过 skinCoverage', async () => {
    const cloud = makeCloudControl([structuredClone(sampleConflict)])
    const settingsEl = document.createElement('div')
    settingsEl.style.cssText = 'width: 1200px; height: 800px;'
    document.body.append(settingsEl)
    nodes.push(settingsEl)

    const ctx = new Context()
    ctx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
    ctx.provide('text:view', { setSpeed: () => {}, speed: () => 40, render: async () => {} })
    ctx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: builtinAutoplay() }) })
    ctx.provide('script:vm', { snapshot: () => undefined, stop: async () => {}, advance: () => {}, choose: () => {}, back: () => {}, settings: () => {}, setSettings: () => {} })
    ctx.provide('script:graphs', { ids: () => [], get: () => undefined })
    ctx.provide('i18n:runtime', { subscribe: () => () => {}, language: () => 'zh-CN', setLanguage: () => {} })
    ctx.provide('save:slots', {
      list: async () => [{ slot: '01-sync-1', savedAt: 1700000000000, position: { graph: 'demo:g', node: 'n1', pc: 0 }, units: [] }],
      save: async () => { throw new Error('unused') },
      load: async () => ({ slot: '01-sync-1', missingUnits: [] }),
      remove: async () => {},
    })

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
      confirm: (_t, _b, r) => r(),
      subscribe: () => () => {},
      cloud,
      syncCloud: async () => {},
      openConflicts: () => {},
      openExport: () => {},
      openImport: () => {},
    }).render(settingsEl, { params: {}, navigate: () => {}, back: () => false })

    const storageNav = settingsEl.querySelector('[data-skin="settings.nav.storage"]') as HTMLButtonElement
    storageNav.click()
    await vi.waitFor(() => expect(settingsEl.querySelector('[data-skin="settings.cloud.sync"]')).not.toBeNull())
    expect(settingsEl.querySelector('[data-skin="settings.nav.route"]')?.textContent).toContain('暂未提供')
    expect(settingsEl.querySelector('[data-skin="settings.nav.account"]')?.textContent).toContain('暂未提供')
    expectCovered(settingsEl)

    const stage = document.createElement('div')
    const home = document.createElement('div')
    const modalHost = document.createElement('div')
    document.body.append(stage, home, modalHost)
    nodes.push(stage, home, modalHost)
    const pb = mountPlayback(
      ctx,
      stage,
      home,
      (title, body, actions) => {
        const box = h('div', { class: 'modal', 'data-skin': 'modal.frame' }, h('h2', {}, title), body, h('div', { class: 'modal-actions' }, ...(actions ? actions(() => box.remove()) : [])))
        modalHost.append(box)
        return () => box.remove()
      },
      { units: () => [], subscribe: () => () => {} } as never,
      { open: () => {}, active: () => false, leave: () => {} },
      () => ({ cloud, openModal: () => () => {}, confirm: () => {}, addLog: () => {} }),
    )
    pb.showSaves()
    await vi.waitFor(() => expect(modalHost.textContent).toContain('01-sync-1'))
    const autoTab = modalHost.querySelector('[data-skin="save.tab.auto"]') as HTMLButtonElement
    const quickTab = modalHost.querySelector('[data-skin="save.tab.quick"]') as HTMLButtonElement
    expect(autoTab.disabled).toBe(false)
    expect(quickTab.disabled).toBe(false)
    expect((modalHost.querySelector('[data-skin="save.button.conflicts"]') as HTMLButtonElement).disabled).toBe(false)
    expectCovered(modalHost)
    autoTab.click()
    expect(autoTab.classList.contains('active')).toBe(true)
    expectCovered(modalHost)
    quickTab.click()
    expect(quickTab.classList.contains('active')).toBe(true)
    expectCovered(modalHost)
  })

  it('showSaves 弹窗关闭后迟到的 saves.list／saves.load 不再重绘脱离 DOM 或重新打开剧情', async () => {
    const ctx = new Context()
    let releaseList!: (items: Array<{ slot: string; savedAt: number; position: { graph: string; node: string; pc: number }; units: [] }>) => void
    let listCalls = 0
    ctx.provide('audio:mixer', { setVolume: () => {}, volumes: () => ({}), unlocked: () => true })
    ctx.provide('text:view', { setSpeed: () => {}, speed: () => 40, render: async () => {} })
    ctx.provide('autoplay:policy@1', { current: () => ({ name: 'builtin', impl: builtinAutoplay() }) })
    ctx.provide('script:vm', { snapshot: () => undefined, stop: async () => {}, advance: () => {}, choose: () => {}, back: () => {}, settings: () => {}, setSettings: () => {} })
    ctx.provide('script:graphs', { ids: () => [], get: () => undefined })
    ctx.provide('i18n:runtime', { subscribe: () => () => {}, language: () => 'zh-CN', setLanguage: () => {} })

    let releaseLoad!: () => void
    const loadGate = new Promise<void>((r) => { releaseLoad = r })
    const storyOpens: unknown[] = []
    ctx.provide('save:slots', {
      list: async () => {
        if (++listCalls === 1) {
          return [{ slot: '01', savedAt: 1700000000000, position: { graph: 'demo:g', node: 'n1', pc: 0 }, units: [] }]
        }
        return await new Promise((resolve) => { releaseList = resolve })
      },
      save: async () => { throw new Error('unused') },
      load: async () => { await loadGate; return { slot: '01', missingUnits: [] } },
      remove: async () => {},
    })

    const stage = document.createElement('div')
    const home = document.createElement('div')
    const modalHost = document.createElement('div')
    document.body.append(stage, home, modalHost)
    nodes.push(stage, home, modalHost)

    let closeSaves!: () => void
    const cloud = makeCloudControl()
    const pb = mountPlayback(
      ctx,
      stage,
      home,
      (title, body, actions, opts) => {
        const box = h('div', { class: 'modal', 'data-skin': 'modal.frame' }, h('h2', {}, title), body, h('div', { class: 'modal-actions' }, ...(actions ? actions(() => closeSaves()) : [])))
        modalHost.append(box)
        const close = () => { opts?.onClose?.(); box.remove() }
        closeSaves = close
        return close
      },
      { units: () => [], subscribe: () => () => {} } as never,
      { open: (p) => storyOpens.push(p), active: () => false, leave: () => {} },
      () => ({ cloud, openModal: () => () => {}, confirm: () => {}, addLog: () => {} }),
    )

    // 1. 并发 sync 刷新 list，先触发后闭窗 -> 迟到 list 不得覆盖已摘除 DOM
    pb.showSaves()
    await vi.waitFor(() => expect(modalHost.textContent).toContain('01 · 已有存档'))
    const grid = modalHost.querySelector('[data-skin="save.grid"]')!
    // 点读取后立刻关闭存读档弹窗：迟到 saves.load() 完成也不得打开 core:story
    ;(modalHost.querySelector('[data-skin="save.button.load"]') as HTMLButtonElement).click()
    closeSaves()
    releaseLoad()
    await new Promise((r) => setTimeout(r, 20))
    expect(storyOpens).toEqual([])
    expect(grid.isConnected).toBe(false)

    // 2. 在关闭前发起同步导致 renderList 等待 -> 关闭弹窗后再兑现也不改脱离的 grid
    pb.showSaves()
    listCalls = 1
    await vi.waitFor(() => expect(modalHost.querySelector('[data-skin="save.grid"]')).not.toBeNull())
    const grid2 = modalHost.querySelector('[data-skin="save.grid"]')!
    ;(modalHost.querySelector('[data-skin="save.button.sync"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(listCalls).toBe(2))
    closeSaves()
    const beforeClose = grid2.textContent
    releaseList([{ slot: '02', savedAt: 1700000000001, position: { graph: 'demo:g', node: 'n2', pc: 0 }, units: [] }])
    await new Promise((r) => setTimeout(r, 20))
    expect(grid2.textContent).toBe(beforeClose)
    pb.dispose()
  })

  it('冲突裁决防连击与取消 confirm 不锁死，4 参弹窗关闭后迟到导入不再弹出冲突窗', async () => {
    const modalHost = document.createElement('div')
    document.body.append(modalHost)
    nodes.push(modalHost)
    // 刻意不回调第 4 参 onClose，验证仅靠按钮标记与 DOM 断连守卫仍有效
    const openModal = (title: string, body: Node, actions?: (close: () => void) => Node[]) => {
      const box = h('div', { class: 'modal', 'data-skin': 'modal.frame' }, h('h2', {}, title), body, h('div', { class: 'modal-actions' }, ...(actions ? actions(() => box.remove()) : [])))
      modalHost.append(box)
      return () => box.remove()
    }

    let releaseResolve!: () => void
    const resolveGate = new Promise<void>((r) => { releaseResolve = r })
    let resolvedList = false
    const resolveCalls: Array<[string, string]> = []
    const cloudConflict: SaveCloudControl = {
      ...makeCloudControl([structuredClone(sampleConflict)]),
      conflicts: async () => (resolvedList ? [] : [structuredClone(sampleConflict)]),
      resolveConflict: async (slot, resolution) => {
        resolveCalls.push([slot, resolution])
        await resolveGate
        resolvedList = true
        return { slot, resolution, conflictResolved: true }
      },
    }

    let confirmCount = 0
    await openConflictModal({
      cloud: cloudConflict,
      openModal,
      confirm: () => { confirmCount++ },
      addLog: () => {},
    }, { manual: true })

    // 点击 use-remote 打开二次确认后若用户未确认（取消），不得锁死后续裁决
    const useRemoteBtn = modalHost.querySelector('[data-skin="cloud.conflict.use-remote"]') as HTMLButtonElement
    useRemoteBtn.click()
    expect(confirmCount).toBe(1)
    expect(resolveCalls).toHaveLength(0)

    // 连击两次「保留本地」只发起一次 resolveConflict
    const keepLocalBtn = modalHost.querySelector('[data-skin="cloud.conflict.keep-local"]') as HTMLButtonElement
    keepLocalBtn.click()
    keepLocalBtn.click()
    expect(resolveCalls).toEqual([['01', 'keep-local']])
    releaseResolve()
    await vi.waitFor(() => expect(modalHost.querySelector('[data-skin="cloud.conflict.frame"]')).toBeNull())

    // 导入期间点取消关闭弹窗：importBundle 完成后不得再弹出冲突裁决窗
    let finishImport!: (res: { importedSlots: string[]; skippedSlots: string[]; copySlots: string[]; conflicts: CloudConflictRecord[] }) => void
    const cloudImport: SaveCloudControl = {
      ...makeCloudControl([structuredClone(sampleConflict)]),
      importBundle: async () => await new Promise((resolve) => { finishImport = resolve }),
    }
    openImportBundleModal({
      cloud: cloudImport,
      openModal,
      confirm: (_t, _b, r) => r(),
      addLog: () => {},
    })
    const textarea = modalHost.querySelector('[data-skin="cloud.import.textarea"]') as HTMLTextAreaElement
    textarea.value = '{}'
    ;(modalHost.querySelector('[data-skin="cloud.import.apply"]') as HTMLButtonElement).click()
    ;(modalHost.querySelector('[data-skin="modal.button.cancel"]') as HTMLButtonElement).click()
    finishImport({ importedSlots: [], skippedSlots: [], copySlots: [], conflicts: [structuredClone(sampleConflict)] })
    await new Promise((r) => setTimeout(r, 20))
    expect(modalHost.querySelector('[data-skin="cloud.conflict.frame"]')).toBeNull()
  })
})
