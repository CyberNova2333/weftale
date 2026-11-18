// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 皮肤文件的校验（设计文稿附录 D Q74、Q85、Q87，doc-v1.77.0）：纯函数，不碰 DOM。
// tokens.json：白名单内设计变量的扁平表，值只收颜色写法；slices.json：「皮肤名 → 九宫格」，皮肤名逐个控件拆分；
// controls.json：「皮肤名 → 位置、大小、材质、外观、层级」，逐项校验、不合格的项逐项拒绝（Q85），多级逐级叠加（Q87）。
// 含 url(、var(、;、} 等可能借变量注入样式的值，一律因不匹配允许的写法而被拒。
import { isSafeRelativePath } from './paths'

/** 允许换皮的设计变量（内置外壳与内置界面已有的颜色变量；不含字体族）。 */
export const SKIN_TOKEN_NAMES: readonly string[] = Object.freeze([
  'accent', 'accent-bg', 'bg-base', 'bg-surface', 'card-bg', 'danger', 'danger-bg', 'fg', 'fg-muted', 'fg-sub', 'focus',
  'line', 'line-strong', 'mask', 'neutral', 'success', 'warning', 'warning-bg',
  'stage-pillarbox-bg-pure',
  'history-card-bg', 'history-card-border', 'history-meta-text', 'history-replay-btn-bg', 'history-replay-btn-border', 'history-replay-btn-text',
  'auto-active-bg', 'auto-active-border', 'auto-active-text', 'skip-active-bg', 'skip-active-border', 'skip-active-text',
  'unread-notice-bg', 'unread-notice-border', 'unread-notice-text',
  'settings-drawer-bg', 'slider-thumb-bg', 'slider-track-bg',
  'transition-indicator-bg', 'transition-indicator-border', 'unlock-capsule-bg', 'unlock-capsule-border', 'unlock-capsule-text',
])

/** 控件状态（Q74）。 */
export const SKIN_STATES: readonly string[] = Object.freeze(['hover', 'pressed', 'disabled', 'active', 'checked', 'playing'])

const SEGMENT = '[a-z][a-z0-9]*(?:-[a-z0-9]+)*'
const SKIN_NAME = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})+(?::(${SKIN_STATES.join('|')}))?$`)
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const BYTE = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|\\d{1,2})'
const ALPHA = '(?:0|1|0?\\.\\d{1,4}|1\\.0{1,4})'
const RGB = new RegExp(`^rgba?\\(\\s*${BYTE}\\s*,\\s*${BYTE}\\s*,\\s*${BYTE}\\s*(?:,\\s*${ALPHA}\\s*)?\\)$`)
const MAX_SLICE = 1024

/** 皮肤文件的 VPath：assets/<ns>/skin/<路径>。 */
export function isSkinPath(vpath: unknown): vpath is string {
  return typeof vpath === 'string' && /^assets\/[a-z0-9][a-z0-9_.-]{0,63}\/skin\/[^\s]{1,512}$/.test(vpath) && isSafeRelativePath(vpath)
}

export const isSkinName = (name: unknown): name is string => typeof name === 'string' && SKIN_NAME.test(name)

/**
 * 皮肤名由具体到一般的顺序（Q74、Q87）：带状态的各级先于不带状态的，同为带或不带状态时实例名先于同类名；
 * settings.range.track.bgm:disabled → settings.range.track:disabled → settings.range:disabled
 * → settings.range.track.bgm → settings.range.track → settings.range（最上一级至少两段）。
 */
export function skinFallbacks(name: string): string[] {
  if (!isSkinName(name)) return []
  const colon = name.indexOf(':')
  const state = colon < 0 ? '' : name.slice(colon)
  const levels = [colon < 0 ? name : name.slice(0, colon)]
  while (levels.at(-1)!.split('.').length > 2) levels.push(levels.at(-1)!.slice(0, levels.at(-1)!.lastIndexOf('.')))
  return state ? [...levels.map((l) => l + state), ...levels] : levels
}

export interface SkinEntry {
  readonly name: string
  readonly tokens?: string
  readonly slices?: string
  /** controls.json（Q85）。 */
  readonly controls?: string
}

/** registry ui:skins 的条目校验；合格返回 undefined，否则返回原因。 */
export function validateSkinEntry(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return '皮肤条目须为对象'
  const v = value as Record<string, unknown>
  for (const key of Object.keys(v)) if (!['name', 'tokens', 'slices', 'controls'].includes(key)) return `皮肤条目不认识的字段：${key}`
  if (typeof v.name !== 'string' || v.name.trim() === '' || v.name.length > 64) return '皮肤名称须为 1–64 字的文本'
  if (v.tokens === undefined && v.slices === undefined && v.controls === undefined) return '皮肤至少要有 tokens、slices 或 controls'
  for (const key of ['tokens', 'slices', 'controls'] as const) {
    if (v[key] !== undefined && !(isSkinPath(v[key]) && (v[key] as string).endsWith('.json'))) return `${key} 须为 assets/<ns>/skin/ 下的 .json`
  }
  return undefined
}

export interface Parsed<T> {
  readonly value: Readonly<T>
  /** 被拒的键与原因；整份文件仍可用合格的部分。 */
  readonly rejected: readonly string[]
}

/** tokens.json：只收白名单内的变量名与颜色值。 */
export function parseTokens(input: unknown): Parsed<Record<string, string>> {
  const value: Record<string, string> = {}
  const rejected: string[] = []
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { value: Object.freeze(value), rejected: ['tokens.json 须为对象'] }
  for (const [key, raw] of Object.entries(input)) {
    if (!SKIN_TOKEN_NAMES.includes(key)) rejected.push(`${key}：不在可换皮的变量清单内`)
    else if (typeof raw !== 'string' || !(HEX.test(raw.trim()) || RGB.test(raw.trim()))) rejected.push(`${key}：值须为 #rgb／#rrggbb／#rrggbbaa／rgb()／rgba()`)
    else value[key] = raw.trim()
  }
  return { value: Object.freeze(value), rejected: Object.freeze(rejected) }
}

