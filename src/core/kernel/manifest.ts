// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 单元清单 pack.json 的解析与形状校验（设计文稿 TBD 7，doc-v1.4.0；装载管线 ① 解析清单、② 版本求解）。
// 只做形状与取值范围的机械校验；语义判定（契约兼容、落点、policy、签名……）一律交给 guard。

import { isTaggedHash, type TaggedHash } from '../../shared/hash'
import { isSafeRelativePath } from '../../shared/paths'

export type DataKind = 'datapack' | 'resourcepack'
export type CodeKind = 'plugin' | 'mod'
export type UnitKind = DataKind | CodeKind

export interface CapRequest {
  name: string
  optional: boolean
}

export interface Budget {
  archiveBytes?: number
  fileCount?: number
  fileBytes?: number
  ratio?: number
}

export interface Registration {
  slot: string
  name: string
  /** 落点为 translate:codec@1 时必填：非空、去重的格式名（附录 D Q52），运行时与 Worker 导出核对。 */
  formats?: readonly string[]
}

export interface HookDecl {
  slot: string
  phase: 'before' | 'after' | 'replace'
}

export interface Writes {
  hooks: HookDecl[]
  intercepts: string[]
  isolateProvides: string[]
  /** 可选预声明的服务或方法调用（格式 `<service>` 或 `<service>#<method>`）。 */
  invokes?: string[]
}

interface ManifestCommon {
  format: 1
  id: string
  version: string
  name: string
  publisher: string
}

/** 可清理性声明（§20.9、TBD 7，doc-v1.17.0）：none 不写持久数据；closed 永不可清理；public 可清理。 */
export type Persistence = 'none' | 'closed' | 'public'

export interface UnitManifest extends ManifestCommon {
  kind: UnitKind
  /** 代码单元必须声明，缺失由 guard 以 GUARD_PERSISTENCE_UNDECLARED 拒绝；数据单元不要求。 */
  persistence?: Persistence
  flagNamespaces?: string[]
  /** 相对路径 → sha256；覆盖除 pack.json 与 signature.json 外全部文件。 */
  files: Record<string, TaggedHash>
  /** 数据包／资源包声明的剧本 IR 版本（IR4、V4）。 */
  ir?: string
  entry?: string
  targets: string[]
  caps: CapRequest[]
  budget?: Budget
  registers: Registration[]
  writes: Writes
}

export interface BundleManifest extends ManifestCommon {
  kind: 'bundle'
  units: string[]
}

export type AnyManifest = UnitManifest | BundleManifest

export type ManifestResult =
  | { ok: true; manifest: AnyManifest }
  | { ok: false; code: 'LOADER_MANIFEST_INVALID' | 'LOADER_VERSION_UNSATISFIED'; detail: string }

/** 包内允许出现的顶层目录（TBD 7）。 */
export const CONTENT_ROOTS = ['data/', 'assets/', 'code/'] as const

const STABLE_ID = /^[a-z0-9][a-z0-9.-]{2,127}$/
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const IMPL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
/** script:presentation@1 的实现名即指令名（附录 D Q56），与 IR 的指令名同一写法。 */
const PRESENTATION_SLOT = 'script:presentation@1'
const OP_NAME = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z][a-z0-9-]{0,63}$/
/** 必须隔离运行、且登记项须声明 formats 的实现位（附录 D Q48／Q52）。 */
export const CODEC_SLOT = 'translate:codec@1'
const CAP_NAME = /^caps:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const KINDS: readonly string[] = ['datapack', 'resourcepack', 'plugin', 'mod', 'bundle']

export { isSafeRelativePath }

