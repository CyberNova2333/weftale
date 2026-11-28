// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Text 根插件入口（设计文稿 §18 Text，附录 D Q36／Q49／Q51／Q56／Q67，doc-v1.56.0）。
// 不 import cordis（D5）；lang 表与子集字体经 Asset 的服务取用，章节与剧本图经 ScriptPlay 的服务取得（只经 Cordis）。
// 实现 text:view（含逐字显示与速度）、i18n:runtime、text:shaper@1 内置条目与 registry text:fonts；
// text:style 与两个机制插槽只在契约中声明，不提供（Q49）。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl } from '../../shared/contract-decl'
import { Registry } from '../../shared/registry'
import type { IrText, ScriptGraph, TextRun } from '../../shared/ir'
import { I18nRuntime, type LangHandle, type MissingKeyNotice } from './i18n'
import { claim, paint } from './view'
import { builtinShaper, type Shaper } from './shaper'
import { ChapterFonts, validateFontEntry, type FontEntry } from './fonts'
import type { HostFonts } from '../../shared/host-types'

export { contract }
export type { MissingKeyNotice } from './i18n'
export type { Shaper } from './shaper'
export type { FontEntry } from './fonts'

/** i18n:runtime（Q51）。 */
export interface I18nService {
  language(): string
  setLanguage(tag: string): void
  subscribe(listener: (language: string) => void): () => void
  lookup(key: string): Promise<string | undefined>
  resolve(text: IrText): Promise<TextRun[]>
  notices(): MissingKeyNotice[]
}

export interface RenderOptions {
  /** 逐字显示（Q56、Q67）：cps 为每秒字数，0 即立即显示；signal 中止即显示全文。 */
  reveal?: { cps: number; signal?: AbortSignal }
}

/** text:view（Q51、Q56、Q67）。带 reveal 时在逐字显示完毕（或被中止）后兑现。 */
export interface TextViewService {
  render(text: IrText, container: Element, options?: RenderOptions): Promise<void>
  /** 逐字速度（每秒字数，0–120，0 为立即显示；缺省 40，Q58）。 */
  speed(): number
  setSpeed(cps: number): void
}

export const DEFAULT_SPEED = 40
export const MAX_SPEED = 120

/** 本插件用到的 Asset 与 ScriptPlay 服务形状（只经 Cordis 取得，L2、L3）。 */
type Acquire = (vpath: string, opts: { as: 'json' } | { as: 'font'; variant: { subset: string } }) => Promise<LangHandle>
type Release = (handle: LangHandle) => void
type Exists = (vpath: string) => boolean
interface VmShape { snapshot(): { position: { chapter?: string } } | undefined }
interface FlowShape { chapters(): Array<{ id: string; chapter: { entry: string } }> }
interface GraphsShape { get(id: string): ScriptGraph | undefined }

const implDecl = (name: string): ImplSlotDecl => {
  const d = contract.implSlots.find((s) => s.name === name)
  if (!d) throw new Error(`契约未登记实现位：${name}`)
  return d
}

/** 台词区字体族写成「子集字体, 原有字体族」（Q67）；原有字体族按首次改写前的计算值记下。 */
const originalFamily = new WeakMap<Element, string>()
function applyFamily(container: Element, family: string | undefined): void {
  const el = container as HTMLElement
  if (!el.style) return
  if (!originalFamily.has(container)) originalFamily.set(container, el.ownerDocument.defaultView?.getComputedStyle(el).fontFamily ?? '')
  const original = originalFamily.get(container)!
  if (family) el.style.fontFamily = original ? `"${family}", ${original}` : `"${family}"`
  else el.style.removeProperty('font-family')
}

export const name = 'text'
export const inject = ['kernel:loader', 'asset:acquire', 'asset:release', 'asset:exists', 'platform:host']

