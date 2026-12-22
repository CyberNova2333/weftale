// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 撤销入口（设计文稿 §16.4 TF5，doc-v1.16.0；agy 设计稿 03 §7）。
// 清除记录只在用户于本页点击并二次确认后写入；已装载单元继续运行，不卸载、不撤销作用域。
import { h, replace } from '../../shared/dom'
import { formatTime } from '../../shared/format'
import type { PublisherEntry } from '../logic'
import type { TrustManager } from '../page'
import type { DialogHandle, VisibilityGuard } from './dialog'
import { originBar, trapFocus } from './dialog'
import { escapeCodePoints, fingerprintView, unknown } from './parts'

const isAscii = (s: string) => [...s].every((c) => c.codePointAt(0)! < 0x80)
const REVOKE_LOCK_MS = 1000

export function manageDialog(manager: TrustManager, guard: VisibilityGuard, done: () => void): DialogHandle {
  const list = h('div', {})
  const status = h('p', { class: 'cap-note', role: 'status' })
  const close = h('button', { class: 'sui-btn secondary', type: 'button', onclick: () => done() }, '关闭')
  const confirmCleanups = new Set<() => void>()
  const clearConfirms = () => {
    for (const cleanup of confirmCleanups) cleanup()
    confirmCleanups.clear()
  }

  const render = async () => {
    clearConfirms()
    let publishers: PublisherEntry[]
    try {
      publishers = await manager.publishers()
    } catch {
      replace(list, h('p', { class: 'sui-error' }, '读取信任存储失败。'))
      return
    }
    if (publishers.length === 0) {
      replace(list, h('p', { class: 'cap-note' }, '本地没有已记录的发布者密钥。官方清单内的发布者不在此列，也不能在此清除。'))
      return
    }
    replace(list, h('ul', { class: 'pub-list' }, ...publishers.map((p) => entry(p))))
  }

  const entry = (p: PublisherEntry): HTMLElement => {
    const actions = h('div', { class: 'sui-row' })
    const ask = () => {
      if (!guard.ok()) {
        status.textContent = guard.reason()
        return
      }
      let active = true
      let revoking = false
      let unlockAt = Date.now() + REVOKE_LOCK_MS
      const confirmBtn = h('button', {
        class: 'sui-btn danger',
        type: 'button',
        disabled: true,
        onclick: () => {
          if (!active || revoking || confirmBtn.disabled || !guard.ok() || Date.now() < unlockAt) return
          revoking = true
          stopConfirm()
          confirmBtn.disabled = true
          manager.revoke(p.name).then(
            () => { status.textContent = `已清除【${p.name}】的记录。`; void render() },
            () => { status.textContent = '清除失败，信任记录未改变。'; revoking = false; replace(actions, revokeButton()) },
          )
        },
      }, '确认清除记录') as HTMLButtonElement
      const refresh = () => {
        if (!active || revoking) return
        if (!guard.ok()) {
          // 可见守卫失效期间重置倒计时，防止不可见状态下空转解锁（M-6）。
          unlockAt = Date.now() + REVOKE_LOCK_MS
          if (!confirmBtn.disabled) confirmBtn.disabled = true
          if (confirmBtn.textContent !== '确认清除记录') confirmBtn.textContent = '确认清除记录'
          status.textContent = guard.reason()
          return
        }
        const left = unlockAt - Date.now()
        if (left > 0) {
          if (!confirmBtn.disabled) confirmBtn.disabled = true
          const nextLabel = `确认清除记录（${(left / 1000).toFixed(1)}s）`
          if (confirmBtn.textContent !== nextLabel) confirmBtn.textContent = nextLabel
        } else {
          if (confirmBtn.disabled) confirmBtn.disabled = false
          if (confirmBtn.textContent !== '确认清除记录') confirmBtn.textContent = '确认清除记录'
        }
      }
      const timer = setInterval(refresh, 100)
      const offGuard = guard.subscribe(refresh)
      const stopConfirm = () => {
        if (!active) return
        active = false
        clearInterval(timer)
        offGuard()
        confirmCleanups.delete(stopConfirm)
      }
      confirmCleanups.add(stopConfirm)
      refresh()
      replace(actions,
        h('p', { class: 'sui-banner warning' },
          `确定清除对【${p.name}】的已记录密钥？清除后：已装载的单元继续运行（不卸载、不撤销作用域）；该发布者之后的新装载会重新弹出首次信任确认。`),
        h('button', {
          class: 'sui-btn secondary',
          type: 'button',
          onclick: () => { stopConfirm(); replace(actions, revokeButton()) },
        }, '取消'), ' ',
        confirmBtn)
    }
    const revokeButton = () => h('button', { class: 'sui-btn danger small', type: 'button', onclick: ask }, '清除信任记录')
    replace(actions, revokeButton())
    return h('li', { class: 'sui-card' },
      h('div', { class: 'sui-name' }, p.name, ' ', h('span', { class: 'sui-tag outlist' }, '本地记录（TOFU）')),
      !isAscii(p.name) && h('div', { class: 'sui-row' }, h('span', { class: 'k' }, '码位：'), h('span', { class: 'v mono' }, escapeCodePoints(p.name))),
      h('div', { class: 'sui-row' }, h('span', { class: 'k' }, '记录时间：'), h('span', { class: 'v' }, unknown(formatTime(p.recordedAt)))),
      fingerprintView(p.fingerprint),
      actions)
  }

  void render()
  const frame = h('div', {
    class: 'sui-frame', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'sui-title',
    onkeydown: (ev: Event) => {
      const e = ev as KeyboardEvent
      if (e.key === 'Escape') {
        e.preventDefault()
        done()
      } else if (e.key === 'Tab') {
        trapFocus(frame, e)
      }
    },
  },
  originBar(),
  h('div', { class: 'sui-head' }, h('h2', { class: 'sui-title', id: 'sui-title' }, '已记录的发布者密钥（撤销入口）')),
  h('div', { class: 'sui-body' },
    h('p', { class: 'sui-banner warning' }, '这里列出你曾在首次信任确认中记录的发布者密钥。清除某条记录只影响以后的装载，不会卸载正在运行的单元。'),
    list, status),
  h('div', { class: 'sui-foot' }, close))
  return { element: h('div', { class: 'sui-mask' }, frame), focus: () => close.focus(), back: done, dispose: clearConfirms }
}