/** 按主题分开的设计变量（Q90）：平表即两种主题都用；只给了一种的，另一种为空（保持内置配色）。 */
export interface ThemedTokens {
  readonly light: Readonly<Record<string, string>>
  readonly dark: Readonly<Record<string, string>>
}

/**
 * tokens.json 的两种写法（Q74、Q90）：平表，或 { light: {…}, dark: {…} } 分主题给出。
 * 顶层出现 light 或 dark 即按分主题读，此时顶层只收这两键，其余逐项拒绝。
 */
export function parseThemedTokens(input: unknown): Parsed<ThemedTokens> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { value: Object.freeze({ light: {}, dark: {} }), rejected: ['tokens.json 须为对象'] }
  const themed = Object.hasOwn(input, 'light') || Object.hasOwn(input, 'dark')
  if (!themed) {
    const flat = parseTokens(input)
    return { value: Object.freeze({ light: flat.value, dark: flat.value }), rejected: flat.rejected }
  }
  const rejected: string[] = []
  const out: Record<'light' | 'dark', Readonly<Record<string, string>>> = { light: {}, dark: {} }
  for (const [key, raw] of Object.entries(input)) {
    if (key !== 'light' && key !== 'dark') { rejected.push(`${key}：分主题写法的顶层只收 light、dark`); continue }
    const parsed = parseTokens(raw)
    out[key] = parsed.value
    rejected.push(...parsed.rejected.map((r) => `${key}.${r}`))
  }
  return { value: Object.freeze(out), rejected: Object.freeze(rejected) }
}

export interface SkinSlice {
  readonly image: string
  /** 上、右、下、左的切片边距（图片像素）。 */
  readonly slice: readonly [number, number, number, number]
  readonly repeat: 'stretch' | 'round'
}

/** slices.json：「皮肤名 → { image, slice, repeat? }」。 */
export function parseSlices(input: unknown): Parsed<Record<string, SkinSlice>> {
  const value: Record<string, SkinSlice> = {}
  const rejected: string[] = []
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { value: Object.freeze(value), rejected: ['slices.json 须为对象'] }
  for (const [name, raw] of Object.entries(input)) {
    const r = raw as Record<string, unknown> | null
    if (!isSkinName(name)) { rejected.push(`${name}：皮肤名须写作 <界面>.<控件>[:<状态>]`); continue }
    if (typeof r !== 'object' || r === null || Array.isArray(r)) { rejected.push(`${name}：须为对象`); continue }
    if (Object.keys(r).some((k) => !['image', 'slice', 'repeat'].includes(k))) { rejected.push(`${name}：含不认识的字段`); continue }
    if (!isSkinPath(r.image)) { rejected.push(`${name}：image 须为 assets/<ns>/skin/ 下的图片`); continue }
    const s = r.slice
    if (!Array.isArray(s) || s.length !== 4 || !s.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_SLICE)) { rejected.push(`${name}：slice 须为 4 个 0–${MAX_SLICE} 的整数`); continue }
    if (r.repeat !== undefined && r.repeat !== 'stretch' && r.repeat !== 'round') { rejected.push(`${name}：repeat 只取 stretch 或 round`); continue }
    value[name] = Object.freeze({ image: r.image, slice: Object.freeze([s[0], s[1], s[2], s[3]]) as SkinSlice['slice'], repeat: (r.repeat as SkinSlice['repeat']) ?? 'stretch' })
  }
  return { value: Object.freeze(value), rejected: Object.freeze(rejected) }
}