export function parseManifest(value: unknown): ManifestResult {
  const bad = (detail: string): ManifestResult => ({ ok: false, code: 'LOADER_MANIFEST_INVALID', detail })
  if (!isObject(value)) return bad('清单不是 JSON 对象')
  const v = value as Record<string, unknown>
  if (v.format !== 1) {
    return typeof v.format === 'number'
      ? { ok: false, code: 'LOADER_VERSION_UNSATISFIED', detail: `不支持的清单格式版本：${v.format}` }
      : bad('缺少 format')
  }
  if (typeof v.id !== 'string' || !STABLE_ID.test(v.id)) return bad('id 不是合法的稳定 ID')
  if (typeof v.version !== 'string' || !SEMVER.test(v.version)) return bad('version 不是合法的 semver')
  if (typeof v.name !== 'string' || !v.name) return bad('缺少 name')
  if (typeof v.publisher !== 'string' || !v.publisher) return bad('缺少 publisher')
  if (typeof v.kind !== 'string' || !KINDS.includes(v.kind)) return bad('kind 取值不合法')
  const common = { format: 1 as const, id: v.id, version: v.version, name: v.name, publisher: v.publisher }

  if (v.kind === 'bundle') {
    if (!Array.isArray(v.units) || v.units.length === 0) return bad('分发包须列出 units')
    if (!v.units.every((u) => typeof u === 'string' && isSafeRelativePath(u))) return bad('units 含非法路径')
    if (new Set(v.units).size !== v.units.length) return bad('units 有重复')
    return { ok: true, manifest: { ...common, kind: 'bundle', units: v.units as string[] } }
  }

  if (!isObject(v.files)) return bad('缺少 files')
  const files: Record<string, TaggedHash> = {}
  for (const [path, hash] of Object.entries(v.files as Record<string, unknown>)) {
    if (!isSafeRelativePath(path) || !CONTENT_ROOTS.some((r) => path.startsWith(r))) return bad(`files 含非法路径：${path}`)
    if (!isTaggedHash(hash)) return bad(`files 的哈希格式不正确：${path}`)
    files[path] = hash
  }

  const kind = v.kind as UnitKind
  const isData = kind === 'datapack' || kind === 'resourcepack'
  if (isData && typeof v.ir !== 'string') return bad('数据包／资源包须声明 ir')
  if (!isData) {
    if (typeof v.entry !== 'string' || !isSafeRelativePath(v.entry) || !v.entry.startsWith('code/')) return bad('代码单元须声明 code/ 下的 entry')
    // 只许单文件入口（附录 D Q76）：两端宿主都只暂存入口，包内模块之间的相对 import 不提供，单元须自行打包
    const codeFiles = Object.keys(files).filter((p) => p.startsWith('code/'))
    if (codeFiles.length !== 1 || codeFiles[0] !== v.entry) return bad('code/ 下只许有清单 entry 指向的单个文件（打包后的 ESM）')
    if (!isObject(v.budget)) return bad('代码单元须声明 budget')
  }

  const targets = optionalArray(v.targets)
  if (!targets || !targets.every((t) => typeof t === 'string')) return bad('targets 须为字符串数组')

  const capsRaw = optionalArray(v.caps)
  if (!capsRaw) return bad('caps 须为数组')
  const caps: CapRequest[] = []
  for (const c of capsRaw) {
    if (!isObject(c)) return bad('caps 的每一项须为对象')
    const cc = c as Record<string, unknown>
    if (typeof cc.name !== 'string' || !CAP_NAME.test(cc.name)) return bad('caps 的能力名不合法')
    if (cc.optional !== undefined && typeof cc.optional !== 'boolean') return bad('caps 的 optional 须为布尔值')
    caps.push({ name: cc.name, optional: cc.optional === true })
  }

  let budget: Budget | undefined
  if (v.budget !== undefined) {
    if (!isObject(v.budget)) return bad('budget 须为对象')
    budget = {}
    for (const [k, n] of Object.entries(v.budget as Record<string, unknown>)) {
      if (!['archiveBytes', 'fileCount', 'fileBytes', 'ratio'].includes(k)) return bad(`budget 含未知字段：${k}`)
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return bad(`budget.${k} 须为正数`)
      ;(budget as Record<string, number>)[k] = n
    }
  }

  const regRaw = optionalArray(v.registers)
  if (!regRaw) return bad('registers 须为数组')
  const registers: Registration[] = []
  for (const r of regRaw) {
    if (!isObject(r)) return bad('registers 的每一项须为对象')
    const rr = r as Record<string, unknown>
    if (typeof rr.slot !== 'string' || typeof rr.name !== 'string') return bad('registers 项不合法')
    if (!(rr.slot === PRESENTATION_SLOT ? OP_NAME : IMPL_NAME).test(rr.name)) return bad('registers 项不合法')
    if (rr.slot === CODEC_SLOT) {
      const formats = rr.formats
      if (!Array.isArray(formats) || formats.length === 0 || formats.some((x) => typeof x !== 'string' || !x.trim()) || new Set(formats).size !== formats.length) {
        return bad('translate:codec@1 的登记项须声明非空、去重的 formats')
      }
      registers.push({ slot: rr.slot, name: rr.name, formats: Object.freeze([...formats] as string[]) })
      continue
    }
    if (rr.formats !== undefined) return bad('只有 translate:codec@1 的登记项可以声明 formats')
    registers.push({ slot: rr.slot, name: rr.name })
  }

  let writes: Writes = { hooks: [], intercepts: [], isolateProvides: [] }
  if (v.writes !== undefined) {
    if (!isObject(v.writes)) return bad('writes 须为对象')
    const w = v.writes as Record<string, unknown>
    const hooksRaw = optionalArray(w.hooks), intercepts = optionalArray(w.intercepts), isolateProvides = optionalArray(w.isolateProvides)
    if (!hooksRaw || !intercepts || !isolateProvides) return bad('writes 的各项须为数组')
    const invokesRaw = w.invokes === undefined ? undefined : optionalArray(w.invokes)
    if (w.invokes !== undefined && !invokesRaw) return bad('writes.invokes 须为数组')
    const hooks: HookDecl[] = []
    for (const h of hooksRaw) {
      if (!isObject(h)) return bad('writes.hooks 的每一项须为对象')
      const hh = h as Record<string, unknown>
      if (typeof hh.slot !== 'string' || !['before', 'after', 'replace'].includes(hh.phase as string)) return bad('writes.hooks 项不合法')
      hooks.push({ slot: hh.slot, phase: hh.phase as HookDecl['phase'] })
    }
    if (!intercepts.every((s) => typeof s === 'string') || !isolateProvides.every((s) => typeof s === 'string')) return bad('writes 的服务名须为字符串')
    if (invokesRaw && !invokesRaw.every((s) => typeof s === 'string' && s.length > 0)) return bad('writes.invokes 的每一项须为非空字符串')
    writes = {
      hooks,
      intercepts: intercepts as string[],
      isolateProvides: isolateProvides as string[],
      ...(invokesRaw ? { invokes: invokesRaw as string[] } : {}),
    }
  }

  if (v.persistence !== undefined && !['none', 'closed', 'public'].includes(v.persistence as string)) return bad('persistence 只能取 none／closed／public')
  if (v.flagNamespaces !== undefined) {
    if (!Array.isArray(v.flagNamespaces) || !v.flagNamespaces.every((namespace) => typeof namespace === 'string' && /^[a-z0-9][a-z0-9_.-]{0,63}$/.test(namespace))) {
      return bad('flagNamespaces 须为合法命名空间的字符串数组')
    }
    if (new Set(v.flagNamespaces).size !== v.flagNamespaces.length) return bad('flagNamespaces 不得重复声明命名空间')
  }

  const manifest: UnitManifest = {
    ...common, kind, files,
    targets: targets as string[], caps, registers, writes,
  }
  if (v.persistence !== undefined) manifest.persistence = v.persistence as Persistence
  if (v.flagNamespaces !== undefined) manifest.flagNamespaces = [...v.flagNamespaces as string[]]
  if (isData) manifest.ir = v.ir as string
  else manifest.entry = v.entry as string
  if (budget) manifest.budget = budget
  return { ok: true, manifest }
}

function optionalArray(x: unknown): unknown[] | undefined {
  if (x === undefined) return []
  return Array.isArray(x) ? x : undefined
}

function isObject(x: unknown): boolean {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}
