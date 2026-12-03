// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorControl, Draft } from '../core/author/index'
import type { BlockText, ResolveBlock } from '../core/author/node-view'
import type { BlockTemplate } from '../core/author/blocks'
import type { Chapter } from '../core/scriptplay/chapters'
import { h } from '../shared/dom'
import type { ScriptGraph } from '../shared/ir'
import { button, extraParameter, field, record } from './editor-fields'
import { createBlockPlacement } from './editor-block-placement'
import type { EditorPlayback } from '../boot/editor-playback'
import type { PackPicker } from './index'
import { createLanguagePanel } from './editor-languages'
import { createImagePanel } from './editor-images'
import { createProjectPanel, type ProjectPanel } from './editor-project'
import { createSkinPanel } from './editor-skins'
import { createWorkshopPanel } from './editor-workshop'
import { createDatapackPanel } from './editor-export'
import { createOpsPanel } from './editor-ops'
import { createTelemetryPanel } from './editor-telemetry'
import { createEditorPlayer } from './editor-player'
import type { Catalog } from './editor-program'
import './editor-draft.css'

const initial = (): Draft => ({ ir: '1.1', id: 'draft:story', entry: 'start', nodes: { start: { body: [] } }, edges: [] })
const groups = ['对话与选项', '流程', '状态与旗标', '舞台与音频', '我的积木'] as const
const modes = { blocks: '积木', split: '并排', code: '代码' } as const

function blockTitle(ins: Draft | undefined, template: BlockTemplate | undefined, op: string) {
  if (op === 'core:set') return '旗标操作'
  if (op === 'core:wait' && typeof ins?.label === 'string') return '标签与等待'
  return template?.title ?? (op || '未完成指令')
}

