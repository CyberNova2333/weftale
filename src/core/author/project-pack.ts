// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Author 整项目多图多章节工作区与标准 bundle 导出／跨会话读回（设计文稿 §9、§14.7 V5、§18、§30、TBD 7／9／15，doc-v1.147.0／Q126）。
// 纯核心模块：只依赖同模块与 shared 工具，严禁跨插件引用 Kernel 或 ScriptPlay，不触碰 DOM 或宿主私有 API。

import { toBytes, utf8Decode } from '../../shared/bytes'
import { IR_CURRENT } from '../../shared/contract'
import { sha256 } from '../../shared/hash'
import type { HostBackend } from '../../shared/host-types'
import { IR_V1_SCHEMA, irBudgetProblem, validateIr, type Condition, type FlagOp, type IrText, type ScriptGraph } from '../../shared/ir'
import { canonicalize } from '../../shared/jcs'
import { validateSchema, type Schema } from '../../shared/json-schema'
import { RESERVED_NAMESPACES } from '../../shared/pack-identity'
import { packFilename, publishPack, type PackFormat, type PackIdentity, type PackOutput } from '../../shared/pack-output'
import { LISTING_LIMIT, PACK_BYTES, PACK_FILE_BYTES, type PackReader } from '../../shared/pack-source'
import { isPortablePath, isSafeRelativePath, isSecureUiPath } from '../../shared/paths'
import { checkIrCompatibility, EditorError, type Draft } from './doc'
import { createLanguageWorkspaceFromTables, parseLanguageTableBytes, type LanguageWorkspace, type ParsedLanguageTable } from './language-pack'
import { checkMediaPath, createMediaWorkspaceFromEntries, inspectMediaBytes, type MediaAssetEntry, type MediaWorkspace } from './media-pack'
import { buildSkinPayloadFromSnapshot, parseSkinBundlePayload, type SkinMeta, type SkinWorkspace } from './skin-pack'
import { verifyWorkshopSignature } from './workshop'

const NS_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/u
const MAX_PROJECT_BUNDLE_ID = 112
const TEXT = new TextEncoder()
const PROTO_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  if (PROTO_KEYS.has(key)) throw new Error('禁止使用保留原型键作为路径：' + key)
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

const CHAPTER_SCHEMA = {
  $defs: IR_V1_SCHEMA.$defs,
  type: 'object',
  properties: {
    title: { $ref: '#/$defs/text' },
    entry: { $ref: '#/$defs/nsName' },
    after: { $ref: '#/$defs/nsName' },
    before: { $ref: '#/$defs/nsName' },
    requires: { $ref: '#/$defs/condition' },
  },
  required: ['title', 'entry'],
  additionalProperties: false,
  not: { required: ['after', 'before'] },
}

export interface ProjectChapter {
  readonly id: string
  readonly title: IrText
  readonly entry: string
  readonly after?: string
  readonly before?: string
  readonly requires?: Condition
}

export interface AttachedSignedPluginInput {
  readonly manifest: string | Uint8Array
  readonly code: Uint8Array
  readonly signatureJson: string | Uint8Array
}

export interface AttachedSignedPlugin {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly publisher: string
  readonly manifestBytes: Uint8Array
  readonly codeBytes: Uint8Array
  readonly signatureBytes: Uint8Array
  readonly entryHash: string
}

export interface ProjectReadonlySnapshot {
  readonly activeGraphId: string | undefined
  readonly graphs: Readonly<Record<string, Draft>>
  readonly chapters: readonly ProjectChapter[]
  readonly flagNamespaces: readonly string[]
}

export interface ProjectPublishSources {
  readonly media?: MediaWorkspace
  readonly languages?: LanguageWorkspace
  readonly skin?: SkinWorkspace
}

export interface ProjectBundleSummary {
  readonly graphCount: number
  readonly chapterCount: number
  readonly mediaCount: number
  readonly imageCount: number
  readonly audioCount: number
  readonly languageCount: number
  readonly languageKeyCount: number
  readonly hasSkin: boolean
  readonly skinName?: string
  readonly pluginCount: number
  readonly pluginIds: readonly string[]
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function parseJsonObject(bytes: Uint8Array, path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(utf8Decode(bytes))
    if (isPlainObject(value)) return value
  } catch { /* 统一指明出错文件路径 */ }
  throw new Error('需要 UTF-8 编码的 JSON 对象：' + path)
}

function jsonBytes(value: unknown, label: string): Uint8Array {
  const bytes = toBytes(canonicalize(value))
  if (bytes.byteLength > PACK_FILE_BYTES) throw new Error(label + ' 超出单文件大小上限 256 MiB。')
  return bytes
}

export function checkProjectBundleIdentity(identity: PackIdentity): string {
  const filename = packFilename(identity)
  if (identity.id.length > MAX_PROJECT_BUNDLE_ID) {
    throw new Error('项目分发包 ID 最多 112 个字符，以便为资源与数据子单元附加后缀。')
  }
  return filename
}

