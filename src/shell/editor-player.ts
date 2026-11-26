// SPDX-License-Identifier: AGPL-3.0-only
import type { EditorPlayback } from '../boot/editor-playback'
import type { AuthorControl, Draft } from '../core/author/index'
import { h } from '../shared/dom'
import { button } from './editor-fields'
import { nodeProgram, playtestProgram, type EditorProgram } from './editor-program'

export function createEditorPlayer(control: AuthorControl, playback: EditorPlayback, selection: () => { graph: Draft; selected: string }) {
  const title = h('h3', {}, '节点预览')
  const status = h('output', { 'aria-live': 'polite' })
  const issues = h('ul', { class: 'editor-play-issues', 'aria-label': '播放提示' })
  const viewport = h('div', { class: 'editor-viewport' })
  const entry = h('select', { 'aria-label': '试玩入口' })
  let active = false
  let testing = false
  let invalid = false
  let session: AbortController | undefined
  function stop() {
    session?.abort()
    session = undefined
    viewport.replaceChildren()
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
      const program = build()
      status.textContent = program.singleNode ? '当前节点 · ' + program.graph(program.start)!.entry : '正在试玩'
      const seed = crypto.getRandomValues(new Uint32Array(1))[0]!
      const result = await playback.play(program, surface, playing.signal, report, seed)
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
    if (!active || testing) return
    const { graph, selected } = selection()
    void run(() => nodeProgram(graph, selected))
  }
  function toggle(on: boolean) {
    testing = on
    title.textContent = on ? '完整试玩' : '节点预览'
    start.hidden = on
    entry.hidden = on
    exit.hidden = !on
    replay.hidden = on
  }
  const replay = button('重播节点', preview)
  const start = button('完整试玩', () => {
    if (invalid || !active) return
    let program: EditorProgram
    try { program = playtestProgram(control, playback, entry.value || undefined) }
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
      ...[...playback.chapters().keys()].map(id => h('option', { value: id }, '章节 · ' + id)))
    if ([...entry.options].some(option => option.value === last)) entry.value = last
  }
  entry.addEventListener('focus', entries)
  const element = h('section', { class: 'editor-player', 'aria-label': '剧本播放' },
    h('header', {}, title, replay), viewport, status, issues, h('div', { class: 'editor-tools' }, entry, start, exit))
  return {
    element,
    preview,
    setInvalid(value: boolean) { invalid = value; start.disabled = value },
    setActive(value: boolean) {
      if (active === value) return
      active = value
      if (active) { entries(); preview() }
      else { stop(); toggle(false) }
    },
  }
}
