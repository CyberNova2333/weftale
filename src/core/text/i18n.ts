// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// i18n 运行时（设计文稿 §18 Text，附录 D Q36／Q51，doc-v1.25.1）。
// lang 表：资源包 assets/<ns>/lang/<语言标签>.json，扁平「键 → 文本」；经 Asset 取用，不另读包。
// 查表按语言标签逐级去掉末尾子标签回退；查不到即原样显示 <ns>:<键> 并记降级记录，剧本照常推进。

import type { IrText, SemanticColor, TextRun } from '../../shared/ir'
import { pushBounded } from '../../shared/records'

const TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/
const NS = /^[a-z0-9][a-z0-9_.-]{0,63}$/
const COLORS: readonly SemanticColor[] = ['accent', 'success', 'warning', 'danger', 'neutral']

export interface LangHandle {
  readonly vpath: string
  readonly value: unknown
}

/** i18n 运行时用到的 Asset 服务（只经 Cordis 取得，不 import Asset，L2、L3）。 */
export interface I18nDeps {
  exists(vpath: string): boolean
  acquire(vpath: string): Promise<LangHandle>
  release(handle: LangHandle): void
  initialLanguage: string
}

export interface MissingKeyNotice {
  key: string
  language: string
  at: number
}

/** zh-Hans-CN → [zh-Hans-CN, zh-Hans, zh]（Q51）。 */
export function languageChain(tag: string): string[] {
  const parts = tag.split('-')
  return parts.map((_, i) => parts.slice(0, parts.length - i).join('-'))
}

export const isLanguageTag = (tag: unknown): tag is string => typeof tag === 'string' && TAG.test(tag)

/** 拆 <ns>:<键>；不合规返回 undefined。 */
export function splitKey(key: unknown): { ns: string; name: string } | undefined {
  if (typeof key !== 'string') return undefined
  const i = key.indexOf(':')
  if (i <= 0 || i === key.length - 1) return undefined
  const ns = key.slice(0, i)
  return NS.test(ns) ? { ns, name: key.slice(i + 1) } : undefined
}

type Table = Readonly<Record<string, string>>

const isTable = (v: unknown): v is Table =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string')

/** 只保留合规的文本段字段：bold 只取 true，color 只取五个语义色名。 */
/** 文本段只认自身字段（复核审计报告 P2-40）：原型链上继承来的 text／bold／color 不算。 */
function cleanRun(run: unknown): TextRun | undefined {
  if (typeof run !== 'object' || run === null || !Object.hasOwn(run, 'text')) return undefined
  const r = run as TextRun
  if (typeof r.text !== 'string') return undefined
  const out: TextRun = { text: r.text }
  if (Object.hasOwn(r, 'bold') && r.bold === true) out.bold = true
  if (Object.hasOwn(r, 'color') && r.color !== undefined && COLORS.includes(r.color)) out.color = r.color
  return out
}

export class I18nRuntime {
  #language: string
  readonly #tables = new Map<string, Promise<{ table: Table; handle: LangHandle } | undefined>>()
  readonly #listeners = new Set<(language: string) => void>()
  readonly #notices: MissingKeyNotice[] = []

  constructor(private readonly deps: I18nDeps) {
    this.#language = isLanguageTag(deps.initialLanguage) ? deps.initialLanguage : 'und'
  }

  language(): string {
    return this.#language
  }

  setLanguage(tag: string): void {
    if (!isLanguageTag(tag)) throw new Error(`不是合法的语言标签：${String(tag)}`)
    if (tag === this.#language) return
    this.#language = tag
    this.#dropAll()
    for (const l of [...this.#listeners]) {
      try {
        l(tag)
      } catch {
        // 订阅者的错误不影响切换
      }
    }
  }

  subscribe(listener: (language: string) => void): () => void {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }

  async lookup(key: string): Promise<string | undefined> {
    const k = splitKey(key)
    if (!k) return undefined
    // 等表期间切换了语言：旧语言的结果作废，按新语言重查（复核审计报告 P2-35）
    for (;;) {
      const language = this.#language
      let found: string | undefined
      let stale = false
      for (const tag of languageChain(language)) {
        const table = (await this.#table(k.ns, tag))?.table
        if (this.#language !== language) {
          stale = true
          break
        }
        if (table && Object.hasOwn(table, k.name)) {
          found = table[k.name]
          break
        }
      }
      if (!stale) return found
    }
  }

  async resolve(text: IrText): Promise<TextRun[]> {
    if (typeof text === 'string') return [{ text }]
    if (Array.isArray(text)) return text.map(cleanRun).filter((r): r is TextRun => r !== undefined)
    const key = String((text as { key?: unknown } | null)?.key)
    const found = await this.lookup(key)
    if (found !== undefined) return [{ text: found }]
    // 同一语言下同一个缺键只记一次，总数只留最近 RECORD_LIMIT 条（漏洞审计报告 P3-05）
    if (!this.#notices.some((n) => n.key === key && n.language === this.#language)) pushBounded(this.#notices, { key, language: this.#language, at: Date.now() })
    return [{ text: key }]
  }

  notices(): MissingKeyNotice[] {
    return this.#notices.map((n) => ({ ...n }))
  }

  /** asset:on-invalidate：命中的表释放句柄，下次查表重新取用。 */
  invalidate(vpaths: readonly string[]): void {
    const hit = new Set(vpaths)
    for (const [vpath, pending] of this.#tables) {
      if (!hit.has(vpath)) continue
      this.#tables.delete(vpath)
      void pending.then((t) => t && this.deps.release(t.handle), () => undefined)
    }
  }

  #dropAll(): void {
    this.invalidate([...this.#tables.keys()])
  }

  /** 查不到的表不缓存：新装资源包首次提供该路径时不会有失效通知（只遮住已有路径才有）。 */
  #table(ns: string, tag: string): Promise<{ table: Table; handle: LangHandle } | undefined> {
    const vpath = `assets/${ns}/lang/${tag}.json`
    const cached = this.#tables.get(vpath)
    if (cached) return cached
    if (!this.deps.exists(vpath)) return Promise.resolve(undefined)
    const pending = this.deps.acquire(vpath).then(
      (handle) => {
        if (isTable(handle.value)) return { table: handle.value, handle }
        this.deps.release(handle)
        return undefined
      },
      () => undefined,
    )
    this.#tables.set(vpath, pending)
    // 不是合规的表或取用失败：不留缓存，下次重试
    void pending.then((t) => {
      if (!t && this.#tables.get(vpath) === pending) this.#tables.delete(vpath)
    })
    return pending
  }
}