function entryPath(registry: 'graphs' | 'chapters', id: string): string {
  const split = id.indexOf(':')
  const ns = id.slice(0, split)
  const local = id.slice(split + 1)
  const path = `data/script/${registry}/${ns}/${local}.json`
  if (
    split < 1
    || !NS_RE.test(ns)
    || RESERVED_NAMESPACES.includes(ns)
    || !local
    || /[\s#]/u.test(local)
    || local.length > 256
    || local.split('/').some((part) => !part || part.startsWith('.'))
    || !isPortablePath(path)
    || /[\uD800-\uDFFF]/u.test(path)
    || path.split('/').some((part) => TEXT.encode(part).length > 255)
  ) {
    throw new Error(`${registry === 'graphs' ? '剧图' : '章节'} ID 无法写成标准数据路径：${id}`)
  }
  return path
}

function validateChapterValue(id: string, value: unknown): ProjectChapter {
  entryPath('chapters', id)
  if (!isPlainObject(value)) throw new Error(`章节 ${id} 须为对象。`)
  const budget = irBudgetProblem(value)
  if (budget) throw new Error(`章节 ${id} · ${budget}`)
  const shape = validateSchema(CHAPTER_SCHEMA as unknown as Schema, value)
  if (shape) throw new Error(`章节 ${id} · ${shape}`)
  const v = value as Record<string, unknown>
  return structuredClone({
    id,
    title: v.title as IrText,
    entry: v.entry as string,
    ...(v.after !== undefined ? { after: v.after as string } : {}),
    ...(v.before !== undefined ? { before: v.before as string } : {}),
    ...(v.requires !== undefined ? { requires: v.requires as Condition } : {}),
  })
}

function checkChaptersTopology(chapters: ReadonlyMap<string, ProjectChapter>, graphs: ReadonlyMap<string, Draft>): void {
  if (!chapters.size) throw new Error('整项目包至少需要配置 1 个章节入口。')
  const anchorOf = (c: ProjectChapter) => c.after ?? c.before
  for (const [id, c] of chapters) {
    if (!graphs.has(c.entry)) throw new Error(`章节 ${id} 的入口剧图不存在于当前项目中：${c.entry}`)
    const anchor = anchorOf(c)
    if (anchor !== undefined && !chapters.has(anchor)) throw new Error(`章节 ${id} 引用的排序锚点不在当前项目中：${anchor}`)
  }
  const done = new Set<string>()
  for (const start of chapters.keys()) {
    const walking = new Set<string>()
    let at: string | undefined = start
    while (at !== undefined && chapters.has(at) && !done.has(at)) {
      if (walking.has(at)) throw new Error(`章节排序关系成环：${at}`)
      walking.add(at)
      at = anchorOf(chapters.get(at)!)
    }
    for (const id of walking) done.add(id)
  }
}

function validateNamespaces(flagNamespaces: readonly string[]): string[] {
  if (!Array.isArray(flagNamespaces)) throw new Error('旗标命名空间须为列表。')
  const seen = new Set<string>()
  const out: string[] = []
  for (const ns of flagNamespaces) {
    if (typeof ns !== 'string' || !NS_RE.test(ns) || RESERVED_NAMESPACES.includes(ns)) {
      throw new Error('旗标命名空间无效或属于框架保留名：' + String(ns))
    }
    if (seen.has(ns)) throw new Error('旗标命名空间重复：' + ns)
    seen.add(ns)
    out.push(ns)
  }
  return out
}

function validateGraphsCollection(graphs: ReadonlyMap<string, Draft>, declaredNamespaces: ReadonlySet<string>): ScriptGraph[] {
  if (!graphs.size) throw new Error('整项目包至少需要包含 1 张剧图。')
  const validated = new Map<string, ScriptGraph>()
  for (const [keyId, draft] of [...graphs.entries()].sort(([a], [b]) => compareText(a, b))) {
    const id = typeof draft.id === 'string' ? draft.id : keyId
    if (id !== keyId) throw new Error(`剧图 ID 与索引不一致：${keyId} / ${id}`)
    entryPath('graphs', id)
    checkIrCompatibility(draft.ir)
    const result = validateIr(draft)
    if (!result.ok) throw new EditorError(`${id} · ${result.detail}`, result.code, result.detail)
    validated.set(id, result.graph)
  }
  for (const graph of validated.values()) {
    for (const edge of graph.edges) {
      const split = edge.to.indexOf('#')
      if (split < 0) continue
      const targetGraph = edge.to.slice(0, split)
      const targetNode = edge.to.slice(split + 1)
      const dest = validated.get(targetGraph)
      if (!dest || !Object.hasOwn(dest.nodes, targetNode)) {
        throw new Error(`${graph.id}#${edge.from} 的跨图连线 ${edge.id ?? ''} 找不到目标：${edge.to}`)
      }
    }
    for (const [nodeId, node] of Object.entries(graph.nodes)) {
      for (const [idx, ins] of node.body.entries()) {
        if (ins.op !== 'core:set') continue
        for (const { flag } of ins.args!.ops as FlagOp[]) {
          const ns = flag.split(':')[0]!
          if (!declaredNamespaces.has(ns)) {
            throw new Error(`${graph.id}#${nodeId} 第 ${idx + 1} 条写入的旗标未在项目中声明命名空间：${flag}`)
          }
        }
      }
    }
  }
  return [...validated.values()]
}

async function verifySignedPluginUnit(
  input: AttachedSignedPluginInput,
  pathPrefix = '',
  newPublication = false,
): Promise<AttachedSignedPlugin> {
  const manifestBytes = toBytes(input.manifest)
  const signatureBytesRaw = toBytes(input.signatureJson)
  const manifestObj = parseJsonObject(manifestBytes, pathPrefix + 'pack.json')
  const kind = manifestObj.kind
  if (kind === 'mod') {
    throw new Error('整项目分发包只允许附带已签名工坊命令插件（plugin），禁止混入节点提示 Mod。')
  }
  if (manifestObj.format !== 1 || kind !== 'plugin' || manifestObj.entry !== 'code/index.js') {
    throw new Error(`附带插件清单格式或入口不合格（仅支持 format: 1、kind: "plugin"、entry: "code/index.js"）：${pathPrefix}pack.json`)
  }
  const identity: PackIdentity = {
    id: manifestObj.id as string,
    version: manifestObj.version as string,
    name: manifestObj.name as string,
    publisher: manifestObj.publisher as string,
  }
  packFilename(identity)
  if (identity.id.includes('..') || identity.id.endsWith('.') || !isPortablePath(`units/plugins/${identity.id}/pack.json`)) {
    throw new Error('附带插件 ID 无法作为安全的子单元目录名：' + identity.id)
  }
  if (manifestObj.caps !== undefined && (!Array.isArray(manifestObj.caps) || manifestObj.caps.length > 0)) {
    throw new Error('整项目分发包附带的工坊插件禁止声明能力请求（caps）：' + identity.id)
  }
  const writes = manifestObj.writes
  if (isPlainObject(writes) && Array.isArray(writes.hooks) && writes.hooks.some((h) => isPlainObject(h) && h.slot === 'editor:resolve-node')) {
    throw new Error('整项目分发包禁止附带包含编辑器节点钩子（editor:resolve-node）的扩展。')
  }
  if (writes !== undefined) {
    if (!isPlainObject(writes)) {
      throw new Error('整项目分发包附带的工坊插件 writes 字段格式不合法：' + identity.id)
    }
    for (const field of ['hooks', 'intercepts', 'isolateProvides', 'invokes'] as const) {
      const val = writes[field]
      if (val !== undefined && (!Array.isArray(val) || val.length > 0)) {
        throw new Error('整项目分发包附带的工坊插件禁止声明任何写边（writes）：' + identity.id)
      }
    }
  }
  const registers = manifestObj.registers
  if (
    !Array.isArray(registers)
    || registers.length === 0
    || !registers.every((r) => isPlainObject(r) && r.slot === 'script:command-set@1' && typeof r.name === 'string' && r.name.length > 0)
  ) {
    throw new Error('附带插件仅允许登记非空的 script:command-set@1 命令集：' + identity.id)
  }
  const files = manifestObj.files
  if (!isPlainObject(files) || Object.keys(files).length !== 1 || typeof files['code/index.js'] !== 'string') {
    throw new Error('附带插件 files 清单仅允许包含单文件 code/index.js：' + identity.id)
  }
  const codeBytes = input.code.slice()
  if (codeBytes.byteLength > PACK_FILE_BYTES) {
    throw new Error('附带插件 code/index.js 超出单文件上限 256 MiB：' + identity.id)
  }
  const entryHash = await sha256(codeBytes)
  if (files['code/index.js'] !== entryHash) {
    throw new Error(`附带插件 ${identity.id} 的 code/index.js 哈希与 pack.json 不符，请重新构建并签名。`)
  }
  const canonicalManifestText = canonicalize(manifestObj)
  const verifiedSigBytes = await verifyWorkshopSignature(utf8Decode(signatureBytesRaw), canonicalManifestText, newPublication)
  return Object.freeze({
    id: identity.id,
    name: identity.name,
    version: identity.version,
    publisher: identity.publisher,
    manifestBytes: jsonBytes(manifestObj, 'plugin pack.json'),
    codeBytes,
    signatureBytes: verifiedSigBytes,
    entryHash,
  })
}

export interface ProjectWorkspaceHooks {
  readonly initialDraft?: Draft | undefined
  readonly onActivateGraph?: (draft: Draft) => void
  readonly currentHost?: () => HostBackend | undefined
  readonly media?: MediaWorkspace
  readonly languages?: LanguageWorkspace
  readonly skin?: SkinWorkspace
}

export interface ProjectBundleData {
  readonly identity: PackIdentity
  readonly summary: ProjectBundleSummary
  readonly activeGraphId: string
  readonly graphs: readonly ScriptGraph[]
  readonly chapters: readonly ProjectChapter[]
  readonly flagNamespaces: readonly string[]
  readonly mediaWorkspace: MediaWorkspace
  readonly languageWorkspace: LanguageWorkspace
  readonly skinWorkspace: SkinWorkspace | undefined
  readonly signedPlugins: readonly AttachedSignedPlugin[]
  readonly workspace: ProjectWorkspace
}

interface ProjectState {
  activeGraphId: string | undefined
  readonly graphs: Map<string, Draft>
  readonly chapters: Map<string, ProjectChapter>
  flagNamespaces: string[]
  readonly plugins: Map<string, AttachedSignedPlugin>
  media: MediaWorkspace
  languages: LanguageWorkspace
  skin: SkinWorkspace | undefined
}

function editableProject(state: ProjectState, hooks: ProjectWorkspaceHooks = {}) {
  function snapshot(): ProjectReadonlySnapshot {
    const graphs: Record<string, Draft> = {}
    for (const id of [...state.graphs.keys()].sort(compareText)) {
      Object.defineProperty(graphs, id, { value: structuredClone(state.graphs.get(id)!), enumerable: true, configurable: true, writable: true })
    }
    return Object.freeze({
      activeGraphId: state.activeGraphId,
      graphs,
      chapters: [...state.chapters.values()].map((c) => structuredClone(c)),
      flagNamespaces: [...state.flagNamespaces],
    })
  }

  return {
    activeGraphId: (): string | undefined => state.activeGraphId,
    listGraphs: (): string[] => [...state.graphs.keys()].sort(compareText),
    graph: (id: string): Draft | undefined => {
      const g = state.graphs.get(id)
      return g === undefined ? undefined : structuredClone(g)
    },
    putGraph(draft: unknown, activate = false): string {
      if (!isPlainObject(draft)) throw new Error('剧图草稿须为 JSON 对象。')
      const id = draft.id
      if (typeof id !== 'string') throw new Error('剧图必须包含有效的字符串 id（例如 demo:intro）。')
      entryPath('graphs', id)
      if (Object.hasOwn(draft, 'ir')) checkIrCompatibility(draft.ir)
      const cloned = structuredClone(draft)
      state.graphs.set(id, cloned)
      if (activate || state.activeGraphId === undefined) {
        state.activeGraphId = id
        hooks.onActivateGraph?.(structuredClone(cloned))
      }
      return id
    },
    syncActiveDraft(draft: Draft | undefined): void {
      if (!draft || typeof draft.id !== 'string') return
      try { entryPath('graphs', draft.id) } catch { return }
      if (Object.hasOwn(draft, 'ir')) {
        try { checkIrCompatibility(draft.ir) } catch { return }
      }
      state.graphs.set(draft.id, structuredClone(draft))
      state.activeGraphId = draft.id
    },
    activateGraph(id: string): Draft {
      const existing = state.graphs.get(id)
      if (!existing) throw new Error('项目中找不到剧图：' + id)
      state.activeGraphId = id
      const copy = structuredClone(existing)
      hooks.onActivateGraph?.(structuredClone(copy))
      return copy
    },
    removeGraph(id: string): boolean {
      const removed = state.graphs.delete(id)
      if (removed && state.activeGraphId === id) {
        const nextId = [...state.graphs.keys()].sort(compareText)[0]
        state.activeGraphId = nextId
        if (nextId) hooks.onActivateGraph?.(structuredClone(state.graphs.get(nextId)!))
      }
      return removed
    },
    listChapters: (): ProjectChapter[] => [...state.chapters.values()].map((c) => structuredClone(c)),
    putChapter(chapter: ProjectChapter): ProjectChapter {
      if (!chapter || typeof chapter !== 'object') throw new Error('章节定义须为对象。')
      const { id, ...rest } = chapter
      const valid = validateChapterValue(id, rest)
      state.chapters.set(id, valid)
      return structuredClone(valid)
    },
    removeChapter: (id: string): boolean => state.chapters.delete(id),
    flagNamespaces: (): string[] => [...state.flagNamespaces],
    setFlagNamespaces(namespaces: readonly string[]): string[] {
      state.flagNamespaces = validateNamespaces(namespaces)
      return [...state.flagNamespaces]
    },
    signedPlugins: () => [...state.plugins.values()]
      .sort((a, b) => compareText(a.id, b.id))
      .map((p) => Object.freeze({ id: p.id, name: p.name, version: p.version, publisher: p.publisher, entryHash: p.entryHash })),
    rawSignedPlugins: (): AttachedSignedPlugin[] => [...state.plugins.values()].sort((a, b) => compareText(a.id, b.id)),
    async attachSignedPlugin(input: AttachedSignedPluginInput): Promise<AttachedSignedPlugin> {
      const verified = await verifySignedPluginUnit(input, '', true)
      state.plugins.set(verified.id, verified)
      return verified
    },
    removeSignedPlugin: (id: string): boolean => state.plugins.delete(id),
    media: (): MediaWorkspace => state.media,
    setMedia(media: MediaWorkspace): void { state.media = media },
    languages: (): LanguageWorkspace => state.languages,
    setLanguages(languages: LanguageWorkspace): void { state.languages = languages },
    skin: (): SkinWorkspace | undefined => state.skin,
    setSkin(skin: SkinWorkspace | undefined): void { state.skin = skin },
    hasContent(): boolean {
      if (state.graphs.size > 1 || state.chapters.size > 0 || state.flagNamespaces.length > 0 || state.plugins.size > 0) return true
      if (state.media.entries().length > 0 || state.languages.files().size > 0 || (state.skin?.hasEntries() ?? false)) return true
      const only = state.graphs.size === 1 ? [...state.graphs.values()][0] : undefined
      if (!only) return false
      const nodes = isPlainObject(only.nodes) ? Object.values(only.nodes) : []
      const hasBody = nodes.some((n) => isPlainObject(n) && Array.isArray(n.body) && n.body.length > 0)
      const hasEdges = Array.isArray(only.edges) && only.edges.length > 0
      return nodes.length > 1 || hasBody || hasEdges
    },
    snapshot,
    replaceFrom(data: ProjectBundleData): void {
      state.graphs.clear()
      for (const g of data.graphs) state.graphs.set(g.id, structuredClone(g as unknown as Draft))
      state.chapters.clear()
      for (const c of data.chapters) state.chapters.set(c.id, structuredClone(c))
      state.flagNamespaces = [...data.flagNamespaces]
      state.plugins.clear()
      for (const p of data.signedPlugins) state.plugins.set(p.id, p)
      state.media = data.mediaWorkspace
      state.languages = data.languageWorkspace
      state.skin = data.skinWorkspace
      state.activeGraphId = data.activeGraphId
      const active = state.graphs.get(data.activeGraphId)
      if (active) hooks.onActivateGraph?.(structuredClone(active))
    },
    async publish(identity: PackIdentity, format: PackFormat, sources?: ProjectPublishSources): Promise<PackOutput> {
      const filename = checkProjectBundleIdentity(identity)
      const declaredNamespaces = validateNamespaces(state.flagNamespaces)
      const graphs = validateGraphsCollection(state.graphs, new Set(declaredNamespaces))
      checkChaptersTopology(state.chapters, state.graphs)

      const mediaWs = sources?.media ?? state.media
      const langWs = sources?.languages ?? state.languages
      const skinWs = sources && Object.hasOwn(sources, 'skin') ? sources.skin : state.skin
      const skinPayload = skinWs && skinWs.hasEntries()
        ? await buildSkinPayloadFromSnapshot(skinWs.snapshot())
        : undefined

      const assetFiles: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>
      const assetHashes: Record<string, string> = Object.create(null) as Record<string, string>
      const assetLower = new Set<string>()
      const putAsset = (path: string, bytes: Uint8Array, hash: string) => {
        if (!isSafeRelativePath(path) || !isPortablePath(path)) throw new Error('资源路径不合法：' + path)
        if (isSecureUiPath(path)) throw new Error('资源路径属于安全界面保留目录：' + path)
        if (bytes.byteLength > PACK_FILE_BYTES) throw new Error('资源文件超出 256 MiB 上限：' + path)
        const lower = path.toLowerCase()
        if (assetLower.has(lower)) throw new Error('整项目资源包存在跨类或大小写重名路径：' + path)
        assetLower.add(lower)
        setOwn(assetFiles, path, bytes)
        setOwn(assetHashes, path, hash)
      }

      if (skinPayload) {
        for (const [rel, bytes] of Object.entries(skinPayload.assetFiles)) {
          putAsset(rel, bytes, skinPayload.assetHashes[rel]!)
        }
      }
      for (const item of mediaWs.entries()) {
        if (/^assets\/[^/]+\/skin\//iu.test(item.path)) {
          throw new Error('媒体资源不能放入皮肤保留目录 assets/<命名空间>/skin/：' + item.path)
        }
        const bytes = new Uint8Array(await item.blob.arrayBuffer())
        putAsset(item.path, bytes, item.hash)
      }
      for (const [path, blob] of [...langWs.files().entries()].sort(([a], [b]) => compareText(a, b))) {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        putAsset(path, bytes, await sha256(bytes))
      }

      const verifiedPlugins: AttachedSignedPlugin[] = []
      const seenUnitIds = new Set<string>([`${identity.id}.data`])
      const seenPluginDirsLower = new Set<string>()
      const hasAssets = Object.keys(assetFiles).length > 0
      if (hasAssets) {
        if (seenUnitIds.has(`${identity.id}.assets`)) throw new Error('项目子单元 ID 冲突。')
        seenUnitIds.add(`${identity.id}.assets`)
      }
      for (const attached of [...state.plugins.values()].sort((a, b) => compareText(a.id, b.id))) {
        const rechecked = await verifySignedPluginUnit({
          manifest: attached.manifestBytes,
          code: attached.codeBytes,
          signatureJson: attached.signatureBytes,
        }, '', true)
        if (seenUnitIds.has(rechecked.id)) throw new Error(`附带插件 ID ${rechecked.id} 与项目子单元 ID 冲突。`)
        const lowerDir = rechecked.id.toLowerCase()
        if (seenPluginDirsLower.has(lowerDir)) throw new Error(`附带插件目录存在大小写重名冲突：${rechecked.id}`)
        seenPluginDirsLower.add(lowerDir)
        seenUnitIds.add(rechecked.id)
        verifiedPlugins.push(rechecked)
      }

      const dataFiles: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>
      const dataHashes: Record<string, string> = Object.create(null) as Record<string, string>
      const dataLower = new Set<string>()
      const putData = async (path: string, bytes: Uint8Array, precomputedHash?: string) => {
        const lower = path.toLowerCase()
        if (dataLower.has(lower)) throw new Error('数据包子单元存在大小写重名路径：' + path)
        dataLower.add(lower)
        setOwn(dataFiles, path, bytes)
        setOwn(dataHashes, path, precomputedHash ?? await sha256(bytes))
      }
      for (const graph of graphs) {
        await putData(entryPath('graphs', graph.id), jsonBytes({ value: graph }, `剧图 ${graph.id}`))
      }
      for (const chapter of state.chapters.values()) {
        const { id, title, entry, after, before, requires } = chapter
        const value = {
          title,
          entry,
          ...(after !== undefined ? { after } : {}),
          ...(before !== undefined ? { before } : {}),
          ...(requires !== undefined ? { requires } : {}),
        }
        await putData(entryPath('chapters', id), jsonBytes({ value }, `章节 ${id}`))
      }
      if (skinPayload) {
        await putData(skinPayload.dataRelPath, skinPayload.dataBytes, skinPayload.dataHash)
      }

      const units: string[] = []
      const allFiles: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>

      if (hasAssets) {
        const dir = 'units/assets'
        units.push(dir)
        setOwn(allFiles, `${dir}/pack.json`, jsonBytes({
          format: 1,
          kind: 'resourcepack',
          ir: '^' + IR_CURRENT,
          id: `${identity.id}.assets`,
          version: identity.version,
          name: `${identity.name}（资源）`,
          publisher: identity.publisher,
          files: assetHashes,
        }, '资源包子单元清单'))
        for (const [rel, bytes] of Object.entries(assetFiles)) setOwn(allFiles, `${dir}/${rel}`, bytes)
      }

      for (const p of verifiedPlugins) {
        const dir = `units/plugins/${p.id}`
        units.push(dir)
        setOwn(allFiles, `${dir}/pack.json`, p.manifestBytes)
        setOwn(allFiles, `${dir}/code/index.js`, p.codeBytes)
        setOwn(allFiles, `${dir}/signature.json`, p.signatureBytes)
      }

      const dataDir = 'units/data'
      units.push(dataDir)
      setOwn(allFiles, `${dataDir}/pack.json`, jsonBytes({
        format: 1,
        kind: 'datapack',
        ir: '^' + IR_CURRENT,
        id: `${identity.id}.data`,
        version: identity.version,
        name: `${identity.name}（数据）`,
        publisher: identity.publisher,
        ...(declaredNamespaces.length ? { flagNamespaces: declaredNamespaces } : {}),
        files: dataHashes,
      }, '数据包子单元清单'))
      for (const [rel, bytes] of Object.entries(dataFiles)) setOwn(allFiles, `${dataDir}/${rel}`, bytes)

      setOwn(allFiles, 'pack.json', jsonBytes({
        format: 1,
        kind: 'bundle',
        id: identity.id,
        version: identity.version,
        name: identity.name,
        publisher: identity.publisher,
        units,
      }, '项目分发包根清单'))

      const entries = Object.values(allFiles)
      if (entries.length > LISTING_LIMIT) throw new Error('整项目分发包文件数量超出 100,000 上限。')
      let totalBytes = 0
      for (const bytes of entries) {
        totalBytes += bytes.byteLength
        if (totalBytes > PACK_BYTES) throw new Error('整项目分发包总大小超出 1 GiB 上限。')
      }
      return publishPack(allFiles, filename, format, hooks.currentHost?.())
    },
  }
}

export function createProjectWorkspace(hooks: ProjectWorkspaceHooks = {}) {
  const host = hooks.currentHost
  const state: ProjectState = {
    activeGraphId: undefined,
    graphs: new Map(),
    chapters: new Map(),
    flagNamespaces: [],
    plugins: new Map(),
    media: hooks.media ?? createMediaWorkspaceFromEntries([], host),
    languages: hooks.languages ?? createLanguageWorkspaceFromTables([], host),
    skin: hooks.skin,
  }
  const ws = editableProject(state, hooks)
  if (hooks.initialDraft) ws.syncActiveDraft(hooks.initialDraft)
  return ws
}

export type ProjectWorkspace = ReturnType<typeof createProjectWorkspace>

function assertUnitManifestFiles(
  raw: Record<string, unknown>,
  expectedKind: 'datapack' | 'resourcepack',
  path: string,
): { files: Record<string, string>; flagNamespaces?: string[] } {
  const { format, kind, ir, id, name, version, publisher, files, flagNamespaces, ...extra } = raw
  if (expectedKind === 'resourcepack' && flagNamespaces !== undefined) {
    throw new Error(`资源包子单元不得声明 flagNamespaces：${path}`)
  }
  if (format !== 1 || kind !== expectedKind || ir !== '^' + IR_CURRENT || !isPlainObject(files) || Object.keys(extra).length) {
    throw new Error(`只能读回本工作区导出的整项目分发包（${path} 字段或类型不匹配）。`)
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
  return { files: out, ...(flagNamespaces !== undefined ? { flagNamespaces: validateNamespaces(flagNamespaces as string[]) } : {}) }
}

/** 预览并读回整项目分发包（先核对摘要再决定是否替换当前工作区），严禁副作用或污染源包。 */
export async function readProjectBundle(
  reader: PackReader,
  currentHost?: () => HostBackend | undefined,
  signal?: AbortSignal,
): Promise<ProjectBundleData> {
  const listed = await reader.files()
  signal?.throwIfAborted()
  if (!listed.length || listed.length > LISTING_LIMIT) {
    throw new Error('整项目分发包文件数量异常或超出上限。')
  }
  const sizes = new Map<string, number>()
  let totalListed = 0
  for (const file of listed) {
    if (sizes.has(file.path)) throw new Error('整项目分发包存在重复文件路径：' + file.path)
    sizes.set(file.path, file.size)
    totalListed += file.size
    if (totalListed > PACK_BYTES) throw new Error('整项目分发包总大小超出 1 GiB 上限。')
  }

  async function read(path: string): Promise<Uint8Array> {
    signal?.throwIfAborted()
    const size = sizes.get(path)
    if (size === undefined) throw new Error('整项目分发包缺少文件：' + path)
    const bytes = await reader.read(path)
    signal?.throwIfAborted()
    if (bytes.byteLength !== size) throw new Error('文件长度在读取时发生变化：' + path)
    return bytes
  }

  const root = parseJsonObject(await read('pack.json'), 'pack.json')
  const { format, kind, id, name, version, publisher, units, ...extra } = root
  if (format !== 1 || kind !== 'bundle' || !Array.isArray(units) || Object.keys(extra).length) {
    throw new Error('只能读回标准整项目分发包（根清单需为 format: 1、kind: "bundle"）。')
  }
  if (typeof id !== 'string' || typeof name !== 'string' || typeof version !== 'string' || typeof publisher !== 'string') {
    throw new Error('整项目分发包根清单缺少有效身份字段。')
  }
  const identity: PackIdentity = { id, name, version, publisher }
  checkProjectBundleIdentity(identity)

  if (!units.length || !units.every((u): u is string => typeof u === 'string' && isSafeRelativePath(u))) {
    throw new Error('整项目分发包的 units 目录列表无效。')
  }
  const normalizedUnits = units.map((u) => u.replace(/\/+$/u, ''))
  if (new Set(normalizedUnits.map((u) => u.toLowerCase())).size !== normalizedUnits.length) {
    throw new Error('整项目分发包的 units 目录存在重复或大小写冲突项。')
  }
  for (let i = 0; i < normalizedUnits.length; i++) {
    for (let j = i + 1; j < normalizedUnits.length; j++) {
      const a = normalizedUnits[i]!.toLowerCase() + '/'
      const b = normalizedUnits[j]!.toLowerCase() + '/'
      if (a.startsWith(b) || b.startsWith(a)) throw new Error('整项目分发包的子单元目录不允许相互嵌套。')
    }
  }
  if (!listed.every((f) => f.path === 'pack.json' || normalizedUnits.some((u) => f.path.startsWith(u + '/')))) {
    throw new Error('整项目分发包根目录包含无关文件。')
  }

  let seenData = false
  let assetSpec: { prefix: string; files: Record<string, string> } | undefined
  let dataSpec: { prefix: string; files: Record<string, string>; flagNamespaces: string[] } | undefined
  const signedPlugins: AttachedSignedPlugin[] = []
  const seenUnitIds = new Set<string>()

  for (const unitDir of normalizedUnits) {
    signal?.throwIfAborted()
    const prefix = unitDir + '/'
    const manifestPath = prefix + 'pack.json'
    const unitListed = listed.filter((f) => f.path.startsWith(prefix)).map((f) => f.path.slice(prefix.length))
    const manifest = parseJsonObject(await read(manifestPath), manifestPath)
    const unitKind = manifest.kind
    if (seenData) throw new Error('整项目分发包中 units/data 必须位于最后一个子单元位置。')
    if (unitKind === 'resourcepack') {
      if (assetSpec || signedPlugins.length) throw new Error('整项目分发包的资源包子单元最多只能有 1 个，且须位于插件与数据子单元之前。')
      const parsed = assertUnitManifestFiles(manifest, 'resourcepack', manifestPath)
      const declared = Object.keys(parsed.files)
      if (!declared.length || unitListed.length !== declared.length + 1 || !declared.every((p) => unitListed.includes(p))) {
        throw new Error('资源包子单元清单与实际文件集合不一致。')
      }
      const unitId = manifest.id as string
      if (seenUnitIds.has(unitId)) throw new Error('子单元 ID 重复：' + unitId)
      seenUnitIds.add(unitId)
      assetSpec = { prefix, files: parsed.files }
    } else if (unitKind === 'plugin') {
      if (unitListed.length !== 3 || !unitListed.includes('pack.json') || !unitListed.includes('code/index.js') || !unitListed.includes('signature.json')) {
        throw new Error(`附带插件子单元必须只包含 pack.json、code/index.js 与 signature.json：${unitDir}`)
      }
      const verified = await verifySignedPluginUnit({
        manifest: await read(manifestPath),
        code: await read(prefix + 'code/index.js'),
        signatureJson: await read(prefix + 'signature.json'),
      }, prefix)
      if (seenUnitIds.has(verified.id)) throw new Error('附带插件子单元 ID 重复：' + verified.id)
      seenUnitIds.add(verified.id)
      signedPlugins.push(verified)
    } else if (unitKind === 'datapack') {
      seenData = true
      const parsed = assertUnitManifestFiles(manifest, 'datapack', manifestPath)
      const declared = Object.keys(parsed.files)
      if (!declared.length || unitListed.length !== declared.length + 1 || !declared.every((p) => unitListed.includes(p))) {
        throw new Error('数据包子单元清单与实际文件集合不一致。')
      }
      const unitId = manifest.id as string
      if (seenUnitIds.has(unitId)) throw new Error('子单元 ID 重复：' + unitId)
      seenUnitIds.add(unitId)
      dataSpec = { prefix, files: parsed.files, flagNamespaces: parsed.flagNamespaces ?? [] }
    } else if (unitKind === 'mod') {
      throw new Error('整项目分发包禁止包含节点提示 Mod：' + unitDir)
    } else {
      throw new Error('整项目分发包包含未知子单元类型：' + manifestPath)
    }
  }

  if (!dataSpec) throw new Error('整项目分发包必须包含数据包子单元。')

  const graphsMap = new Map<string, Draft>()
  const chaptersMap = new Map<string, ProjectChapter>()
  let skinData: { relPath: string; bytes: Uint8Array; ns: string } | undefined

  for (const [relPath, expectedHash] of Object.entries(dataSpec.files)) {
    signal?.throwIfAborted()
    const fullPath = dataSpec.prefix + relPath
    const bytes = await read(fullPath)
    if (expectedHash !== await sha256(bytes)) throw new Error('数据包文件摘要与清单不符：' + relPath)

    const graphMatch = /^data\/script\/graphs\/([^/]+)\/(.+)\.json$/u.exec(relPath)
    const chapterMatch = /^data\/script\/chapters\/([^/]+)\/(.+)\.json$/u.exec(relPath)
    const skinMatch = /^data\/ui\/skins\/([^/]+)\/([^/]+)\.json$/u.exec(relPath)

    if (graphMatch) {
      const expectedId = `${graphMatch[1]!}:${graphMatch[2]!}`
      const wrapper = parseJsonObject(bytes, fullPath)
      const { value, ...extraKeys } = wrapper
      if (Object.keys(extraKeys).length || !isPlainObject(value)) throw new Error('剧图条目须为 { value } 对象：' + relPath)
      if (value.id !== expectedId) throw new Error(`剧图文件 ${relPath} 中的 id（${String(value.id)}）与路径不符。`)
      checkIrCompatibility(value.ir)
      graphsMap.set(expectedId, value)
    } else if (chapterMatch) {
      const expectedId = `${chapterMatch[1]!}:${chapterMatch[2]!}`
      const wrapper = parseJsonObject(bytes, fullPath)
      const { value, ...extraKeys } = wrapper
      if (Object.keys(extraKeys).length || !isPlainObject(value)) throw new Error('章节条目须为 { value } 对象：' + relPath)
      chaptersMap.set(expectedId, validateChapterValue(expectedId, value))
    } else if (skinMatch) {
      if (skinData) throw new Error('整项目分发包至多包含 1 条皮肤登记：' + relPath)
      skinData = { relPath, bytes, ns: skinMatch[1]! }
    } else {
      throw new Error('数据包子单元包含非项目剧本／章节／皮肤路径的多余文件：' + relPath)
    }
  }

  const graphs = validateGraphsCollection(graphsMap, new Set(dataSpec.flagNamespaces))
  checkChaptersTopology(chaptersMap, graphsMap)

  if (skinData && !assetSpec) throw new Error('数据子单元登记了皮肤，但项目分发包缺少对应的资源包子单元。')

  const mediaEntries: MediaAssetEntry[] = []
  const langTables: ParsedLanguageTable[] = []
  const langKeys = new Set<string>()
  const langTags = new Set<string>()
  const skinAssetEntries = new Map<string, { bytes: Uint8Array; hash: string }>()
  const seenAssetLower = new Set<string>()

  if (assetSpec) {
    const skinPrefix = skinData ? `assets/${skinData.ns}/skin/` : undefined
    for (const [relPath, expectedHash] of Object.entries(assetSpec.files)) {
      signal?.throwIfAborted()
      if (!isSafeRelativePath(relPath) || !isPortablePath(relPath)) throw new Error('资源路径无效或非跨平台：' + relPath)
      if (isSecureUiPath(relPath)) throw new Error('资源包子单元包含安全界面保留目录文件：' + relPath)
      const lower = relPath.toLowerCase()
      if (seenAssetLower.has(lower)) throw new Error('资源包子单元存在大小写重名路径：' + relPath)
      seenAssetLower.add(lower)

      const fullPath = assetSpec.prefix + relPath
      const bytes = await read(fullPath)
      if (expectedHash !== await sha256(bytes)) throw new Error('资源文件摘要与清单不符：' + relPath)

      if (skinPrefix && relPath.startsWith(skinPrefix)) {
        skinAssetEntries.set(relPath, { bytes, hash: expectedHash })
      } else if (/^assets\/[^/]+\/skin\//iu.test(relPath)) {
        throw new Error('资源包子单元存在未在数据子单元登记的皮肤目录文件：' + relPath)
      } else if (/^assets\/[^/]+\/lang\/[^/]+\.json$/iu.test(relPath)) {
        const table = parseLanguageTableBytes(relPath, bytes)
        for (const k of table.keys) langKeys.add(k)
        langTags.add(table.tag)
        langTables.push(table)
      } else {
        checkMediaPath(relPath)
        mediaEntries.push(await inspectMediaBytes(bytes, relPath, expectedHash))
      }
    }
  }

  let skinWorkspace: SkinWorkspace | undefined
  let skinMeta: SkinMeta | undefined
  if (skinData) {
    const parsedSkin = await parseSkinBundlePayload({
      dataRelPath: skinData.relPath,
      dataBytes: skinData.bytes,
      assetEntries: skinAssetEntries,
      dataDisplayPrefix: dataSpec.prefix,
      assetDisplayPrefix: assetSpec!.prefix,
    }, currentHost, signal)
    skinWorkspace = parsedSkin.workspace
    skinMeta = parsedSkin.meta
  }

  const chapters = [...chaptersMap.values()]
  const beforeTargeted = new Set(chapters.flatMap((c) => (c.before !== undefined ? [c.before] : [])))
  const rootChapter = chapters.find((c) => c.after === undefined && !beforeTargeted.has(c.id)) ?? chapters[0]!
  const activeGraphId = rootChapter.entry
  const mediaWorkspace = createMediaWorkspaceFromEntries(mediaEntries, currentHost)
  const languageWorkspace = createLanguageWorkspaceFromTables(langTables, currentHost)
  const workspace = createProjectWorkspace({
    currentHost,
    media: mediaWorkspace,
    languages: languageWorkspace,
    skin: skinWorkspace,
  })
  const imageCount = mediaEntries.filter((e) => e.kind === 'image').length
  const audioCount = mediaEntries.filter((e) => e.kind === 'audio').length
  const summary: ProjectBundleSummary = Object.freeze({
    graphCount: graphs.length,
    chapterCount: chapters.length,
    mediaCount: mediaEntries.length,
    imageCount,
    audioCount,
    languageCount: langTags.size,
    languageKeyCount: langKeys.size,
    hasSkin: Boolean(skinWorkspace),
    ...(skinMeta ? { skinName: skinMeta.skinName } : {}),
    pluginCount: signedPlugins.length,
    pluginIds: signedPlugins.map((p) => p.id),
  })
  const data: ProjectBundleData = {
    identity,
    summary,
    activeGraphId,
    graphs,
    chapters,
    flagNamespaces: [...dataSpec.flagNamespaces],
    mediaWorkspace,
    languageWorkspace,
    skinWorkspace,
    signedPlugins,
    workspace,
  }
  workspace.replaceFrom(data)
  return data
}
