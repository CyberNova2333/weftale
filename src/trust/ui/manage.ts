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

export function manageDialog(manager: TrustManager, guard: VisibilityGuard, done: () => void): DialogHandle {
  const list = h('div', {})
  const status = h('p', { class: 'cap-note', role: 'status' })
  const close = h('button', { class: 'sui-btn secondary', type: 'button', onclick: () => done() }, '关闭')

  const render = async () => {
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
      replace(actions,
        h('p', { class: 'sui-banner warning' },
          `确定清除对【${p.name}】的已记录密钥？清除后：已装载的单元继续运行（不卸载、不撤销作用域）；该发布者之后的新装载会重新弹出首次信任确认。`),
        h('button', { class: 'sui-btn secondary', type: 'button', onclick: () => replace(actions, revokeButton()) }, '取消'), ' ',
        h('button', {
          class: 'sui-btn danger', type: 'button',
          onclick: (ev: Event) => {
            const btn = ev.currentTarget as HTMLButtonElement
            if (!guard.ok()) return
            btn.disabled = true
            manager.revoke(p.name).then(
              () => { status.textContent = `已清除【${p.name}】的记录。`; void render() },
              () => { status.textContent = '清除失败，信任记录未改变。'; btn.disabled = false },
            )
          },
        }, '确认清除记录'))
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
  return { element: h('div', { class: 'sui-mask' }, frame), focus: () => close.focus(), back: done, dispose: () => {} }
}