/** 九个锚点（Q85）。 */
export const SKIN_ANCHORS = Object.freeze(['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'] as const)
export type SkinAnchor = (typeof SKIN_ANCHORS)[number]

/** 控件在所在容器里的位置：锚点＋偏移（逻辑像素，−512…512）。 */
export interface SkinPlacement {
  readonly anchor: SkinAnchor
  readonly x: number
  readonly y: number
}

type Quad = readonly [number, number, number, number]

/** controls.json 里一个皮肤名的属性（Q85）；不写的项保持内置样式。 */
export interface SkinControl {
  readonly position?: { readonly landscape?: SkinPlacement; readonly portrait?: SkinPlacement }
  readonly width?: number
  readonly height?: number
  readonly fill?: { readonly image: string; readonly fit: 'cover' | 'contain' | 'stretch'; readonly anchor?: SkinAnchor }
  readonly icon?: string
  readonly background?: string
  readonly borderColor?: string
  readonly color?: string
  readonly borderWidth?: number
  readonly radius?: Quad
  readonly padding?: Quad
  readonly fontSize?: number
  readonly fontWeight?: 400 | 700
  readonly textAlign?: 'left' | 'center' | 'right'
  readonly shadow?: { readonly x: number; readonly y: number; readonly blur: number; readonly color: string }
  /** 0–1；交互控件由皮肤引擎在套用时按不低于 0.6 处理（Q85）。 */
  readonly opacity?: number
  readonly layer?: number
}

/** 控件尺寸的上限（逻辑像素）；实际还不能大于所在容器，由皮肤引擎在套用时夹回。 */
export const SKIN_CONTROL_MAX_SIZE = 2560

const isColor = (v: unknown): v is string => typeof v === 'string' && (HEX.test(v.trim()) || RGB.test(v.trim()))
const inRange = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max
const isAnchor = (v: unknown): v is SkinAnchor => typeof v === 'string' && (SKIN_ANCHORS as readonly string[]).includes(v)

function placement(raw: unknown): SkinPlacement | string {
  const r = raw as Record<string, unknown> | null
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return '须为 { anchor, x, y }'
  if (Object.keys(r).some((k) => !['anchor', 'x', 'y'].includes(k))) return '含不认识的字段'
  if (!isAnchor(r.anchor)) return `anchor 只取 ${SKIN_ANCHORS.join('／')}`
  if (!inRange(r.x, -512, 512) || !inRange(r.y, -512, 512)) return 'x、y 须为 −512…512 的逻辑像素'
  return Object.freeze({ anchor: r.anchor, x: r.x, y: r.y })
}

/** 一个数或四个数（上、右、下、左），每个都在 0–max 之间。 */
function quad(raw: unknown, max: number): Quad | undefined {
  if (inRange(raw, 0, max)) return Object.freeze([raw, raw, raw, raw]) as Quad
  if (Array.isArray(raw) && raw.length === 4 && raw.every((n) => inRange(n, 0, max))) return Object.freeze([raw[0], raw[1], raw[2], raw[3]]) as Quad
  return undefined
}

