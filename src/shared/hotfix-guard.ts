// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 热更新硬边界守卫（设计文稿 §14.5、§18 Online、§29 Phase 5 第 2 批，doc-v1.130.0）。
//
// 机械强制：
// 1. hotfix 只能更新四类可变单元（datapack / resourcepack / plugin / mod）及由它们组成的分发包（bundle）；
// 2. 严禁触及大插件（16 个根插件及 rpm.rootPlugins）、RPM（rpm.json）、内置包（rpm.builtinPacks）、
//    启动入口（index.html / editor.html / trust.html / boot/* / core/* / keys/*）或安全关键 UI 保留空间（assets/sui/*）；
// 3. 在清单解析与归档落地后双重校验，任何违例一律以 HOTFIX_FORBIDDEN_TARGET 拒绝，绝不交给装载器。

import { OnlineError, type OnlineErrorCode } from './online-errors'
import { buildEndpointUrl, validateEndpointUrl } from './online-protocol'
import type { HotfixManifest, HotfixPackageEntry, HotfixUnitKind } from './online-types'
import { PACK_BYTES, type ZipSource } from './pack-source'
import { isSafeRelativePath } from './paths'
import type { Rpm } from './rpm'
import { readZipDirectory, readZipEntry } from './zip'

export const HOTFIX_ALLOWED_KINDS: ReadonlySet<string> = new Set<HotfixUnitKind>([
  'datapack',
  'resourcepack',
  'plugin',
  'mod',
  'bundle',
])

const HOTFIX_SUBUNIT_KINDS: ReadonlySet<string> = new Set([
  'datapack',
  'resourcepack',
  'plugin',
  'mod',
])

/** 16 个根插件与保留骨架标识：即使未传入 RPM 也绝不允许热更新冒充。 */
export const HOTFIX_RESERVED_IDS: ReadonlySet<string> = new Set([
  'rpm',
  'boot',
  'core',
  'trust',
  'sui',
  'host',
  'kernel',
  'platform',
  'asset',
  'scriptplay',
  'stage',
  'audio',
  'text',
  'save',
  'translate',
  'battle',
  'explore',
  'growth',
  'collection',
  'extra',
  'online',
  'author',
])

const UNIT_ID_RE = /^[a-z0-9][a-z0-9.-]{2,127}$/
const SHA256_RE = /^sha256:[a-f0-9]{64}$/
const MAX_PACKAGES = 256
const MAX_PACK_JSON_BYTES = 4 * 1024 * 1024
const HOTFIX_ZIP_BUDGET = {
  archiveBytes: PACK_BYTES,
  fileCount: 100_000,
  fileBytes: 256 * 1024 * 1024,
  ratio: 100,
}

const FORBIDDEN_TOP_FILES: ReadonlySet<string> = new Set([
  'rpm.json',
  'index.html',
  'editor.html',
  'trust.html',
])

const FORBIDDEN_PREFIXES = [
  'core/',
  'boot/',
  'builtin/',
  'keys/',
  'src-tauri/',
  'assets/sui/',
  'trust/',
]

export interface HotfixRejectedEntry {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly code: OnlineErrorCode
  readonly message: string
}

export interface ParsedHotfixManifest {
  readonly manifest: HotfixManifest
  readonly rejected: readonly HotfixRejectedEntry[]
}

export function isForbiddenHotfixUnitId(id: string, rpm?: Rpm): boolean {
  const lower = id.trim().toLowerCase()
  if (!lower) return true
  if (HOTFIX_RESERVED_IDS.has(lower)) return true
  if (lower.startsWith('core.') || lower.startsWith('rpm.') || lower.startsWith('builtin.')) return true
  if (rpm) {
    if (rpm.rootPlugins.some((p) => p.id.toLowerCase() === lower)) return true
    if (rpm.builtinPacks.some((p) => p.id.toLowerCase() === lower)) return true
  }
  return false
}

