// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorControl, Draft } from '../core/author/index'
import type { PlaybackSource } from '../core/scriptplay/index'
import { chapterCycle, orderChapters, type Chapter } from '../core/scriptplay/chapters'
import { validateIr, type Edge, type ScriptGraph } from '../shared/ir'
import { record } from './editor-fields'

export interface Catalog {
  graph(id: string): ScriptGraph | undefined
  chapters(): Map<string, Chapter>
}

export interface EditorMediaSource { readonly path: string; readonly blob: Blob; readonly hash: string }
export type EditorImageSource = EditorMediaSource
export interface EditorLanguages {
  readonly files: ReadonlyMap<string, Blob>
  language(): string
  subscribe(listener: (tag: string) => void): () => void
}
export interface EditorProgram extends PlaybackSource {
  start: string
  chapter?: string
  namespace: string
  flagNamespaces?: readonly string[]
  image?: EditorImageSource
  media?: ReadonlyMap<string, EditorMediaSource>
  languages?: EditorLanguages
}

/** 预览只取选中节点与其出边；未完成的入口、别的节点及连线均不参与。 */
export function nodeProgram(draft: Draft, node: string): EditorProgram {
  if (!record(draft.nodes) || !Object.hasOwn(draft.nodes, node)) throw new Error('选择一个节点即可预览。')
  const value = draft.nodes[node]
  if (!record(value) || !Array.isArray(value.body)) throw new Error('节点 ' + node + ' 缺少 body 数组。')
  const id = typeof draft.id === 'string' ? draft.id : 'draft:story'
  const graph: ScriptGraph = { id, ir: String(draft.ir ?? ''), entry: node,
    nodes: { [node]: { body: structuredClone(value.body) } },
    edges: Array.isArray(draft.edges) ? structuredClone(draft.edges.filter(e => record(e) && e.from === node)) as Edge[] : [],
  }
  return { start: id, namespace: id.split(':')[0]!, graph: key => key === id ? graph : undefined, singleNode: true, chapters: new Map() }
}

/** 完整试玩固定启动时的剧图与章节；实际选边、判定条件、章节衔接均交回正式播放器。 */
export function playtestProgram(control: AuthorControl, catalog: Catalog, chapter?: string): EditorProgram {
  const draft = control.snapshot()
  if (!draft) throw new Error('尚未载入剧本。')
  control.checkIrCompatibility(draft.ir)
  const check = control.validate()
  if (!check.ok) throw new Error(String(draft.id ?? '当前图') + ' · ' + check.detail)
  const graph = draft as unknown as ScriptGraph
  const chapters = chapter ? catalog.chapters() : new Map<string, Chapter>()
  const graphs = new Map<string, ScriptGraph>([[graph.id, graph]])
  function read(id: string) {
    if (!graphs.has(id)) {
      const g = catalog.graph(id)
      if (g) graphs.set(id, g)
    }
    return graphs.get(id)
  }
  const pending = new Set([graph.id])
  if (chapter) {
    if (!chapters.has(chapter)) throw new Error('找不到章节 ' + chapter)
    if (chapterCycle(chapters)) throw new Error('章节顺序成环：' + orderChapters(chapters).hidden.join('、'))
    const { order, hidden } = orderChapters(chapters)
    if (hidden.includes(chapter)) throw new Error('章节 ' + chapter + ' 的排序锚点缺失。')
    for (const id of order.slice(order.indexOf(chapter))) {
      const entry = chapters.get(id)!.entry
      if (!read(entry)) throw new Error('章节 ' + id + ' 找不到入口图 ' + entry)
      pending.add(entry)
    }
  }
  // 遍历 Set 时会继续访问新加入的图，同一张图只检查一次，包括合法的跨图环。
  for (const id of pending) {
    const g = read(id)
    if (!g) throw new Error('找不到剧图 ' + id)
    if (id !== graph.id) {
      control.checkIrCompatibility(g.ir)
      const validation = validateIr(g)
      if (!validation.ok) throw new Error(id + ' · ' + validation.detail)
    }
    for (const edge of g.edges) {
      const split = edge.to.indexOf('#')
      if (split < 0) continue
      const target = edge.to.slice(0, split)
      const next = read(target)
      if (!next || !Object.hasOwn(next.nodes, edge.to.slice(split + 1))) {
        throw new Error(id + '#' + edge.from + ' 的连线 ' + (edge.id ?? '') + ' 找不到目标 ' + edge.to)
      }
      pending.add(target)
    }
  }
  return { start: graph.id, chapter, namespace: graph.id.split(':')[0]!, graph: id => graphs.get(id), chapters, singleNode: false }
}
