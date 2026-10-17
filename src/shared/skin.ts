// 皮肤文件的校验（设计文稿附录 D Q74，doc-v1.64.0）：纯函数，不碰 DOM。
// tokens.json：白名单内设计变量的扁平表，值只收颜色写法；slices.json：「皮肤名 → 九宫格」，皮肤名逐个控件拆分。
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

/** 皮肤名的回退顺序：dialog.tool.auto:active → dialog.tool.auto → dialog.tool（最上一级至少两段）。 */
export function skinFallbacks(name: string): string[] {
  if (!isSkinName(name)) return []
  const out = [name]
  let base = name.includes(':') ? name.slice(0, name.indexOf(':')) : name
  if (base !== name) out.push(base)
  while (base.split('.').length > 2) {
    base = base.slice(0, base.lastIndexOf('.'))
    out.push(base)
  }
  return out
}

export interface SkinEntry {
  readonly name: string
  readonly tokens?: string
  readonly slices?: string
}

/** registry ui:skins 的条目校验；合格返回 undefined，否则返回原因。 */
export function validateSkinEntry(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return '皮肤条目须为对象'
  const v = value as Record<string, unknown>
  for (const key of Object.keys(v)) if (!['name', 'tokens', 'slices'].includes(key)) return `皮肤条目不认识的字段：${key}`
  if (typeof v.name !== 'string' || v.name.trim() === '' || v.name.length > 64) return '皮肤名称须为 1–64 字的文本'
  if (v.tokens === undefined && v.slices === undefined) return '皮肤至少要有 tokens 或 slices'
  for (const key of ['tokens', 'slices'] as const) {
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