export function isForbiddenHotfixPath(path: string): boolean {
  if (!isSafeRelativePath(path)) return true
  const lower = path.toLowerCase()
  if (FORBIDDEN_TOP_FILES.has(lower)) return true
  if (lower.endsWith('/rpm.json') || lower.endsWith('/trust.html')) return true
  if (lower.startsWith('offline-') && lower.endsWith('.js')) return true
  if (FORBIDDEN_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true
  if (lower.includes('/assets/sui/')) return true
  return false
}

function resolveArtifactUrl(rawUrl: string, baseUrl: string | undefined, allowLoopbackHttp: boolean): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新条目缺少下载地址')
  if (trimmed.startsWith('//')) {
    throw new OnlineError('ONLINE_ENDPOINT_INVALID', '禁止双斜杠开头的热更新归档路径', { endpointId: 'hotfix.artifact' })
  }
  if (trimmed.startsWith('/')) {
    if (!baseUrl) throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新相对地址缺少基础线路')
    return buildEndpointUrl(baseUrl, trimmed, { allowLoopbackHttp, endpointId: 'hotfix.artifact' }).href
  }
  const valid = validateEndpointUrl(trimmed, { allowLoopbackHttp, endpointId: 'hotfix.artifact' })
  if (new URL(valid.href).pathname.startsWith('//')) {
    throw new OnlineError('ONLINE_ENDPOINT_INVALID', '禁止双斜杠开头的热更新归档路径', { endpointId: 'hotfix.artifact' })
  }
  return valid.href
}

/**
 * 解析并校验远端热更新清单（GET /v1/hotfix/manifest）：
 * - 清单外层非法 → 抛出 HOTFIX_MANIFEST_INVALID；
 * - 单条目企图更新大插件／RPM／内置包或非法 kind → 归入 rejected（HOTFIX_FORBIDDEN_TARGET），绝不放行下载。
 */
