// SPDX-License-Identifier: AGPL-3.0-only
// Author 皮肤资源包工作区（设计文稿 §9、§18、§30、TBD 7、Q85／Q87／Q90，doc-v1.144.0）：
// 纯核心模块，不触碰 DOM 与宿主私有 API；导出标准 bundle 双子单元（units/assets 资源包 + units/data 注册 ui:skins），
// 并支持按同一套硬规则读回续改。
import { toBytes, utf8Decode } from '../../shared/bytes'
import { IR_CURRENT } from '../../shared/contract'
import { sha256 } from '../../shared/hash'
import type { HostBackend } from '../../shared/host-types'
import { canonicalize } from '../../shared/jcs'
import { RESERVED_NAMESPACES } from '../../shared/pack-identity'
import { packFilename, publishPack, type PackFormat, type PackIdentity } from '../../shared/pack-output'
import { LISTING_LIMIT, PACK_BYTES, PACK_FILE_BYTES, type PackReader } from '../../shared/pack-source'
import { isPortablePath, isSafeRelativePath, isSecureUiPath } from '../../shared/paths'
import {
  isSkinPath,
  parseControls,
  parseSlices,
  parseThemedTokens,
  parseTokens,
  validateSkinEntry,
  type SkinControl,
  type SkinEntry,
  type SkinSlice,
} from '../../shared/skin'
import { SKIN_NAMES } from '../../shared/skin-names'
import { checkPng } from './png'

export type SkinTokenMode = 'flat' | 'themed'
export type SkinTheme = 'light' | 'dark'

export interface SkinMeta {
  readonly namespace: string
  readonly skinKey: string
  readonly skinName: string
}

export interface SkinTextureEntry {
  readonly path: string
  readonly size: number
  readonly hash: string
  readonly blob: Blob
  readonly width: number
  readonly height: number
}

export interface SkinPreviewData {
  readonly skinEntry: SkinEntry
  readonly tokensJson?: unknown
  readonly slicesJson?: Record<string, SkinSlice>
  readonly controlsJson?: Record<string, SkinControl>
  readonly textures: ReadonlyMap<string, SkinTextureEntry>
}

export interface SkinWorkspaceSnapshot {
  readonly meta: SkinMeta
  readonly tokenMode: SkinTokenMode
  readonly tokens: {
    readonly light: Readonly<Record<string, string>>
    readonly dark: Readonly<Record<string, string>>
  }
  readonly slices: Readonly<Record<string, SkinSlice>>
  readonly controls: Readonly<Record<string, SkinControl>>
  readonly textures: readonly SkinTextureEntry[]
}

const NAMESPACE = /^[a-z0-9][a-z0-9_.-]{0,63}$/u
const MAX_BUNDLE_ID = 120
const PROTO_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  if (PROTO_KEYS.has(key)) throw new Error('禁止使用保留原型键作为路径：' + key)
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function sortRecord<T>(map: Map<string, T>): Record<string, T> {
  return Object.fromEntries([...map.entries()].sort(([a], [b]) => compareText(a, b)))
}

function parseJsonObject(bytes: Uint8Array, path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(utf8Decode(bytes))
    if (isPlainObject(value)) return value
  } catch { /* 统一指明出错的包内路径。 */ }
  throw new Error('需要 UTF-8 编码的 JSON 对象：' + path)
}

/** 校验皮肤登记元数据（Q74、TBD 7）：拒收 core／sui 保留命名空间与非法皮肤键。 */
export function checkSkinMeta(meta: SkinMeta): SkinMeta {
  if (!meta || typeof meta !== 'object') throw new Error('皮肤登记信息须为对象。')
  const { namespace, skinKey, skinName } = meta
  if (typeof namespace !== 'string' || !NAMESPACE.test(namespace) || RESERVED_NAMESPACES.includes(namespace)) {
    throw new Error('皮肤命名空间无效或属于框架保留名：' + String(namespace))
  }
  if (typeof skinKey !== 'string' || !NAMESPACE.test(skinKey) || !isPortablePath(skinKey)) {
    throw new Error('皮肤键名仅允许小写字母、数字、点与短横线：' + String(skinKey))
  }
  if (typeof skinName !== 'string' || !skinName.trim() || skinName.length > 64) {
    throw new Error('皮肤名称须为 1–64 个字符的非空文本。')
  }
  return { namespace, skinKey, skinName: skinName.trim() }
}

/** 校验皮肤 PNG 贴图虚拟路径：必须位于 assets/<ns>/skin/ 下且避开 assets/sui/，跨平台安全。 */
export function checkSkinTexturePath(path: string, namespace: string): void {
  if (!isSkinPath(path) || !isPortablePath(path) || !/\.png$/iu.test(path)
    || path.split('/').some(part => toBytes(part).length > 255) || toBytes(path).length > 0xffff) {
    throw new Error('皮肤贴图路径无效：' + path + '。请使用 assets/' + namespace + '/skin/…/*.png。')
  }
  if (isSecureUiPath(path)) throw new Error('皮肤贴图路径属于安全界面保留目录：' + path)
  const prefix = `assets/${namespace}/skin/`
  if (!path.startsWith(prefix)) throw new Error('贴图路径必须位于当前命名空间目录 ' + prefix + ' 下：' + path)
}

