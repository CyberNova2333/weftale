// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Explore 内置界面（Q112）：独立 Stage 场景只画背景，真实 DOM 按钮负责热区与道具；撤下后迟到资源不得写入。
import type { IrText, TextRun } from '../../shared/ir'
import type { ItemData, MapData, PresentationData } from './data'
import type { ExploreItems, MapLogic } from './logic'

interface Scene {
  bg(asset: string | null, options?: { ms?: number }): Promise<void>
  dispose(): void
}
interface Icon { readonly url: string; dispose(): void }
export interface ExploreScreenDeps {
  logic: MapLogic
  maps: { get(id: string): MapData | undefined }
  presentations: { get(id: string): PresentationData | undefined }
  inventory: ExploreItems
  definitions: { get(id: string): ItemData | undefined }
  scenes(): { create(container: unknown): Scene } | undefined
  icon(vpath: string): Promise<Icon | undefined>
  text(): ((value: IrText) => Promise<readonly TextRun[]>) | undefined
  warn(message: string): void
}

type Attrs = Record<string, string | boolean | undefined | ((event: Event) => void)>
function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, attrs: Attrs = {}, ...children: Array<Node | string | false | undefined>): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue
    if (typeof value === 'function') node.addEventListener(key.slice(2), value)
    else if (value === true) node.setAttribute(key, '')
    else node.setAttribute(key, value)
  }
  for (const child of children) if (child !== false && child !== undefined) node.append(child)
  return node
}

const fallbackRuns = (text: IrText): TextRun[] => typeof text === 'string' ? [{ text }] : Array.isArray(text) ? text : [{ text: text.key }]
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
const escapeAttr = (value: string) => typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&')

