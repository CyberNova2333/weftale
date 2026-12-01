// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorControl } from '../core/author/index'
import { h } from '../shared/dom'
import { button } from './editor-fields'
import type { PackChoice, PackPicker } from './index'

type SkinBundlePack = Awaited<ReturnType<AuthorControl['readSkinBundle']>>

export function createSkinImport(
  picker: PackPicker,
  control: AuthorControl,
  hasEntries: () => boolean,
  apply: (pack: SkinBundlePack) => void,
) {
  const status = h('p', { role: 'status' })
  const saved = h('select', { 'aria-label': '已保存的皮肤分发包' })
  const list = h('div', { hidden: true }, saved)
  let choices: PackChoice[] = []
  let request: AbortController | undefined
  let candidate: SkinBundlePack | undefined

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

  const confirm = button('读入皮肤包', () => {
    if (!candidate) return
    const pack = candidate
    clear()
    apply(pack)
    status.textContent = `已读入「${pack.identity.name}」（${pack.meta.skinName}），可继续编辑或换格式导出。`
  })

  function cancelRead() {
    clear()
    status.textContent = '已取消读回。'
  }

  const cancel = button('取消读回', cancelRead)
  confirm.hidden = cancel.hidden = true

  async function open(choose: () => ReturnType<PackPicker['pick']>) {
    const signal = begin()
    status.textContent = '正在读取皮肤分发包…'
    try {
      const selected = await choose()
      if (signal.aborted) return
      if (!selected) { cancelRead(); return }
      const pack = await control.readSkinBundle(selected.ref, signal)
      if (signal.aborted) return
      candidate = pack
      const { name, id, version } = pack.identity
      status.textContent = `${name}（${id} ${version}） · 皮肤「${pack.meta.skinName}」（${pack.meta.namespace}:${pack.meta.skinKey}） · ${pack.tokenCount} 项变量、${pack.sliceCount} 项九宫格、${pack.controlCount} 项控件、${pack.textureCount} 张贴图。`
      const replacing = hasEntries()
      if (replacing) status.textContent += ' 确认后将替换当前皮肤工作区的全部内容。'
      confirm.textContent = replacing ? '替换当前皮肤' : '读入皮肤包'
      confirm.hidden = false
    } catch (error) {
      if (signal.aborted) return
      clear()
      status.textContent = '无法读回皮肤分发包。' + (error instanceof Error ? error.message : String(error))
    }
  }

  list.append(button('预览所选皮肤包', () => {
    const choice = choices[saved.selectedIndex]
    if (choice) void open(async () => ({ label: choice.label, ref: await choice.open() }))
  }))

  const browse = button('浏览已保存的皮肤包', async () => {
    if (!picker.list) return
    const signal = begin()
    try {
      const items = await picker.list()
      if (signal.aborted) return
      if (!items.length) { clear(); status.textContent = '还没有已保存的包。'; return }
      choices = items
      for (const item of items) saved.append(h('option', {}, item.label))
      list.hidden = false
      status.textContent = '请选择要预览的皮肤分发包。'
    } catch (error) {
      if (signal.aborted) return
      clear()
      status.textContent = '无法读取已保存列表。' + (error instanceof Error ? error.message : String(error))
    }
  })
  browse.hidden = !picker.list

  const element = h('div', { class: 'editor-skin-import' },
    h('div', { class: 'editor-actions' },
      button('选择皮肤包 ZIP', () => { void open(() => picker.pick('zip')) }),
      button('选择皮肤包目录', () => { void open(() => picker.pick('directory')) }),
      browse),
    list, status,
    h('div', { class: 'editor-actions' }, confirm, cancel))

  return { element, clear }
}
