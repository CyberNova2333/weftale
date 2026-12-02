// SPDX-License-Identifier: AGPL-3.0-only
// 编辑器多图多章节整项目工作台：管理剧图列表、章节编排、旗标命名空间、附带签名扩展、整包 bundle 导出与跨会话读回。
import type { AuthorControl, Draft } from '../core/author/index'
import type { LanguageWorkspace } from '../core/author/language-pack'
import type { MediaWorkspace } from '../core/author/media-pack'
import type {
  AttachedSignedPluginInput,
  ProjectBundleData,
  ProjectChapter,
  ProjectWorkspace,
} from '../core/author/project-pack'
import type { SkinWorkspace } from '../core/author/skin-pack'
import { h } from '../shared/dom'
import type { PackFormat } from '../shared/pack-output'
import { PACK_FILE_BYTES } from '../shared/pack-source'
import { button } from './editor-fields'
import type { PackChoice, PackPicker } from './index'

export interface ProjectPanelOptions {
  readonly picker?: PackPicker
  readonly sources: () => {
    readonly media: MediaWorkspace
    readonly languages: LanguageWorkspace
    readonly skin?: SkinWorkspace
  }
  readonly onSwitchGraph: (draft: Draft) => void
  readonly onChaptersChanged?: () => void
  readonly onApplyImportedBundle: (bundle: ProjectBundleData) => void
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

function createProjectImport(
  picker: PackPicker,
  control: AuthorControl,
  hasContent: () => boolean,
  apply: (bundle: ProjectBundleData) => void,
) {
  const status = h('p', { role: 'status' })
  const saved = h('select', { 'aria-label': '已保存的整项目包' })
  const list = h('div', { hidden: true }, saved)
  let choices: PackChoice[] = []
  let request: AbortController | undefined
  let candidate: ProjectBundleData | undefined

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

  const confirm = button('读入整项目包', () => {
    if (!candidate) return
    const bundle = candidate
    clear()
    apply(bundle)
    status.textContent = `已读入项目「${bundle.identity.name}」，可直接继续编辑、试玩或再次导出。`
  })
  function cancelRead() {
    clear()
    status.textContent = '已取消整项目读回。'
  }
  const cancel = button('取消整项目读回', cancelRead)
  confirm.hidden = cancel.hidden = true

  async function open(choose: () => ReturnType<PackPicker['pick']>) {
    const signal = begin()
    status.textContent = '正在校验并预览整项目包…'
    try {
      const selected = await choose()
      if (signal.aborted) return
      if (!selected) { cancelRead(); return }
      const bundle = await control.readProjectBundle(selected.ref, signal)
      if (signal.aborted) return
      candidate = bundle
      const s = bundle.summary
      const { id, version, name } = bundle.identity
      const skinPart = s.hasSkin ? `皮肤「${s.skinName ?? '未命名'}」` : '无皮肤'
      status.textContent = `${name}（${id} ${version}） · ${s.graphCount} 张剧图、${s.chapterCount} 个章节、${s.mediaCount} 项媒体、${s.languageCount} 种语言、${skinPart}、${s.pluginCount} 个插件。`
      const replacing = hasContent()
      if (replacing) status.textContent += ' 确认后将替换当前全部项目内容。'
      confirm.textContent = replacing ? '确认替换当前项目' : '读入整项目包'
      confirm.hidden = false
    } catch (error) {
      if (signal.aborted) return
      clear()
      status.textContent = '无法读回整项目包：' + errorText(error)
    }
  }

  list.append(button('预览所选整项目包', () => {
    const choice = choices[saved.selectedIndex]
    if (choice) void open(async () => ({ label: choice.label, ref: await choice.open() }))
  }))

  const browse = button('浏览已保存的整项目包', async () => {
    if (!picker.list) return
    const signal = begin()
    try {
      const items = await picker.list()
      if (signal.aborted) return
      if (!items.length) { clear(); status.textContent = '还没有已保存的包。'; return }
      choices = items
      for (const item of items) saved.append(h('option', {}, item.label))
      list.hidden = false
      status.textContent = '请选择要预览的整项目分发包。'
    } catch (error) {
      if (signal.aborted) return
      clear()
      status.textContent = '无法读取已保存包列表：' + errorText(error)
    }
  })
  browse.hidden = !picker.list

  const element = h('div', { class: 'editor-project-import' },
    h('div', { class: 'editor-actions' },
      button('选择整项目包 ZIP', () => { void open(() => picker.pick('zip')) }),
      button('选择整项目包目录', () => { void open(() => picker.pick('directory')) }),
      browse),
    list, status, h('div', { class: 'editor-actions' }, confirm, cancel))

  return { element, clear }
}

export function createProjectPanel(
  control: AuthorControl,
  project: ProjectWorkspace,
  options: ProjectPanelOptions,
) {
  const field = (title: string, el: HTMLElement) => h('label', { class: 'editor-field' }, title, el)
  const input = (label: string, value = '', placeholder = '') => {
    const el = h('input', { 'aria-label': label, placeholder })
    if (value) el.value = value
    return el
  }

  // 1. 剧图管理
  const graphCount = h('span', { class: 'editor-project-count' })
  const graphSelect = h('select', { 'aria-label': '项目当前剧图' })
  const newGraphId = input('新剧图 ID', '', 'demo:chapter2')
  const addGraphBtn = button('新建并切换到该剧图', () => attempt(() => {
    const id = newGraphId.value.trim()
    const fresh: Draft = { ir: '1.1', id, entry: 'start', nodes: { start: { body: [] } }, edges: [] }
    project.putGraph(fresh, true)
    newGraphId.value = ''
    importer?.clear()
    refresh()
    options.onSwitchGraph(project.graph(id)!)
    status.textContent = '已新建并切换到剧图：' + id
  }))
  const removeGraphBtn = button('移除当前剧图', () => attempt(() => {
    const activeId = project.activeGraphId()
    if (!activeId || project.listGraphs().length <= 1) return
    project.removeGraph(activeId)
    const nextId = project.activeGraphId()
    const nextDraft = nextId ? project.graph(nextId) : undefined
    importer?.clear()
    refresh()
    if (nextDraft) options.onSwitchGraph(nextDraft)
    status.textContent = '已移除剧图：' + activeId
  }))
  graphSelect.onchange = () => attempt(() => {
    const id = graphSelect.value
    if (!id || id === project.activeGraphId()) return
    const activated = project.activateGraph(id)
    refresh()
    options.onSwitchGraph(activated)
    status.textContent = '已切换剧图：' + id
  })

  // 2. 章节编排
  const chapterList = h('ul', { class: 'editor-project-chapters', 'aria-label': '项目章节列表' })
  const chId = input('章节 ID', '', 'demo:ch1')
  const chTitle = input('章节标题或文本键', '', '第一章')
  const chTitleKey = h('input', { type: 'checkbox', 'aria-label': '章节标题按多语言键' })
  const chEntry = h('select', { 'aria-label': '章节入口剧图' })
  const chAnchorMode = h('select', { 'aria-label': '章节排序关系' },
    h('option', { value: '' }, '不指定排序锚点'),
    h('option', { value: 'after' }, '紧随指定章节之后 (after)'),
    h('option', { value: 'before' }, '置于指定章节之前 (before)'))
  const chAnchorId = input('锚点章节 ID', '', 'demo:ch0')
  const saveChapterBtn = button('保存章节', () => attempt(() => {
    const id = chId.value.trim()
    const rawTitle = chTitle.value.trim()
    const entry = chEntry.value
    const mode = chAnchorMode.value
    const anchor = chAnchorId.value.trim()
    const chapter: ProjectChapter = {
      id,
      title: chTitleKey.checked ? { key: rawTitle } : rawTitle,
      entry,
      ...(mode === 'after' ? { after: anchor } : {}),
      ...(mode === 'before' ? { before: anchor } : {}),
    }
    project.putChapter(chapter)
    importer?.clear()
    refresh()
    options.onChaptersChanged?.()
    status.textContent = `已保存章节 ${id} -> ${entry}`
  }))

  // 3. 旗标命名空间与已签名插件
  const nsInput = input('项目旗标命名空间', '', 'demo, side')
  nsInput.oninput = () => {
    const parsed = nsInput.value.split(/[,，\s]+/u).map((s) => s.trim()).filter(Boolean)
    try {
      project.setFlagNamespaces(parsed)
      status.textContent = ''
    } catch (error) {
      status.textContent = errorText(error)
    }
  }

  const pluginList = h('ul', { class: 'editor-project-plugins', 'aria-label': '已附带签名插件' })
  const extManifestFile = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': '插件 pack.json 文件' })
  const extCodeFile = h('input', { type: 'file', accept: '.js,text/javascript', 'aria-label': '插件 code/index.js 文件' })
  const extSigFile = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': '插件 signature.json 文件' })
  const attachExternalBtn = button('导入外部已签名命令插件', async () => {
    const mFile = extManifestFile.files?.[0]
    const cFile = extCodeFile.files?.[0]
    const sFile = extSigFile.files?.[0]
    if (!mFile || !cFile || !sFile) {
      status.textContent = '请同时选择插件的 pack.json、code/index.js 与 signature.json。'
      return
    }
    if (mFile.size > PACK_FILE_BYTES || cFile.size > PACK_FILE_BYTES || sFile.size > PACK_FILE_BYTES) {
      status.textContent = '插件文件超出单文件大小上限 256 MiB。'
      return
    }
    try {
      const attached = await project.attachSignedPlugin({
        manifest: await mFile.text(),
        code: new Uint8Array(await cFile.arrayBuffer()),
        signatureJson: await sFile.text(),
      })
      extManifestFile.value = extCodeFile.value = extSigFile.value = ''
      importer?.clear()
      refresh()
      status.textContent = '已附带已签名命令插件：' + attached.id
    } catch (error) {
      status.textContent = errorText(error)
    }
  })

  // 4. 整项目包身份与导出
  const packId = input('项目包 ID', 'demo.project', 'studio.project')
  const packName = input('项目包名称', '未命名整项目', '例如 序篇合集')
  const packVersion = input('项目包版本', '1.0.0', '1.0.0')
  const packPublisher = input('项目包发布者', 'Studio', 'Studio')
  const includeSkin = h('input', { type: 'checkbox', checked: true, 'aria-label': '包含皮肤工作区' })
  const zipBtn = button('导出整项目 ZIP', () => { void publish('zip') })
  const dirBtn = button('导出整项目目录', () => { void publish('directory') })
  const download = h('a', { hidden: true })
  const status = h('output', { 'aria-live': 'polite' })

  let invalid = false
  let writing = false
  let generation = 0

  function attempt(fn: () => void) {
    try { fn() }
    catch (error) { status.textContent = errorText(error) }
  }

  function releaseDownload() {
    const href = download.getAttribute('href')
    if (href) URL.revokeObjectURL(href)
    download.removeAttribute('href')
    download.hidden = true
  }

  function updateExportState() {
    const blocked = invalid || writing
    zipBtn.disabled = dirBtn.disabled = blocked
  }

  function refresh() {
    const graphs = project.listGraphs()
    const activeId = project.activeGraphId()
    graphCount.textContent = `（共 ${graphs.length} 张剧图）`
    graphSelect.replaceChildren(...graphs.map((id) => h('option', { value: id }, id === activeId ? `${id} · 当前` : id)))
    if (activeId && graphs.includes(activeId)) graphSelect.value = activeId
    removeGraphBtn.disabled = graphs.length <= 1

    const prevEntry = chEntry.value
    chEntry.replaceChildren(...graphs.map((id) => h('option', { value: id }, id)))
    if (graphs.includes(prevEntry)) chEntry.value = prevEntry
    else if (activeId && graphs.includes(activeId)) chEntry.value = activeId

    const chapters = project.listChapters()
    chapterList.replaceChildren(...(chapters.length
      ? chapters.map((c) => {
          const isKeyTitle = !Array.isArray(c.title) && typeof c.title !== 'string'
          const titleLabel = typeof c.title === 'string'
            ? c.title
            : Array.isArray(c.title)
              ? c.title.map((r) => r.text).join('')
              : `[键:${c.title.key}]`
          const anchorLabel = c.after ? `after ${c.after}` : c.before ? `before ${c.before}` : '顺序根'
          const item = h('li', {},
            `${c.id}（${titleLabel}）-> ${c.entry} · ${anchorLabel} `,
            button('编辑', () => {
              chId.value = c.id
              chTitleKey.checked = isKeyTitle
              chTitle.value = typeof c.title === 'string'
                ? c.title
                : Array.isArray(c.title)
                  ? c.title.map((r) => r.text).join('')
                  : c.title.key
              if (graphs.includes(c.entry)) chEntry.value = c.entry
              chAnchorMode.value = c.after ? 'after' : c.before ? 'before' : ''
              chAnchorId.value = c.after ?? c.before ?? ''
            }),
            button('移除章节', () => {
              project.removeChapter(c.id)
              importer?.clear()
              refresh()
              options.onChaptersChanged?.()
              status.textContent = '已移除章节：' + c.id
            }))
          return item
        })
      : [h('li', {}, '尚未添加章节（整项目导出至少需要 1 个章节）。')]))

    const plugins = project.signedPlugins()
    pluginList.replaceChildren(...(plugins.length
      ? plugins.map((p) => h('li', {},
          `${p.id} v${p.version}（${p.publisher}） `,
          button('移除插件', () => {
            project.removeSignedPlugin(p.id)
            importer?.clear()
            refresh()
            status.textContent = '已从项目移除插件：' + p.id
          })))
      : [h('li', {}, '尚未附带已签名命令插件（可选）。')]))

    updateExportState()
  }

  async function publish(format: PackFormat) {
    if (invalid || writing) return
    const token = ++generation
    writing = true
    updateExportState()
    status.textContent = '正在校验整项目并生成分发包…'
    try {
      const currentSources = options.sources()
      const output = await project.publish(
        {
          id: packId.value.trim(),
          name: packName.value.trim(),
          version: packVersion.value.trim(),
          publisher: packPublisher.value.trim(),
        },
        format,
        {
          media: currentSources.media,
          languages: currentSources.languages,
          skin: includeSkin.checked ? currentSources.skin : undefined,
        },
      )
      if (token !== generation) return
      if (output.format === 'zip') {
        releaseDownload()
        download.href = URL.createObjectURL(new Blob([output.bytes], { type: 'application/zip' }))
        download.download = output.filename
        download.textContent = '下载 ' + output.filename
        download.hidden = false
        status.textContent = output.storedAs ? `整项目 ZIP 已写入已保存的包：${output.storedAs}` : '整项目 ZIP 已就绪。'
      } else {
        status.textContent = '整项目目录已写入已保存的包。'
      }
    } catch (error) {
      if (token === generation) status.textContent = errorText(error)
    } finally {
      writing = false
      updateExportState()
    }
  }

  const importer = options.picker && createProjectImport(
    options.picker,
    control,
    () => {
      const src = options.sources()
      return project.hasContent() || src.media.entries().length > 0 || src.languages.files().size > 0 || (src.skin?.hasEntries() ?? false)
    },
    (bundle) => {
      project.replaceFrom(bundle)
      packId.value = bundle.identity.id
      packName.value = bundle.identity.name
      packVersion.value = bundle.identity.version
      packPublisher.value = bundle.identity.publisher
      nsInput.value = bundle.flagNamespaces.join(', ')
      includeSkin.checked = Boolean(bundle.skinWorkspace)
      generation++
      releaseDownload()
      options.onApplyImportedBundle(bundle)
      refresh()
    },
  )

  for (const el of [packId, packName, packVersion, packPublisher, nsInput]) {
    el.addEventListener('input', () => importer?.clear())
  }

  const element = h('details', { class: 'editor-project' },
    h('summary', {}, '整项目工作区与打包导出（多图 · 多章 · bundle）'),
    importer?.element,
    h('fieldset', { class: 'editor-project-group' },
      h('legend', {}, '剧图管理', graphCount),
      h('div', { class: 'editor-actions' }, field('当前剧图', graphSelect), removeGraphBtn),
      h('div', { class: 'editor-actions' }, field('新剧图 ID', newGraphId), addGraphBtn)),
    h('fieldset', { class: 'editor-project-group' },
      h('legend', {}, '章节编排'),
      chapterList,
      h('div', { class: 'editor-export-fields' },
        field('章节 ID', chId), field('章节标题', chTitle), field('按文本键', chTitleKey),
        field('入口剧图', chEntry), field('排序关系', chAnchorMode), field('锚点章节 ID', chAnchorId)),
      h('div', { class: 'editor-actions' }, saveChapterBtn)),
    h('fieldset', { class: 'editor-project-group' },
      h('legend', {}, '旗标与签名插件（仅允许 plugin，拒绝 Mod）'),
      field('旗标命名空间（逗号分隔）', nsInput),
      pluginList,
      h('div', { class: 'editor-export-fields' },
        field('pack.json', extManifestFile), field('code/index.js', extCodeFile), field('signature.json', extSigFile)),
      h('div', { class: 'editor-actions' }, attachExternalBtn)),
    h('fieldset', { class: 'editor-project-group' },
      h('legend', {}, '整项目分发包（standard bundle）'),
      h('div', { class: 'editor-export-fields' },
        field('包 ID', packId), field('包名称', packName), field('包版本', packVersion), field('发布者', packPublisher)),
      field('包含当前皮肤（若有）', includeSkin),
      h('div', { class: 'editor-actions' }, zipBtn, dirBtn, download)),
    status)

  refresh()

  return {
    element,
    refresh,
    setInvalid(value: boolean) {
      invalid = value
      updateExportState()
      if (value) status.textContent = '代码区尚未通过校验，暂不能导出整项目分发包。'
    },
    releaseDownload() {
      generation++
      importer?.clear()
      releaseDownload()
    },
    async attachSignedPlugin(inputData: AttachedSignedPluginInput): Promise<void> {
      const attached = await project.attachSignedPlugin(inputData)
      importer?.clear()
      refresh()
      status.textContent = '已附带已签名命令插件：' + attached.id
    },
  }
}

export type ProjectPanel = ReturnType<typeof createProjectPanel>
