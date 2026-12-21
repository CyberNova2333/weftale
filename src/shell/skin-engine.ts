// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 皮肤引擎（设计文稿附录 D Q73、Q74、Q85、Q87、Q88）：把用户选的 ui:skins 条目套到内置界面上。
// - tokens.json：白名单内的设计变量，写成根元素上的 CSS 变量；
// - slices.json：逐控件九宫格，图片经 Asset 以 texture 取用、转 blob: 地址作 border-image；按 Q87 取最具体的一项；
//   贴图叠在控件原有的底色上（半透明贴图因而随深浅主题变化，内置默认皮肤即按此设计）；要去掉底色由 controls.json 的 background 显式写；
// - controls.json：逐控件的位置、大小、材质、外观、层级，按 Q87 逐级叠加；交互控件补 Q88 的透明可点区域、不透明度不低于 0.6；
//   位置按锚点＋偏移算出、夹回所在容器（列表项不接受位置，Q87）。
// 规则一律经 CSSOM 的 setProperty 写进本引擎自己的样式表：值只来自已校验的数值、颜色与本引擎生成的 blob: 地址，
// 选择器只由合法皮肤名拼成，不拼接任何皮肤文件原文。不合格的项逐项拒绝并记降级，其余照常生效；切换或撤下即全部撤回。
// 焦点框、交互与键盘顺序不随皮肤改变（焦点框样式不在可写属性之内）。信任页等安全关键界面不读皮肤（SUI1–SUI3）。
import { parseControls, parseSlices, parseThemedTokens, resolveControl, skinFallbacks, type SkinControl, type SkinEntry, type SkinSlice, type ThemedTokens } from '../shared/skin'
import { colorAlpha, controlDeclarations, HIT_AREA, HIT_HOST, isSensitiveSkinName, MIN_SENSITIVE_OPACITY, placeControl, placementFor } from '../shared/skin-style'
import { SKIN_NAMES, type SkinNameEntry } from '../shared/skin-names'

/** 状态 → 选择器后缀（内置界面按这里标出状态，Q74 的六种）。 */
export const STATE_SELECTORS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  hover: [':hover'],
  pressed: [':active'],
  disabled: [':disabled', '[aria-disabled="true"]'],
  active: ['.active', '[aria-current="true"]', '[aria-pressed="true"]'],
  checked: [':checked', '[aria-checked="true"]', ':has(> input:checked)'],
  playing: ['[data-state~="playing"]', '.playing'],
})

interface Handle { readonly value: unknown }
export interface SkinEngineDeps {
  /** 取 ui:skins 的全部条目。 */
  entries(): SkinEntry[]
  acquire(vpath: string, as: 'json' | 'texture'): Promise<Handle>
  release(handle: Handle): void
  /** 一条降级记录（不合格的项逐项记，Q85）。 */
  degrade(note: string): void
  /** 样式表与 CSS 变量挂在哪个文档上（缺省当前文档）。 */
  document?: Document
}

export interface SkinEngine {
  /** 套用某个皮肤（按条目名）；undefined 即撤下、回到内置样式。找不到该名字的条目也回到内置样式。 */
  apply(name: string | undefined): Promise<void>
  current(): string | undefined
  /** 按当前容器尺寸与横竖屏重算位置（容器尺寸变化、界面重画之后调用）。 */
  place(): void
  dispose(): void
}

const isInteractive = (entry: SkinNameEntry | undefined) => entry !== undefined && (entry.kind === 'control' || (entry.kind === 'list' && (entry.states.includes('hover') || entry.states.includes('pressed'))))

/** 一张 ImageBitmap 转成 blob: 地址（Q74）。 */
async function bitmapUrl(bitmap: ImageBitmap): Promise<string> {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }))
}