/** 分发包主 ID 上限 120，保证子单元 `${id}.assets` 与 `${id}.data` 仍满足 STABLE_ID 128 字符限制。 */
export function checkBundleIdentity(identity: PackIdentity): string {
  const filename = packFilename(identity)
  if (identity.id.length > MAX_BUNDLE_ID) {
    throw new Error('皮肤分发包 ID 最多 120 个字符，以便为资源与数据子单元附加后缀。')
  }
  return filename
}

/** 列表项（Q87，含全子节点均为列表项的类名前缀）不得配置 position 定位。 */
export function isListSkinTarget(skinName: string): boolean {
  const base = skinName.split(':')[0]!
  const exact = SKIN_NAMES.get(base)
  if (exact) return exact.kind === 'list'
  const prefix = base + '.'
  const descendants = [...SKIN_NAMES.entries()].filter(([key]) => key.startsWith(prefix))
  return descendants.length > 0 && descendants.every(([, entry]) => entry.kind === 'list')
}

function assertNoListPosition(skinName: string, control: SkinControl): void {
  if (control.position !== undefined && isListSkinTarget(skinName)) {
    throw new Error('列表项与热区不接受 position 定位（Q87）：' + skinName)
  }
}

async function inspectPngEntry(bytes: Uint8Array, path: string, hash: string): Promise<SkinTextureEntry> {
  if (bytes.byteLength > PACK_FILE_BYTES) throw new Error('皮肤贴图超出单文件 256 MiB 上限：' + path)
  let { width, height } = checkPng(bytes)
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const blob = new Blob([copy], { type: 'image/png' })
  type BitmapLike = { readonly width: number; readonly height: number; close(): void }
  const decodeBitmap = (globalThis as { createImageBitmap?: (source: Blob) => Promise<BitmapLike> }).createImageBitmap
  if (typeof decodeBitmap === 'function') {
    let bitmap: BitmapLike
    try { bitmap = await decodeBitmap(blob) }
    catch { throw new Error('PNG 贴图无法在当前环境解码，请检查文件内容：' + path) }
    width = bitmap.width
    height = bitmap.height
    bitmap.close()
  }
  return Object.freeze({ path, size: copy.byteLength, hash, blob, width, height })
}

function jsonBytes(value: unknown, label: string): Uint8Array {
  const bytes = toBytes(canonicalize(value))
  if (bytes.byteLength > PACK_FILE_BYTES) throw new Error(label + ' 超出单文件大小上限 256 MiB。')
  return bytes
}

interface SkinState {
  meta: SkinMeta
  tokenMode: SkinTokenMode
  light: Map<string, string>
  dark: Map<string, string>
  slices: Map<string, SkinSlice>
  controls: Map<string, SkinControl>
  textures: Map<string, SkinTextureEntry>
}

function createDefaultState(): SkinState {
  return {
    meta: { namespace: 'demo', skinKey: 'custom', skinName: '自定义皮肤' },
    tokenMode: 'flat',
    light: new Map(),
    dark: new Map(),
    slices: new Map(),
    controls: new Map(),
    textures: new Map(),
  }
}

