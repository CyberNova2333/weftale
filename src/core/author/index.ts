// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Author 根插件入口（设计文稿 §18 Author，附录 D Q38／Q49／Q54，doc-v1.38.0）。
// 不 import cordis（D5）；只进 editor 构建目标，游戏运行时的 RPM 不含本插件（§18 Author「产物关系」）。
// 编辑器外壳经根配置取得控制面，外部扩展经服务代理查询草稿。
import type { Context } from 'cordis'
import contract from './contract'
import { resolveBlock, type NodeSlot, type ResolveBlock } from './node-view'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl } from '../../shared/contract-decl'
import { EditorDoc, checkIrCompatibility, type Draft, type Validation } from './doc'
import { blockPalette, type BlockTemplate } from './blocks'
import { exportDatapack, type DatapackFormat, type DatapackOptions, type DatapackOutput } from './datapack'
import type { HostBackend, HostTier } from '../../shared/host-types'
import type { PackReaderEntry, PackSourceRef } from '../../shared/pack-source'
import { createLanguageWorkspace, readLanguagePack, type LanguageWorkspace } from './language-pack'
import { prepareImage, type WorkspaceImage } from './image-pack'
import { createMediaWorkspace, readMediaPack, type MediaWorkspace } from './media-pack'
import { createSkinWorkspace, readSkinBundle, type SkinWorkspace } from './skin-pack'
import {
  createProjectWorkspace,
  readProjectBundle,
  type AttachedSignedPlugin,
  type AttachedSignedPluginInput,
  type ProjectBundleData,
  type ProjectBundleSummary,
  type ProjectChapter,
  type ProjectPublishSources,
  type ProjectReadonlySnapshot,
  type ProjectWorkspace,
} from './project-pack'
import { prepareWorkshop, type WorkshopDraft, type WorkshopUnit } from './workshop'
import { createOpsConsole, type OpsConsoleControl, type OpsConsoleService } from './ops'
import {
  createTelemetryManager,
  type TelemetryControl,
  type TelemetrySinkImpl,
  type TelemetrySinkService,
  type TelemetryStorage,
} from './telemetry'
import type { OpsTransport } from '../../shared/ops-protocol'
import type { Rpm } from '../../shared/rpm'
import { notify } from '../../shared/notify'

export { contract }
export { EditorError } from './doc'
export type { Draft, Validation } from './doc'
export type {
  AttachedSignedPlugin,
  AttachedSignedPluginInput,
  ProjectBundleData,
  ProjectBundleSummary,
  ProjectChapter,
  ProjectPublishSources,
  ProjectReadonlySnapshot,
  ProjectWorkspace,
} from './project-pack'
export type { OpsConsoleControl, OpsConsoleService } from './ops'
export type {
  TelemetryAuditEntry,
  TelemetryControl,
  TelemetryEvent,
  TelemetryEventInput,
  TelemetryExportBundle,
  TelemetrySinkImpl,
  TelemetrySinkService,
  TelemetryStatus,
  TelemetryStorage,
} from './telemetry'

declare module 'cordis' {
  interface Events {
    'editor:on-doc-change'(payload: { readonly graphId: string | undefined }): void
  }
}

/** editor:doc（Q54）。 */
export interface EditorDocService {
  inspectBlockPalette(): BlockTemplate[]
  checkIrCompatibility(ir: unknown): void
  load(draft: unknown): void
  snapshot(): Draft | undefined
  projectSnapshot(): ProjectReadonlySnapshot
  listGraphs(): string[]
  listChapters(): ProjectChapter[]
  setEntry(nodeId: string): void
  putNode(id: string, node: unknown): void
  removeNode(id: string): boolean
  addEdge(edge: unknown): void
  removeEdge(index: number): void
  validate(): Validation
  saveDraft(): string
  exportFormal(): string
  exportDatapack(options: DatapackOptions, format: DatapackFormat): Promise<DatapackOutput>
}

/** 仅由启动层交给内置编辑器。扩展通过受方法权限约束的服务代理只读查询文档或协议。 */
export interface AuthorControl extends EditorDocService {
  createLanguageWorkspace(): LanguageWorkspace
  readLanguagePack(ref: PackSourceRef, signal?: AbortSignal): ReturnType<typeof readLanguagePack>
  prepareImage(file: Blob): Promise<WorkspaceImage>
  createMediaWorkspace(): MediaWorkspace
  readMediaPack(ref: PackSourceRef, signal?: AbortSignal): ReturnType<typeof readMediaPack>
  createSkinWorkspace(): SkinWorkspace
  readSkinBundle(ref: PackSourceRef, signal?: AbortSignal): ReturnType<typeof readSkinBundle>
  createProjectWorkspace(): ProjectWorkspace
  readProjectBundle(ref: PackSourceRef, signal?: AbortSignal): Promise<ProjectBundleData>
  prepareWorkshop(draft: WorkshopDraft): Promise<WorkshopUnit[]>
  resolveBlock: ResolveBlock
  readonly ops: OpsConsoleControl
  readonly telemetry: TelemetryControl
}

export interface AuthorConfig {
  onAuthorControl?(control: AuthorControl): void
  readonly allowLoopbackHttp?: boolean
  readonly rpm?: Rpm
  readonly opsTransport?: OpsTransport
  readonly telemetryStorage?: TelemetryStorage
  readonly telemetryNow?: () => number
  readonly opsNow?: () => number
  readonly opsSleep?: (ms: number) => Promise<void>
}

const implDecl = (name: string): ImplSlotDecl => {
  const d = contract.implSlots.find((s) => s.name === name)
  if (!d) throw new Error(`契约未登记实现位：${name}`)
  return d
}

