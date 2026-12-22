// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Collection 的独立页面（Q114）：真实 DOM、键盘操作、旗标订阅与撤下清理；不建 Stage 场景。
import type { IrText, TextRun } from '../../shared/ir'
import type { ArchiveGallery, QuestRegistry, VendorShop } from './index'
import type { GalleryLayout } from './logic'
import type { QuestState } from './data'

interface Icon { readonly url: string; dispose(): void }
export interface CollectionScreenDeps {
  layouts(): GalleryLayout | undefined
  presentations: { get(id: string): { icon?: string } | undefined }
  icon(vpath: string): Promise<Icon | undefined>
  flags(): { subscribe(listener: (name: string) => void): () => void } | undefined
  text(): ((value: IrText) => Promise<readonly TextRun[]>) | undefined
  warn(message: string): void
}
interface RenderOptions {
  readonly params: Readonly<Record<string, unknown>>
  back(): boolean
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
const fallback = (text: IrText) => typeof text === 'string' ? text : Array.isArray(text) ? text.map((run) => run.text).join('') : text.key
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
const escapeAttr = (value: string) => typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&')

function collectionScreen(kind: 'gallery' | 'quests' | 'shop', deps: CollectionScreenDeps, service: ArchiveGallery | QuestRegistry | VendorShop) {
  return {
    screen: `core:${kind}`,
    render(container: unknown, options: RenderOptions): () => void {
      if (Object.keys(options.params).length > 0) throw new Error(`core:${kind} 只收空参数对象`)
      const host = container as HTMLElement
      const doc = host.ownerDocument
      const ac = new AbortController()
      const live = () => !ac.signal.aborted
      const title = el(doc, 'h2', { 'data-skin': 'collection.title' }, kind === 'gallery' ? '图鉴' : kind === 'quests' ? '任务' : '商店')
      const content = el(doc, 'div', { class: `adv-collection-${kind}`, 'data-skin': 'collection.body' })
      const status = el(doc, 'div', { class: 'adv-collection-status', 'data-skin': 'collection.status', role: 'status', 'aria-live': 'polite' })
      const back = el(doc, 'button', { class: 'btn', 'data-skin': 'collection.button.back', type: 'button', onclick: () => { options.back() } }, '返回')
      const root = el(doc, 'section', { class: 'adv-collection', 'data-skin': 'collection.frame', 'aria-label': title.textContent! }, title, content, status, back)
      host.append(root)
      const textEpoch = new WeakMap<Element, object>()
      const icons = new Map<string, Icon | null>()
      const paintText = (value: IrText, target: HTMLElement) => {
        const epoch = {}
        textEpoch.set(target, epoch)
        target.textContent = fallback(value)
        const resolve = deps.text()
        if (!resolve) return
        void resolve(value).then((runs) => {
          if (!live() || textEpoch.get(target) !== epoch || !target.isConnected) return
          target.textContent = runs.map((run) => run.text).join('')
        }, (error: unknown) => {
          if (live() && textEpoch.get(target) === epoch) deps.warn(`集合页文本未能解析：${errorText(error)}`)
        })
      }
      const showError = (error: unknown) => {
        if (!live()) return
        status.textContent = errorText(error)
        status.setAttribute('role', 'alert')
      }
      const show = (message: string) => {
        status.textContent = message
        status.setAttribute('role', 'status')
      }
      const showIcon = (vpath: string, image: HTMLImageElement) => {
        const cached = icons.get(vpath)
        if (cached) { image.src = cached.url; return }
        if (cached === null) return
        icons.set(vpath, null)
        deps.icon(vpath).then((icon) => {
          if (!live()) { icon?.dispose(); return }
          if (!icon) { icons.delete(vpath); return }
          icons.set(vpath, icon)
          for (const target of root.querySelectorAll<HTMLImageElement>(`img[data-vpath="${escapeAttr(vpath)}"]`)) target.src = icon.url
        }, (error: unknown) => {
          icons.delete(vpath)
          if (live()) deps.warn(`图鉴图标未能显示：${vpath}（${errorText(error)}）`)
        })
      }
      const gallery = kind === 'gallery' ? service as ArchiveGallery : undefined
      const quests = kind === 'quests' ? service as QuestRegistry : undefined
      const shop = kind === 'shop' ? service as VendorShop : undefined
      let claimNotice: string | undefined
      let claimNoticePendingClear = false
      let activeGalleryGrid: HTMLElement | undefined
      let activeGalleryCount = 0
      const applyGalleryColumns = (measuredWidth?: number) => {
        if (!live() || !activeGalleryGrid) return
        try {
          const layout = deps.layouts()
          if (!layout) throw new Error('没有可用的图鉴布局实现')
          if (activeGalleryCount > 0) {
            const width = measuredWidth !== undefined && Number.isFinite(measuredWidth)
              ? measuredWidth
              : activeGalleryGrid.getBoundingClientRect().width
            const result = layout.layout({ width, count: activeGalleryCount })
            if (!result || !Number.isSafeInteger(result.columns) || result.columns < 1 || result.columns > activeGalleryCount) throw new Error('布局实现输出的列数不合法')
            const nextCols = `repeat(${result.columns}, minmax(0, 1fr))`
            if (activeGalleryGrid.style.gridTemplateColumns !== nextCols) activeGalleryGrid.style.gridTemplateColumns = nextCols
          } else if (activeGalleryGrid.style.gridTemplateColumns !== '1fr') {
            activeGalleryGrid.style.gridTemplateColumns = '1fr'
          }
        } catch (error) {
          showError(error)
        }
      }
      const drawGallery = () => {
        if (!gallery) return
        const entries = gallery.list()
        content.replaceChildren()
        const grid = el(doc, 'div', { class: 'adv-collection-grid', 'data-skin': 'collection.gallery.grid' })
        for (const entry of entries) {
          const heading = el(doc, 'h3')
          paintText(entry.title, heading)
          const card = el(doc, 'article', { class: 'adv-collection-card', 'data-skin': 'collection.card.gallery', 'data-entry': entry.id }, heading)
          if (entry.presentation) {
            const presentation = deps.presentations.get(entry.presentation)
            if (!presentation?.icon) card.append(el(doc, 'p', { class: 'adv-collection-note', 'data-skin': 'collection.note', role: 'alert' }, `图标不可用：${entry.presentation}`))
            else {
              const image = el(doc, 'img', { class: 'adv-collection-icon', alt: '', 'data-vpath': presentation.icon })
              showIcon(presentation.icon, image)
              card.append(image)
            }
          }
          if (entry.description) {
            const description = el(doc, 'p')
            paintText(entry.description, description)
            card.append(description)
          }
          card.append(el(doc, 'p', { class: 'adv-collection-note', 'data-skin': 'collection.note' }, entry.unlocked ? '已解锁' : entry.available ? '可以解锁' : '条件未满足'))
          const button = el(doc, 'button', { class: 'btn', 'data-skin': 'collection.gallery.unlock', type: 'button', 'data-unlock': entry.id, disabled: entry.unlocked || !entry.available, onclick: () => {
            try {
              const result = gallery.unlock(entry.id)
              show(result.changed ? `已解锁：${entry.id}` : `已经解锁：${entry.id}`)
              draw()
            } catch (error) { showError(error) }
          } }, entry.unlocked ? '已解锁' : '解锁')
          card.append(button)
          grid.append(card)
        }
        if (entries.length === 0) grid.append(el(doc, 'p', { class: 'adv-collection-empty', 'data-skin': 'collection.empty' }, '没有已装载的图鉴条目。'))
        content.append(grid)
        activeGalleryGrid = grid
        activeGalleryCount = entries.length
        const layout = deps.layouts()
        if (!layout) throw new Error('没有可用的图鉴布局实现')
        if (entries.length > 0) {
          const result = layout.layout({ width: grid.getBoundingClientRect().width, count: entries.length })
          if (!result || !Number.isSafeInteger(result.columns) || result.columns < 1 || result.columns > entries.length) throw new Error('布局实现输出的列数不合法')
          grid.style.gridTemplateColumns = `repeat(${result.columns}, minmax(0, 1fr))`
        } else grid.style.gridTemplateColumns = '1fr'
      }
      const drawQuests = () => {
        if (!quests) return
        const listed = quests.list()
        content.replaceChildren()
        const stateText: Readonly<Record<QuestState, string>> = { pending: '待完成', completed: '待领取', claimed: '已领取' }
        for (const quest of listed) {
          const heading = el(doc, 'h3')
          paintText(quest.title, heading)
          const card = el(doc, 'article', { class: 'adv-collection-card', 'data-skin': 'collection.card.quests', 'data-quest': quest.id }, heading)
          if (quest.description) {
            const description = el(doc, 'p')
            paintText(quest.description, description)
            card.append(description)
          }
          card.append(el(doc, 'p', { class: 'adv-collection-note', 'data-skin': 'collection.note' }, `${stateText[quest.state]}；${quest.eligible ? '条件已满足' : '条件未满足'}${quest.tracked ? '；正在追踪' : ''}`))
          if (quest.rewards?.length) {
            card.append(
              el(doc, 'p', { class: 'adv-collection-note', 'data-skin': 'collection.note' }, '配置奖励'),
              el(doc, 'ul', { class: 'adv-collection-rewards', 'data-skin': 'collection.quests.rewards' }, ...quest.rewards.map((item) => el(doc, 'li', {}, `${item.flag} × ${item.count}`))),
            )
          }
          const complete = el(doc, 'button', { class: 'btn', 'data-skin': 'collection.quests.complete', type: 'button', 'data-complete': quest.id, disabled: quest.state !== 'pending' || !quest.eligible, onclick: () => {
            claimNotice = undefined
            claimNoticePendingClear = false
            try { quests.complete(quest.id); show(`已完成：${quest.id}`); draw() } catch (error) { showError(error) }
          } }, '完成')
          const claim = el(doc, 'button', { class: 'btn', 'data-skin': 'collection.quests.claim', type: 'button', 'data-claim': quest.id, disabled: quest.state !== 'completed', onclick: () => {
            claimNotice = undefined
            claimNoticePendingClear = false
            try {
              quests.claim(quest.id)
              claimNotice = `已领取：${quest.id}`
              show(claimNotice)
            } catch (error) {
              showError(error)
              return
            }
            draw()
            if (claimNotice !== undefined) {
              claimNoticePendingClear = true
              queueMicrotask(() => {
                if (claimNoticePendingClear) {
                  claimNoticePendingClear = false
                  claimNotice = undefined
                }
              })
            }
          } }, '领取')
          const track = el(doc, 'button', { class: 'btn', 'data-skin': 'collection.quests.track', type: 'button', 'data-track': quest.id, disabled: quest.tracked, onclick: () => {
            claimNotice = undefined
            claimNoticePendingClear = false
            try { quests.track(quest.id); show(`正在追踪：${quest.id}`); draw() } catch (error) { showError(error) }
          } }, quest.tracked ? '正在追踪' : '追踪')
          card.append(el(doc, 'div', { class: 'adv-collection-actions', 'data-skin': 'collection.quests.actions' }, complete, claim, track))
          content.append(card)
        }
        if (listed.length === 0) content.append(el(doc, 'p', { class: 'adv-collection-empty', 'data-skin': 'collection.empty' }, '没有已装载的任务。'))
      }
      const drawShop = () => {
        if (!shop) return
        const listed = shop.list()
        content.replaceChildren()
        for (const product of listed) {
          const heading = el(doc, 'h3')
          paintText(product.name, heading)
          const card = el(doc, 'article', { class: 'adv-collection-card', 'data-skin': 'collection.card.shop', 'data-product': product.id }, heading)
          if (product.description) {
            const description = el(doc, 'p')
            paintText(product.description, description)
            card.append(description)
          }
          const prices = el(doc, 'ul', { class: 'adv-collection-prices', 'data-skin': 'collection.shop.prices' }, ...product.price.map((price) => el(doc, 'li', {}, `${price.flag} × ${price.count}`)))
          card.append(prices, el(doc, 'p', { class: 'adv-collection-note', 'data-skin': 'collection.note' }, `持有 ${product.owned}；${product.remaining === undefined ? '不限量' : `余量 ${product.remaining}`}`))
          const button = el(doc, 'button', { class: 'btn primary', 'data-skin': 'collection.shop.purchase', type: 'button', 'data-purchase': product.id, disabled: product.remaining === 0, onclick: () => {
            try {
              const result = shop.purchase(product.id)
              show(`已购买：${result.product}${result.remaining === undefined ? '' : `；余量 ${result.remaining}`}`)
              draw()
            } catch (error) { showError(error) }
          } }, '购买一件')
          card.append(button)
          content.append(card)
        }
        if (listed.length === 0) content.append(el(doc, 'p', { class: 'adv-collection-empty', 'data-skin': 'collection.empty' }, '没有已装载的商品。'))
      }
      const draw = () => {
        if (!live()) return
        try {
          if (gallery) drawGallery()
          else if (quests) drawQuests()
          else if (shop) drawShop()
        } catch (error) {
          if (claimNotice !== undefined) {
            claimNoticePendingClear = false
            showError(`${claimNotice}；刷新视图失败：${errorText(error)}`)
          } else {
            showError(error)
          }
        }
      }
      let queued = false
      const unsubscribe = deps.flags()?.subscribe(() => {
        if (queued || !live()) return
        queued = true
        queueMicrotask(() => { queued = false; draw() })
      })
      let observer: { disconnect(): void } | undefined
      let resize: (() => void) | undefined
      if (gallery) {
        if (typeof ResizeObserver === 'function') {
          // 尺寸变化仅更新列数样式（直接取 contentRect.width，不摧毁重建图鉴 DOM 与强排布局，H-18）
          const observerValue = new ResizeObserver((entries) => {
            if (!live()) return
            applyGalleryColumns(entries?.[0]?.contentRect?.width)
          })
          observerValue.observe(content)
          observer = observerValue
        } else if (doc.defaultView) {
          resize = () => { if (live()) applyGalleryColumns() }
          doc.defaultView.addEventListener('resize', resize)
        }
      }
      draw()
      return () => {
        ac.abort()
        unsubscribe?.()
        observer?.disconnect()
        if (resize) doc.defaultView?.removeEventListener('resize', resize)
        for (const icon of icons.values()) icon?.dispose()
        icons.clear()
        root.remove()
      }
    },
  }
}

export function galleryScreen(deps: CollectionScreenDeps, service: ArchiveGallery) { return collectionScreen('gallery', deps, service) }
export function questsScreen(deps: CollectionScreenDeps, service: QuestRegistry) { return collectionScreen('quests', deps, service) }
export function shopScreen(deps: CollectionScreenDeps, service: VendorShop) { return collectionScreen('shop', deps, service) }
