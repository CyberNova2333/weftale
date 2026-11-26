// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorControl } from '../core/author/index'
import type { DatapackFormat } from '../core/author/datapack'
import { h } from '../shared/dom'
import { button } from './editor-fields'

export function createDatapackPanel(control: AuthorControl) {
  const input = (label: string, placeholder: string) => h('input', { 'aria-label': label, placeholder })
  const id = input('包 ID', '例如 studio.story')
  const name = input('包名称', '作品名称')
  const version = input('包版本', '例如 1.0.0')
  const publisher = input('发布者', '展示给玩家的署名')
  const chapter = input('章节 ID', '例如 demo:opening')
  const title = input('章节标题', '玩家看到的章节名称')
  const entry = h('select', { 'aria-label': '章节入口图' })
  const flags = input('旗标命名空间', '按需填写，多个用逗号分隔')
  const status = h('output', { 'aria-live': 'polite' })
  const download = h('a', { hidden: true })
  let url: string | undefined
  let busy = false
  let invalid = false
  const zip = button('导出 ZIP', () => { void publish('zip') })
  const directory = button('导出目录', () => { void publish('directory') })
  const inputs: [string, HTMLElement][] = [
    ['包 ID', id], ['包名称', name], ['包版本', version], ['发布者', publisher],
    ['章节 ID', chapter], ['章节标题', title], ['章节入口图', entry], ['旗标命名空间', flags],
  ]
  const fields = h('fieldset', { class: 'editor-export-fields' },
    inputs.map(([label, element]) => h('label', { class: 'editor-field' }, label, element)))
  const panel = h('details', { class: 'editor-export' }, h('summary', {}, '导出剧情数据包'),
    fields, h('div', { class: 'editor-actions' }, zip, directory, download), status)
  function update() { fields.disabled = zip.disabled = directory.disabled = busy || invalid }
  function releaseDownload() {
    if (url) URL.revokeObjectURL(url)
    url = undefined
    download.hidden = true
    download.removeAttribute('href')
  }
  async function publish(format: DatapackFormat) {
    if (invalid || busy) return
    busy = true
    update()
    status.textContent = '正在校验并生成数据包…'
    try {
      const result = await control.exportDatapack({ id: id.value.trim(), name: name.value.trim(), version: version.value.trim(),
        publisher: publisher.value.trim(), chapter: { id: chapter.value.trim(), title: title.value.trim(), entry: entry.value },
        flagNamespaces: flags.value.split(/[,，\s]+/u).filter(Boolean) }, format)
      if (result.format === 'directory') {
        status.textContent = '目录已写入。可在「离线导入」的已保存包列表中打开。'
      } else {
        const next = URL.createObjectURL(new Blob([result.bytes], { type: 'application/zip' }))
        releaseDownload()
        url = next
        download.href = url
        download.download = result.filename
        download.textContent = '下载 ' + result.filename
        download.hidden = false
        status.textContent = result.storedAs ? 'ZIP 已写入已保存的包：' + result.storedAs : 'ZIP 已就绪，点击文件名保存。'
      }
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error)
    } finally {
      busy = false
      update()
    }
  }
  return {
    element: panel,
    setDraft(graph: Record<string, unknown>, unreadable: boolean) {
      invalid = unreadable
      const id = typeof graph.id === 'string' ? graph.id : ''
      if (entry.options[1]?.value !== id) {
        entry.replaceChildren(h('option', { value: '' }, '选择当前剧图'), ...(id ? [h('option', { value: id }, id)] : []))
      }
      if (entry.options[1]) entry.options[1].textContent = id + '（起点：' + String(graph.entry ?? '尚未指定') + '）'
      update()
    },
    releaseDownload,
  }
}
