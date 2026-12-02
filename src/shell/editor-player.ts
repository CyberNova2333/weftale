// SPDX-License-Identifier: AGPL-3.0-only
import type { ResolveBlock } from '../core/author/node-view'
import type { EditorPlayback } from '../boot/editor-playback'
import type { AuthorControl, Draft } from '../core/author/index'
import { h } from '../shared/dom'
import { button } from './editor-fields'
import type { Catalog, EditorProgram, EditorImageSource, EditorMediaSource, EditorLanguages } from './editor-program'
import { nodeProgram, playtestProgram } from './editor-program'

export function createEditorPlayer(
  control: AuthorControl,
  playback: EditorPlayback,
  selection: () => {
    graph: Draft
    selected: string
    image?: EditorImageSource
    media?: ReadonlyMap<string, EditorMediaSource>
    languages?: EditorLanguages
    catalog?: Catalog
    flagNamespaces?: readonly string[]
  },
  showBlocks: (resolve?: ResolveBlock, report?: (message: string) => void) => void,
  refreshLibrary: () => void,
) {
  const title = h('h3', {}, '节点预览')
  const status = h('output', { 'aria-live': 'polite' })
  const issues = h('ul', { class: 'editor-play-issues', 'aria-label': '播放提示' })
  const viewport = h('div', { class: 'editor-viewport' })
  const entry = h('select', { 'aria-label': '试玩入口' })
  let active = false
  let testing = false
  let invalid = false
  let session: AbortController | undefined
  let description: AbortController | undefined
  let unsubscribe: (() => void) | undefined
  function stop() {
    description?.abort()
    description = undefined
    session?.abort()
    session = undefined
    viewport.replaceChildren()
    showBlocks()
  }
  async function run(build: () => EditorProgram) {
    stop()
    const playing = session = new AbortController()
    const surface = h('div', { class: 'playback-stage editor-stage' })
    viewport.replaceChildren(surface)
    issues.replaceChildren()
    const seen = new Set<string>()
    function report(message: string) {
      if (playing.signal.aborted || seen.has(message)) return
      seen.add(message)
      issues.append(h('li', {}, message))
    }
    try {
      const { image, media, languages, flagNamespaces } = selection()
      const built = build()
      const mergedNamespaces = flagNamespaces?.length || built.flagNamespaces?.length
        ? [...new Set([...(built.flagNamespaces ?? []), ...(flagNamespaces ?? [])])]
        : undefined
      const program = { ...built, image, media, languages, ...(mergedNamespaces?.length ? { flagNamespaces: mergedNamespaces } : {}) }
      status.textContent = program.singleNode ? '当前节点 · ' + program.graph(program.start)!.entry : '正在试玩'
      const seed = crypto.getRandomValues(new Uint32Array(1))[0]!
      const result = await playback.play(program, surface, playing.signal, report, seed,
        resolve => { if (!playing.signal.aborted) showBlocks(resolve, report) })
      if (playing.signal.aborted) return
      const where = result.at.graph + '#' + result.at.node
      if (result.status === 'ended') status.textContent = (program.singleNode ? '节点预览结束 · ' : '试玩结束 · ') + where
      else if (result.status === 'error' || result.status === 'halted') {
        status.textContent = where + ' 第 ' + (result.at.pc + 1) + ' 条 · ' + (result.status === 'error' ? result.detail : '当前播放器未装载指令 ' + result.op)
      }
    } catch (e) {
      if (!playing.signal.aborted) status.textContent = e instanceof Error ? e.message : String(e)
    }
  }
  function preview() {
    if (!active) return
    const { graph, selected } = selection()
    if (!testing) { void run(() => nodeProgram(graph, selected)); return }
    // 试玩继续按启动时的剧本播放。编辑当前积木只刷新它的说明，不重启试玩或占用其舞台。
    description?.abort()
    const pending = description = new AbortController()
    const report = (text: string) => {
      if (!pending.signal.aborted && ![...issues.children].some(item => item.textContent === text)) issues.append(h('li', {}, text))
    }
    const describe = async () => {
      try {
        await playback.describe(nodeProgram(graph, selected), pending.signal, report,
          resolve => { if (!pending.signal.aborted) showBlocks(resolve, report) })
      } catch (error) {
        if (!pending.signal.aborted) { showBlocks(); report(error instanceof Error ? error.message : String(error)) }
      }
    }
    void describe()
  }
  function toggle(on: boolean) {
    testing = on
    title.textContent = on ? '完整试玩' : '节点预览'
    start.hidden = on
    entry.hidden = on
    exit.hidden = !on
    replay.hidden = on
  }
  function mergedCatalog(): Catalog {
    const projectCatalog = selection().catalog
    return {
      graph: (id) => projectCatalog?.graph(id) ?? playback.graph(id),
      chapters: () => {
        const merged = new Map(playback.chapters())
        if (projectCatalog) for (const [id, ch] of projectCatalog.chapters()) merged.set(id, ch)
        return merged
      },
    }
  }
  const replay = button('重播节点', preview)
  const start = button('完整试玩', () => {
    if (invalid || !active) return
    let program: EditorProgram
    try {
      const { flagNamespaces } = selection()
      program = playtestProgram(control, mergedCatalog(), entry.value || undefined)
      if (flagNamespaces?.length) program = { ...program, flagNamespaces: [...flagNamespaces] }
    }
    catch (e) {
      issues.replaceChildren(h('li', {}, e instanceof Error ? e.message : String(e)))
      return
    }
    toggle(true)
    void run(() => program)
    exit.focus()
  })
  const exit = button('退出试玩', () => {
    toggle(false)
    preview()
    start.focus()
  })
  exit.hidden = true
  function entries() {
    const last = entry.value
    entry.replaceChildren(h('option', { value: '' }, '当前剧图入口'),
      ...[...mergedCatalog().chapters().keys()].map(id => h('option', { value: id }, '章节 · ' + id)))
    if ([...entry.options].some(option => option.value === last)) entry.value = last
  }
  entry.addEventListener('focus', entries)
  const element = h('section', { class: 'editor-player', 'aria-label': '剧本播放' },
    h('header', {}, title, replay), viewport, status, issues, h('div', { class: 'editor-tools' }, entry, start, exit))
  return {
    element,
    preview,
    refreshEntries: entries,
    setInvalid(value: boolean) { invalid = value; start.disabled = value },
    setActive(value: boolean) {
      if (active === value) return
      active = value
      unsubscribe?.()
      unsubscribe = undefined
      if (active) {
        unsubscribe = playback.subscribeExtensions(() => {
          refreshLibrary()
          toggle(false)
          preview()
        })
        refreshLibrary()
        entries()
        preview()
      } else { stop(); toggle(false) }
    },
  }
}
