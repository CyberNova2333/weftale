// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 下载浮层的静态形态（设计文稿 §24；agy 设计稿 02，Phase 0 已放行）。
// 视图只由状态快照驱动；Phase 0 尚无 Asset／Online 数据源，外壳用它展示扩展单元的装载状态。
// 知情权（§8.10）：未核验的槽位不得出现 ✓ 或绿色；体积未知不得显示 0／0。
import { h, replace } from '../shared/dom'
import { formatBytes, formatEta, overallPercent } from '../shared/format'

export type SlotState =
  | 'wait' | 'running' | 'verifying' | 'error-retry' | 'error-fatal' | 'cancelling'
  | 'complete' | 'pending-adjudication' | 'unchecked'

export interface SlotModel {
  key: string
  name: string
  state: SlotState
  done?: number
  /** 未知体积缺省。 */
  total?: number
  /** 平滑后的速率（字节／秒）与已采样秒数，用于剩余时间。 */
  speed?: number
  sampledSeconds?: number
  /** 状态说明文字（错误原因、挂起原因等）。 */
  detail?: string
  /** 非下载任务（如扩展单元装载）不显示体积，以此文字代替。 */
  meta?: string
}

export interface SlotActions {
  retry?(key: string): void
  redownload?(key: string): void
  verify?(key: string): void
  extra?: (slot: SlotModel) => Node | undefined
  /** 覆盖状态文案（翻译作业的槽位不是下载，「下载中」改为「进行中」等）。 */
  label?: Partial<Record<SlotState, string>>
}

const ICON: Readonly<Record<SlotState, string>> = {
  wait: '·', running: '↓', verifying: '⟳', 'error-retry': '!', 'error-fatal': '✕', cancelling: '…',
  complete: '✓', 'pending-adjudication': '⏸', unchecked: '•',
}
const LABEL: Readonly<Record<SlotState, string>> = {
  wait: '排队中', running: '下载中', verifying: '校验中', 'error-retry': '失败（可重试）', 'error-fatal': '失败（不可重试）',
  cancelling: '正在取消', complete: '已完成', 'pending-adjudication': '挂起等待裁决', unchecked: '已存在 · 本轮未核验',
}

/** 两击确认（设计稿 02 §4.2）：第一击上膛，3.5 秒内第二击才执行，否则复位。 */
export function twoClick(button: HTMLButtonElement, idleText: string, fire: () => void, windowMs = 3500): void {
  let armedUntil = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const reset = () => {
    armedUntil = 0
    button.textContent = idleText
    button.classList.remove('armed')
  }
  button.textContent = idleText
  button.addEventListener('click', () => {
    if (Date.now() < armedUntil) {
      clearTimeout(timer)
      reset()
      fire()
      return
    }
    armedUntil = Date.now() + windowMs
    button.textContent = '确认重下？'
    button.classList.add('armed')
    timer = setTimeout(reset, windowMs)
  })
}

function sizeText(s: SlotModel): string {
  if (s.meta !== undefined) return s.meta
  const done = formatBytes(s.done)
  const total = formatBytes(s.total)
  if (s.state === 'unchecked') return '已存在 · 本轮未核验哈希'
  if (total === undefined) return done === undefined ? '计算大小中…' : `已接收 ${done}`
  if (s.state === 'complete') return `${total} · 校验通过`
  return `${done ?? '0 B'} / ${total}`
}

