// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import type { GrowthSkills } from './skills'
import type { GrowthEquipments } from './equipment'
// Growth 独立养成页 core:growth（Q113 等级；Q117 觉醒）：普通 DOM，不建 Stage 场景；强化与觉醒是真实按钮，结果区用 aria-live。
// 旗标变化经 state:flags.subscribe 刷新；撤下后退订，迟到的文本解析不写已撤下的页面。
import type { IrText, TextRun } from '../../shared/ir'
import type { GrowthItem } from './data'
import type { GrowthItems, GrowthRead, GrowthStats } from './logic'

export interface GrowthScreenDeps {
  skills?: GrowthSkills
  equipments?: GrowthEquipments
  equipmentOptions?(target: string): string[]
  stats: GrowthStats
  items: GrowthItems
  definitions: { get(id: string): GrowthItem | undefined }
  flags(): { subscribe(listener: (name: string) => void): () => void } | undefined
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

export function growthScreen(deps: GrowthScreenDeps) {
  return {
    screen: 'core:growth',
    render(container: unknown, options: { readonly params: Readonly<Record<string, unknown>>; navigate(name: string, params?: Record<string, unknown>): void; back(): boolean }): () => void {
      const extra = Object.keys(options.params).find((key) => key !== 'target')
      if (extra !== undefined) throw new Error(`core:growth 不认识的参数：${extra}`)
      const target = options.params.target
      if (typeof target !== 'string' || target === '') throw new Error('core:growth 的 target 须为养成目标 ID')
      const host = container as HTMLElement
      const doc = host.ownerDocument
      const ac = new AbortController()
      const live = () => !ac.signal.aborted

      const level = el(doc, 'p', { class: 'adv-growth-level', 'data-skin': 'growth.level' })
      const stats = el(doc, 'dl', { class: 'adv-growth-stats', 'data-skin': 'growth.stats', 'aria-label': '当前属性' })
      const next = el(doc, 'div', { class: 'adv-growth-next', 'data-skin': 'growth.next', role: 'group', 'aria-label': '下一等级' })
      const awakenArea = el(doc, 'div', { class: 'adv-growth-awaken', 'data-skin': 'growth.awaken', role: 'group', 'aria-label': '觉醒' })
      const skillArea = el(doc, 'div', { 'data-skin': 'growth.skills', role: 'group', 'aria-label': '技能强化' })
      const equipmentArea = el(doc, 'div', { 'data-skin': 'growth.equipment', role: 'group', 'aria-label': '装备' })
      const owned = el(doc, 'div', { class: 'adv-growth-owned', 'data-skin': 'growth.owned', role: 'group', 'aria-label': '素材余额' })
      const status = el(doc, 'div', { class: 'adv-growth-status', 'data-skin': 'growth.status', role: 'status', 'aria-live': 'polite' })
      const enhance = el(doc, 'button', { class: 'btn primary', 'data-skin': 'growth.button.enhance', type: 'button', onclick: () => run() }, '强化')
      const awakenButton = el(doc, 'button', { class: 'btn', 'data-skin': 'growth.button.awaken', type: 'button', onclick: () => runAwaken() }, '觉醒')
      const leave = el(doc, 'button', { class: 'btn', 'data-skin': 'growth.button.back', type: 'button', onclick: () => { options.back() } }, '返回')
      const root = el(doc, 'section', { class: 'adv-growth', 'data-skin': 'growth.frame', 'aria-label': `养成：${target}` },
        el(doc, 'header', { class: 'adv-growth-head', 'data-skin': 'growth.head' }, el(doc, 'h2', { 'data-skin': 'growth.title' }, '养成'), el(doc, 'code', { class: 'adv-growth-target', 'data-skin': 'growth.target' }, target)),
        level, stats, next, awakenArea, equipmentArea, skillArea, owned, status,
        el(doc, 'div', { class: 'adv-growth-controls', 'data-skin': 'growth.controls' }, enhance, awakenButton, leave))
      host.append(root)

      const textEpoch = new WeakMap<Element, object>()
      const paintText = (text: IrText, target: HTMLElement) => {
        const epoch = {}
        textEpoch.set(target, epoch)
        target.textContent = fallbackRuns(text).map((run) => run.text).join('')
        const resolve = deps.text()
        if (!resolve) return
        void resolve(text).then((runs) => {
          if (!live() || textEpoch.get(target) !== epoch || !target.isConnected) return
          target.textContent = runs.map((run) => run.text).join('')
        }, (error: unknown) => {
          if (live() && textEpoch.get(target) === epoch) deps.warn(`养成页文本未能解析：${errorText(error)}`)
        })
      }
      const itemName = (item: string) => {
        const span = el(doc, 'span', { class: 'adv-growth-item-name' })
        const definition = deps.definitions.get(item)
        if (definition) paintText(definition.name, span)
        else span.textContent = item
        return span
      }
      let shown: GrowthRead | undefined
      let drawFailed = false
      const showError = (error: unknown) => {
        status.textContent = errorText(error)
        status.setAttribute('role', 'alert')
      }
      const readBalance = (read: () => number): string => {
        try { return String(read()) }
        catch (error) { return `读取失败（${errorText(error)}）` }
      }
      const paint = (read: GrowthRead) => {
        shown = read
        level.textContent = `等级 ${read.level} / ${read.cap}（觉醒 ${read.tier}）`
        stats.replaceChildren(...Object.entries(read.stats).flatMap(([name, value]) => [el(doc, 'dt', {}, name), el(doc, 'dd', {}, String(value))]))
        if (Object.keys(read.stats).length === 0) stats.append(el(doc, 'dt', {}, '（没有属性）'))
        if (!read.next) {
          next.replaceChildren(el(doc, 'p', {}, '已达等级上限。'))
          enhance.disabled = true
        } else {
          const rows = read.next.cost.map(({ item, count }) => {
            const have = readBalance(() => deps.items.balance(item))
            return el(doc, 'li', { 'data-item': item }, itemName(item), ` 需要 ${count}，持有 ${have}`)
          })
          next.replaceChildren(el(doc, 'p', {}, `下一级：${read.next.level}`), el(doc, 'ul', { class: 'adv-growth-cost' }, ...rows))
          enhance.disabled = false
        }
        if (!read.awaken) {
          awakenArea.replaceChildren(el(doc, 'p', {}, '已达觉醒上限。'))
          awakenButton.disabled = true
        } else {
          const rows = read.awaken.cost.map(({ item, count }) => {
            const have = readBalance(() => deps.items.balance(item))
            return el(doc, 'li', { 'data-item': item }, itemName(item), ` 需要 ${count}，持有 ${have}`)
          })
          const maxed = read.level >= read.cap
          awakenArea.replaceChildren(
            el(doc, 'p', {}, `下一阶：第 ${read.awaken.tier} 阶${maxed ? '' : '（需先达到等级上限）'}`),
            el(doc, 'ul', { class: 'adv-growth-cost' }, ...rows))
          awakenButton.disabled = !maxed
        }
        equipmentArea.replaceChildren(el(doc, 'h3', {}, '装备'))
        const equipment = deps.equipments
        if (equipment) {
          const worn = equipment.equipped(target)
          for (const item of deps.equipmentOptions?.(target) ?? []) {
            const active = worn.includes(item)
            const button = el(doc, 'button', { class: 'btn', 'data-skin': 'growth.equipment.toggle', type: 'button', 'aria-label': `${active ? '卸下' : '装备'} ${item}`, onclick: () => {
              if (!live()) return
              try {
                if (active) equipment.unequip(target, item)
                else equipment.equip(target, item)
                draw()
                status.setAttribute('role', 'status')
                status.textContent = `${active ? '卸下' : '装备'}成功：${item}`
              } catch (error) { showError(error) }
            } }, active ? '卸下' : '装备')
            equipmentArea.append(el(doc, 'p', { 'data-skin': 'growth.equipment.item' }, item, ` 持有 ${readBalance(() => equipment.balance(item))} `, button))
          }
        }
        skillArea.replaceChildren(el(doc, 'h3', {}, '技能强化'))
        for (const skill of deps.skills?.list(target) ?? []) {
          const button = el(doc, 'button', { class: 'btn', 'data-skin': 'growth.skill.enhance', type: 'button', disabled: !skill.next, 'aria-label': `强化技能 ${skill.skill}`, onclick: () => {
            if (!live()) return
            try {
              const after = deps.skills!.enhance(target, skill.skill)
              draw()
              status.setAttribute('role', 'status')
              status.textContent = `技能强化成功：${skill.skill} 等级 ${after.level}`
            } catch (error) { showError(error) }
          } }, '强化技能')
          const costs = skill.next?.cost.map(({ item, count }) => el(doc, 'li', {}, itemName(item), ` 需要 ${count}，持有 ${readBalance(() => deps.items.balance(item))}`)) ?? []
          skillArea.append(el(doc, 'div', { 'data-skin': 'growth.skill.item' }, el(doc, 'p', {}, `${skill.skill} 等级 ${skill.level} / ${skill.cap}`, button), el(doc, 'ul', {}, ...costs)))
        }
        try {
          const balances = deps.items.list()
          owned.replaceChildren(el(doc, 'p', { class: 'adv-growth-owned-title', 'data-skin': 'growth.owned.title' }, '持有素材'),
            balances.length === 0
              ? el(doc, 'p', { class: 'adv-growth-empty', 'data-skin': 'growth.empty' }, '还没有素材。')
              : el(doc, 'ul', {}, ...balances.map(({ item, count }) => el(doc, 'li', { 'data-item': item }, itemName(item), ` × ${count}`))))
        } catch (error) {
          owned.replaceChildren(el(doc, 'p', { class: 'adv-growth-owned-title', 'data-skin': 'growth.owned.title' }, '持有素材'),
            el(doc, 'p', {}, `读取失败（${errorText(error)}）`))
        }
      }
      const draw = () => {
        if (!live()) return
        try {
          paint(deps.stats.read(target))
          if (drawFailed) {
            drawFailed = false
            status.textContent = ''
            status.setAttribute('role', 'status')
          }
        } catch (error) {
          shown = undefined
          drawFailed = true
          enhance.disabled = true
          awakenButton.disabled = true
          showError(error)
        }
      }
      const run = () => {
        if (!live()) return
        const before = shown?.level
        try {
          const after = deps.stats.enhance(target)
          draw()
          status.setAttribute('role', 'status')
          status.textContent = before === undefined ? `强化成功：等级 ${after.level}` : `强化成功：等级 ${before} → ${after.level}`
        } catch (error) {
          showError(error)
        }
      }
      const runAwaken = () => {
        if (!live()) return
        const before = shown?.tier
        try {
          const after = deps.stats.awaken(target)
          draw()
          status.setAttribute('role', 'status')
          status.textContent = before === undefined ? `觉醒成功：第 ${after.tier} 阶` : `觉醒成功：第 ${before} 阶 → 第 ${after.tier} 阶`
        } catch (error) {
          showError(error)
        }
      }

      // 一次强化会连写几条旗标：同一轮里的变化合并成一次重画
      let queued = false
      const changed = () => {
        if (queued || !live()) return
        queued = true
        queueMicrotask(() => {
          queued = false
          draw()
        })
      }
      const unsubscribe = deps.flags()?.subscribe(changed)
      draw()
      return () => {
        ac.abort()
        unsubscribe?.()
        root.remove()
      }
    },
  }
}