export function parseHotfixManifest(
  raw: unknown,
  options: {
    readonly allowLoopbackHttp?: boolean
    readonly baseUrl?: string
    readonly rpm?: Rpm
  } = {},
): ParsedHotfixManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新清单不是合法 JSON 对象', { endpointId: 'hotfix.manifest' })
  }
  const obj = raw as Record<string, unknown>
  if (obj.format !== 1) {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', `不支持的热更新清单格式版本：${String(obj.format)}`, { endpointId: 'hotfix.manifest' })
  }
  const releaseId = typeof obj.releaseId === 'string' ? obj.releaseId.trim() : ''
  if (!releaseId || releaseId.length > 128) {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新清单缺少合法的 releaseId', { endpointId: 'hotfix.manifest' })
  }
  const publishedAt = typeof obj.publishedAt === 'number' && Number.isFinite(obj.publishedAt) && obj.publishedAt >= 0
    ? Math.floor(obj.publishedAt)
    : undefined
  if (publishedAt === undefined) {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新清单缺少合法的 publishedAt 时间戳', { endpointId: 'hotfix.manifest' })
  }
  if (!Array.isArray(obj.packages) || obj.packages.length > MAX_PACKAGES) {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新清单 packages 必须是有效数组且不超过 256 项', { endpointId: 'hotfix.manifest' })
  }

  // 禁止清单出现企图改写 RPM／根插件的顶层保留字段
  for (const forbiddenTop of ['rpm', 'rootPlugins', 'builtinPacks', 'manifestHash', 'boot']) {
    if (forbiddenTop in obj && obj[forbiddenTop] !== undefined) {
      throw new OnlineError(
        'HOTFIX_FORBIDDEN_TARGET',
        `热更新清单包含禁止的顶层字段「${forbiddenTop}」：热更新严禁触及大插件与 RPM`,
        { endpointId: 'hotfix.manifest' },
      )
    }
  }

  const packages: HotfixPackageEntry[] = []
  const rejected: HotfixRejectedEntry[] = []
  const seenIds = new Set<string>()
  const allowLoopbackHttp = options.allowLoopbackHttp === true

  for (const item of obj.packages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      rejected.push(Object.freeze({
        id: '(invalid)',
        name: '无效条目',
        version: '0.0.0',
        code: 'HOTFIX_MANIFEST_INVALID',
        message: '热更新条目格式无效',
      }))
      continue
    }
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const version = typeof rec.version === 'string' ? rec.version.trim() : ''
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim().slice(0, 128) : (id || '未知包')
    const kind = typeof rec.kind === 'string' ? rec.kind.trim() : ''
    const format = typeof rec.format === 'string' ? rec.format.trim() : 'zip'
    const sha256 = typeof rec.sha256 === 'string' ? rec.sha256.trim().toLowerCase() : ''

    // 硬约束 §14.5：先检查禁止目标（大插件／RPM／内置包／保留名）
    if (!HOTFIX_ALLOWED_KINDS.has(kind)) {
      rejected.push(Object.freeze({
        id: id || '(unknown)',
        name,
        version: version || '0.0.0',
        code: 'HOTFIX_FORBIDDEN_TARGET',
        message: `禁止热更新类型为「${kind || '未知'}」的目标：仅允许四类可变单元与分发包`,
      }))
      continue
    }
    if (!id || isForbiddenHotfixUnitId(id, options.rpm)) {
      rejected.push(Object.freeze({
        id: id || '(unknown)',
        name,
        version: version || '0.0.0',
        code: 'HOTFIX_FORBIDDEN_TARGET',
        message: `禁止热更新标识「${id || '空'}」：该标识命中根插件、RPM 或内置包保护列表`,
      }))
      continue
    }
    if (!UNIT_ID_RE.test(id) || !version || version.length > 64 || seenIds.has(id)) {
      rejected.push(Object.freeze({
        id,
        name,
        version: version || '0.0.0',
        code: 'HOTFIX_MANIFEST_INVALID',
        message: `热更新条目「${id}」标识、版本非法或重复`,
      }))
      continue
    }
    if (format !== 'zip' || !SHA256_RE.test(sha256)) {
      rejected.push(Object.freeze({
        id,
        name,
        version,
        code: 'HOTFIX_MANIFEST_INVALID',
        message: `热更新条目「${id}」仅支持 zip 格式且必须声明合法 sha256`,
      }))
      continue
    }
    let size: number | undefined
    if (rec.size !== undefined) {
      if (typeof rec.size !== 'number' || !Number.isInteger(rec.size) || rec.size <= 0 || rec.size > PACK_BYTES) {
        rejected.push(Object.freeze({
          id,
          name,
          version,
          code: 'HOTFIX_MANIFEST_INVALID',
          message: `热更新条目「${id}」声明体积超出范围或非法`,
        }))
        continue
      }
      size = rec.size
    }
    let url: string
    try {
      url = resolveArtifactUrl(typeof rec.url === 'string' ? rec.url : '', options.baseUrl, allowLoopbackHttp)
    } catch (error) {
      const err = error instanceof OnlineError ? error : new OnlineError('ONLINE_ENDPOINT_INVALID')
      rejected.push(Object.freeze({
        id,
        name,
        version,
        code: err.code,
        message: err.message,
      }))
      continue
    }
    seenIds.add(id)
    const notes = typeof rec.notes === 'string' && rec.notes.trim() ? rec.notes.trim().slice(0, 240) : undefined
    packages.push(Object.freeze({
      id,
      version,
      name,
      kind: kind as HotfixUnitKind,
      format: 'zip',
      url,
      sha256,
      ...(size !== undefined ? { size } : {}),
      required: rec.required === true,
      ...(notes ? { notes } : {}),
    }))
  }

  const minFrameworkBuild = typeof obj.minFrameworkBuild === 'string' && obj.minFrameworkBuild.trim()
    ? obj.minFrameworkBuild.trim().slice(0, 64)
    : undefined

  return Object.freeze({
    manifest: Object.freeze({
      format: 1,
      releaseId,
      publishedAt,
      ...(minFrameworkBuild ? { minFrameworkBuild } : {}),
      packages: Object.freeze(packages),
    }),
    rejected: Object.freeze(rejected),
  })
}

const decoder = new TextDecoder('utf-8', { fatal: true })

async function readJsonEntry(
  source: ZipSource,
  byPath: ReadonlyMap<string, Awaited<ReturnType<typeof readZipDirectory>>[number]>,
  path: string,
): Promise<Record<string, unknown>> {
  const entry = byPath.get(path)
  if (!entry) {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', `下载归档缺少必需清单：${path}`, { endpointId: 'hotfix.artifact' })
  }
  if (entry.size > MAX_PACK_JSON_BYTES) {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', `归档内清单 ${path} 超出上限`, { endpointId: 'hotfix.artifact' })
  }
  const bytes = await readZipEntry(source, entry)
  let parsed: unknown
  try {
    parsed = JSON.parse(decoder.decode(bytes))
  } catch {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', `归档内清单 ${path} 不是合法 UTF-8 JSON`, { endpointId: 'hotfix.artifact' })
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', `归档内清单 ${path} 顶层必须是对象`, { endpointId: 'hotfix.artifact' })
  }
  return parsed as Record<string, unknown>
}