function editableSkin(state: SkinState, currentHost?: () => HostBackend | undefined) {
  function hasCaseCollision(target: string): boolean {
    const lower = target.toLowerCase()
    for (const key of state.textures.keys()) {
      if (key !== target && key.toLowerCase() === lower) return true
    }
    return false
  }

  function totalTextureBytes(delta: number): void {
    let sum = delta
    for (const item of state.textures.values()) sum += item.size
    if (sum > PACK_BYTES) throw new Error('皮肤资源包贴图总大小超出 1 GiB 上限。')
  }

  function tokensJsonValue(): Record<string, unknown> | undefined {
    const light = sortRecord(state.light)
    const dark = sortRecord(state.dark)
    if (state.tokenMode === 'flat') {
      return Object.keys(light).length ? light : undefined
    }
    const out: Record<string, Record<string, string>> = {}
    if (Object.keys(light).length) out.light = light
    if (Object.keys(dark).length) out.dark = dark
    return Object.keys(out).length ? out : undefined
  }

  function assertTextureReferences(): void {
    const nsPrefix = `assets/${state.meta.namespace}/skin/`
    for (const [name, slice] of state.slices) {
      if (!slice.image.startsWith(nsPrefix)) throw new Error(`九宫格 ${name} 引用的贴图不属于当前命名空间：${slice.image}`)
      if (!state.textures.has(slice.image)) throw new Error(`九宫格 ${name} 引用的贴图不在工作区中：${slice.image}`)
    }
    for (const [name, control] of state.controls) {
      if (control.fill) {
        if (!control.fill.image.startsWith(nsPrefix)) throw new Error(`控件 ${name} 的底图不属于当前命名空间：${control.fill.image}`)
        if (!state.textures.has(control.fill.image)) throw new Error(`控件 ${name} 引用的底图不在工作区中：${control.fill.image}`)
        if (state.slices.has(name)) throw new Error(`皮肤名 ${name} 同时存在九宫格切片与控件 fill 底图（Q85 二选一互斥）。`)
      }
      if (control.icon) {
        if (!control.icon.startsWith(nsPrefix)) throw new Error(`控件 ${name} 的图标不属于当前命名空间：${control.icon}`)
        if (!state.textures.has(control.icon)) throw new Error(`控件 ${name} 引用的图标不在工作区中：${control.icon}`)
      }
    }
  }

  function buildSkinEntry(hasTokens: boolean, hasSlices: boolean, hasControls: boolean): SkinEntry {
    const ns = state.meta.namespace
    const entry: SkinEntry = {
      name: state.meta.skinName,
      ...(hasTokens ? { tokens: `assets/${ns}/skin/tokens.json` } : {}),
      ...(hasSlices ? { slices: `assets/${ns}/skin/slices.json` } : {}),
      ...(hasControls ? { controls: `assets/${ns}/skin/controls.json` } : {}),
    }
    const problem = validateSkinEntry(entry)
    if (problem) throw new Error(problem)
    return entry
  }

  return {
    setMeta(next: SkinMeta): SkinMeta {
      const checked = checkSkinMeta(next)
      if (checked.namespace !== state.meta.namespace && state.textures.size > 0) {
        throw new Error('已有贴图时请先移除现有贴图，再更换命名空间。')
      }
      state.meta = checked
      return checked
    },
    setTokenMode(mode: SkinTokenMode): void {
      if (mode !== 'flat' && mode !== 'themed') throw new Error('设计变量模式仅支持 flat 或 themed。')
      if (mode === 'flat' && state.tokenMode === 'themed') {
        state.dark = new Map(state.light)
      }
      state.tokenMode = mode
    },
    setToken(name: string, color: string, theme: SkinTheme = 'light'): string {
      const parsed = parseTokens({ [name]: color })
      if (parsed.rejected.length) throw new Error(parsed.rejected[0]!)
      const normalized = parsed.value[name]
      if (!normalized) throw new Error('无法解析设计变量：' + name)
      if (state.tokenMode === 'flat') {
        state.light.set(name, normalized)
        state.dark.set(name, normalized)
      } else {
        if (theme !== 'light' && theme !== 'dark') throw new Error('主题仅支持 light 或 dark。')
        state[theme].set(name, normalized)
      }
      return normalized
    },
    removeToken(name: string, theme: SkinTheme = 'light'): boolean {
      if (state.tokenMode === 'flat') {
        const a = state.light.delete(name)
        const b = state.dark.delete(name)
        return a || b
      }
      return state[theme].delete(name)
    },
    async addTexture(file: Blob, path: string): Promise<SkinTextureEntry> {
      checkSkinTexturePath(path, state.meta.namespace)
      if (file.size > PACK_FILE_BYTES) throw new Error('PNG 贴图超出单文件 256 MiB 上限：' + path)
      if (hasCaseCollision(path)) throw new Error('皮肤贴图存在大小写重名路径：' + path)
      const bytes = new Uint8Array(await file.arrayBuffer())
      const existing = state.textures.get(path)
      totalTextureBytes(bytes.byteLength - (existing?.size ?? 0))
      if (!existing && state.textures.size + 4 > LISTING_LIMIT) throw new Error('皮肤包文件数量已达上限。')
      const entry = await inspectPngEntry(bytes, path, await sha256(bytes))
      state.textures.set(path, entry)
      return entry
    },
    removeTexture(path: string): boolean {
      for (const [name, slice] of state.slices) {
        if (slice.image === path) throw new Error(`贴图仍被九宫格「${name}」引用，请先移除或替换该九宫格。`)
      }
      for (const [name, control] of state.controls) {
        if (control.fill?.image === path) throw new Error(`贴图仍被控件「${name}」的底图 fill 引用，请先移除。`)
        if (control.icon === path) throw new Error(`贴图仍被控件「${name}」的图标 icon 引用，请先移除。`)
      }
      return state.textures.delete(path)
    },
    setSlice(skinName: string, slice: { image: string; slice: readonly [number, number, number, number]; repeat?: 'stretch' | 'repeat' | 'round' }): SkinSlice {
      const parsed = parseSlices({ [skinName]: slice })
      if (parsed.rejected.length) throw new Error(parsed.rejected[0]!)
      const valid = parsed.value[skinName]
      if (!valid) throw new Error('九宫格切片配置无效：' + skinName)
      checkSkinTexturePath(valid.image, state.meta.namespace)
      if (!state.textures.has(valid.image)) throw new Error('请先加入九宫格引用的 PNG 贴图：' + valid.image)
      if (state.controls.get(skinName)?.fill) throw new Error(`皮肤名 ${skinName} 已配置底图 fill，与九宫格互斥（Q85）。`)
      state.slices.set(skinName, valid)
      return valid
    },
    removeSlice(skinName: string): boolean {
      return state.slices.delete(skinName)
    },
    setControl(skinName: string, raw: Record<string, unknown>): SkinControl {
      const parsed = parseControls({ [skinName]: raw })
      if (parsed.rejected.length) throw new Error(parsed.rejected[0]!)
      const valid = parsed.value[skinName]
      if (!valid) throw new Error('请至少提供一项合法的控件样式属性。')
      assertNoListPosition(skinName, valid)
      if (valid.fill) {
        checkSkinTexturePath(valid.fill.image, state.meta.namespace)
        if (!state.textures.has(valid.fill.image)) throw new Error('请先加入底图引用的 PNG 贴图：' + valid.fill.image)
        if (state.slices.has(skinName)) throw new Error(`皮肤名 ${skinName} 已配置九宫格切片，与 fill 底图互斥（Q85）。`)
      }
      if (valid.icon) {
        checkSkinTexturePath(valid.icon, state.meta.namespace)
        if (!state.textures.has(valid.icon)) throw new Error('请先加入图标引用的 PNG 贴图：' + valid.icon)
      }
      state.controls.set(skinName, valid)
      return valid
    },
    removeControl(skinName: string): boolean {
      return state.controls.delete(skinName)
    },
    hasEntries(): boolean {
      return state.light.size > 0 || state.dark.size > 0 || state.slices.size > 0 || state.controls.size > 0 || state.textures.size > 0
    },
    snapshot(): SkinWorkspaceSnapshot {
      return Object.freeze({
        meta: { ...state.meta },
        tokenMode: state.tokenMode,
        tokens: { light: sortRecord(state.light), dark: sortRecord(state.dark) },
        slices: sortRecord(state.slices),
        controls: sortRecord(state.controls),
        textures: [...state.textures.values()].sort((a, b) => compareText(a.path, b.path)),
      })
    },
    previewData(): SkinPreviewData {
      const tokensJson = tokensJsonValue()
      const slicesJson = state.slices.size ? sortRecord(state.slices) : undefined
      const controlsJson = state.controls.size ? sortRecord(state.controls) : undefined
      const skinEntry: SkinEntry = {
        name: state.meta.skinName,
        ...(tokensJson ? { tokens: `assets/${state.meta.namespace}/skin/tokens.json` } : {}),
        ...(slicesJson ? { slices: `assets/${state.meta.namespace}/skin/slices.json` } : {}),
        ...(controlsJson ? { controls: `assets/${state.meta.namespace}/skin/controls.json` } : {}),
      }
      return {
        skinEntry,
        tokensJson,
        slicesJson,
        controlsJson,
        textures: new Map(state.textures),
      }
    },
    async publish(identity: PackIdentity, format: PackFormat) {
      const filename = checkBundleIdentity(identity)
      const built = await buildSkinPayloadFromSnapshot({
        meta: { ...state.meta },
        tokenMode: state.tokenMode,
        tokens: { light: sortRecord(state.light), dark: sortRecord(state.dark) },
        slices: sortRecord(state.slices),
        controls: sortRecord(state.controls),
        textures: [...state.textures.values()].sort((a, b) => compareText(a.path, b.path)),
      })

      const assetManifestBytes = jsonBytes({
        format: 1,
        kind: 'resourcepack',
        ir: '^' + IR_CURRENT,
        id: `${identity.id}.assets`,
        version: identity.version,
        name: `${identity.name}（资源）`,
        publisher: identity.publisher,
        files: built.assetHashes,
      }, 'resourcepack 清单')
      const dataManifestBytes = jsonBytes({
        format: 1,
        kind: 'datapack',
        ir: '^' + IR_CURRENT,
        id: `${identity.id}.data`,
        version: identity.version,
        name: `${identity.name}（登记）`,
        publisher: identity.publisher,
        files: { [built.dataRelPath]: built.dataHash },
      }, 'datapack 清单')
      const rootManifestBytes = jsonBytes({
        format: 1,
        kind: 'bundle',
        id: identity.id,
        version: identity.version,
        name: identity.name,
        publisher: identity.publisher,
        units: ['units/assets', 'units/data'],
      }, 'bundle 根清单')

      const allFiles: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>
      setOwn(allFiles, 'pack.json', rootManifestBytes)
      for (const [relPath, bytes] of Object.entries(built.assetFiles)) setOwn(allFiles, `units/assets/${relPath}`, bytes)
      setOwn(allFiles, 'units/assets/pack.json', assetManifestBytes)
      setOwn(allFiles, `units/data/${built.dataRelPath}`, built.dataBytes)
      setOwn(allFiles, 'units/data/pack.json', dataManifestBytes)

      const entries = Object.values(allFiles)
      if (entries.length > LISTING_LIMIT) throw new Error('皮肤分发包文件数量超出上限。')
      let total = 0
      for (const bytes of entries) {
        total += bytes.byteLength
        if (total > PACK_BYTES) throw new Error('皮肤分发包总大小超出 1 GiB 上限。')
      }
      return publishPack(allFiles, filename, format, currentHost?.())
    },
  }
}