export function createEditorDraftPanel(control: AuthorControl, playback?: EditorPlayback, picker?: PackPicker) {
  let draft = control.snapshot()
  if (!draft) { draft = initial(); control.load(draft) }
  let graph: Draft = draft
  const project = control.createProjectWorkspace()
  let projectPanel: ProjectPanel | undefined
  const workshop = createWorkshopPanel(control, async (input) => {
    await projectPanel?.attachSignedPlugin(input)
  })
  const exporter = createDatapackPanel(control)
  const opsPanel = createOpsPanel(control)
  const telemetryPanel = createTelemetryPanel(control)
  let selected = typeof graph.entry === 'string' ? graph.entry : ''
  function activeBody(): unknown[] | undefined {
    const node = record(graph.nodes) ? graph.nodes[selected] : undefined
    return !blocks.disabled && record(node) && Array.isArray(node.body) ? node.body : undefined
  }
  function appendBeforeEnd(body: unknown[], ins: Record<string, unknown>) {
    const tail = body.at(-1)
    const at = record(tail) && tail.op === 'core:end' ? body.length - 1 : body.length
    body.splice(at, 0, ins)
    commit(true)
  }
  const images = createImagePanel(control, () => graph.id, {
    applyBackground,
    addCast(id, path, position) {
      const body = activeBody()
      if (!body) return
      if (!/^\S{1,128}$/u.test(id) || id.includes('#')) throw new Error('请填写有效的立绘角色 ID（不含空白或 #）。')
      appendBeforeEnd(body, { op: 'core:cast', args: { id, action: 'show', asset: path, position } })
    },
    applyBgm(path) {
      const body = activeBody()
      if (!body) return
      const existing = body.find(item => record(item) && item.op === 'core:bgm' && record(item.args) && item.args.action === 'play')
      if (record(existing) && record(existing.args)) {
        existing.args = { ...existing.args, asset: path }
        commit(true)
      } else {
        body.unshift({ op: 'core:bgm', args: { action: 'play', asset: path, loop: true } })
        commit(true)
      }
    },
    addSe(path) {
      const body = activeBody()
      if (!body) return
      appendBeforeEnd(body, { op: 'core:se', args: { asset: path } })
    },
    bindVoice(sayIndex, path) {
      const body = activeBody()
      const ins = body?.[sayIndex]
      if (!body || !record(ins) || ins.op !== 'core:say' || !record(ins.args)) return
      ins.args = { ...ins.args, voice: path }
      commit(true)
    },
  }, () => player?.preview(), picker)
  const languages = createLanguagePanel(control, playback?.language() ?? 'und', () => commit(true), () => player?.preview(), picker)
  const skins = createSkinPanel(control, picker)
  function projectCatalog(): Catalog {
    const snap = project.snapshot()
    const chMap = new Map<string, Chapter>()
    for (const c of snap.chapters) {
      const { id, ...rest } = c
      chMap.set(id, rest)
    }
    return {
      graph: (id) => (Object.hasOwn(snap.graphs, id) ? snap.graphs[id] as unknown as ScriptGraph : undefined),
      chapters: () => chMap,
    }
  }
  const player = playback && createEditorPlayer(
    control,
    playback,
    () => ({
      graph,
      selected,
      media: images.sources(),
      languages: languages.source(),
      catalog: projectCatalog(),
      flagNamespaces: project.flagNamespaces(),
    }),
    showBlocks,
    refreshLibrary,
  )
  projectPanel = createProjectPanel(control, project, {
    picker,
    sources: () => ({
      media: images.workspace(),
      languages: languages.workspace(),
      skin: skins.workspace(),
    }),
    onSwitchGraph(nextDraft) {
      graph = nextDraft
      selected = typeof graph.entry === 'string' ? graph.entry : ''
      code.removeAttribute('aria-invalid')
      blocks.disabled = false
      player?.setInvalid(false)
      projectPanel?.setInvalid(false)
      writeCode()
      message.textContent = ''
      render()
    },
    onChaptersChanged() {
      player?.refreshEntries()
    },
    onApplyImportedBundle(bundle) {
      images.replaceWorkspace(bundle.mediaWorkspace, bundle.identity)
      languages.replaceWorkspace(bundle.languageWorkspace, bundle.identity)
      skins.replaceWorkspace(bundle.skinWorkspace, bundle.identity)
      const nextDraft = project.graph(bundle.activeGraphId) ?? control.snapshot() ?? initial()
      graph = nextDraft
      selected = typeof graph.entry === 'string' ? graph.entry : ''
      code.removeAttribute('aria-invalid')
      blocks.disabled = false
      player?.setInvalid(false)
      projectPanel?.setInvalid(false)
      writeCode()
      message.textContent = ''
      render()
      player?.refreshEntries()
    },
  })
  const cards: Array<(resolve?: ResolveBlock, report?: (message: string) => void) => void> = []
  function showBlocks(resolve?: ResolveBlock, report?: (message: string) => void) {
    for (const update of cards) update(resolve, report)
  }
  let palette = control.inspectBlockPalette()
  const code = h('textarea', { class: 'editor-source', 'aria-label': '剧本代码（IR JSON）', spellcheck: 'false', wrap: 'off' })
  const message = h('output', { 'aria-live': 'polite' })
  const nodeSelect = h('select', { 'aria-label': '当前节点' })
  const newName = h('input', { 'aria-label': '新节点名称', placeholder: '新节点名称' })
  const library = h('div', { class: 'editor-library' })
  const stack = h('div', { class: 'editor-stack', role: 'group', 'aria-label': '当前节点脚本' })
  const stackCount = h('span', { class: 'editor-stack-count' })
  const placementStatus = h('output', { class: 'editor-placement-status', 'aria-live': 'polite' })
  const edges = h('div', { class: 'editor-edges' })
  const setStart = button('设为剧图入口', () => { graph.entry = selected; commit(true) })
  const blocks = h('fieldset', { class: 'editor-blocks', 'aria-label': '积木工作区' },
    h('div', { class: 'editor-nodebar' }, h('label', {}, '节点 ', nodeSelect), setStart, newName, button('新建节点', addNode)),
    h('div', { class: 'editor-block-grid' },
      h('section', { class: 'editor-palette', 'aria-label': '积木库' }, h('header', {}, h('h3', {}, '积木库')),
        h('p', { class: 'editor-palette-help' }, '拖入脚本，或点击快速添加。键盘按空格选中，再用方向键选择插槽。'), library),
      h('section', { class: 'editor-stack-canvas' }, h('header', {}, h('h3', {}, '当前节点脚本'), stackCount),
        stack, placementStatus, edges)))
  type BlockTransfer = { body: unknown[]; title: string } &
    ({ kind: 'copy'; template: BlockTemplate } | { kind: 'move'; index: number })
  const placement = createBlockPlacement<BlockTransfer>({
    stack, status: placementStatus,
    valid: item => activeBody() === item.body && (item.kind === 'copy' || item.index >= 0 && item.index < item.body.length),
    count: () => activeBody()?.length ?? 0,
    title: item => item.title,
    initial: item => item.kind === 'move' ? item.index : insertionBoundary(item.body),
    unchanged: (item, boundary) => item.kind === 'move' && (boundary === item.index || boundary === item.index + 1),
    place: (item, boundary) => item.kind === 'copy' ? insert(item.body, item.template, boundary)
      : move(item.body, item.index, boundary > item.index ? boundary - 1 : boundary),
  })
  const restore = button('读回当前草稿', () => {
    graph = control.snapshot()!
    writeCode()
    code.removeAttribute('aria-invalid')
    player?.setInvalid(false)
    projectPanel?.setInvalid(false)
    projectPanel?.refresh()
    blocks.disabled = false
    message.textContent = ''
    render()
  })
  const source = h('section', { class: 'editor-code' }, h('header', {}, h('strong', {}, '剧本代码'), restore), code)
  const layout = h('div', { class: 'editor-layout' }, blocks, source)
  const toolbar = h('div', { class: 'editor-modes', 'aria-label': '编辑视图', role: 'group' })
  for (const [mode, title] of Object.entries(modes)) {
    const tab = button(title, () => show(mode))
    tab.dataset.mode = mode
    toolbar.append(tab)
  }
  function show(mode: string) {
    placement.cancel()
    blocks.hidden = mode === 'code'
    source.hidden = mode === 'blocks'
    layout.dataset.mode = mode
    for (const tab of toolbar.querySelectorAll('button')) tab.setAttribute('aria-pressed', String(tab.dataset.mode === mode))
    if (mode === 'blocks' && blocks.disabled) show('split')
    void control.telemetry.record({ category: 'editor', action: 'switch_mode', ok: true }).catch(() => {})
  }
  function writeCode() { code.value = JSON.stringify(graph, null, 2) }
  function commit(redraw = false) {
    placement.cancel()
    if (blocks.disabled) return false
    try { control.load(graph) }
    catch (e) {
      graph = control.snapshot()!
      render()
      message.textContent = e instanceof Error ? e.message : '无法更新草稿。'
      return false
    }
    writeCode()
    message.textContent = ''
    if (redraw) render()
    else {
      const node = record(graph.nodes) ? graph.nodes[selected] : undefined
      const body = record(node) && Array.isArray(node.body) ? node.body : undefined
      images.setBody(body)
      languages.setBody(body)
      player?.preview()
    }
    return true
  }
  function acceptCode() {
    placement.cancel()
    try {
      const next: unknown = JSON.parse(code.value)
      control.load(next)
      graph = next as Draft
    } catch (e) {
      code.setAttribute('aria-invalid', 'true')
      message.textContent = (e instanceof SyntaxError ? 'JSON 尚不完整。' : e instanceof Error ? e.message : '无法载入草稿。') +
        ' 积木与预览保留上一次结果。可继续编辑代码，或读回当前草稿。'
      images.setEditable(false)
      images.setBody()
      languages.setBody()
      exporter.setDraft(graph, true)
      player?.setInvalid(true)
      projectPanel?.setInvalid(true)
      blocks.disabled = true
      return
    }
    code.removeAttribute('aria-invalid')
    player?.setInvalid(false)
    projectPanel?.setInvalid(false)
    projectPanel?.refresh()
    blocks.disabled = false
    message.textContent = ''
    render()
  }
  function applyBackground(path: string) {
    const node = record(graph.nodes) ? graph.nodes[selected] : undefined
    if (blocks.disabled || !record(node) || !Array.isArray(node.body)) return
    const first: unknown = node.body[0]
    if (record(first) && first.op === 'core:bg') {
      first.args = { ...(record(first.args) ? first.args : {}), asset: path }
    } else node.body.unshift({ op: 'core:bg', args: { asset: path } })
    commit(true)
  }
  function addNode() {
    const name = newName.value.trim()
    if (!name || /[\s#]/u.test(name) || name.length > 128) { message.textContent = '请填写有效的节点名称。'; return }
    if (graph.nodes !== undefined && !record(graph.nodes)) { message.textContent = '请先在代码中把 nodes 修正为对象。'; return }
    const nodes = graph.nodes ??= {}
    if (Object.hasOwn(nodes, name)) { message.textContent = '节点名称已存在。'; return }
    Object.defineProperty(nodes, name, { value: { body: [] }, enumerable: true, configurable: true, writable: true })
    graph.entry ??= name
    selected = name
    newName.value = ''
    commit(true)
  }
  function move(body: unknown[], from: number, to: number): number | undefined {
    if (activeBody() !== body || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= body.length || to < 0 || to >= body.length) return
    if (from === to) return to
    body.splice(to, 0, ...body.splice(from, 1))
    if (!commit(true)) return
    stack.querySelectorAll<HTMLElement>('.editor-handle')[to]?.focus()
    return to
  }
  function card(body: unknown[], i: number, item: unknown): HTMLElement {
    const ins = record(item) ? item : undefined
    const op = typeof ins?.op === 'string' ? ins.op : ''
    const template = palette.find(t => t.instruction.op === op)
    const grip = h('button', { type: 'button', class: 'editor-handle', 'data-group': template?.group ?? '我的积木',
      'aria-label': '移动第 ' + (i + 1) + ' 条积木：' + blockTitle(ins, template, op),
      title: '拖动重排，或按空格选中后用方向键移动，Enter 放置，Esc 取消' }, '⠿')
    placement.bind(grip, () => ({ kind: 'move', body, index: i, title: blockTitle(ins, template, op) }))
    const heading = h('strong', {}, blockTitle(ins, template, op))
    const hints = new Map<string, HTMLElement>()
    cards.push((resolve, report) => {
      const title = blockTitle(ins, template, op)
      let view: BlockText = { title, parameterHints: {} }
      if (resolve && ins) {
        try {
          view = resolve({ graph: typeof graph.id === 'string' ? graph.id : '', node: selected, index: i,
            op, args: record(ins.args) ? ins.args : {} }, title)
        } catch (error) {
          report?.(selected + ' 第 ' + (i + 1) + ' 条使用默认积木说明：' + (error instanceof Error ? error.message : String(error)))
        }
      }
      heading.textContent = view.title
      for (const [key, hint] of hints) {
        const text = Object.hasOwn(view.parameterHints, key) ? view.parameterHints[key] : ''
        hint.textContent = text ?? ''
        hint.hidden = !text
      }
    })
    const row = h('article', { class: 'editor-block', 'data-index': i, 'data-group': template?.group ?? '我的积木' },
      h('header', {}, grip, heading,
        h('div', { class: 'editor-actions' },
          button('上移', () => move(body, i, i - 1), i === 0), button('下移', () => move(body, i, i + 1), i + 1 === body.length),
          button('复制', () => { body.splice(i + 1, 0, structuredClone(item)); commit(true) }),
          button('删除', () => { body.splice(i, 1); commit(true) }))))
    if (!ins) return row
    const attrs = h('details', { class: 'editor-advanced' }, h('summary', {}, '指令属性'))
    if (Object.hasOwn(ins, 'label')) row.append(field('label', ins.label, v => { ins.label = v }, commit))
    else attrs.append(button('添加标签', () => { ins.label = ''; commit(true) }))
    const optional = h('input', { type: 'checkbox', checked: ins.optional === true })
    optional.addEventListener('change', () => {
      if (optional.checked) ins.optional = true
      else delete ins.optional
      commit()
    })
    attrs.append(h('label', { class: 'editor-field' }, optional, '缺少指令时可跳过'))
    if (record(ins.args)) {
      const args = ins.args
      for (const [k, v] of Object.entries(args)) {
        const editor = field(k, v, next => { args[k] = next }, commit)
        const hint = h('small', { class: 'editor-param-hint', hidden: true, id: 'hint-' + crypto.randomUUID() })
        hints.set(k, hint)
        for (const input of editor.querySelectorAll('input, textarea, select')) input.setAttribute('aria-describedby', hint.id)
        row.append(editor, hint)
      }
      attrs.append(extraParameter(args, () => commit(true)))
    } else if (ins.args === undefined) {
      attrs.append(button('新建参数对象', () => { ins.args = {}; commit(true) }))
    }
    row.append(attrs)
    return row
  }
  function renderEdges() {
    edges.replaceChildren()
    if (!selected || (graph.edges !== undefined && !Array.isArray(graph.edges))) return
    const list: unknown[] = Array.isArray(graph.edges) ? graph.edges : []
    edges.append(h('header', {}, h('strong', {}, '节点出边'), button('添加连线', () => {
      graph.edges = list
      list.push({ from: selected, id: '', to: '' })
      commit(true)
    })))
    list.forEach((edge, i) => {
      if (!record(edge) || edge.from !== selected) return
      const row = h('div', { class: 'editor-edge' })
      for (const key of ['id', 'to', 'when']) {
        if (key === 'when' && edge.when === undefined) row.append(button('添加条件', () => { edge.when = { flag: '', op: 'set' }; commit(true) }))
        else row.append(field(key, edge[key] ?? '', value => { edge[key] = value }, commit))
      }
      row.append(button('移除连线', () => { list.splice(i, 1); commit(true) }))
      edges.append(row)
    })
  }
  function insertionBoundary(body: unknown[]) {
    const tail = body.at(-1)
    return record(tail) && tail.op === 'core:end' ? body.length - 1 : body.length
  }
  function insert(body: unknown[], t: BlockTemplate, at = insertionBoundary(body)): number | undefined {
    if (activeBody() !== body || !Number.isInteger(at) || at < 0 || at > body.length) return
    const ins = structuredClone(t.instruction)
    if (ins.label) {
      const taken = new Set(body.map(v => record(v) ? v.label : undefined))
      let n = 2
      while (taken.has(ins.label)) ins.label = 'label' + n++
    }
    body.splice(at, 0, ins)
    if (commit(true)) return at
  }
  function drawLibrary(body?: unknown[]) {
    library.replaceChildren()
    palette = control.inspectBlockPalette()
    for (const group of groups) {
      const drawer = h('details', { 'data-group': group }, h('summary', {}, group))
      const tray = h('div', { class: 'editor-tools' })
      const entries = h('div', { class: 'editor-tools' })
      const refresh = () => entries.replaceChildren(...palette.filter(t => t.group === group).map(t => {
        const tile = h('button', { type: 'button', class: 'editor-template', 'data-group': group, disabled: !body,
          title: '拖到脚本插槽，或按空格选中后用方向键放置' }, t.title)
        placement.bind(tile, () => body ? { kind: 'copy', body, template: t, title: t.title } : undefined,
          item => { if (item.kind === 'copy') insert(item.body, item.template) })
        return tile
      }))
      refresh()
      tray.append(entries)
      if (group === '我的积木') {
        tray.append(button('打开扩展工坊', () => {
          workshop.element.open = true
          workshop.element.querySelector('input')?.focus()
        }))
        const op = h('input', { 'aria-label': '自定义指令名', placeholder: '命名空间:指令名' })
        tray.append(op, button('插入自定义指令', () => {
          if (!body) return
          if (!/^[a-z0-9][a-z0-9_.-]{0,63}:[a-z][a-z0-9-]{0,63}$/.test(op.value) || op.value.startsWith('core:')) {
            message.textContent = '请填写扩展的命名空间和指令名。'
            return
          }
          insert(body, { group, title: op.value, instruction: { op: op.value, args: {} } })
        }, !body))
      }
      drawer.append(tray)
      drawer.open = openGroups.has(group)
      drawer.addEventListener('toggle', () => {
        if (!library.contains(drawer)) return
        if (drawer.open && group === '我的积木') {
          palette = control.inspectBlockPalette()
          refresh()
        }
        if (drawer.open) openGroups.add(group)
        else openGroups.delete(group)
      })
      library.append(drawer)
    }
  }
  function refreshLibrary() {
    placement.cancel()
    const node = record(graph.nodes) ? graph.nodes[selected] : undefined
    drawLibrary(record(node) && Array.isArray(node.body) ? node.body : undefined)
  }
  const openGroups = new Set<string>(['对话与选项'])
  function render() {
    exporter.setDraft(graph, false)
    placement.cancel()
    const nodes = record(graph.nodes) ? graph.nodes : {}
    const ids = Object.keys(nodes)
    if (!Object.hasOwn(nodes, selected)) selected = typeof graph.entry === 'string' && ids.includes(graph.entry) ? graph.entry : ids[0] ?? ''
    nodeSelect.replaceChildren(...ids.map(id => h('option', { value: id }, id)))
    nodeSelect.value = selected
    setStart.disabled = !selected || selected === graph.entry
    const node = nodes[selected]
    const body = record(node) && Array.isArray(node.body) ? node.body : undefined
    images.setEditable(!!body)
    images.setBody(body)
    languages.setBody(body)
    drawLibrary(body)
    cards.length = 0
    stackCount.textContent = (body?.length ?? 0) + ' 条积木'
    stack.dataset.empty = String(!body?.length)
    stack.replaceChildren()
    if (body) {
      body.forEach((ins, i) => stack.append(placement.slot(i), card(body, i, ins)))
      stack.append(placement.slot(body.length))
    }
    if (!body?.length) stack.append(h('p', { class: 'editor-stack-empty' }, body ? '把左侧积木拖到这里，拼出故事的第一步。也可以点击积木快速添加。' : '新建节点，或在代码中补全节点的 body 数组。'))
    renderEdges()
    player?.preview()
  }
  code.addEventListener('input', acceptCode)
  nodeSelect.addEventListener('change', () => { selected = nodeSelect.value; render() })
  writeCode()
  render()
  show('blocks')
  const panel = h('details', { class: 'editor-workbench', open: true }, h('summary', {}, '剧情编辑器'),
    h('div', { class: 'editor-bar' }, toolbar, message), h('div', { class: 'editor-content' }, layout, player?.element), projectPanel.element, images.element, languages.element, skins.element, exporter.element, workshop.element, opsPanel.element, telemetryPanel.element)
  let attached = false
  const visibility = () => {
    if (!panel.open || panel.hidden) placement.cancel()
    player?.setActive(attached && panel.open && !panel.hidden)
  }
  panel.addEventListener('toggle', visibility)
  return Object.assign(panel, { setActive(value: boolean) {
    attached = value
    visibility()
    images.setActive(value)
    skins.setActive(value)
    workshop.setActive(value)
    if (value) { projectPanel?.refresh(); player?.refreshEntries(); opsPanel.refreshStatus(); void telemetryPanel.refresh() }
    else { placement.cancel(); projectPanel?.releaseDownload(); exporter.releaseDownload(); languages.releaseDownload(); skins.releaseDownload(); opsPanel.releaseDownload(); telemetryPanel.releaseDownload() }
  } })
}
