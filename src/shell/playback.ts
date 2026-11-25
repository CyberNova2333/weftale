// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import type { Context } from 'cordis'
import type { FlowEnd, VmService } from '../core/scriptplay/index'
import type { SaveSlotsService, SlotSummary } from '../core/save/index'
import type { I18nService, TextViewService } from '../core/text/index'
import type { Registry } from '../shared/registry'
import type { ScriptGraph } from '../shared/ir'
import type { KernelControl } from '../core/kernel/index'
import type { HistoryView } from '../core/scriptplay/index'
import type { MixerService } from '../core/audio/index'
import type { ImplSlot } from '../shared/slots'
import { openInheritanceModal } from './inheritance-modal'
import { cycleLabel } from '../shared/save-state'
import { h, replace } from '../shared/dom'
import { applySettings, loadSettings, mountSettingsDrawer } from './settings'
import { downloadSaveBundle, openConflictModal, openImportBundleModal, triggerCloudSync, type CloudUiDeps } from './cloud-modal'

export type OpenModal = (title: string, body: Node, actions?: (close: () => void) => Node[], options?: { className?: string; onClose?: () => void; bare?: boolean }) => () => void

/** 剧情的进出都经导航（附录 D Q74、Q89）：外壳只管播放区的外框、提示与模态层。 */
export interface StoryNavigation {
  /** 以 { chapter } 或 { resume: true } 打开 core:story。 */
  open(params: { chapter: string } | { resume: true }): void
  /** 当前栈顶是否为 core:story。 */
  active(): boolean
  /** 从 core:story 退回上一界面（撤销即停播）。 */
  leave(): void
}