export function renderSlot(s: SlotModel, actions: SlotActions = {}): HTMLElement {
  const pct = s.total && s.total > 0 && s.done !== undefined ? Math.min(100, (s.done / s.total) * 100) : undefined
  const fill = s.state === 'unchecked' ? 1 : s.state === 'complete' ? 1 : pct === undefined ? 0 : pct / 100
  const buttons: Node[] = []
  if (s.state === 'error-retry' && actions.retry) buttons.push(h('button', { class: 'slot-btn danger', type: 'button', 'data-skin': 'slots.item.button', onclick: () => actions.retry!(s.key) }, '重试'))
  if ((s.state === 'complete' || s.state === 'error-retry') && actions.redownload) {
    const b = h('button', { class: 'slot-btn', type: 'button', 'data-skin': 'slots.item.button' })
    twoClick(b, '重下', () => actions.redownload!(s.key))
    buttons.push(b)
  }
  if (s.state === 'unchecked' && actions.verify) buttons.push(h('button', { class: 'slot-btn', type: 'button', 'data-skin': 'slots.item.button', onclick: () => actions.verify!(s.key) }, '立即核验'))
  const extra = actions.extra?.(s)
  if (extra) buttons.push(extra)
  const eta = s.state === 'running' && s.total !== undefined && s.done !== undefined && s.speed !== undefined
    ? formatEta(s.total - s.done, s.speed, s.sampledSeconds ?? 0) ?? '正在估算剩余时间…' : undefined
  return h('li', { class: `slot slot-${s.state}`, 'data-slot': s.key, 'data-skin': 'slots.item' },
    h('div', { class: 'slot-head' },
      h('span', { class: 'slot-icon', 'aria-hidden': 'true', 'data-skin': 'slots.item.icon' }, ICON[s.state]),
      h('span', { class: 'slot-name', title: s.name, 'data-skin': 'slots.item.name' }, s.name),
      h('span', { class: 'slot-meta', 'data-skin': 'slots.item.meta' }, sizeText(s)),
      ...buttons),
    h('div', {
      class: 'bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'data-skin': 'slots.item.bar',
      'aria-valuenow': pct === undefined ? undefined : Math.round(pct), 'aria-valuetext': actions.label?.[s.state] ?? LABEL[s.state],
    }, h('div', { class: 'bar-fill', style: `transform: scaleX(${fill})`, 'data-skin': 'slots.item.bar.fill' })),
    h('div', { class: 'slot-foot' },
      h('span', {}, s.state === 'pending-adjudication' ? '⏸ 挂起等待裁决 · 需在独立信任页授权' : actions.label?.[s.state] ?? LABEL[s.state]),
      s.detail && h('span', { class: 'slot-detail', 'data-skin': 'slots.item.detail' }, s.detail),
      eta && h('span', {}, eta)))
}

export interface DockModel {
  slots: readonly SlotModel[]
  /** 上次显示的百分比，保证单调不减。 */
  previousPercent?: number
  speed?: number
  sampledSeconds?: number
  /** 全部完成后的倒计时（秒）；undefined 表示不倒计时。 */
  countdown?: number
  /** 用户点了「停在本页」。 */
  stay?: boolean
}

/** 吸底总进度栏。返回本次显示的百分比（供下次单调比较），无可计量任务返回 undefined。 */
export function renderDock(target: HTMLElement, m: DockModel, onStatusClick?: () => void): number | undefined {
  const parts = m.slots.map((s) => ({ done: s.done ?? 0, ...(s.total === undefined ? {} : { total: s.total }), unchecked: s.state === 'unchecked' }))
  const pct = overallPercent(parts, m.previousPercent ?? 0)
  if (pct === undefined) {
    replace(target, h('div', { class: 'dock-row', 'data-skin': 'dock.row' }, h('span', { class: 'dock-muted', 'data-skin': 'dock.desc' }, '当前没有下载任务')))
    return undefined
  }
  let done = 0
  let total = 0
  for (const s of m.slots) if (s.state !== 'unchecked' && s.total !== undefined) { done += s.done ?? 0; total += s.total }
  const status = m.stay ? '已停在本页 · 点击此行进入系统'
    : m.countdown !== undefined ? `${m.countdown} 秒后自动进入系统（点击取消自动进入）`
      : m.speed !== undefined ? formatEta(total - done, m.speed, m.sampledSeconds ?? 0) ?? '正在估算剩余时间…' : ''
  replace(target,
    h('div', { class: 'dock-row', 'data-skin': 'dock.row' },
      h('span', { class: 'dock-pct', 'data-skin': 'dock.pct' }, `${pct.toFixed(1)}%`),
      h('span', { class: 'dock-muted', 'data-skin': 'dock.desc' }, `${formatBytes(done)} / ${formatBytes(total)}`),
      m.speed !== undefined && h('span', { class: 'dock-speed', 'data-skin': 'dock.speed' }, `${formatBytes(m.speed)}/s`)),
    h('div', { class: 'bar big', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(pct), 'data-skin': 'dock.bar' },
      h('div', { class: 'bar-fill', style: `transform: scaleX(${pct / 100})`, 'data-skin': 'dock.bar.fill' })),
    status && h('button', { class: 'dock-status', type: 'button', 'data-skin': 'dock.status', onclick: () => onStatusClick?.() }, status))
  return pct
}