/**
 * 归档级防线（§14.5）：在交给 KernelControl.load() 之前逐文件核对下载的 ZIP：
 * - 禁止包含 rpm.json / core/* / boot/* / builtin/* / keys/* / assets/sui/* 等路径；
 * - 核对 pack.json 的 kind、id、version 与远端清单一致且绝不命中大插件／RPM／内置包；
 * - 对 bundle 分发包递归校验全部子单元 pack.json。
 */
export async function assertHotfixArchiveSafe(
  source: ZipSource,
  expected: Pick<HotfixPackageEntry, 'id' | 'version' | 'kind'>,
  rpm?: Rpm,
): Promise<readonly string[]> {
  if (!HOTFIX_ALLOWED_KINDS.has(expected.kind) || isForbiddenHotfixUnitId(expected.id, rpm)) {
    throw new OnlineError('HOTFIX_FORBIDDEN_TARGET', `禁止热更新目标：${expected.id}（${expected.kind}）`, { endpointId: 'hotfix.artifact' })
  }

  let entries: Awaited<ReturnType<typeof readZipDirectory>>
  try {
    entries = await readZipDirectory(source, HOTFIX_ZIP_BUDGET)
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'ZIP 目录解析失败'
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', `热更新归档解析失败：${msg}`, { endpointId: 'hotfix.artifact' })
  }

  const byPath = new Map<string, (typeof entries)[number]>()
  for (const entry of entries) {
    if (isForbiddenHotfixPath(entry.path)) {
      throw new OnlineError(
        'HOTFIX_FORBIDDEN_TARGET',
        `热更新归档包含受保护或非法路径「${entry.path}」：禁止触及大插件、RPM 或安全关键 UI`,
        { endpointId: 'hotfix.artifact' },
      )
    }
    if (byPath.has(entry.path)) {
      throw new OnlineError('HOTFIX_MANIFEST_INVALID', `热更新归档包含重复路径：${entry.path}`, { endpointId: 'hotfix.artifact' })
    }
    byPath.set(entry.path, entry)
  }

  const rootManifest = await readJsonEntry(source, byPath, 'pack.json')
  const actualKind = typeof rootManifest.kind === 'string' ? rootManifest.kind : ''
  if (!HOTFIX_ALLOWED_KINDS.has(actualKind)) {
    throw new OnlineError(
      'HOTFIX_FORBIDDEN_TARGET',
      `归档 pack.json 声明了禁止类型「${actualKind}」：热更新严禁更新大插件或 RPM`,
      { endpointId: 'hotfix.artifact' },
    )
  }
  if (actualKind !== expected.kind) {
    throw new OnlineError(
      'HOTFIX_FORBIDDEN_TARGET',
      `归档声明类型（${actualKind}）与热更新清单（${expected.kind}）不一致`,
      { endpointId: 'hotfix.artifact' },
    )
  }

  if (actualKind === 'bundle') {
    const units = rootManifest.units
    if (!Array.isArray(units) || units.length === 0) {
      throw new OnlineError('HOTFIX_MANIFEST_INVALID', '热更新分发包缺少有效 units 列表', { endpointId: 'hotfix.artifact' })
    }
    const unitIds: string[] = []
    const seenDirs = new Set<string>()
    const seenSubIds = new Set<string>()
    const subValidationErrors: OnlineError[] = []
    for (const rawDir of units) {
      if (typeof rawDir !== 'string' || !isSafeRelativePath(rawDir)) {
        throw new OnlineError('HOTFIX_FORBIDDEN_TARGET', '热更新分发包包含非法子目录名', { endpointId: 'hotfix.artifact' })
      }
      if (seenDirs.has(rawDir)) {
        subValidationErrors.push(new OnlineError('HOTFIX_MANIFEST_INVALID', `分发包包含重复子目录：${rawDir}`, { endpointId: 'hotfix.artifact' }))
      }
      seenDirs.add(rawDir)
      const subManifest = await readJsonEntry(source, byPath, `${rawDir}/pack.json`)
      const subKind = typeof subManifest.kind === 'string' ? subManifest.kind : ''
      const subId = typeof subManifest.id === 'string' ? subManifest.id.trim() : ''
      const subVersion = typeof subManifest.version === 'string' ? subManifest.version.trim() : ''
      if (!HOTFIX_SUBUNIT_KINDS.has(subKind) || !subId || isForbiddenHotfixUnitId(subId, rpm)) {
        throw new OnlineError(
          'HOTFIX_FORBIDDEN_TARGET',
          `分发包子单元「${subId || rawDir}」（${subKind || '未知'}）触及禁止热更新目标`,
          { endpointId: 'hotfix.artifact' },
        )
      }
      if (!UNIT_ID_RE.test(subId) || !subVersion || subVersion.length > 64 || seenSubIds.has(subId)) {
        subValidationErrors.push(new OnlineError(
          'HOTFIX_MANIFEST_INVALID',
          `分发包子单元「${subId}」标识、版本非法或与同包其他子单元重名`,
          { endpointId: 'hotfix.artifact' },
        ))
      }
      if (subManifest.files && typeof subManifest.files === 'object' && !Array.isArray(subManifest.files)) {
        for (const rel of Object.keys(subManifest.files as Record<string, unknown>)) {
          if (!byPath.has(`${rawDir}/${rel}`)) {
            subValidationErrors.push(new OnlineError('HOTFIX_MANIFEST_INVALID', `分发包子单元「${subId}」缺少文件：${rel}`, { endpointId: 'hotfix.artifact' }))
            break
          }
        }
      }
      if ((subKind === 'plugin' || subKind === 'mod') && typeof subManifest.entry === 'string' && !byPath.has(`${rawDir}/${subManifest.entry}`)) {
        subValidationErrors.push(new OnlineError('HOTFIX_MANIFEST_INVALID', `分发包子单元「${subId}」缺少代码入口：${subManifest.entry}`, { endpointId: 'hotfix.artifact' }))
      }
      seenSubIds.add(subId)
      unitIds.push(subId)
    }
    if (subValidationErrors.length > 0) throw subValidationErrors[0]!
    const actualId = typeof rootManifest.id === 'string' ? rootManifest.id.trim() : ''
    const actualVersion = typeof rootManifest.version === 'string' ? rootManifest.version.trim() : ''
    if (actualId && isForbiddenHotfixUnitId(actualId, rpm)) {
      throw new OnlineError(
        'HOTFIX_FORBIDDEN_TARGET',
        `归档 pack.json 声明了受保护的单元标识「${actualId}」`,
        { endpointId: 'hotfix.artifact' },
      )
    }
    if (actualId !== expected.id || actualVersion !== expected.version) {
      throw new OnlineError(
        'HOTFIX_MANIFEST_INVALID',
        `归档清单身份（${actualId}@${actualVersion}）与热更新声明（${expected.id}@${expected.version}）不一致`,
        { endpointId: 'hotfix.artifact' },
      )
    }
    return Object.freeze(unitIds)
  }

  const actualId = typeof rootManifest.id === 'string' ? rootManifest.id.trim() : ''
  const actualVersion = typeof rootManifest.version === 'string' ? rootManifest.version.trim() : ''
  if (!actualId || isForbiddenHotfixUnitId(actualId, rpm)) {
    throw new OnlineError(
      'HOTFIX_FORBIDDEN_TARGET',
      `归档 pack.json 声明了受保护的单元标识「${actualId}」`,
      { endpointId: 'hotfix.artifact' },
    )
  }
  if (actualId !== expected.id || actualVersion !== expected.version) {
    throw new OnlineError(
      'HOTFIX_MANIFEST_INVALID',
      `归档清单身份（${actualId}@${actualVersion}）与热更新声明（${expected.id}@${expected.version}）不一致`,
      { endpointId: 'hotfix.artifact' },
    )
  }
  if (rootManifest.files && typeof rootManifest.files === 'object' && !Array.isArray(rootManifest.files)) {
    for (const rel of Object.keys(rootManifest.files as Record<string, unknown>)) {
      if (!byPath.has(rel)) {
        throw new OnlineError('HOTFIX_MANIFEST_INVALID', `热更新归档「${actualId}」缺少清单声明文件：${rel}`, { endpointId: 'hotfix.artifact' })
      }
    }
  }
  if ((actualKind === 'plugin' || actualKind === 'mod') && typeof rootManifest.entry === 'string' && !byPath.has(rootManifest.entry)) {
    throw new OnlineError('HOTFIX_MANIFEST_INVALID', `热更新归档「${actualId}」缺少代码入口：${rootManifest.entry}`, { endpointId: 'hotfix.artifact' })
  }
  return Object.freeze([actualId])
}
