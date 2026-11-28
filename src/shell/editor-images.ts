// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorControl } from '../core/author/index'
import { checkImagePath, type WorkspaceImage } from '../core/author/image-pack'
import { h } from '../shared/dom'
import type { PackFormat } from '../shared/pack-output'
import { button } from './editor-fields'
import type { EditorImageSource } from './editor-program'

export function createImagePanel(control: AuthorControl, graphId: () => unknown, apply: (path: string) => void, preview: () => void) {
  const file = h('input', { type: 'file', accept: '.png,image/png', 'aria-label': '选择 PNG 图片' })
  const path = h('input', { 'aria-label': '图片资源路径', placeholder: 'assets/demo/image/hill.png' })
  const image = h('img', { alt: '当前 PNG 预览', hidden: true })
  const caption = h('figcaption')
  const status = h('output', { 'aria-live': 'polite' })
  const input = (name: string) => h('input', { 'aria-label': name })
  const id = input('资源包 ID'), name = input('资源包名称'), version = input('资源包版本'), publisher = input('资源包发布者')
  const label = (title: string, field: HTMLElement) => h('label', { class: 'editor-field' }, title, field)
  const use = button('设为当前节点开场背景', () => { if (source) apply(source.path) })
  const zip = button('导出资源包 ZIP', () => { void publish('zip') })
  const directory = button('导出资源包目录', () => { void publish('directory') })
  const download = h('a', { hidden: true })
  const fields = h('fieldset', { class: 'editor-export-fields' },
    label('选择 PNG 图片', file), label('图片资源路径', path), label('包 ID', id), label('包名称', name),
    label('包版本', version), label('发布者', publisher))
  const element = h('details', { class: 'editor-images' }, h('summary', {}, '图片资源工作区'), fields,
    h('figure', {}, image, caption), h('div', { class: 'editor-actions' }, use, zip, directory, download), status)
  let current: WorkspaceImage | undefined, source: EditorImageSource | undefined
  let loading = false, writing = false, editable = false, active = true, generation = 0
  let suggested = ''
  function update() {
    use.disabled = !source || loading || writing || !editable
    zip.disabled = directory.disabled = !source || loading || writing
    fields.disabled = writing
  }
  function release(el: HTMLImageElement | HTMLAnchorElement, attr: 'src' | 'href') {
    const url = el.getAttribute(attr)
    if (url) URL.revokeObjectURL(url)
    el.removeAttribute(attr)
    el.hidden = true
  }
  function showImage() {
    release(image, 'src')
    if (current && active) { image.src = URL.createObjectURL(current.blob); image.hidden = false }
  }
  function selectPath() {
    source = undefined
    try {
      checkImagePath(path.value)
      if (current) source = { path: path.value, blob: current.blob, hash: current.hash }
      path.removeAttribute('aria-invalid')
      status.textContent = ''
    } catch (error) {
      path.setAttribute('aria-invalid', 'true')
      status.textContent = error instanceof Error ? error.message : String(error)
    }
    update()
    preview()
  }
  path.oninput = selectPath
  file.onchange = async () => {
    const next = file.files?.[0]
    if (!next) return
    const token = ++generation
    loading = true
    update()
    status.textContent = '正在检查 ' + next.name + '…'
    try {
      const checked = await control.prepareImage(next)
      if (token !== generation) return
      current = checked
      const graph = graphId()
      const ns = typeof graph === 'string' && graph.includes(':') ? graph.split(':')[0] : undefined
      const auto = ns ? 'assets/' + ns + '/image/' + next.name : ''
      if (!path.value || path.value === suggested) path.value = auto
      suggested = auto
      caption.textContent = next.name + ' · ' + checked.width + ' × ' + checked.height
      showImage()
      selectPath()
    } catch (error) {
      if (token === generation) status.textContent = next.name + '：' + (error instanceof Error ? error.message : String(error)) +
        (current ? ' 仍使用上一次成功导入的图片。' : '')
    } finally {
      if (token === generation) { file.value = ''; loading = false; update() }
    }
  }
  async function publish(format: PackFormat) {
    if (!current || !source || loading || writing) return
    const token = generation
    writing = true
    update()
    try {
      const output = await current.publish({ id: id.value.trim(), name: name.value.trim(), version: version.value.trim(),
        publisher: publisher.value.trim() }, source.path, format)
      if (token !== generation || !active) return
      if (output.format === 'zip') {
        release(download, 'href')
        download.href = URL.createObjectURL(new Blob([output.bytes], { type: 'application/zip' }))
        download.download = output.filename
        download.textContent = '下载 ' + output.filename
        download.hidden = false
        status.textContent = output.storedAs ? '资源包 ZIP 已写入已保存的包。' : '资源包 ZIP 已就绪。'
      } else status.textContent = '资源包目录已写入已保存的包。'
    } catch (error) { if (token === generation) status.textContent = error instanceof Error ? error.message : String(error) }
    finally { writing = false; update() }
  }
  update()
  return {
    element, source: () => source,
    setEditable(value: boolean) { editable = value; update() },
    setActive(value: boolean) {
      if (active === value) return
      active = value
      if (!value) { generation++; loading = false; release(download, 'href') }
      showImage()
      update()
    },
  }
}
