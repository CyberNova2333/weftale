// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 台词的子集字体（设计文稿附录 D Q55 G2、Q56、Q67，doc-v1.56.0）。
// 字体来自数据包登记的 registry text:fonts（条目 { asset, languages? }），按当前语言取第一个匹配的条目；没有条目即不装。
// 「章节开始」：script:flow 开始播放一章（含读档后续播的那一章）——这里在该章第一次渲染台词时察觉章节变化。
// 本章字符：入口剧本图及其跨图出边可达的所有剧本图里的台词、说话人、选项与提示文本，按当前语言取词后去重。
// 取用失败只告警，台词照常用原有字体显示。

import type { IrText, ScriptGraph, TextRun } from '../../shared/ir'
import { isVpath } from '../../shared/paths'

export interface FontEntry {
  readonly asset: string
  readonly languages?: readonly string[]
}


/** registry text:fonts 的条目校验。 */
export function validateFontEntry(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return '字体条目须为对象'
  const v = value as Record<string, unknown>
  for (const k of Object.keys(v)) if (k !== 'asset' && k !== 'languages') return `字体条目含未知字段：${k}`
  // 与 Asset 同一份 VPath 判定：旧正则末段为 \S，放过了 .. 段
  if (!isVpath(v.asset)) return '字体条目的 asset 须为虚拟路径'
  if (v.languages !== undefined && (!Array.isArray(v.languages) || v.languages.some((l) => typeof l !== 'string' || !/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(l)))) {
    return '字体条目的 languages 须为语言标签数组'
  }
  return undefined
}

/** 语言匹配：条目没写 languages 即通用；否则当前语言等于某个标签，或以「标签-」开头。 */
export function matches(entry: FontEntry, language: string): boolean {
  if (!entry.languages) return true
  const lang = language.toLowerCase()
  return entry.languages.some((l) => lang === l.toLowerCase() || lang.startsWith(`${l.toLowerCase()}-`))
}

interface Face { readonly family: string }

export interface ChapterFontDeps {
  /** 当前所在章节与其入口剧本图；不在章节里播放时为 undefined。 */
  chapter(): { id: string; entry: string } | undefined
  graph(id: string): ScriptGraph | undefined
  fonts(): readonly FontEntry[]
  language(): string
  resolve(text: IrText): Promise<TextRun[]>
  acquire(vpath: string, chars: string): Promise<{ face: Face; release(): void }>
  install(face: Face): void
  uninstall(face: Face): void
  warn(message: string): void
}

/** 收集本章字符：入口图及跨图出边可达的剧本图。 */
export async function chapterChars(entry: string, graph: (id: string) => ScriptGraph | undefined, resolve: (t: IrText) => Promise<TextRun[]>): Promise<string> {
  const texts: IrText[] = []
  const seen = new Set<string>()
  const queue = [entry]
  while (queue.length > 0) {
    const id = queue.shift()!
    if (seen.has(id)) continue
    seen.add(id)
    const g = graph(id)
    if (!g) continue
    for (const node of Object.values(g.nodes)) {
      for (const ins of node.body) {
        const a = (ins.args ?? {}) as Record<string, unknown>
        if (ins.op === 'core:say') {
          if (a.speaker !== undefined && a.speaker !== null) texts.push(a.speaker as IrText)
          if (a.text !== undefined) texts.push(a.text as IrText)
        } else if (ins.op === 'core:choice') {
          if (a.prompt !== undefined) texts.push(a.prompt as IrText)
          for (const o of (a.options as Array<{ text?: IrText }> | undefined) ?? []) if (o.text !== undefined) texts.push(o.text)
        }
      }
    }
    for (const e of g.edges) {
      if (e.unmetText !== undefined) texts.push(e.unmetText)
      const hash = e.to.indexOf('#')
      if (hash > 0) queue.push(e.to.slice(0, hash))
    }
  }
  const chars = new Set<string>()
  for (const t of texts) {
    for (const run of await resolve(t)) for (const c of run.text) if (c !== '\n') chars.add(c)
  }
  return [...chars].sort((x, y) => x.codePointAt(0)! - y.codePointAt(0)!).join('')
}

export class ChapterFonts {
  #key: string | undefined
  #pending: Promise<string | undefined> | undefined
  #current: { face: Face; release(): void } | undefined

  constructor(private readonly deps: ChapterFontDeps) {}

  /** 当前章节、当前语言的子集字体 family；没有章节、没有字体条目或取用失败时为 undefined。 */
  family(): Promise<string | undefined> {
    const chapter = this.deps.chapter()
    const language = this.deps.language()
    const entry = this.deps.fonts().find((f) => matches(f, language))
    const key = chapter && entry ? `${chapter.id}|${language}|${entry.asset}` : undefined
    if (key === this.#key && this.#pending) return this.#pending
    this.#key = key
    this.#pending = key === undefined ? this.#swap(undefined).then(() => undefined) : this.#load(chapter!, entry!, key)
    return this.#pending
  }

  dispose(): void {
    this.#key = undefined
    this.#pending = undefined
    void this.#swap(undefined)
  }

  async #load(chapter: { id: string; entry: string }, entry: FontEntry, key: string): Promise<string | undefined> {
    try {
      const chars = await chapterChars(chapter.entry, (id) => this.deps.graph(id), (t) => this.deps.resolve(t))
      if (chars === '') {
        if (this.#key === key) await this.#swap(undefined)
        return undefined
      }
      const next = await this.deps.acquire(entry.asset, chars)
      if (this.#key !== key) {
        next.release()
        return undefined
      }
      await this.#swap(next)
      return next.face.family
    } catch (error) {
      this.deps.warn(`台词子集字体取用失败，改用原有字体：${entry.asset}（${String((error as Error)?.message ?? error)}）`)
      // 换字体失败时保留上一章的字体：#swap 先装新的再撤旧的，装新的抛错时在这里清空，会白白撤掉契约承诺的可用回退
      if (this.#key === key && !this.#current) await this.#swap(undefined)
      return undefined
    }
  }

  /** 换章或换语言：装入新的、撤下上一章的。 */
  async #swap(next: { face: Face; release(): void } | undefined): Promise<void> {
    const prev = this.#current
    if (next) {
      try {
        this.deps.install(next.face)
      } catch (error) {
        try { next.release() } catch (releaseError) {
          this.deps.warn(`安装字体失败后释放新字体也失败：${String((releaseError as Error)?.message ?? releaseError)}`)
        }
        throw error
      }
    }
    this.#current = next
    if (prev) {
      try { this.deps.uninstall(prev.face) } catch (error) { this.deps.warn(`卸载旧字体失败：${String((error as Error)?.message ?? error)}`) }
      try { prev.release() } catch (error) { this.deps.warn(`释放旧字体失败：${String((error as Error)?.message ?? error)}`) }
    }
  }
}