export interface SkinBundlePayload {
  readonly meta: SkinMeta
  readonly dataRelPath: string
  readonly dataBytes: Uint8Array
  readonly dataHash: string
  readonly skinEntry: SkinEntry
  readonly assetFiles: Readonly<Record<string, Uint8Array>>
  readonly assetHashes: Readonly<Record<string, string>>
}

/** 基于当前皮肤快照校验并序列化资源文件与 ui:skins 登记条目，供单皮肤与整项目导出共用。 */
export async function buildSkinPayloadFromSnapshot(snapshot: SkinWorkspaceSnapshot): Promise<SkinBundlePayload> {
  const meta = checkSkinMeta(snapshot.meta)
  const light = { ...snapshot.tokens.light }
  const dark = { ...snapshot.tokens.dark }
  const tokens = snapshot.tokenMode === 'flat'
    ? (Object.keys(light).length ? light : undefined)
    : (() => {
        const out: Record<string, Record<string, string>> = {}
        if (Object.keys(light).length) out.light = light
        if (Object.keys(dark).length) out.dark = dark
        return Object.keys(out).length ? out : undefined
      })()
  const slices = Object.keys(snapshot.slices).length ? { ...snapshot.slices } : undefined
  const controls = Object.keys(snapshot.controls).length ? { ...snapshot.controls } : undefined
  if (!tokens && !slices && !controls) {
    throw new Error('请先设置至少一项设计变量、九宫格切片或控件样式，再导出皮肤分发包。')
  }
  const textures = new Map(snapshot.textures.map((t) => [t.path, t]))
  const nsPrefix = `assets/${meta.namespace}/skin/`
  if (slices) {
    for (const [name, slice] of Object.entries(slices)) {
      if (!slice.image.startsWith(nsPrefix)) throw new Error(`九宫格 ${name} 引用的贴图不属于当前命名空间：${slice.image}`)
      if (!textures.has(slice.image)) throw new Error(`九宫格 ${name} 引用的贴图不在工作区中：${slice.image}`)
    }
  }
  if (controls) {
    for (const [name, control] of Object.entries(controls)) {
      if (control.fill) {
        if (!control.fill.image.startsWith(nsPrefix)) throw new Error(`控件 ${name} 的底图不属于当前命名空间：${control.fill.image}`)
        if (!textures.has(control.fill.image)) throw new Error(`控件 ${name} 引用的底图不在工作区中：${control.fill.image}`)
        if (slices && Object.hasOwn(slices, name)) throw new Error(`皮肤名 ${name} 同时存在九宫格切片与控件 fill 底图（Q85 二选一互斥）。`)
      }
      if (control.icon) {
        if (!control.icon.startsWith(nsPrefix)) throw new Error(`控件 ${name} 的图标不属于当前命名空间：${control.icon}`)
        if (!textures.has(control.icon)) throw new Error(`控件 ${name} 引用的图标不在工作区中：${control.icon}`)
      }
    }
  }
  const skinEntry: SkinEntry = {
    name: meta.skinName,
    ...(tokens ? { tokens: `assets/${meta.namespace}/skin/tokens.json` } : {}),
    ...(slices ? { slices: `assets/${meta.namespace}/skin/slices.json` } : {}),
    ...(controls ? { controls: `assets/${meta.namespace}/skin/controls.json` } : {}),
  }
  const problem = validateSkinEntry(skinEntry)
  if (problem) throw new Error(problem)

  const assetFiles: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>
  const assetHashes: Record<string, string> = Object.create(null) as Record<string, string>
  async function putAssetJson(relPath: string, payload: unknown, label: string) {
    const bytes = jsonBytes(payload, label)
    setOwn(assetFiles, relPath, bytes)
    setOwn(assetHashes, relPath, await sha256(bytes))
  }
  if (tokens && skinEntry.tokens) await putAssetJson(skinEntry.tokens, tokens, 'tokens.json')
  if (slices && skinEntry.slices) await putAssetJson(skinEntry.slices, slices, 'slices.json')
  if (controls && skinEntry.controls) await putAssetJson(skinEntry.controls, controls, 'controls.json')
  for (const tex of [...snapshot.textures].sort((a, b) => compareText(a.path, b.path))) {
    const bytes = new Uint8Array(await tex.blob.arrayBuffer())
    setOwn(assetFiles, tex.path, bytes)
    setOwn(assetHashes, tex.path, tex.hash)
  }

  const dataRelPath = `data/ui/skins/${meta.namespace}/${meta.skinKey}.json`
  const dataBytes = jsonBytes({ value: skinEntry }, 'ui:skins 条目')
  return { meta, dataRelPath, dataBytes, dataHash: await sha256(dataBytes), skinEntry, assetFiles, assetHashes }
}

