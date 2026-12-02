// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorControl } from '../core/author/index'
import { checkMediaPath, mediaKindFromPath, type MediaAssetEntry, type MediaWorkspace } from '../core/author/media-pack'
import { h } from '../shared/dom'
import type { PackFormat, PackIdentity } from '../shared/pack-output'
import { button, record } from './editor-fields'
import { createMediaImport } from './editor-media-import'
import type { PackPicker } from './index'

export interface MediaDraftActions {
  applyBackground(path: string): void
  addCast(id: string, path: string, position: 'left' | 'center' | 'right'): void
  applyBgm(path: string): void
  addSe(path: string): void
  bindVoice(sayIndex: number, path: string): void
}

function sayTargets(body: unknown[]): { index: number; label: string }[] {
  const out: { index: number; label: string }[] = []
  for (const [i, command] of body.entries()) {
    if (record(command) && command.op === 'core:say' && record(command.args)) {
      out.push({ index: i, label: '第 ' + (i + 1) + ' 条 · 台词' })
    }
  }
  return out
}

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export function createImagePanel(
  control: AuthorControl,
  graphId: () => unknown,
  actions: MediaDraftActions,
  preview: () => void,
  picker?: PackPicker,
) {
  let workspace = control.createMediaWorkspace()
  const labels = new Map<string, string>()

  const saved = h('select', { 'aria-label': '已保存的媒体资源' })
  const remove = button('移除当前资源', removeSelected)
  const file = h('input', { type: 'file', accept: '.png,image/png,.wav,.ogg,.mp3,.m4a,.flac,.webm,audio/*', 'aria-label': '选择图片或音频' })
  const path = h('input', { 'aria-label': '媒体资源路径', placeholder: 'assets/demo/image/hill.png' })

  const image = h('img', { alt: '当前 PNG 预览', hidden: true })
  const audio = h('audio', { controls: true, hidden: true })
  const caption = h('figcaption')
  const status = h('output', { 'aria-live': 'polite' })

  const castId = h('input', { 'aria-label': '立绘角色 ID', placeholder: '例如 hero' })
  const castPos = h('select', { 'aria-label': '立绘位置' },
    h('option', { value: 'left' }, '左'),
    h('option', { value: 'center' }, '中'),
    h('option', { value: 'right' }, '右'))
  castPos.value = 'center'
  const voiceTarget = h('select', { 'aria-label': '当前节点的台词' })

  const input = (name: string) => h('input', { 'aria-label': name })
  const id = input('资源包 ID'), name = input('资源包名称'), version = input('资源包版本'), publisher = input('资源包发布者')
  const label = (title: string, field: HTMLElement) => h('label', { class: 'editor-field' }, title, field)

  const attempt = (fn: () => void) => {
    try { fn() }
    catch (error) { status.textContent = error instanceof Error ? error.message : String(error) }
  }
  const useBg = button('设为当前节点开场背景', () => {
    const entry = currentEntry()
    if (entry?.kind === 'image') attempt(() => actions.applyBackground(entry.path))
  })
  const useCast = button('添加立绘', () => {
    const entry = currentEntry()
    if (entry?.kind === 'image') attempt(() => actions.addCast(castId.value.trim(), entry.path, castPos.value as 'left' | 'center' | 'right'))
  })
  const useBgm = button('设为节点背景音乐', () => {
    const entry = currentEntry()
    if (entry?.kind === 'audio') attempt(() => actions.applyBgm(entry.path))
  })
  const useSe = button('添加音效', () => {
    const entry = currentEntry()
    if (entry?.kind === 'audio') attempt(() => actions.addSe(entry.path))
  })
  const useVoice = button('设为台词语音', () => {
    const entry = currentEntry()
    const target = voiceTargets[voiceTarget.selectedIndex]
    if (entry?.kind === 'audio' && target) attempt(() => actions.bindVoice(target.index, entry.path))
  })

  const zip = button('导出资源包 ZIP', () => { void publish('zip') })
  const directory = button('导出资源包目录', () => { void publish('directory') })
  const download = h('a', { hidden: true })

  let entries: MediaAssetEntry[] = []
  let voiceTargets: ReturnType<typeof sayTargets> = []
  let selectedPath = ''
  let loading = false, writing = false, editable = false, active = true, generation = 0

  const currentEntry = () => (selectedPath ? workspace.get(selectedPath) : undefined)

  function update() {
    const entry = currentEntry()
    const isImage = entry?.kind === 'image'
    const isAudio = entry?.kind === 'audio'
    remove.disabled = !entry || loading || writing
    useBg.disabled = useCast.disabled = !isImage || loading || writing || !editable
    useBgm.disabled = useSe.disabled = !isAudio || loading || writing || !editable
    useVoice.disabled = !isAudio || loading || writing || !editable || !voiceTargets.length
    zip.disabled = directory.disabled = entries.length === 0 || loading || writing
    fields.disabled = writing
  }

  function release(el: HTMLImageElement | HTMLAudioElement | HTMLAnchorElement, attr: 'src' | 'href') {
    if (attr === 'src' && el instanceof HTMLAudioElement) el.pause?.()
    const url = el.getAttribute(attr)
    if (url) URL.revokeObjectURL(url)
    el.removeAttribute(attr)
    el.hidden = true
  }

  function showPreview() {
    release(image, 'src')
    release(audio, 'src')
    const entry = currentEntry()
    if (!entry) {
      caption.textContent = ''
      return
    }
    const display = labels.get(entry.path) ?? basename(entry.path)
    if (entry.kind === 'image') {
      caption.textContent = display + ' · ' + entry.width + ' × ' + entry.height
      if (active) {
        image.src = URL.createObjectURL(entry.blob)
        image.hidden = false
      }
    } else {
      const duration = entry.durationSec !== undefined ? entry.durationSec.toFixed(2) + 's' : ''
      const rate = entry.sampleRate !== undefined ? entry.sampleRate + ' Hz' : ''
      caption.textContent = [display, duration, rate].filter(Boolean).join(' · ')
      if (active) {
        audio.src = URL.createObjectURL(entry.blob)
        audio.hidden = false
      }
    }
  }

  function refreshEntries() {
    entries = workspace.entries()
    const options = document.createDocumentFragment()
    options.append(h('option', { value: '' }, '选择一项已保存的资源'))
    for (const row of entries) options.append(h('option', { value: row.path }, row.path))
    saved.replaceChildren(options)
    if (selectedPath && workspace.get(selectedPath)) saved.value = selectedPath
    else {
      selectedPath = entries[0]?.path ?? ''
      saved.value = selectedPath
    }
    const entry = currentEntry()
    path.value = entry?.path ?? ''
    path.removeAttribute('aria-invalid')
    showPreview()
    update()
  }

  function removeSelected() {
    if (!selectedPath || writing || loading) return
    const removed = selectedPath
    workspace.remove(removed)
    labels.delete(removed)
    importer?.clear()
    selectedPath = ''
    refreshEntries()
    status.textContent = '已移除媒体资源：' + removed
    preview()
  }

  saved.onchange = () => {
    selectedPath = saved.value
    const entry = currentEntry()
    path.value = entry?.path ?? ''
    path.removeAttribute('aria-invalid')
    status.textContent = ''
    showPreview()
    update()
  }

  path.oninput = () => {
    const target = path.value
    const current = currentEntry()
    if (!current) {
      try {
        checkMediaPath(target)
        path.removeAttribute('aria-invalid')
        status.textContent = ''
      } catch (error) {
        path.setAttribute('aria-invalid', 'true')
        status.textContent = error instanceof Error ? error.message : String(error)
      }
      return
    }
    if (target === current.path) {
      path.removeAttribute('aria-invalid')
      status.textContent = ''
      return
    }
    try {
      const moved = workspace.rename(current.path, target)
      const prevLabel = labels.get(current.path)
      if (prevLabel) {
        labels.delete(current.path)
        labels.set(moved.path, prevLabel)
      }
      selectedPath = moved.path
      importer?.clear()
      refreshEntries()
      path.removeAttribute('aria-invalid')
      status.textContent = ''
      preview()
    } catch (error) {
      path.setAttribute('aria-invalid', 'true')
      status.textContent = error instanceof Error ? error.message : String(error)
    }
  }

  file.onchange = async () => {
    const next = file.files?.[0]
    if (!next) return
    const token = ++generation
    loading = true
    update()
    status.textContent = '正在检查 ' + next.name + '…'
    const gid = graphId()
    const ns = typeof gid === 'string' && gid.includes(':') ? gid.split(':')[0]! : 'draft'
    const inferredKind = mediaKindFromPath('assets/x/a/' + next.name)
    const dir = inferredKind === 'audio' ? 'audio' : inferredKind === 'image' ? 'image' : 'media'
    const target = 'assets/' + ns + '/' + dir + '/' + next.name
    try {
      const entry = await workspace.add(target, next)
      if (token !== generation) return
      importer?.clear()
      labels.set(entry.path, next.name)
      selectedPath = entry.path
      refreshEntries()
      status.textContent = ''
      preview()
    } catch (error) {
      if (token === generation) {
        status.textContent = next.name + '：' + (error instanceof Error ? error.message : String(error)) +
          (currentEntry() ? ' 仍使用上一次成功导入的资源。' : '')
      }
    } finally {
      if (token === generation) { file.value = ''; loading = false; update() }
    }
  }

  async function publish(format: PackFormat) {
    if (entries.length === 0 || loading || writing) return
    const token = generation
    writing = true
    update()
    try {
      const output = await workspace.publish({
        id: id.value.trim(), name: name.value.trim(), version: version.value.trim(), publisher: publisher.value.trim(),
      }, format)
      if (token !== generation || !active) return
      if (output.format === 'zip') {
        release(download, 'href')
        download.href = URL.createObjectURL(new Blob([output.bytes], { type: 'application/zip' }))
        download.download = output.filename
        download.textContent = '下载 ' + output.filename
        download.hidden = false
        status.textContent = output.storedAs ? '资源包 ZIP 已写入已保存的包。' : '资源包 ZIP 已就绪。'
      } else {
        status.textContent = '资源包目录已写入已保存的包。'
      }
    } catch (error) {
      if (token === generation) status.textContent = error instanceof Error ? error.message : String(error)
    } finally { writing = false; update() }
  }

  const importer = picker && createMediaImport(picker, control, () => entries.length > 0, pack => {
    workspace = pack.workspace
    labels.clear()
    id.value = pack.identity.id
    name.value = pack.identity.name
    version.value = pack.identity.version
    publisher.value = pack.identity.publisher
    selectedPath = pack.paths[0] ?? ''
    generation++
    release(download, 'href')
    refreshEntries()
    status.textContent = ''
    preview()
  })

  for (const field of [id, name, version, publisher]) {
    field.addEventListener('input', () => importer?.clear())
  }

  const fields = h('fieldset', { class: 'editor-export-fields' },
    label('已保存的媒体资源', saved), label('选择图片或音频', file), label('媒体资源路径', path),
    label('包 ID', id), label('包名称', name), label('包版本', version), label('发布者', publisher))

  const element = h('details', { class: 'editor-images' }, h('summary', {}, '媒体资源工作区（图片与音频）'),
    importer?.element,
    fields,
    h('div', { class: 'editor-actions' }, remove),
    h('figure', {}, image, audio, caption),
    h('div', { class: 'editor-actions' },
      useBg, label('立绘角色 ID', castId), label('立绘位置', castPos), useCast),
    h('div', { class: 'editor-actions' },
      useBgm, useSe, label('当前节点的台词', voiceTarget), useVoice),
    h('div', { class: 'editor-actions' }, zip, directory, download),
    status)

  refreshEntries()
  return {
    element,
    sources: () => workspace.sources(),
    workspace: () => workspace,
    replaceWorkspace(next: MediaWorkspace, identity?: PackIdentity) {
      workspace = next
      labels.clear()
      if (identity) {
        id.value = identity.id
        name.value = identity.name
        version.value = identity.version
        publisher.value = identity.publisher
      }
      selectedPath = next.entries()[0]?.path ?? ''
      generation++
      importer?.clear()
      release(download, 'href')
      refreshEntries()
      status.textContent = ''
    },
    setBody(body?: unknown[]) {
      const previous = voiceTarget.value
      voiceTargets = sayTargets(body ?? [])
      voiceTarget.replaceChildren(...voiceTargets.map(t => h('option', { value: String(t.index) }, t.label)))
      if (voiceTargets.some(t => String(t.index) === previous)) voiceTarget.value = previous
      voiceTarget.disabled = !voiceTargets.length
      update()
    },
    setEditable(value: boolean) { editable = value; update() },
    setActive(value: boolean) {
      if (active === value) return
      active = value
      if (!value) { generation++; loading = false; importer?.clear(); release(download, 'href') }
      showPreview()
      update()
    },
  }
}