export function mountPlayback(ctx: Context, stage: HTMLElement, home: HTMLElement, openModal: OpenModal, control: KernelControl, story: StoryNavigation, cloudUi?: () => CloudUiDeps | undefined) {
  const vm = ctx.get('script:vm') as VmService
  const saves = ctx.get('save:slots') as SaveSlotsService
  const graphs = ctx.get('script:graphs') as Registry<ScriptGraph>
  const text = ctx.get('text:view') as TextViewService
  const language = ctx.get('i18n:runtime') as I18nService
  let playing = false
  let drawer: HTMLElement | undefined
  let drawerOpener: HTMLElement | undefined
  // 播放设置（Q58、Q65、Q67、Q69）：启动时按本地设置交给各服务，设置抽屉改动即保存
  const settings = loadSettings()
  applySettings(ctx, settings)
  const settingsDrawer = mountSettingsDrawer(ctx, stage, settings)
  // 转场提示（设计稿 04 §3）：舞台过渡进行中显示，结束即隐去
  let transitions = 0
  const transitionPill = h('div', { class: 'stage-transition-pill', role: 'status', hidden: true, 'data-skin': 'playback.transition' },
    h('span', { class: 'stage-spin', 'aria-hidden': 'true' }), '演出转场进行中 · 请稍候…')
  stage.append(transitionPill)
  // 16:9 舞台底板：舞台根节点出现前也标出画面范围；不接收点击（点它与点播放区空白处一样推进）
  stage.prepend(h('div', { class: 'stage-backdrop', 'aria-hidden': 'true', 'data-skin': 'playback.backdrop' }))
  const mixer = () => ctx.get('audio:mixer') as MixerService | undefined
  /** 解锁胶囊的静音图标（只用一个 SVG，修订说明-03 第 4 条）。 */
  const muteIcon = () => {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    for (const [k, v] of Object.entries({ width: '14', height: '14', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    for (const d of ['M11 5 6 9H2v6h4l5 4V5z', 'M23 9l-6 6', 'M17 9l6 6']) {
      const path = document.createElementNS(ns, 'path')
      path.setAttribute('d', d)
      svg.append(path)
    }
    return svg
  }
  const positionText = (position: SlotSummary['position']) => `${position.chapter ? `${position.chapter} · ` : ''}${position.graph} / ${position.node} / PC ${position.pc}`
  const time = (stamp: number) => new Date(stamp).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)
  const showError = (error: unknown) => openModal('操作未完成', h('p', {}, errorMessage(error)))
  /** 界面容器挂上 core:story（true）或其他界面（false）之后调用。 */
  const setPlaying = (active: boolean) => {
    if (!active && playing) {
      closeDrawer()
      settingsDrawer.close()
      transitions = 0
      transitionPill.hidden = true
    }
    playing = active
    stage.hidden = !active
    home.hidden = active
    // 小屏播放时外壳隐藏顶栏与底栏，播放区占满屏幕（2026-10-17 开发者裁定；样式见 playback.css）
    stage.closest('.app-shell')?.classList.toggle('playing', active)
    refresh()
  }
  /** 返回主页：从 core:story 退栈，撤销即停播（Q74、Q89）。 */
  const leave = () => {
    if (story.active()) story.leave()
  }

  /** 一次播放的结果（script:on-flow-end，Q89；主动停播不发）：播完与停止各弹现有提示。 */
  function ended(result: FlowEnd) {
    if (!story.active()) return
    if (result.status === 'ended') {
      openModal('本段剧本已结束', h('p', {}, '已播放完当前可用章节。'), (close) => [
        h('button', { class: 'btn primary', 'data-skin': 'modal.button.home', onclick: () => { close(); leave() } }, '返回主页'),
      ])
      return
    }
    const detail = result.status === 'halted' ? `${result.code}\n未知指令：${result.op}` : result.detail
    const report = result.at ? `${detail}\n${positionText(result.at)}` : detail
    const body = h('div', {}, h('p', {}, '剧本已停止，未跳过导致停止的指令。可以加载其他进度，或返回主页装载所需扩展。'), h('pre', { class: 'playback-error' }, report))
    openModal('剧本停止', body, (close) => [
      h('button', { class: 'btn', 'data-skin': 'modal.button.home', onclick: () => { close(); leave() } }, '返回主页'),
      h('button', { class: 'btn', 'data-skin': 'modal.button.copy', onclick: () => { void copy(report, body) } }, '复制错误日志'),
      h('button', { class: 'btn primary', 'data-skin': 'modal.button.load', onclick: () => { close(); showSaves() } }, '加载存档'),
    ])
  }

  async function copy(value: string, body: HTMLElement) {
    try {
      await navigator.clipboard.writeText(value)
      body.append(h('p', { role: 'status' }, '已复制'))
    } catch {
      const fallback = h('textarea', { readonly: true, class: 'playback-export', 'aria-label': '可手动复制的清单', 'data-skin': 'playback.export' }, value)
      body.append(fallback)
      fallback.focus()
      fallback.select()
    }
  }

  const notices = () => [
    ...vm.notices().map((notice) => {
      const instruction = graphs.get(notice.at.graph)?.nodes[notice.at.node]?.body[notice.at.pc]
      return `${notice.kind === 'presentation-degraded' ? '演出已跳过' : '可选指令已跳过'}：${notice.op}\n${positionText(notice.at)}\n${instruction ? JSON.stringify(instruction.args ?? {}) : '源剧本未装载，参数无法读取'}`
    }),
    ...language.notices().map((notice) => `缺失翻译：${notice.key}\n语言：${notice.language}\n${time(notice.at)}`),
  ]

  function closeDrawer() {
    drawer?.remove()
    drawer = undefined
    stage.classList.remove('degrade-open')
    if (drawerOpener?.isConnected) drawerOpener.focus()
    drawerOpener = undefined
  }

  function showDrawer() {
    closeDrawer()
    drawerOpener = document.activeElement as HTMLElement
    const items = notices()
    const body = h('div', { class: 'degrade-list' }, h('p', { class: 'note' }, '以下演出或可选内容已跳过，剧本继续推进。此清单不要求你批准降级。'), ...items.map((item) => h('pre', { 'data-skin': 'degrade.item' }, item)))
    drawer = h('aside', { class: 'degrade-drawer', 'aria-label': '降级记录', 'data-skin': 'degrade.frame', onkeydown: (event) => {
      if ((event as KeyboardEvent).key === 'Escape') { event.stopPropagation(); closeDrawer() }
    } }, h('h2', {}, `降级记录 · ${items.length}`), body, h('div', { class: 'degrade-actions' },
      h('button', { class: 'btn', 'data-skin': 'degrade.button.close', onclick: closeDrawer }, '关闭'),
      h('button', { class: 'btn primary', 'data-skin': 'degrade.button.export', onclick: () => { void copy(items.join('\n\n'), body) } }, '导出清单')))
    stage.append(drawer)
    stage.classList.add('degrade-open')
    drawer.querySelector('button')?.focus()
  }

  /** 播放栏（章节列表已移到 core:home，Q74）。 */
  function refresh() {
    if (disposed) return
    stage.querySelector('.playback-bar')?.remove()
    // 音频待解锁胶囊（设计稿 04 §4、Q59）：只在尚未解锁时出现，点它（或任何操作）即解锁并隐去
    if (playing) stage.prepend(h('div', { class: 'playback-bar', 'data-skin': 'playback.bar' },
      h('div', { class: 'playback-bar-start' },
        h('button', { class: 'btn story-back', type: 'button', 'data-input': 'back', 'data-skin': 'playback.button.back' }, '返回'),
        h('button', { class: 'btn', 'data-skin': 'playback.button.menu', onclick: showMenu }, '菜单'),
        h('button', { class: 'stage-unlock', type: 'button', 'data-skin': 'playback.unlock', hidden: mixer()?.unlocked() !== false, title: '浏览器要求先操作一次才能出声' },
          muteIcon(), '点击解锁音频')),
      h('button', { class: 'btn', 'data-skin': 'playback.button.degrade', onclick: showDrawer }, `降级记录 · ${notices().length}`)))
  }

  /** 外壳在每次用户操作后重新查询 audio:mixer.unlocked()（Q59）；恢复上下文是异步的，故稍后再查几次。 */
  let disposed = false
  const unlockTimers = new Set<ReturnType<typeof setTimeout>>()
  const recheckUnlock = () => {
    if (!playing || disposed) return
    for (const ms of [0, 100, 400, 1200]) {
      const id = setTimeout(() => {
        unlockTimers.delete(id)
        if (disposed) return
        const capsule = stage.querySelector<HTMLElement>('.stage-unlock')
        if (capsule) capsule.hidden = mixer()?.unlocked() !== false
      }, ms)
      unlockTimers.add(id)
    }
  }
  const unlockEvents = ['pointerdown', 'keydown', 'touchend'] as const
  for (const type of unlockEvents) document.addEventListener(type, recheckUnlock, true)

  // 两个抽屉使用同一层级，后挂载的节点显示在最上方。
  const topDrawer = () => Array.from(stage.querySelectorAll<HTMLElement>(':scope > .degrade-drawer, :scope > .settings-drawer')).at(-1)
  function closeTopDrawer() {
    const last = topDrawer()
    if (last?.matches('.settings-drawer')) settingsDrawer.close()
    else if (last && last === drawer) closeDrawer()
  }

  /** 历史面板（Q65）：外壳在模态层开容器，交给 history:view@1 的生效条目画；遮罩、焦点与 Esc 归外壳。 */
  function showHistory() {
    const view = (ctx.get('history:view@1') as ImplSlot<HistoryView> | undefined)?.current()?.impl
    if (!view) return void openModal('剧情历史回顾', h('p', {}, '历史面板暂不可用。'))
    const container = h('div', { class: 'history-host' })
    let dispose: (() => void) | undefined
    const close = openModal('剧情历史回顾', container, undefined, { className: 'history-modal', bare: true, onClose: () => dispose?.() })
    try {
      dispose = view.render(container, { close })
    } catch (error) {
      close()
      showError(error)
    }
  }

  function showMenu() {
    openModal('播放菜单', h('p', {}, '存档会保留当前位置、旗标与分支状态。'), (close) => [
      h('button', { class: 'btn', 'data-skin': 'modal.button.home', onclick: () => { close(); leave() } }, '返回主页'),
      h('button', { class: 'btn', 'data-skin': 'modal.button.save', onclick: () => { close(); showSaves() } }, '存读档'),
      h('button', { class: 'btn', 'data-skin': 'modal.button.settings', onclick: () => { close(); settingsDrawer.toggle() } }, '设置'),
      h('button', { class: 'btn primary', 'data-skin': 'modal.button.continue', onclick: close }, '继续'),
    ])
  }

  function showSaves() {
    const list = h('div', { class: 'save-grid', 'data-skin': 'save.grid' }, h('p', { role: 'status' }, '正在读取存档…'))
    const cloudDeps = cloudUi?.()
    const syncBtn = cloudDeps
      ? h('button', {
          class: 'btn',
          type: 'button',
          'data-skin': 'save.button.sync',
          onclick: () => { void triggerCloudSync(cloudDeps, () => void renderList()) },
        }, '云同步') as HTMLButtonElement
      : undefined
    const conflictBtn = cloudDeps
      ? h('button', {
          class: 'btn',
          type: 'button',
          disabled: true,
          'data-skin': 'save.button.conflicts',
          onclick: () => { void openConflictModal(cloudDeps, { manual: true, onDone: () => void renderList() }) },
        }, '解决冲突') as HTMLButtonElement
      : undefined
    const exportBtn = cloudDeps
      ? h('button', {
          class: 'btn',
          type: 'button',
          'data-skin': 'save.button.export',
          onclick: () => { void downloadSaveBundle(cloudDeps).catch((e) => showError(e)) },
        }, '导出存档包…')
      : undefined
    const importBtn = cloudDeps
      ? h('button', {
          class: 'btn',
          type: 'button',
          'data-skin': 'save.button.import',
          onclick: () => openImportBundleModal(cloudDeps, () => void renderList()),
        }, '导入存档包…')
      : undefined
    const body = h('div', { class: 'save-screen', 'data-skin': 'save.frame' }, h('div', { class: 'save-tabs', 'data-skin': 'save.head' },
      h('span', {}, '手动存档 · 01—20'),
      h('button', { class: 'btn', disabled: true, 'data-skin': 'save.tab.auto' }, '自动 · 暂未提供'),
      h('button', { class: 'btn', disabled: true, 'data-skin': 'save.tab.quick' }, '快速 · 暂未提供'),
      syncBtn,
      conflictBtn,
      exportBtn,
      importBtn), list)
    let modalClosed = false
    let listGen = 0
    const close = openModal('存读档', body, undefined, { onClose: () => { modalClosed = true } })
    body.closest('.modal')?.classList.add('save-modal')
    let busy = false
    // 读档（Q89）：在剧情里先退栈停播并等它停稳，读入存档后以 { resume: true } 重新打开 core:story
    const load = async (summary: SlotSummary) => {
      if (busy || disposed || modalClosed) return
      busy = true
      try {
        leave()
        await vm.stop()
        if (disposed || modalClosed) return
        await saves.load(summary.slot)
        if (disposed || modalClosed) return
        close()
        story.open({ resume: true })
      } catch (error) {
        if (!disposed && !modalClosed) showError(error)
      } finally { busy = false }
    }
    const chooseLoad = (summary: SlotSummary) => {
      const current = new Set(control.units().map((unit) => unit.id))
      const missing = summary.units.filter((unit) => !current.has(unit.id))
      if (!missing.length) return void load(summary)
      openModal('存档使用的部分单元未装载', h('div', {},
        h('p', {}, '请在「离线导入」装载已保存的包，或重新选择本机目录或 ZIP，再回来读档。也可继续读档，缺少剧本时播放将停止。'),
        h('ul', { class: 'missing-units' }, ...missing.map((unit) => h('li', {}, `名称未保存在此存档中 · ${unit.id} @ ${unit.version}`)))), (dismiss) => [
        h('button', { class: 'btn primary', 'data-skin': 'modal.button.load', onclick: () => { dismiss(); void load(summary) } }, '仍然读取'),
        h('button', { class: 'btn', 'data-skin': 'modal.button.cancel', onclick: dismiss }, '取消'),
      ])
    }
    const write = async (slot: string) => {
      if (busy || disposed || modalClosed) return
      busy = true
      try {
        await saves.save(slot)
        if (!disposed && !modalClosed && body.isConnected) await renderList()
      } catch (error) {
        if (!disposed && !modalClosed) showError(error)
      } finally { busy = false }
    }
    const chooseWrite = (slot: string, previous?: SlotSummary) => {
      if (!previous) return void write(slot)
      const current = vm.snapshot()
      if (!current) return
      openModal('确认覆盖存档', h('div', {},
        h('p', {}, `旧进度：${time(previous.savedAt)} · ${positionText(previous.position)}`),
        h('p', {}, `当前进度：${positionText(current.position)}`), h('p', { class: 'note' }, '原槽位内容将被替换，此操作不能撤销。')), (dismiss) => [
        h('button', { class: 'btn', 'data-skin': 'modal.button.cancel', onclick: dismiss }, '取消'),
        h('button', { class: 'btn primary', 'data-skin': 'modal.button.confirm', onclick: () => { dismiss(); void write(slot) } }, '覆盖存档'),
      ])
    }
    async function renderList() {
      const gen = ++listGen
      const [summaries, status] = await Promise.all([saves.list(), cloudDeps?.cloud.status()])
      if (disposed || modalClosed || !body.isConnected || gen !== listGen) return
      if (syncBtn && status) syncBtn.textContent = status.queuedCount > 0 ? `云同步（待推 ${status.queuedCount}）` : '云同步'
      if (conflictBtn && status) {
        conflictBtn.disabled = status.conflictCount === 0
        conflictBtn.textContent = status.conflictCount > 0 ? `解决冲突 (${status.conflictCount})` : '解决冲突'
      }
      const loaded = new Set(control.units().map((unit) => unit.id))
      const standardSlots = Array.from({ length: 20 }, (_, index) => String(index + 1).padStart(2, '0'))
      const standardSet = new Set(standardSlots)
      const extraSlots = summaries.filter((item) => !standardSet.has(item.slot)).map((item) => item.slot).sort()
      const renderCard = (slot: string, summary?: SlotSummary) => {
        const preview = h('div', { class: 'save-preview', 'data-skin': 'save.preview' })
        if (summary) {
          const graph = graphs.get(summary.position.graph)
          const instruction = graph?.nodes[summary.position.node]?.body[summary.position.pc]
          if (!graph) preview.textContent = '剧本未装载，无法预览'
          else if (instruction?.op === 'core:say') void text.render(instruction.args!.text as Parameters<TextViewService['render']>[0], preview).catch(() => { preview.textContent = '无法读取台词预览' })
          else preview.textContent = instruction?.op === 'core:choice' ? '分支选择位置' : '当前位置没有台词预览'
        }
        const missing = summary?.units.filter((unit) => !loaded.has(unit.id)).length ?? 0
        return h('article', { class: 'save-card', 'data-skin': summary ? 'save.card' : 'save.card.empty' }, h('h3', {}, `${slot} · ${summary ? '已有存档' : '空槽位'}`),
          summary && h('p', { class: 'note' }, [time(summary.savedAt), ...(summary.cycle ? [cycleLabel(summary.cycle)] : [])].join(' · ')),
          summary && h('p', { class: 'save-position' }, positionText(summary.position)), preview,
          summary && h('p', { class: missing ? 'err' : 'note' }, missing ? `缺失 ${missing} 个单元` : `使用的 ${summary.units.length} 个单元均已装载`),
          h('div', { class: 'save-actions' },
            // 只有剧情播放中才有可存的进度（主页上不能存）
            h('button', { class: 'btn', disabled: !playing || !vm.snapshot(), 'data-skin': 'save.button.write', onclick: () => chooseWrite(slot, summary) }, summary ? '覆盖' : '保存'),
            summary && h('button', { class: 'btn', 'data-skin': 'save.button.inherit', onclick: () => {
              void openInheritanceModal(openModal, saves, slot, summaries.map(s => s.slot), (next, enter) => {
                if (enter) void load(next)
                else if (!disposed && !modalClosed && body.isConnected) void renderList().catch((err) => {
                  if (!disposed && !modalClosed) showError(err)
                })
              }, () => !disposed && !modalClosed && body.isConnected).catch((err) => {
                if (!disposed && !modalClosed) showError(err)
              })
            } }, '新周目'),
            summary && h('button', { class: 'btn primary', 'data-skin': 'save.button.load', onclick: () => chooseLoad(summary) }, '读取')))
      }
      replace(list,
        ...standardSlots.map((slot) => renderCard(slot, summaries.find((item) => item.slot === slot))),
        ...extraSlots.map((slot) => renderCard(slot, summaries.find((item) => item.slot === slot))))
    }
    void renderList().catch((error) => {
      if (!disposed && !modalClosed && body.isConnected) replace(list, h('p', { class: 'err' }, errorMessage(error)))
    })
  }

  const cleanups: Array<() => void> = [
    ctx.on('platform:on-ui-request', (request) => {
      if (request.view === 'save') showSaves()
      else if (request.view === 'menu') showMenu()
      else if (request.view === 'history') showHistory()
      else if (request.view === 'settings') settingsDrawer.toggle()
    }),
    ctx.on('stage:on-transition', (event) => {
      transitions = Math.max(0, transitions + (event.state === 'start' ? 1 : -1))
      transitionPill.hidden = !playing || transitions === 0
    }),
    ctx.on('script:on-command', () => { queueMicrotask(refresh) }),
    ctx.on('script:on-choice', () => { queueMicrotask(refresh) }),
    ctx.on('script:on-flow-end', ended),
    language.subscribe(refresh),
  ]
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const id of unlockTimers) clearTimeout(id)
    unlockTimers.clear()
    closeDrawer()
    settingsDrawer.close()
    for (const type of unlockEvents) document.removeEventListener(type, recheckUnlock, true)
    for (const off of cleanups.splice(0)) off()
    transitionPill.remove()
    stage.querySelector('.playback-bar')?.remove()
    stage.querySelector('.stage-backdrop')?.remove()
  }
  refresh()
  return { refresh, showMenu, showSaves, setPlaying, settings, topDrawer, closeTopDrawer, dispose }
}