/** 每个属性的校验：返回合格的值，或不合格的原因（字符串前缀 ✗）。 */
const CONTROL_PROPS: Readonly<Record<keyof SkinControl, (raw: unknown) => unknown>> = {
  position: (raw) => {
    const r = raw as Record<string, unknown> | null
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return '✗须为 { landscape?, portrait? }'
    if (Object.keys(r).some((k) => k !== 'landscape' && k !== 'portrait') || (r.landscape === undefined && r.portrait === undefined)) return '✗只收 landscape、portrait，且至少一项'
    const out: { landscape?: SkinPlacement; portrait?: SkinPlacement } = {}
    for (const key of ['landscape', 'portrait'] as const) {
      if (r[key] === undefined) continue
      const p = placement(r[key])
      if (typeof p === 'string') return `✗${key}：${p}`
      out[key] = p
    }
    return Object.freeze(out)
  },
  width: (raw) => (inRange(raw, 1, SKIN_CONTROL_MAX_SIZE) ? raw : `✗须为 1–${SKIN_CONTROL_MAX_SIZE} 的逻辑像素`),
  height: (raw) => (inRange(raw, 1, SKIN_CONTROL_MAX_SIZE) ? raw : `✗须为 1–${SKIN_CONTROL_MAX_SIZE} 的逻辑像素`),
  fill: (raw) => {
    const r = raw as Record<string, unknown> | null
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return '✗须为 { image, fit, anchor? }'
    if (Object.keys(r).some((k) => !['image', 'fit', 'anchor'].includes(k))) return '✗含不认识的字段'
    if (!isSkinPath(r.image)) return '✗image 须为 assets/<ns>/skin/ 下的图片'
    if (r.fit !== 'cover' && r.fit !== 'contain' && r.fit !== 'stretch') return '✗fit 只取 cover、contain、stretch'
    if (r.anchor !== undefined && !isAnchor(r.anchor)) return '✗anchor 不是九个锚点之一'
    return Object.freeze({ image: r.image, fit: r.fit, ...(r.anchor !== undefined ? { anchor: r.anchor } : {}) })
  },
  icon: (raw) => (isSkinPath(raw) ? raw : '✗须为 assets/<ns>/skin/ 下的图片'),
  background: (raw) => (isColor(raw) ? (raw as string).trim() : '✗须为 #rgb／#rrggbb／#rrggbbaa／rgb()／rgba()'),
  borderColor: (raw) => (isColor(raw) ? (raw as string).trim() : '✗须为 #rgb／#rrggbb／#rrggbbaa／rgb()／rgba()'),
  color: (raw) => (isColor(raw) ? (raw as string).trim() : '✗须为 #rgb／#rrggbb／#rrggbbaa／rgb()／rgba()'),
  borderWidth: (raw) => (inRange(raw, 0, 16) ? raw : '✗须为 0–16 px'),
  radius: (raw) => quad(raw, 64) ?? '✗须为 0–64 px，或四个 0–64 的数（左上、右上、右下、左下）',
  padding: (raw) => quad(raw, 64) ?? '✗须为 0–64 px，或四个 0–64 的数（上、右、下、左）',
  fontSize: (raw) => (inRange(raw, 12, 48) ? raw : '✗须为 12–48 px'),
  fontWeight: (raw) => (raw === 400 || raw === 700 ? raw : '✗只取 400 或 700'),
  textAlign: (raw) => (raw === 'left' || raw === 'center' || raw === 'right' ? raw : '✗只取 left、center、right'),
  shadow: (raw) => {
    const r = raw as Record<string, unknown> | null
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return '✗须为 { x, y, blur, color }'
    if (Object.keys(r).some((k) => !['x', 'y', 'blur', 'color'].includes(k))) return '✗含不认识的字段'
    if (!inRange(r.x, -32, 32) || !inRange(r.y, -32, 32)) return '✗偏移须为 −32…32 px'
    if (!inRange(r.blur, 0, 64)) return '✗模糊须为 0–64 px'
    if (!isColor(r.color)) return '✗color 须为颜色'
    return Object.freeze({ x: r.x, y: r.y, blur: r.blur, color: (r.color as string).trim() })
  },
  opacity: (raw) => (inRange(raw, 0, 1) ? raw : '✗须为 0–1'),
  layer: (raw) => (isInt(raw, 0, 9) ? raw : '✗须为 0–9 的整数'),
}

/** controls.json：「皮肤名 → 属性」（Q85）。表外的属性与不合格的取值逐项拒绝，同一皮肤名的其余属性照常生效。 */
export function parseControls(input: unknown): Parsed<Record<string, SkinControl>> {
  const value: Record<string, SkinControl> = {}
  const rejected: string[] = []
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { value: Object.freeze(value), rejected: ['controls.json 须为对象'] }
  for (const [name, raw] of Object.entries(input)) {
    if (!isSkinName(name)) { rejected.push(`${name}：皮肤名须写作 <界面>.<控件>[:<状态>]`); continue }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) { rejected.push(`${name}：须为对象`); continue }
    const out: Record<string, unknown> = {}
    for (const [prop, propValue] of Object.entries(raw as Record<string, unknown>)) {
      const check = Object.hasOwn(CONTROL_PROPS, prop) ? CONTROL_PROPS[prop as keyof SkinControl] : undefined
      if (!check) { rejected.push(`${name}.${prop}：不在可调属性之内`); continue }
      const result = check(propValue)
      if (typeof result === 'string' && result.startsWith('✗')) { rejected.push(`${name}.${prop}：${result.slice(1)}`); continue }
      out[prop] = result
    }
    if (Object.keys(out).length > 0) value[name] = Object.freeze(out) as SkinControl
  }
  return { value: Object.freeze(value), rejected: Object.freeze(rejected) }
}

/**
 * 一个控件（可带 :<状态>）在 controls.json 里逐级叠加后的属性（Q87）：从同类名到实例名、再到带状态的各级，
 * 越具体的覆盖它写到的属性，没写的沿用上一级；横屏与竖屏的位置各算一项。一级都没写即 undefined。
 */
export function resolveControl(controls: Readonly<Record<string, SkinControl>>, name: string): SkinControl | undefined {
  let out: Record<string, unknown> | undefined
  for (const level of skinFallbacks(name).reverse()) {
    if (!Object.hasOwn(controls, level)) continue
    const c = controls[level]!
    const position = out?.position as SkinControl['position']
    out = { ...out, ...c }
    if (c.position && position) out.position = { ...position, ...c.position }
  }
  return out && Object.freeze(out) as SkinControl
}