export function createSkinWorkspace(currentHost?: () => HostBackend | undefined) {
  return editableSkin(createDefaultState(), currentHost)
}

export type SkinWorkspace = ReturnType<typeof createSkinWorkspace>

function assertExactManifest(
  raw: Record<string, unknown>,
  expectedKind: 'datapack' | 'resourcepack',
  path: string,
): Record<string, string> {
  const { format, kind, ir, id, name, version, publisher, files, ...extra } = raw
  if (format !== 1 || kind !== expectedKind || ir !== '^' + IR_CURRENT || !isPlainObject(files) || Object.keys(extra).length) {
    throw new Error(`只能读回本工作区导出的皮肤分发包（${path} 字段或类型不匹配）。`)
  }
  if (typeof id !== 'string' || typeof name !== 'string' || typeof version !== 'string' || typeof publisher !== 'string') {
    throw new Error(`${path} 缺少有效子单元身份字段。`)
  }
  const out: Record<string, string> = Object.create(null) as Record<string, string>
  for (const filePath of Object.getOwnPropertyNames(files)) {
    const hash = files[filePath]
    if (PROTO_KEYS.has(filePath) || !isSafeRelativePath(filePath) || filePath === 'pack.json' || filePath === 'signature.json' || typeof hash !== 'string') {
      throw new Error(`${path} 中包含非法文件路径或摘要：${filePath}`)
    }
    setOwn(out, filePath, hash)
  }
  return out
}