export const name = 'author'
export const inject = ['kernel:loader']

export function apply(ctx: Context, config: AuthorConfig = {}): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  ctx.provide('editor:view@1', new ImplSlot<unknown>(implDecl('editor:view@1'), auth))

  let onTelemetrySlotChanged: (() => void) | undefined
  const telemetrySlot = new ImplSlot<TelemetrySinkImpl>(
    implDecl('telemetry:sink-impl@1'),
    auth,
    () => onTelemetrySlotChanged?.(),
  )
  ctx.provide('telemetry:sink-impl@1', telemetrySlot)
  const telemetryManager = createTelemetryManager({
    slot: telemetrySlot,
    storage: config.telemetryStorage,
    now: config.telemetryNow,
  })
  onTelemetrySlotChanged = () => telemetryManager.onSlotChanged()
  ctx.provide('telemetry:sink', telemetryManager.service)

  const opsManager = createOpsConsole({
    allowLoopbackHttp: config.allowLoopbackHttp,
    rpm: config.rpm,
    initialTransport: config.opsTransport,
    now: config.opsNow,
    sleep: config.opsSleep,
  })
  ctx.provide('ops:console', opsManager.service)

  ctx.effect(() => () => {
    telemetryManager.dispose()
    opsManager.dispose()
  }, 'author:dispose')

  const nodes: NodeSlot = new MechanismSlot(contract.mechanismSlots[0], auth)
  ctx.provide('editor:resolve-node', nodes)

  let activeProject: ProjectWorkspace | undefined
  const doc = new EditorDoc((graphId) => {
    activeProject?.syncActiveDraft(doc.snapshot())
    notify(ctx, 'editor:on-doc-change', Object.freeze({ graphId }))
  })
  function currentHost() {
    const tier = (ctx.get('platform:host') as { info?(): { tier: HostTier } } | undefined)?.info?.().tier
    return (ctx.get('host:backend@1') as ImplSlot<HostBackend> | undefined)?.current(tier)?.impl
  }
  function fallbackProjectSnapshot(): ProjectReadonlySnapshot {
    const current = doc.snapshot()
    const id = typeof current?.id === 'string' && current.id ? current.id : undefined
    return Object.freeze({
      activeGraphId: id,
      graphs: id && current ? { [id]: current } : {},
      chapters: [],
      flagNamespaces: [],
    })
  }
  const service: EditorDocService = {
    inspectBlockPalette() {
      const sets = ctx.get('script:command-set@1') as ImplSlot<{ commands: Record<string, unknown> }> | undefined
      const commands: string[] = []
      for (const ns of sets?.names() ?? []) {
        if (ns === 'core') continue
        const set = sets?.get(ns)
        if (set?.commands) for (const name of Object.keys(set.commands)) commands.push(ns + ':' + name)
      }
      return blockPalette(commands.sort())
    },
    checkIrCompatibility,
    load: (d) => doc.load(d),
    snapshot: () => doc.snapshot(),
    projectSnapshot: () => activeProject ? activeProject.snapshot() : fallbackProjectSnapshot(),
    listGraphs: () => activeProject ? activeProject.listGraphs() : fallbackProjectSnapshot().activeGraphId ? [fallbackProjectSnapshot().activeGraphId!] : [],
    listChapters: () => activeProject ? activeProject.listChapters() : [],
    setEntry: (id) => doc.setEntry(id),
    putNode: (id, node) => doc.putNode(id, node),
    removeNode: (id) => doc.removeNode(id),
    addEdge: (edge) => doc.addEdge(edge),
    removeEdge: (index) => doc.removeEdge(index),
    validate: () => doc.validate(),
    saveDraft: () => doc.saveDraft(),
    exportFormal: () => doc.exportFormal(),
    exportDatapack(options, format) {
      return exportDatapack(doc, options, format, currentHost())
    },
  }
  ctx.provide('editor:doc', service)
  async function openPack(ref: PackSourceRef, kindLabel: string) {
    if (ref.form !== 'zip' && ref.form !== 'directory') throw new Error(`请选择${kindLabel} ZIP 或目录。`)
    const readers = ctx.get('kernel:pack-reader@1') as ImplSlot<PackReaderEntry> | undefined
    const entry = readers?.get(ref.form)
    if (!entry) throw new Error('当前宿主缺少所选格式的读取器。')
    return entry.open(ref.source)
  }
  const control: AuthorControl = {
    ...service,
    createLanguageWorkspace: () => createLanguageWorkspace(currentHost),
    readLanguagePack: async (ref, signal) => readLanguagePack(await openPack(ref, '语言包'), currentHost, signal),
    prepareImage: file => prepareImage(file, currentHost()),
    createMediaWorkspace: () => createMediaWorkspace(currentHost),
    readMediaPack: async (ref, signal) => readMediaPack(await openPack(ref, '媒体资源包'), currentHost, signal),
    createSkinWorkspace: () => createSkinWorkspace(currentHost),
    readSkinBundle: async (ref, signal) => readSkinBundle(await openPack(ref, '皮肤分发包'), currentHost, signal),
    createProjectWorkspace() {
      const ws = createProjectWorkspace({
        initialDraft: doc.snapshot(),
        onActivateGraph: (draft) => doc.load(draft),
        currentHost,
      })
      activeProject = ws
      return ws
    },
    readProjectBundle: async (ref, signal) => readProjectBundle(await openPack(ref, '项目分发包'), currentHost, signal),
    prepareWorkshop: draft => prepareWorkshop(draft, currentHost()),
    resolveBlock: (source, title) => resolveBlock(nodes, source, title),
    ops: opsManager.control,
    telemetry: telemetryManager.control,
  }
  config.onAuthorControl?.(Object.freeze(control))
}