/** 临时舞台沿用宿主选定的排版与已登记字体，语言、字体句柄与渲染位置由本次播放独占。 */
export interface TextPresentation {
  shapers: Pick<ImplSlot<Shaper>, 'current'>
  fonts: Pick<Registry<FontEntry>, 'get' | 'ids'>
}
export function apply(ctx: Context, config: { presentation?: TextPresentation } = {}): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const shapers = new ImplSlot<Shaper>(implDecl('text:shaper@1'), auth)
  shapers.registerBuiltin('builtin', builtinShaper)
  ctx.provide('text:shaper@1', shapers)
  ctx.provide('i18n:resolver@1', new ImplSlot<unknown>(implDecl('i18n:resolver@1'), auth))
  const fonts = new Registry<FontEntry>(contract.registries[0]!, auth, { validate: validateFontEntry })
  ctx.provide('text:fonts', fonts)

  const style = config.presentation ?? { shapers, fonts }
  const host = () => ctx.get('platform:host') as { language(): string; fonts(): HostFonts | undefined } | undefined
  let noFontsWarned = false
  const runtime = new I18nRuntime({
    exists: (vpath) => (ctx.get('asset:exists') as Exists)(vpath),
    acquire: (vpath) => (ctx.get('asset:acquire') as Acquire)(vpath, { as: 'json' }),
    release: (handle) => (ctx.get('asset:release') as Release)(handle),
    // 初始语言取宿主报告的界面语言（Q51）；经 platform:host 取用，不直接读浏览器全局（Q83，R4）
    initialLanguage: host()?.language() ?? 'und',
  })
  ctx.on('asset:on-invalidate', (p) => runtime.invalidate(p.vpaths))

  const i18n: I18nService = {
    language: () => runtime.language(),
    setLanguage: (tag) => runtime.setLanguage(tag),
    subscribe: (listener) => runtime.subscribe(listener),
    lookup: (key) => runtime.lookup(key),
    resolve: (text) => runtime.resolve(text),
    notices: () => runtime.notices(),
  }
  ctx.provide('i18n:runtime', i18n)

  // 台词的子集字体（Q67）：在该章第一次渲染台词时取用，换章或换语言时更替
  const chapterFonts = new ChapterFonts({
    chapter: () => {
      const id = (ctx.get('script:vm') as VmShape | undefined)?.snapshot()?.position.chapter
      if (!id) return undefined
      const found = (ctx.get('script:flow') as FlowShape | undefined)?.chapters().find((c) => c.id === id)
      return found ? { id, entry: found.chapter.entry } : undefined
    },
    graph: (id) => (ctx.get('script:graphs') as GraphsShape | undefined)?.get(id),
    // 宿主不支持字体安装（Q83）：不取章节子集字体，只告警一次
    fonts: () => {
      if (!host()?.fonts()) {
        if (!noFontsWarned) console.warn('[text] 当前宿主不支持安装字体，台词照常用原有字体显示')
        noFontsWarned = true
        return []
      }
      return style.fonts.ids().map((id) => style.fonts.get(id)).filter((f): f is FontEntry => f !== undefined)
    },
    language: () => runtime.language(),
    resolve: (text) => runtime.resolve(text),
    acquire: async (vpath, chars) => {
      const handle = await (ctx.get('asset:acquire') as Acquire)(vpath, { as: 'font', variant: { subset: chars } })
      // 卸载时 Asset 可能已先撤下服务；句柄会随本插件的 effect 由 Asset 自行收回
      return { face: handle.value as FontFace, release: () => (ctx.get('asset:release') as Release | undefined)?.(handle) }
    },
    install: (face) => host()?.fonts()?.add(face),
    uninstall: (face) => host()?.fonts()?.delete(face),
    warn: (message) => console.warn(`[text] ${message}`),
  })
  ctx.effect(() => () => chapterFonts.dispose())

  let speed = DEFAULT_SPEED
  const view: TextViewService = {
    async render(text, container, options) {
      if (typeof container?.replaceChildren !== 'function') throw new Error('text:view 需要一个容器元素')
      const reveal = options?.reveal
      if (reveal !== undefined && !(typeof reveal.cps === 'number' && Number.isFinite(reveal.cps) && reveal.cps >= 0)) throw new Error('reveal.cps 须为非负数')
      const current = claim(container)
      const [runs, family] = await Promise.all([runtime.resolve(text), chapterFonts.family()])
      if (!current()) return
      applyFamily(container, family)
      paint(container, runs)
      const shaper = style.shapers.current()?.impl
      if (reveal && reveal.cps > 0 && shaper) await shaper.reveal(container, runs, { cps: reveal.cps, ...(reveal.signal ? { signal: reveal.signal } : {}) })
    },
    speed: () => speed,
    setSpeed(cps) {
      if (typeof cps !== 'number' || !Number.isFinite(cps) || cps < 0 || cps > MAX_SPEED) throw new Error(`逐字速度须在 0–${MAX_SPEED} 之间`)
      speed = cps
    },
  }
  ctx.provide('text:view', view)
}