export function createSkinEngine(deps: SkinEngineDeps): SkinEngine {
  const doc = deps.document ?? document
  const root = doc.documentElement
  let current: string | undefined
  let generation = 0
  let style: HTMLStyleElement | undefined
  let urls: string[] = []
  let controls: Readonly<Record<string, SkinControl>> = {}
  let placed: HTMLElement[] = []
  /** 为放置控件而临时设成定位容器的父元素，撤下时还原。 */
  let anchored: HTMLElement[] = []
  const unplace = () => {
    for (const el of placed) for (const prop of ['position', 'left', 'top']) el.style.removeProperty(prop)
    placed = []
    for (const el of anchored) el.style.removeProperty('position')
    anchored = []
  }

  function clear() {
    style?.remove()
    style = undefined
    for (const url of urls) URL.revokeObjectURL(url)
    urls = []
    controls = {}
    unplace()
  }

  /** 选择器：内置界面的元素按 data-skin 精确匹配；滑块拇指按 data-skin-thumb 找到轨道上的伪元素。 */
  function selectors(name: string, state: string | undefined): string[] {
    const suffixes = state ? STATE_SELECTORS[state] ?? [] : ['']
    const thumb = name.startsWith('settings.range.thumb.')
    return suffixes.map((s) => thumb
      ? `[data-skin-thumb="${name}"]${s}::-webkit-slider-thumb`
      : `[data-skin="${name}"]${s}`)
  }

  function rule(sheet: CSSStyleSheet, selector: string, declarations: Record<string, string>, important = false) {
    if (Object.keys(declarations).length === 0) return
    let index: number
    try {
      index = sheet.insertRule(`${selector} {}`, sheet.cssRules.length)
    } catch {
      return // 浏览器不认识的选择器（如不支持 :has 的旧内核）：该条不套用
    }
    const target = (sheet.cssRules[index] as CSSStyleRule).style
    for (const [prop, value] of Object.entries(declarations)) target.setProperty(prop, value, important ? 'important' : '')
  }

  async function loadJson(vpath: string | undefined): Promise<unknown> {
    if (!vpath) return undefined
    const handle = await deps.acquire(vpath, 'json')
    try {
      return handle.value
    } finally {
      deps.release(handle)
    }
  }

  async function image(vpath: string, cache: Map<string, string | undefined>, mine: number, collected: string[]): Promise<string | undefined> {
    if (cache.has(vpath)) return cache.get(vpath)
    let url: string | undefined
    try {
      const handle = await deps.acquire(vpath, 'texture')
      try {
        if (mine !== generation) return undefined
        url = await bitmapUrl(handle.value as ImageBitmap)
        if (mine !== generation) {
          URL.revokeObjectURL(url)
          url = undefined
          return undefined
        }
        collected.push(url)
      } finally {
        deps.release(handle)
      }
    } catch (error) {
      if (mine === generation) deps.degrade(`皮肤图片未能取用：${vpath}（${error instanceof Error ? error.message : String(error)}）`)
    }
    cache.set(vpath, url)
    return url
  }

  async function apply(name: string | undefined): Promise<void> {
    const mine = ++generation
    const entry = name === undefined ? undefined : deps.entries().find((e) => e.name === name)
    if (name !== undefined && !entry) deps.degrade(`没有名为「${name}」的皮肤，回到内置样式`)
    if (!entry) {
      clear()
      current = undefined
      return
    }
    // 先把三份文件取齐、校验好，再一次性换上，换皮中途不出现半套样式
    const report = (file: string, rejected: readonly string[]) => { for (const r of rejected) deps.degrade(`皮肤「${entry.name}」${file}：${r}`) }
    let tokenValues: ThemedTokens = { light: {}, dark: {} }
    let sliceValues: Record<string, SkinSlice> = {}
    let controlValues: Record<string, SkinControl> = {}
    try {
      const [t, s, c] = await Promise.all([loadJson(entry.tokens), loadJson(entry.slices), loadJson(entry.controls)])
      if (mine !== generation) return
      if (t !== undefined) { const p = parseThemedTokens(t); report('tokens.json', p.rejected); tokenValues = p.value }
      if (s !== undefined) { const p = parseSlices(s); report('slices.json', p.rejected); sliceValues = p.value }
      if (c !== undefined) { const p = parseControls(c); report('controls.json', p.rejected); controlValues = p.value }
    } catch (error) {
      if (mine !== generation) return
      deps.degrade(`皮肤「${entry.name}」未能读取：${error instanceof Error ? error.message : String(error)}；回到内置样式`)
      clear()
      current = undefined
      return
    }
    const cache = new Map<string, string | undefined>()
    const images = new Set<string>([...Object.values(sliceValues).map((s) => s.image), ...Object.values(controlValues).flatMap((c) => [c.fill?.image, c.icon].filter((v): v is string => !!v))])
    const collected: string[] = []
    await Promise.all([...images].map((vpath) => image(vpath, cache, mine, collected)))
    if (mine !== generation) {
      for (const url of collected) URL.revokeObjectURL(url)
      return
    }
    clear()
    urls = collected
    current = entry.name
    controls = controlValues

    style = doc.createElement('style')
    style.dataset.advSkin = entry.name
    doc.head.append(style)
    const sheet = style.sheet!
    // 设计变量按主题各写一套（Q90）：外壳以 html.theme-dark 切深色，没写的主题保持内置配色
    const variables = (values: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [`--${k}`, v]))
    rule(sheet, 'html:not(.theme-dark)', variables(tokenValues.light))
    rule(sheet, 'html.theme-dark', variables(tokenValues.dark))
    const url = (vpath: string) => cache.get(vpath)
    for (const [name, meta] of SKIN_NAMES) {
      const interactive = isInteractive(meta)
      if (interactive) {
        // Q88：交互控件的透明补足区；宿主样式零优先级，不覆盖已有定位
        rule(sheet, `:where([data-skin="${name}"])`, HIT_HOST)
        rule(sheet, `[data-skin="${name}"]::after`, HIT_AREA)
      }
      for (const state of [undefined, ...meta.states]) {
        const full = state ? `${name}:${state}` : name
        const slice = skinFallbacks(full).map((n) => sliceValues[n]).find((s) => s !== undefined)
        const declarations: Record<string, string> = {}
        if (slice && url(slice.image)) {
          const [t, r, b, l] = slice.slice
          Object.assign(declarations, {
            'border-style': 'solid', 'border-width': `${t}px ${r}px ${b}px ${l}px`,
            'border-image-source': `url("${url(slice.image)}")`, 'border-image-slice': `${t} ${r} ${b} ${l} fill`,
            'border-image-repeat': slice.repeat,
          })
        }
        const control = resolveControl(controlValues, full)
        // 界面层按 1:1 用皮肤数值（Q91）：内置界面随窗口自适应，缩放档位由外壳整体缩放
        if (control) {
          const sensitive = isSensitiveSkinName(name)
          if (sensitive) {
            // 高敏控件与警示文案（A3）：定位与层级由引擎忽略、透明颜色被拒绝时逐项记降级，其余照常套用
            if (control.position !== undefined) deps.degrade(`皮肤「${entry.name}」controls.json：高敏控件 ${name} 不接受位置声明，保持内置排版`)
            if (control.layer !== undefined) deps.degrade(`皮肤「${entry.name}」controls.json：高敏控件 ${name} 不接受层级声明，保持内置层级`)
            if (control.color !== undefined && colorAlpha(control.color) < MIN_SENSITIVE_OPACITY) deps.degrade(`皮肤「${entry.name}」controls.json：高敏控件 ${name} 的文字色透明度过低，保持内置颜色`)
            if (control.background !== undefined && colorAlpha(control.background) < MIN_SENSITIVE_OPACITY) deps.degrade(`皮肤「${entry.name}」controls.json：高敏控件 ${name} 的背景透明度过低，保持内置底色`)
          }
          Object.assign(declarations, controlDeclarations(control, { interactive, sensitive, scale: 1, url }))
        }
        for (const selector of selectors(name, state)) rule(sheet, selector, declarations, true)
        if (control?.icon && url(control.icon)) {
          for (const selector of selectors(name, state)) rule(sheet, `${selector} [data-skin-icon]`, {
            color: 'transparent', 'background-image': `url("${url(control.icon)}")`, 'background-size': 'contain',
            'background-position': 'center center', 'background-repeat': 'no-repeat',
          }, true)
        }
      }
    }
    place()
  }

  /** 位置（Q85）：按横竖屏取锚点＋偏移，算出后夹回所在容器（父元素）；列表项不接受位置（Q87）；高敏控件不接受位置（A3）。 */
  function place() {
    unplace()
    if (current === undefined) return
    const view = doc.defaultView
    const orientation = view && view.innerHeight > view.innerWidth ? 'portrait' : 'landscape'
    for (const [name, meta] of SKIN_NAMES) {
      if (meta.kind === 'list' || isSensitiveSkinName(name)) continue
      const control = resolveControl(controls, name)
      const placement = control && placementFor(control, orientation)
      if (!placement) continue
      for (const el of doc.querySelectorAll<HTMLElement>(`[data-skin="${name}"]`)) {
        const parent = el.parentElement
        if (!parent) continue
        if (view?.getComputedStyle(parent).position === 'static') {
          parent.style.setProperty('position', 'relative')
          anchored.push(parent)
        }
        const box = el.getBoundingClientRect()
        const container = { width: parent.clientWidth, height: parent.clientHeight }
        const { left, top } = placeControl(placement, container, { width: box.width, height: box.height }, 1)
        el.style.setProperty('position', 'absolute')
        el.style.setProperty('left', `${left}px`)
        el.style.setProperty('top', `${top}px`)
        placed.push(el)
      }
    }
  }

  return {
    apply,
    current: () => current,
    place,
    dispose() {
      generation++
      clear()
      current = undefined
    },
  }
}
