// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorControl } from '../core/author/index'
import { h } from '../shared/dom'
import { button } from './editor-fields'
import type { PackChoice, PackPicker } from './index'

type MediaPack = Awaited<ReturnType<AuthorControl['readMediaPack']>>

export function createMediaImport(picker: PackPicker, control: AuthorControl, hasEntries: () => boolean, apply: (pack: MediaPack) => void) {
  const status = h('p', { role: 'status' })
  const saved = h('select', { 'aria-label': '已保存的资源包' })
  const list = h('div', { hidden: true }, saved)
  let choices: PackChoice[] = []
  let request: AbortController | undefined
  let candidate: MediaPack | undefined
  function clear() {
    request?.abort()
    request = undefined
    candidate = undefined
    confirm.hidden = cancel.hidden = true
    list.hidden = true
    choices = []
    saved.replaceChildren()
    status.textContent = ''
  }
  function begin() {
    clear()
    request = new AbortController()
    cancel.hidden = false
    return request.signal
  }
  const confirm = button('读入资源包', () => {
    if (!candidate) return
    const pack = candidate
    clear()
    apply(pack)
    status.textContent = '已读入「' + pack.identity.name + '」，可以继续编辑图片、音频与路径。'
  })
  function cancelRead() { clear(); status.textContent = '已取消读回。' }
  const cancel = button('取消读回', cancelRead)
  confirm.hidden = cancel.hidden = true
  async function open(choose: () => ReturnType<PackPicker['pick']>) {
    const signal = begin()
    status.textContent = '正在读取媒体资源包…'
    try {
      const selected = await choose()
      if (signal.aborted) return
      if (!selected) { cancelRead(); return }
      const pack = await control.readMediaPack(selected.ref, signal)
      if (signal.aborted) return
      candidate = pack
      const { name, id, version } = pack.identity
      status.textContent = name + '（' + id + ' ' + version + '） · ' + pack.imageCount + ' 张图片、' + pack.audioCount + ' 段音频。'
      const replacing = hasEntries()
      if (replacing) status.textContent += ' 确认后将替换当前工作区的全部媒体资源。'
      confirm.textContent = replacing ? '替换当前资源' : '读入资源包'
      confirm.hidden = false
    } catch (error) { showError(error, signal) }
  }
  function showError(error: unknown, signal: AbortSignal) {
    if (signal.aborted) return
    clear()
    status.textContent = '无法读回媒体资源包。' + (error instanceof Error ? error.message : String(error))
  }
  list.append(button('预览所选资源包', () => {
    const choice = choices[saved.selectedIndex]
    if (choice) void open(async () => ({ label: choice.label, ref: await choice.open() }))
  }))
  const browse = button('浏览已保存的包', async () => {
    if (!picker.list) return
    const signal = begin()
    try {
      const items = await picker.list()
      if (signal.aborted) return
      if (!items.length) { clear(); status.textContent = '还没有已保存的包。'; return }
      choices = items
      for (const item of items) saved.append(h('option', {}, item.label))
      list.hidden = false
      status.textContent = '请选择要预览的媒体资源包。'
    } catch (error) { showError(error, signal) }
  })
  browse.hidden = !picker.list
  const element = h('div', {}, h('div', { class: 'editor-actions' },
    button('选择资源包 ZIP', () => { void open(() => picker.pick('zip')) }),
    button('选择资源包目录', () => { void open(() => picker.pick('directory')) }), browse),
    list, status, h('div', { class: 'editor-actions' }, confirm, cancel))
  return { element, clear }
}