export interface ParsedSkinBundleData {
  readonly meta: SkinMeta
  readonly tokenCount: number
  readonly sliceCount: number
  readonly controlCount: number
  readonly textureCount: number
  readonly workspace: SkinWorkspace
}

/** 从已读取并验证过哈希的 data/ui/skins 条目与资产集合恢复可编辑皮肤工作区（单皮肤与整项目读回共用）。 */
export async function parseSkinBundlePayload(
  params: {
    readonly dataRelPath: string
    readonly dataBytes: Uint8Array
    readonly assetEntries: ReadonlyMap<string, { readonly bytes: Uint8Array; readonly hash: string }>
    readonly dataDisplayPrefix?: string
    readonly assetDisplayPrefix?: string
  },
  currentHost?: () => HostBackend | undefined,
  signal?: AbortSignal,
): Promise<ParsedSkinBundleData> {
  const { dataRelPath, dataBytes, assetEntries, dataDisplayPrefix = '', assetDisplayPrefix = '' } = params
  const match = /^data\/ui\/skins\/([^/]+)\/([^/]+)\.json$/u.exec(dataRelPath)
  if (!match) throw new Error('数据包子单元包含非皮肤登记路径：' + dataRelPath)
  const [, ns, skinKey] = match
  const wrapper = parseJsonObject(dataBytes, dataDisplayPrefix + dataRelPath)
  const { value: entryRaw, ...wrapperExtra } = wrapper
  if (Object.keys(wrapperExtra).length || !isPlainObject(entryRaw)) {
    throw new Error('皮肤登记条目须为 { value } 结构：' + dataRelPath)
  }
  const entryProblem = validateSkinEntry(entryRaw)
  if (entryProblem) throw new Error(entryProblem)
  const skinEntry = entryRaw as unknown as SkinEntry
  const meta = checkSkinMeta({ namespace: ns!, skinKey: skinKey!, skinName: skinEntry.name })

  const expectedPrefix = `assets/${meta.namespace}/skin/`
  const declaredJsonSet = new Set(
    [skinEntry.tokens, skinEntry.slices, skinEntry.controls].filter((v): v is string => typeof v === 'string'),
  )
  for (const jsonPath of declaredJsonSet) {
    if (!jsonPath.startsWith(expectedPrefix)) {
      throw new Error(`皮肤配置文件路径与命名空间 ${meta.namespace} 不一致：${jsonPath}`)
    }
    if (!assetEntries.has(jsonPath)) {
      throw new Error('皮肤资源包子单元缺少已登记的配置文件：' + jsonPath)
    }
  }

  const seenLower = new Set<string>()
  const state = createDefaultState()
  state.meta = meta
  let rawTokens: Record<string, unknown> | undefined
  let rawSlices: Record<string, unknown> | undefined
  let rawControls: Record<string, unknown> | undefined

  for (const [relPath, entry] of assetEntries) {
    signal?.throwIfAborted()
    if (isSecureUiPath(relPath)) throw new Error('皮肤资源包包含安全界面保留目录文件：' + relPath)
    if (!relPath.startsWith(expectedPrefix) || !isPortablePath(relPath)) {
      throw new Error('资源包子单元包含不属于当前皮肤目录或非跨平台路径：' + relPath)
    }
    const lower = relPath.toLowerCase()
    if (seenLower.has(lower)) throw new Error('皮肤资源包存在大小写重名路径：' + relPath)
    seenLower.add(lower)

    if (declaredJsonSet.has(relPath)) {
      const obj = parseJsonObject(entry.bytes, assetDisplayPrefix + relPath)
      if (relPath === skinEntry.tokens) rawTokens = obj
      else if (relPath === skinEntry.slices) rawSlices = obj
      else if (relPath === skinEntry.controls) rawControls = obj
    } else if (/\.png$/iu.test(relPath)) {
      checkSkinTexturePath(relPath, meta.namespace)
      state.textures.set(relPath, await inspectPngEntry(entry.bytes, relPath, entry.hash))
    } else {
      throw new Error('皮肤资源包包含非皮肤 JSON 或非 PNG 贴图的多余文件：' + relPath)
    }
  }

  if (rawTokens !== undefined) {
    const isThemed = Object.hasOwn(rawTokens, 'light') || Object.hasOwn(rawTokens, 'dark')
    state.tokenMode = isThemed ? 'themed' : 'flat'
    const parsed = parseThemedTokens(rawTokens)
    if (parsed.rejected.length) throw new Error('tokens.json 校验失败：' + parsed.rejected[0]!)
    for (const [k, v] of Object.entries(parsed.value.light)) state.light.set(k, v)
    for (const [k, v] of Object.entries(parsed.value.dark)) state.dark.set(k, v)
  }
  if (rawSlices !== undefined) {
    const parsed = parseSlices(rawSlices)
    if (parsed.rejected.length) throw new Error('slices.json 校验失败：' + parsed.rejected[0]!)
    for (const [name, slice] of Object.entries(parsed.value)) {
      if (!slice.image.startsWith(expectedPrefix) || !state.textures.has(slice.image)) {
        throw new Error(`slices.json 引用的贴图不存在或越出当前皮肤命名空间：${slice.image}`)
      }
      state.slices.set(name, slice)
    }
  }
  if (rawControls !== undefined) {
    const parsed = parseControls(rawControls)
    if (parsed.rejected.length) throw new Error('controls.json 校验失败：' + parsed.rejected[0]!)
    for (const [name, control] of Object.entries(parsed.value)) {
      assertNoListPosition(name, control)
      if (control.fill) {
        if (!control.fill.image.startsWith(expectedPrefix) || !state.textures.has(control.fill.image)) {
          throw new Error(`controls.json 底图引用的贴图不存在或越出当前命名空间：${control.fill.image}`)
        }
        if (state.slices.has(name)) {
          throw new Error(`皮肤名 ${name} 同时出现于 slices.json 与 fill，违反互斥规则（Q85）。`)
        }
      }
      if (control.icon && (!control.icon.startsWith(expectedPrefix) || !state.textures.has(control.icon))) {
        throw new Error(`controls.json 图标引用的贴图不存在或越出当前命名空间：${control.icon}`)
      }
      state.controls.set(name, control)
    }
  }

  signal?.throwIfAborted()
  const uniqueTokens = new Set([...state.light.keys(), ...state.dark.keys()])
  if (!uniqueTokens.size && !state.slices.size && !state.controls.size) {
    throw new Error('皮肤分发包未包含任何有效的设计变量、九宫格切片或控件样式。')
  }
  return {
    meta,
    tokenCount: uniqueTokens.size,
    sliceCount: state.slices.size,
    controlCount: state.controls.size,
    textureCount: state.textures.size,
    workspace: editableSkin(state, currentHost),
  }
}

