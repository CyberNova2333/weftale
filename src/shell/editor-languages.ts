// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorControl } from '../core/author/index'
import { checkTextKey, type LanguageWorkspace } from '../core/author/language-pack'
import { h } from '../shared/dom'
import { isLanguageTag } from '../shared/language-tag'
import type { PackFormat, PackIdentity } from '../shared/pack-output'
import { button, record } from './editor-fields'
import { createLanguageImport } from './editor-language-import'
import type { PackPicker } from './index'
import type { EditorLanguages } from './editor-program'

function textTargets(body: unknown[]) {
  const targets: { label: string; args: Record<string, unknown> }[] = []
  for (const [i, command] of body.entries()) {
    if (!record(command) || !record(command.args)) continue
    const prefix = '第 ' + (i + 1) + ' 条 · '
    if (command.op === 'core:say') targets.push({ label: prefix + '台词', args: command.args })
    if (command.op === 'core:choice' && Array.isArray(command.args.options)) {
      command.args.options.forEach((option, j) => {
        if (record(option)) targets.push({ label: prefix + '选项 ' + (j + 1), args: option })
      })
    }
  }
  return targets
}

export function createLanguagePanel(control: AuthorControl, initialLanguage: string, commit: () => void, preview: () => void, picker?: PackPicker) {
  let workspace = control.createLanguageWorkspace()
  const input = (name: string, placeholder = '') => h('input', { 'aria-label': name, placeholder })
  const label = (title: string, field: HTMLElement) => h('label', { class: 'editor-field' }, title, field)
  const key = input('文本键', 'demo:greeting'), tag = input('译文语言', 'zh-Hans')
  const value = h('textarea', { 'aria-label': '译文' })
  const saved = h('select', { 'aria-label': '已保存的译文' })
  const target = h('select', { 'aria-label': '当前节点的台词或选项' })
  const locale = input('播放语言', 'zh-Hans-CN')
  let language = initialLanguage
  locale.value = tag.value = initialLanguage
  let targets: ReturnType<typeof textTargets> = []
  const listeners = new Set<(tag: string) => void>()
  const status = h('output', { 'aria-live': 'polite' })
  function attempt(action: () => void) {
    try { action() } catch (error) { status.textContent = error instanceof Error ? error.message : String(error) }
  }
  const setLanguage = button('切换播放语言', () => attempt(() => {
    if (!isLanguageTag(locale.value)) throw new Error('请输入有效的播放语言，例如 zh-Hans-CN。')
    language = locale.value
    for (const notify of listeners) notify(language)
    status.textContent = '当前播放语言：' + language
  }))
  const bind = button('将文本键用于此处', () => attempt(() => {
    const dest = targets[target.selectedIndex]
    if (!dest) return
    checkTextKey(key.value)
    dest.args.text = { key: key.value }
    commit()
    status.textContent = '已引用 ' + key.value + '。'
  }))
  let entries = workspace.entries()
  function loadEntry() {
    const row = entries[saved.selectedIndex - 1]
    if (row) { key.value = row.key; tag.value = row.tag; value.value = row.value }
  }
  saved.onchange = loadEntry
  function refreshEntries() {
    entries = workspace.entries()
    const options = document.createDocumentFragment()
    options.append(h('option', {}, '选择一条已保存的译文'))
    for (const row of entries) options.append(h('option', {}, row.key + ' · ' + row.tag))
    saved.replaceChildren(options)
    updateExport()
  }
  function edit(remove: boolean) {
    attempt(() => {
      workspace.update(key.value, tag.value, remove ? undefined : value.value)
      importer?.clear()
      refreshEntries()
      saved.selectedIndex = entries.findIndex(row => row.key === key.value && row.tag === tag.value) + 1
      status.textContent = remove ? '已移除译文。' : '已保存译文。'
      preview()
    })
  }
  const id = input('语言包 ID'), name = input('语言包名称'), version = input('语言包版本'), publisher = input('语言包发布者')
  const zip = button('导出语言包 ZIP', () => { void publish('zip') })
  const directory = button('导出语言包目录', () => { void publish('directory') })
  const download = h('a', { hidden: true })
  let writing = false, generation = 0
  function updateExport() { zip.disabled = directory.disabled = writing || entries.length === 0 }
  function release() {
    const url = download.getAttribute('href')
    if (url) URL.revokeObjectURL(url)
    download.removeAttribute('href')
    download.hidden = true
  }
  async function publish(format: PackFormat) {
    if (writing) return
    const token = generation
    writing = true
    updateExport()
    try {
      const output = await workspace.publish({ id: id.value.trim(), name: name.value.trim(),
        version: version.value.trim(), publisher: publisher.value.trim() }, format)
      if (token !== generation) return
      if (output.format === 'zip') {
        release()
        download.href = URL.createObjectURL(new Blob([output.bytes], { type: 'application/zip' }))
        download.download = output.filename
        download.textContent = '下载 ' + output.filename
        download.hidden = false
        status.textContent = output.storedAs ? '语言包 ZIP 已写入已保存的包。' : '语言包 ZIP 已就绪。'
      } else status.textContent = '语言包目录已写入已保存的包。'
    } catch (error) {
      if (token === generation) status.textContent = error instanceof Error ? error.message : String(error)
    } finally { writing = false; updateExport() }
  }
  const importer = picker && createLanguageImport(picker, control, () => entries.length > 0, pack => {
    workspace = pack.workspace
    id.value = pack.identity.id
    name.value = pack.identity.name
    version.value = pack.identity.version
    publisher.value = pack.identity.publisher
    refreshEntries()
    saved.selectedIndex = 1
    loadEntry()
    generation++
    release()
    status.textContent = ''
    preview()
  })
  for (const field of [key, tag, value, id, name, version, publisher])
    field.addEventListener('input', () => importer?.clear())
  refreshEntries()
  const fields = (...items: HTMLElement[]) => h('div', { class: 'editor-export-fields' }, ...items)
  const element = h('details', { class: 'editor-languages' }, h('summary', {}, '多语言文本工作区'),
    importer?.element,
    fields(label('已保存的译文', saved), label('文本键', key), label('译文语言', tag), label('译文', value)),
    h('div', { class: 'editor-actions' }, button('保存译文', () => edit(false)), button('移除译文', () => edit(true))),
    fields(label('当前节点的台词或选项', target), bind, label('播放语言', locale), setLanguage),
    h('p', {}, '译文保存在当前编辑会话。完整试玩读取开始时的语言表，播放中可随时切换语言。'),
    fields(label('包 ID', id), label('包名称', name), label('包版本', version), label('发布者', publisher)),
    h('div', { class: 'editor-actions' }, zip, directory, download), status)
  return {
    element,
    workspace: () => workspace,
    replaceWorkspace(next: LanguageWorkspace, identity?: PackIdentity) {
      workspace = next
      if (identity) {
        id.value = identity.id
        name.value = identity.name
        version.value = identity.version
        publisher.value = identity.publisher
      }
      importer?.clear()
      refreshEntries()
      saved.selectedIndex = entries.length ? 1 : 0
      loadEntry()
      generation++
      release()
      status.textContent = ''
    },
    source(): EditorLanguages {
      return { files: workspace.files(), language: () => language, subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      } }
    },
    setBody(body?: unknown[]) {
      const previous = target.value
      targets = textTargets(body ?? [])
      target.replaceChildren(...targets.map(t => h('option', {}, t.label)))
      if (targets.some(t => t.label === previous)) target.value = previous
      target.disabled = bind.disabled = !targets.length
    },
    releaseDownload() { generation++; importer?.clear(); release() },
  }
}