export function exploreScreen(deps: ExploreScreenDeps) {
  return {
    screen: 'core:explore',
    render(container: unknown, options: { readonly params: Readonly<Record<string, unknown>>; navigate(name: string, params?: Record<string, unknown>): void; back(): boolean }): () => void {
      const host = container as HTMLElement
      const doc = host.ownerDocument
      const ac = new AbortController()
      let opened = false
      let previous: { map: string; node: string } | undefined
      const restoreOpened = () => {
        if (!opened) return
        opened = false
        if (!previous) deps.logic.close()
        else {
          try { deps.logic.open(previous.map, previous.node) }
          catch { deps.logic.close() }
        }
      }
      if (options.params.at !== undefined && typeof options.params.at !== 'string') throw new Error('core:explore 的 at 须为本地节点 ID')
      if (options.params.map !== undefined) {
        if (typeof options.params.map !== 'string') throw new Error('core:explore 的 map 须为地图 ID')
        const current = deps.logic.snapshot()
        if (current?.map !== options.params.map || (options.params.at !== undefined && current.node !== options.params.at)) {
          previous = current
          deps.logic.open(options.params.map, options.params.at)
          opened = true
        }
      } else if (!deps.logic.snapshot()) throw new Error('没有正在进行的地图会话')

      const stageMount = el(doc, 'div', { class: 'adv-explore-stage-mount' })
      const stage = el(doc, 'div', { class: 'adv-explore-stage' }, stageMount)
      const hotspots = el(doc, 'div', { class: 'adv-explore-hotspots', 'data-skin': 'explore.hotspots', role: 'group', 'aria-label': '场景热区' })
      const field = el(doc, 'div', { class: 'adv-explore-field', 'data-skin': 'explore.field' }, stage, hotspots)
      const status = el(doc, 'div', { class: 'adv-explore-info', 'data-skin': 'explore.info', role: 'status', 'aria-live': 'polite' })
      const bag = el(doc, 'div', { class: 'adv-explore-items', 'data-skin': 'explore.items', role: 'group', 'aria-label': '本次会话道具', hidden: true })
      const bagButton = el(doc, 'button', { class: 'btn', 'data-skin': 'explore.button.items', type: 'button', 'aria-expanded': 'false', onclick: () => {
        bag.hidden = !bag.hidden
        bagButton.setAttribute('aria-expanded', String(!bag.hidden))
        drawItems()
      } }, '道具')
      const leave = el(doc, 'button', { class: 'btn', 'data-skin': 'explore.button.leave', type: 'button', onclick: () => { options.back() } }, '离开地图')
      const controls = el(doc, 'div', { class: 'adv-explore-controls', 'data-skin': 'explore.controls' }, bagButton, leave)
      const root = el(doc, 'div', { class: 'adv-explore', 'data-skin': 'explore.frame' }, field, status, controls, bag)
      host.append(root)
      let scene: Scene | undefined
      try {
        const scenes = deps.scenes()
        if (!scenes) throw new Error('独立场景服务不可用，不能显示地图')
        scene = scenes.create(stageMount)
      } catch (error) {
        root.remove()
        restoreOpened()
        throw error
      }

      let sceneEpoch = 0
      let background: string | undefined
      const textEpoch = new WeakMap<Element, object>()
      const icons = new Map<string, Icon | null>()
      const live = () => !ac.signal.aborted
      const paintRuns = (target: HTMLElement, runs: readonly TextRun[]) => {
        target.replaceChildren(...runs.map((run) => {
          const span = el(doc, 'span', { ...(run.color ? { class: `explore-text-${run.color}` } : {}) }, run.text)
          if (run.bold) span.style.fontWeight = '700'
          return span
        }))
      }
      const paintText = (text: IrText, target: HTMLElement) => {
        const epoch = {}
        textEpoch.set(target, epoch)
        paintRuns(target, fallbackRuns(text))
        const resolve = deps.text()
        if (!resolve) return
        void resolve(text).then((runs) => {
          if (!live() || textEpoch.get(target) !== epoch || !target.isConnected) return
          paintRuns(target, runs)
          const button = target.closest('button')
          if (button) button.setAttribute('aria-label', runs.map((run) => run.text).join(''))
        }, (error: unknown) => {
          if (live() && textEpoch.get(target) === epoch) deps.warn(`地图文本未能解析：${errorText(error)}`)
        })
      }
      const showError = (error: unknown) => {
        if (!live()) return
        status.textContent = errorText(error)
        status.setAttribute('role', 'alert')
      }
      const showInspect = (text: IrText) => {
        status.setAttribute('role', 'status')
        paintText(text, status)
      }
      const showIcon = (vpath: string, image: HTMLImageElement) => {
        const hit = icons.get(vpath)
        if (hit) { image.src = hit.url; return }
        if (hit === null) return
        icons.set(vpath, null)
        deps.icon(vpath).then((icon) => {
          if (!live()) { icon?.dispose(); return }
          if (!icon) { icons.delete(vpath); return }
          icons.set(vpath, icon)
          for (const target of root.querySelectorAll<HTMLImageElement>(`img[data-vpath="${escapeAttr(vpath)}"]`)) target.src = icon.url
        }, (error: unknown) => {
          icons.delete(vpath)
          if (live()) deps.warn(`道具图标未能显示：${vpath}（${errorText(error)}）`)
        })
      }
      const drawItems = () => {
        if (!live()) return
        bag.replaceChildren()
        const listed = deps.inventory.list()
        if (listed.length === 0) bag.append(el(doc, 'p', { class: 'adv-explore-empty', 'data-skin': 'explore.empty' }, '本次会话还没有道具。'))
        for (const { item, count } of listed) {
          const definition = deps.definitions.get(item)
          if (!definition) {
            bag.append(el(doc, 'p', { class: 'adv-explore-empty', 'data-skin': 'explore.empty', role: 'alert' }, `道具条目已卸载：${item}`))
            continue
          }
          const label = el(doc, 'span', { class: 'adv-explore-item-name', 'data-skin': 'explore.item.name' })
          const button = el(doc, 'button', { class: 'adv-explore-item', 'data-skin': 'explore.item', type: 'button', 'data-item': item, onclick: () => use(item) }, label, ` × ${count}`)
          paintText(definition.name, label)
          if (definition.icon) {
            const presentation = deps.presentations.get(definition.icon)
            if (!presentation?.icon) deps.warn(`道具 ${item} 所指的表现条目缺少图标：${definition.icon}`)
            else {
              const image = el(doc, 'img', { class: 'adv-explore-item-icon', alt: '', 'data-vpath': presentation.icon })
              showIcon(presentation.icon, image)
              button.prepend(image)
            }
          }
          bag.append(button)
        }
      }
      const draw = () => {
        if (!live()) return
        const at = deps.logic.snapshot()
        if (!at) { showError(new Error('地图会话已关闭')); return }
        const map = deps.maps.get(at.map)
        const node = map?.nodes[at.node]
        if (!map || !node) { showError(new Error(`当前地图或节点已卸载：${at.map}／${at.node}`)); return }
        const presentation = deps.presentations.get(node.presentation)
        if (!presentation?.background) { showError(new Error(`地图表现缺少背景：${node.presentation}`)); return }
        const buttons: HTMLButtonElement[] = []
        for (const hotspot of node.hotspots ?? []) {
          const area = presentation.hotspots?.[hotspot.id]
          if (!area) { showError(new Error(`地图表现缺少热区 ${hotspot.id} 的几何：${node.presentation}`)); return }
          const label = el(doc, 'span', { class: 'adv-explore-hotspot-label', 'data-skin': 'explore.hotspot.label' })
          const button = el(doc, 'button', {
            class: 'adv-explore-hotspot', 'data-skin': 'explore.hotspot', type: 'button', 'data-hotspot': hotspot.id,
            'aria-label': fallbackRuns(area.label ?? hotspot.id).map((run) => run.text).join(''),
            onclick: () => activate(hotspot.id),
          }, label)
          button.style.left = `${area.x * 100}%`
          button.style.top = `${area.y * 100}%`
          button.style.width = `${area.width * 100}%`
          button.style.height = `${area.height * 100}%`
          paintText(area.label ?? hotspot.id, label)
          buttons.push(button)
        }
        hotspots.replaceChildren(...buttons)
        drawItems()
        if (background !== presentation.background) {
          background = presentation.background
          const epoch = ++sceneEpoch
          void scene!.bg(background, { ms: 0 }).catch((error: unknown) => {
            if (!live() || epoch !== sceneEpoch) return
            background = undefined
            showError(new Error(`地图背景未能显示：${errorText(error)}`))
          })
        }
      }
      const present = (action: ReturnType<MapLogic['activate']>['action']) => {
        if (action.type === 'inspect') showInspect(action.text)
        else if (action.type === 'script') options.navigate('core:story', { chapter: action.chapter })
        else if (action.type === 'flags') {
          status.textContent = '状态已更新。'
          status.setAttribute('role', 'status')
          draw()
        } else draw()
      }
      const activate = (hotspot: string) => {
        if (!live()) return
        try {
          const result = deps.logic.activate(hotspot)
          if (!result.applied) {
            status.textContent = '这个热区目前不可用。'
            status.setAttribute('role', 'status')
            return
          }
          present(result.action)
        } catch (error) { showError(error) }
      }
      const use = (item: string) => {
        if (!live()) return
        try {
          const action = deps.inventory.use(item)
          present(action)
          drawItems()
        } catch (error) { showError(error) }
      }
      draw()
      return () => {
        ac.abort()
        sceneEpoch++
        for (const icon of icons.values()) icon?.dispose()
        icons.clear()
        scene?.dispose()
        root.remove()
        restoreOpened()
      }
    },
  }
}