/** 预览并读回标准皮肤分发包（bundle 双子单元），确认替换前不改写当前工作区与源包。 */
export async function readSkinBundle(reader: PackReader, currentHost: () => HostBackend | undefined, signal?: AbortSignal) {
  const listed = await reader.files()
  signal?.throwIfAborted()
  if (!listed.length || listed.length > LISTING_LIMIT) {
    throw new Error('皮肤分发包文件数量异常或超出上限。')
  }
  const sizes = new Map<string, number>()
  let listedTotalBytes = 0
  for (const file of listed) {
    if (sizes.has(file.path)) throw new Error('皮肤分发包内存在重复路径：' + file.path)
    sizes.set(file.path, file.size)
    listedTotalBytes += file.size
    if (listedTotalBytes > PACK_BYTES) throw new Error('皮肤分发包总大小超出 1 GiB 上限。')
  }

  async function read(path: string): Promise<Uint8Array> {
    signal?.throwIfAborted()
    const size = sizes.get(path)
    if (size === undefined) throw new Error('皮肤分发包缺少文件：' + path)
    const bytes = await reader.read(path)
    signal?.throwIfAborted()
    if (bytes.byteLength !== size) throw new Error('文件长度在读取时发生变化：' + path)
    return bytes
  }

  const root = parseJsonObject(await read('pack.json'), 'pack.json')
  const { format, kind, id, name, version, publisher, units, ...extra } = root
  if (format !== 1 || kind !== 'bundle' || !Array.isArray(units) || Object.keys(extra).length) {
    throw new Error('只能读回本工作区导出的标准皮肤分发包（需为 kind: "bundle"）。')
  }
  if (typeof id !== 'string' || typeof name !== 'string' || typeof version !== 'string' || typeof publisher !== 'string') {
    throw new Error('皮肤分发包根清单缺少有效身份字段。')
  }
  const identity: PackIdentity = { id, name, version, publisher }
  checkBundleIdentity(identity)

  if (units.length !== 2 || !units.every((u): u is string => typeof u === 'string' && isSafeRelativePath(u))) {
    throw new Error('皮肤分发包须且仅须包含资源包与数据包两个子单元目录。')
  }
  const normalizedUnits = units.map(u => u.replace(/\/+$/u, ''))
  if (normalizedUnits[0] === normalizedUnits[1]) throw new Error('皮肤分发包的 units 目录重复。')
  if (!listed.every(f => f.path === 'pack.json' || normalizedUnits.some(u => f.path.startsWith(u + '/')))) {
    throw new Error('皮肤分发包根目录包含无关文件。')
  }

  let dataPrefix: string | undefined
  let assetPrefix: string | undefined
  let dataFilesMap: Record<string, string> | undefined
  let assetFilesMap: Record<string, string> | undefined

  for (const unitDir of normalizedUnits) {
    const prefix = unitDir + '/'
    const manifestPath = prefix + 'pack.json'
    const unitListed = listed.filter(f => f.path.startsWith(prefix)).map(f => f.path.slice(prefix.length))
    const manifest = parseJsonObject(await read(manifestPath), manifestPath)
    if (manifest.kind === 'datapack') {
      if (dataPrefix) throw new Error('皮肤分发包只能包含一个数据包子单元。')
      dataPrefix = prefix
      dataFilesMap = assertExactManifest(manifest, 'datapack', manifestPath)
      const declared = Object.keys(dataFilesMap)
      if (!declared.length || unitListed.length !== declared.length + 1 || !declared.every(p => unitListed.includes(p))) {
        throw new Error('数据包子单元清单与实际文件集合不一致。')
      }
    } else if (manifest.kind === 'resourcepack') {
      if (assetPrefix) throw new Error('皮肤分发包只能包含一个资源包子单元。')
      assetPrefix = prefix
      assetFilesMap = assertExactManifest(manifest, 'resourcepack', manifestPath)
      const declared = Object.keys(assetFilesMap)
      if (!declared.length || unitListed.length !== declared.length + 1 || !declared.every(p => unitListed.includes(p))) {
        throw new Error('资源包子单元清单与实际文件集合不一致。')
      }
    } else {
      throw new Error('皮肤分发包子单元只允许 datapack 与 resourcepack：' + manifestPath)
    }
  }

  if (!dataPrefix || !assetPrefix || !dataFilesMap || !assetFilesMap) {
    throw new Error('皮肤分发包必须同时包含 resourcepack 与 datapack 两个子单元。')
  }

  const dataRelPaths = Object.keys(dataFilesMap)
  if (dataRelPaths.length !== 1) throw new Error('皮肤分发包仅支持包含 1 条 ui:skins 皮肤登记。')
  const dataRelPath = dataRelPaths[0]!
  const dataBytes = await read(dataPrefix + dataRelPath)
  if (dataFilesMap[dataRelPath] !== await sha256(dataBytes)) {
    throw new Error('皮肤登记文件摘要与清单不符：' + dataRelPath)
  }

  const assetEntries = new Map<string, { bytes: Uint8Array; hash: string }>()
  for (const [relPath, expectedHash] of Object.entries(assetFilesMap)) {
    signal?.throwIfAborted()
    const bytes = await read(assetPrefix + relPath)
    if (expectedHash !== await sha256(bytes)) throw new Error('皮肤资源文件摘要与清单不符：' + relPath)
    assetEntries.set(relPath, { bytes, hash: expectedHash })
  }

  const parsedSkin = await parseSkinBundlePayload({
    dataRelPath,
    dataBytes,
    assetEntries,
    dataDisplayPrefix: dataPrefix,
    assetDisplayPrefix: assetPrefix,
  }, currentHost, signal)

  return {
    identity,
    ...parsedSkin,
  }
}
