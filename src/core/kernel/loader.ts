// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 装载器（设计文稿 §15.3 装载管线、§15.6 G3／G8、§16、L10／L11）。
//
// ① 解析清单 → ② 版本求解 → ③ 签名核验（inspect）→ ④ guard 准入（judge，纯函数）
//   ├ 拒绝：记录原因码（guard:report）、广播 kernel:on-unit-rejected
//   ├ 待用户裁决：由装载器挂起并请信任页展示（G8）；用户在信任页内点击后重读快照、重新判定
//   └ 允许 → ⑤ 建作用域（按单元 isolate 注入已批准的 caps:*）→ ⑥ 挂载（单元拿到按清单裁剪的 ctx，Q75）→ ⑦ 装载后核验（异常即卸载）
//
// 装载器不对外暴露「接收代码并挂载」的接口（L11）：load／unload 只交给 boot 与内置外壳，
// 对外的 kernel:loader 服务只有只读查询与写边授权。

import { LISTING_LIMIT, type DirectorySource, type PackSourceRef } from '../../shared/pack-source'
import { TRANSLATE_DEFAULT_BUDGET, TRANSLATE_MAX_BUDGET, type CodecProxy } from '../../shared/codec-types'
export type { PackSourceRef } from '../../shared/pack-source'
import type { Context, Fiber } from 'cordis'
import type { Rpm, BuildChannel } from '../../shared/rpm'
import type { HostBackend } from '../../shared/host-types'
import type { TrustBinding } from '../../shared/trust-types'
import { checkPublisherName } from '../../shared/names'
import { sha256, type TaggedHash } from '../../shared/hash'
import { MANAGED_ZIP_BYTES, type ManagedLoadBinding, type ManagedLoadFacts, type ManagedLoadLease, type ManagedUnitFact } from '../../shared/managed-load'
import {
  createGuardPipeline,
  evaluateGuard,
  type GuardEvaluation,
  type GuardRule,
  type Notice,
  type PendingRequest,
  type SigningListView,
  type TrustSnapshot,
  type UnitPolicyGrant,
  type Verdict,
} from './guard/judge'
import { createGuardedUnitState, KernelGuard, unwrapGuardedTarget, type GuardedUnitState } from './guard/proxy'
import type { AuditCode, PendingCode, RejectCode } from '../../shared/codes'
import type { ConsentActionDetail } from '../../shared/guard-types'
import { inspect, type InspectedUnit, type InspectResult } from './inspect'
import { CODEC_SLOT, type UnitManifest } from './manifest'
import { createCodecProxy } from './codec-proxy'
import { PackError, zipForm, type PackReader, type PackReaderEntry } from './packs/reader'
import { bytesAccess, ZipError } from '../../shared/zip'
import { SlotError, type CallerCtx, type ImplSlot, type MechanismSlot, type WriteAuthorizer, type WriteRequest } from '../../shared/slots'
import { copySourceInfo } from '../../shared/source-info'
import { RegistryError, type LayerEntry, type Registry } from '../../shared/registry'
import { pushBounded } from '../../shared/records'
import { notify } from '../../shared/notify'
import { abortable } from '../../shared/abortable'

const LOADING = 1
const ACTIVE = 2
const FAILED = 3
const DISPOSED = 4

const typedPrototype = Object.getPrototypeOf(Uint8Array.prototype)
const typedBuffer = Object.getOwnPropertyDescriptor(typedPrototype, 'buffer')!.get!
const typedByteLength = Object.getOwnPropertyDescriptor(typedPrototype, 'byteLength')!.get!
const arrayBufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!

interface ManagedExecution extends ManagedLoadLease {
  readonly owner: object
}

class ManagedLoadError extends Error {
  constructor(readonly code: RejectCode) {
    super('受管装载执行准入失败：' + code)
    this.name = 'ManagedLoadError'
  }
}

export interface LoaderConfig {
  /** Kernel 自己的上下文：单元挂在 ctx.root 下，生命周期由 Kernel 的 effect 兜底。 */
  ctx: Context
  rpm: Rpm
  channel: BuildChannel
  /** 每次 load 开始时经 Cordis 读取当前后端；本次装载后续阶段固定使用该对象。 */
  host: () => HostBackend | undefined
  /** boot 初始受信后端；受管入口不接受实现位后来替换的执行器。 */
  trustedHost: HostBackend
  managedLoad?: ManagedLoadBinding
  trust: TrustBinding
  /** 临时编辑器沿用正式准入判定，只能使用此前已授予的信任。 */
  editorReplica?: boolean
  signingList: () => SigningListView | Promise<SigningListView>
  readers: () => ImplSlot<PackReaderEntry>
  /** 已装载的根插件 fiber（含 Kernel 自己），用于判定写边调用方是否为框架本体。 */
  rootFibers: () => ReadonlySet<Fiber>
  /** 可选扩展守卫规则，合并入 Guard 规则管线。 */
  guardRules?: readonly GuardRule[]
}

export type LoadOutcome =
  | { status: 'loaded'; id: string; kind: UnitManifest['kind']; notices: Notice[] }
  | { status: 'rejected'; id?: string; code: RejectCode }

export interface OnlineSessionOptions {
  jobId: string
  codecName: string
  codec: CodecProxy
  outputBytes: number
}

export interface KernelOnlineSession {
  readonly signal: AbortSignal
  readonly closed: Promise<void>
  readonly owner: Readonly<{ id: string; version: string }>
  load(pack: { id: string; kind: string; source: DirectorySource }): Promise<LoadOutcome[]>
  unload(id: string): Promise<void>
  close(): Promise<void>
}

export interface UnitInfo {
  id: string
  version: string
  name: string
  publisher: string
  kind: UnitManifest['kind']
  signed: boolean
  flagNamespaces?: readonly string[]
  persistence?: UnitManifest['persistence']
}

export interface ReportEntry {
  unitId: string
  code: RejectCode | PendingCode | AuditCode
  at: number
  /** 审计记录（Q98／TBD 20）：被写的插槽或服务名。 */
  target?: string
  /** 审计记录动作节点（如 mechanism.replace:... 或 service.invoke.write:save:slots#save）。 */
  action?: string
  /** 弃用实现位审计附带的替代实现位提示（TBD 20）。 */
  replacedBy?: string
  /** 弃用实现位审计附带的起始弃用契约版本（TBD 20）。 */
  deprecatedSince?: string
}

/**
 * 可观测与留痕（§15.8 新增用例）：
 * - foreign-subtree：挂在 RPM 之外、又不属于任何单元作用域的子树，name 为子树名；
 * - dynamic-code：宿主 CSP 拦下的 eval／new Function，name 为发起脚本的地址。
 */
export interface Observation {
  kind: 'foreign-subtree' | 'dynamic-code'
  name: string
  at: number
}

interface UnitRecord {
  info: UnitInfo
  archiveHash: TaggedHash
  declared: Set<string>
  performed: Set<string>
  capScope?: Fiber
  scope?: Fiber
  unit?: Fiber
  disposeGuard?: () => Promise<void>
  /** 等待软依赖的单元状态监听释放器；装载后卸载或销毁时及时清理。 */
  disposeWatcher?: () => void
  disposeEditorWatcher?: () => void
  /** 数据包与资源包：已核验的读取器（每次读取复核 sha256），供 kernel:unit-files 只读访问（附录 D Q44）。 */
  dataReader?: PackReader
  dataFiles?: ReadonlySet<string>
  /** 数据包挂过层的 registry；卸载时逐个移除（§4 还原义务）。 */
  registries?: string[]
  /** 数据包写入的条目：registry 名 → 条目 ID 集合，供外壳经控制面查询规则来源（附录 D Q53）。 */
  entries?: ReadonlyMap<string, ReadonlySet<string>>
  /** 已生效、尚未摘除的 trusted / ask-on-use 写边（Q98）：卸载时逐条记摘除。 */
  audited?: Array<{ key: string; target: string; action?: string }>
  /** 本单元已记过 AUDIT_DEPRECATED_SLOT 的实现位集合（TBD 20）。 */
  deprecatedAudited?: Set<string>
  grant?: UnitPolicyGrant
  state?: GuardedUnitState
  /** 内部会话所有权不经公开单元摘要暴露；撤销时按记录身份核对。 */
  onlineOwner?: OnlineOwner
  /** 受管来源不能绕过新的准入复制到编辑器。 */
  managed?: boolean
  managedOwner?: object
}

interface OnlineOwner { readonly signal: AbortSignal }
interface OnlineLoadTicket {
  readonly owner: OnlineOwner
  readonly signal: AbortSignal
  readonly id: string
  readonly kind: string
  listing?: ReadonlyMap<string, number>
}

/** 清单可声明的写边（用于装载后核验 performed 与 declared）。 */
type DeclaredWrite = Exclude<WriteRequest, { kind: 'registry' | 'select' }> | { kind: 'intercept' | 'isolate-provide'; service: string }

const key = (r: DeclaredWrite) =>
  r.kind === 'register' ? `register:${r.slot}#${r.name}` : r.kind === 'hook' ? `hook:${r.slot}@${r.phase}` : `${r.kind}:${r.service}`

interface LoaderSlotWrite {
  owner: Loader
  caller: CallerCtx
  record: UnitRecord | 'framework'
  state?: GuardedUnitState
  fiber: Fiber
  request: Readonly<Extract<WriteRequest, { kind: 'register' | 'hook' }>>
  phase: 'checked' | 'committing' | 'committed' | 'released'
}

// 不重新归属旧请求；模块内弱键也能识别另一装载器试图复用的请求。
const loaderSlotWrites = new WeakMap<WriteRequest, LoaderSlotWrite>()

export class Loader implements WriteAuthorizer {
  readonly #units = new Map<string, UnitRecord>()
  readonly #editorUnits = new Map<string, InspectedUnit>()
  readonly #editorListeners = new Set<() => void>()
  readonly #byFiber = new Map<Fiber, UnitRecord>()
  readonly #pending = new Map<string, readonly string[]>()
  readonly #pendingOnline = new Map<string, OnlineOwner>()
  /** 装载进行中收到卸载请求的稳定 ID：装载流程在下一个检查点以 LOADER_UNLOADED 结束（附录 D Q76）。 */
  readonly #cancelled = new Set<string>()
  readonly #report: ReportEntry[] = []
  readonly #observations: Observation[] = []
  readonly #listeners = new Set<() => void>()
  readonly #guard = new KernelGuard()
  readonly #pipeline: readonly GuardRule[]
  /** 在插件取得 host 实现位之前捕获；原对象方法被原地替换也不能替换受管执行器。 */
  readonly #managedImporter: HostBackend['importModuleGuarded']

  constructor(private readonly config: LoaderConfig, private readonly editorEntries = new WeakSet<object>()) {
    this.#pipeline = createGuardPipeline(config.guardRules)
    const importer = config.trustedHost.importModuleGuarded
    this.#managedImporter = typeof importer === 'function' ? importer.bind(config.trustedHost) : undefined
    // 统一在 Kernel 作用域注册 Cordis internal/get 代理拦截器
    config.ctx.effect(() => this.#guard.installGetHook(config.ctx.root, config.ctx), 'kernel:guard-get')
    // 观测：直接挂在根上、却既非根插件也非单元作用域的子树（ctx.plugin 绕过装载器的痕迹）
    config.ctx.effect(() => config.ctx.root.on('internal/plugin', (fiber: Fiber) => {
      if (fiber.uid === null || fiber.parent?.fiber !== config.ctx.root.fiber) return
      queueMicrotask(() => {
        if (this.#isKnownTop(fiber)) return
        this.observe('foreign-subtree', fiber.runtime?.name ?? '(匿名)')
      })
    }), 'kernel:observe-subtrees')
  }

  // —— 只读查询（kernel:loader 服务与内置界面） ——

  units(): UnitInfo[] {
    return [...this.#units.values()].map((record) => this.#copyInfo(record.info))
  }

  pending(): string[] {
    return [...this.#pending.keys()]
  }

  report(): readonly ReportEntry[] {
    return this.#report.map((e) => ({ ...e }))
  }

  observations(): readonly Observation[] {
    return this.#observations.map((e) => ({ ...e }))
  }

  /** 宿主侧观测（经 boot 交入，不经 ctx）。 */
  observe(kind: Observation['kind'], name: string): void {
    // 只留最近 RECORD_LIMIT 条（漏洞审计报告 P3-05）
    pushBounded(this.#observations, { kind, name, at: Date.now() })
    this.#changed()
  }

  /** 内置外壳订阅装载状态变化（挂起、装卸载、拒绝、观测）；只交给控制面，不进 ctx（L11）。 */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }

  #changed(): void {
    for (const l of [...this.#listeners]) {
      try {
        l()
      } catch {
        // 外壳的展示错误不影响装载
      }
    }
  }

  /** 编辑器只拿到创建临时装载器的控制面，已核验的读取器和正式单元实例均不对外暴露。 */
  subscribeEditor(listener: () => void): () => void {
    this.#editorListeners.add(listener)
    return () => { this.#editorListeners.delete(listener) }
  }

  #editorChanged() {
    for (const listener of [...this.#editorListeners]) {
      try { listener() } catch { /* 界面刷新失败不改变正式装载结果。 */ }
    }
  }

  openEditor(ctx: Context, roots: ReadonlySet<Fiber>) {
    const replica = new Loader({ ...this.config, ctx, rootFibers: () => roots, editorReplica: true }, this.editorEntries)
    const units = [...this.#editorUnits.values()]
    let closed = false
    return {
      authorize: (caller: CallerCtx, req: WriteRequest, phase?: 'check' | 'commit') => replica.authorize(caller, req, phase),
      released: (caller: CallerCtx, req: WriteRequest) => replica.released(caller, req),
      load: async () => {
        // 整批预检，避免先复制普通单元、后遇受管单元才失败。
        if (units.some(unit => this.#units.get(unit.manifest.id)?.managed)) {
          throw new ManagedLoadError('LOADER_MANAGED_UNSUPPORTED')
        }
        for (const unit of units) {
          const m = unit.manifest
          if (closed || this.#editorUnits.get(m.id) !== unit) throw new Error('编辑器扩展已变更，请重新播放。')
          if (m.registers.some(r => r.slot !== 'script:command-set@1') || m.writes.hooks.some(h => h.slot !== 'editor:resolve-node')
            || m.caps.length || m.writes.intercepts.length || m.writes.isolateProvides.length || m.writes.invokes?.length || m.persistence !== 'none') {
            throw new Error('扩展 ' + m.id + ' 还要求其他能力或写入，无法在临时播放中装载。')
          }
          const host = this.config.host()
          if (!host) throw new Error('编辑器的扩展执行后端不可用。')
          const result = await replica.#loadUnit(unit, host)
          if (closed || this.#editorUnits.get(m.id) !== unit) throw new Error('编辑器扩展已变更，请重新播放。')
          if (result.status !== 'loaded') throw new Error('临时装载扩展 ' + m.id + ' 失败：' + result.code)
        }
      },
      close: () => {
        closed = true
        const ids = new Set([...replica.#units.keys(), ...replica.#pending.keys()])
        return Promise.all([...ids].map(id => replica.unload(id)))
      },
    }
  }

  // —— 写边授权（统一交 KernelGuard 与 UnitPolicyGrant 核对） ——

  authorize(caller: CallerCtx, request: WriteRequest, phase?: 'check' | 'commit'): string | void {
    if (phase !== undefined) return this.#authorizeSlotWrite(caller, request, phase)
    if (loaderSlotWrites.has(request)) throw new SlotError('两阶段写边请求不能改用旧授权路径')
    // 代用户选择属控制面：外壳与 boot 经根上下文调用（L11）
    if (request.kind === 'select' && (caller as unknown as Context)?.fiber === this.config.ctx.root.fiber) return
    const record = this.#recordOf(caller as unknown as Context)
    if (record === 'framework') return
    if (!record) throw new SlotError('写边调用方不属于框架本体或任何已装载单元')
    if (record.state) {
      this.#guard.authorize(caller, request, undefined, (k) => record.performed.add(k), record.state)
      if (request.kind === 'register') {
        this.#auditDeprecatedSlot(record, request.slot)
        return record.info.id
      }
      return
    }
    if (request.kind === 'registry') throw new SlotError(`单元 ${record.info.id} 不得直接写 registry ${request.registry}；数据只经数据包写入`)
    if (request.kind === 'select') throw new SlotError(`单元 ${record.info.id} 不得代用户选择实现位 ${request.slot} 的实现；选择只经设置界面`)
  }

  #assertSlotWriteLive(caller: CallerCtx, entry: LoaderSlotWrite): void {
    const fiber = unwrapGuardedTarget((caller as unknown as Context)?.fiber)
    const owner = unwrapGuardedTarget(this.config.ctx.fiber)
    if (entry.owner !== this || entry.caller !== caller || entry.phase === 'released'
      || fiber !== entry.fiber || !fiber || fiber.uid === null || (fiber.state !== LOADING && fiber.state !== ACTIVE)
      || owner.uid === null || (owner.state !== LOADING && owner.state !== ACTIVE)
      || this.#recordOf(caller as unknown as Context) !== entry.record
      || (entry.record !== 'framework'
        && (this.#units.get(entry.record.info.id) !== entry.record || entry.record.state !== entry.state))) {
      throw new SlotError('写边请求的原装载实例已失活或不匹配')
    }
  }

  #authorizeSlotWrite(caller: CallerCtx, request: WriteRequest, phase: 'check' | 'commit'): string | void {
    if ((phase !== 'check' && phase !== 'commit') || (request.kind !== 'register' && request.kind !== 'hook')) {
      throw new SlotError('两阶段授权只用于标准槽位登记')
    }
    let entry = loaderSlotWrites.get(request)
    if (!entry) {
      if (phase !== 'check') throw new SlotError('写边提交缺少同一授权器的前置校验')
      const record = this.#recordOf(caller as unknown as Context)
      if (!record) throw new SlotError('写边调用方不属于框架本体或任何已装载单元')
      const fiber = unwrapGuardedTarget((caller as unknown as Context).fiber)
      if (!fiber || (record !== 'framework' && !record.state)) throw new SlotError('写边调用方缺少有效的装载实例')
      entry = {
        owner: this, caller, record, fiber, request: Object.freeze({ ...request }), phase: 'checked',
        ...(record !== 'framework' && record.state ? { state: record.state } : {}),
      }
      this.#assertSlotWriteLive(caller, entry)
      if (entry.state) this.#guard.authorize(caller, request, 'check', undefined, entry.state)
      loaderSlotWrites.set(request, entry)
      return request.kind === 'register' && record !== 'framework' ? record.info.id : undefined
    }
    this.#assertSlotWriteLive(caller, entry)
    const original = entry.request
    if (request.kind !== original.kind || request.slot !== original.slot
      || (request.kind === 'register' && original.kind === 'register' && request.name !== original.name)
      || (request.kind === 'hook' && original.kind === 'hook' && request.phase !== original.phase)) {
      throw new SlotError('写边请求在校验后发生变化')
    }
    if (phase === 'commit') {
      if (entry.phase !== 'checked') throw new SlotError('同一写边请求只能提交一次')
      entry.phase = 'committing'
    }
    if (entry.record !== 'framework' && entry.state) {
      const record = entry.record
      this.#guard.authorize(caller, request, phase, (k) => record.performed.add(k), entry.state)
      if (phase === 'commit' && original.kind === 'register') this.#auditDeprecatedSlot(record, original.slot)
    }
    this.#assertSlotWriteLive(caller, entry)
    if (phase === 'commit') entry.phase = 'committed'
    return original.kind === 'register' && entry.record !== 'framework' ? entry.record.info.id : undefined
  }

  /** hook 撤销（Q98）：记一条摘除。卸载时调用方已解除登记，由 unload 统一补记。 */
  released(caller: CallerCtx, request: WriteRequest): void {
    const entry = loaderSlotWrites.get(request)
    if (entry) {
      if (entry.owner !== this || entry.caller !== caller) throw new SlotError('写边释放与原授权器或调用方不匹配')
      if (entry.phase === 'released') return
      entry.phase = 'released'
      if (entry.state) this.#guard.released(caller, request, entry.state)
      return
    }
    if (request.kind !== 'hook') return
    const record = this.#recordOf(caller as unknown as Context)
    if (!record || record === 'framework') return
    if (record.state) {
      this.#guard.released(caller, request, record.state)
      return
    }
    this.#auditOff(record, key(request))
  }

  #auditOn(record: UnitRecord, k: string, target: string, action?: string): void {
    ;(record.audited ??= []).push({ key: k, target, ...(action ? { action } : {}) })
    pushBounded(this.#report, { unitId: record.info.id, code: 'AUDIT_TRUSTED_WRITE_ON', at: Date.now(), target, ...(action ? { action } : {}) })
    this.#changed()
  }

  #auditOff(record: UnitRecord, k: string): void {
    const i = record.audited?.findIndex((a) => a.key === k) ?? -1
    if (i < 0) return
    const [entry] = record.audited!.splice(i, 1)
    pushBounded(this.#report, {
      unitId: record.info.id,
      code: 'AUDIT_TRUSTED_WRITE_OFF',
      at: Date.now(),
      target: entry!.target,
      ...(entry!.action ? { action: entry!.action } : {}),
    })
    this.#changed()
  }

  /** §14.7 V3 / TBD 20：允许 N-1 窗口内向弃用实现位正常注册，但记非拒绝审计并提示替代位。 */
  #auditDeprecatedSlot(record: UnitRecord, slotId: string): void {
    const slot = this.config.rpm.slots.find((s) => s.kind === 'registry' && s.id === slotId)
    if (!slot?.deprecated) return
    record.deprecatedAudited ??= new Set<string>()
    if (record.deprecatedAudited.has(slotId)) return
    record.deprecatedAudited.add(slotId)
    pushBounded(this.#report, {
      unitId: record.info.id,
      code: 'AUDIT_DEPRECATED_SLOT',
      at: Date.now(),
      target: slotId,
      action: `impl.register:${slotId}`,
      ...(slot.replacedBy !== undefined ? { replacedBy: slot.replacedBy } : {}),
      ...(slot.deprecatedSince !== undefined ? { deprecatedSince: slot.deprecatedSince } : {}),
    })
    const since = slot.deprecatedSince ? `（自 ${slot.deprecatedSince} 起弃用）` : ''
    const hint = slot.replacedBy ? `，建议迁移至 ${slot.replacedBy}` : ''
    console.warn(`[kernel] 单元 ${record.info.id} 注册了处于兼容保留期的已弃用实现位 ${slotId}${since}${hint}`)
    this.#changed()
  }

  // —— 装载与卸载（只交给 boot 与内置外壳，L11） ——

  async load(ref: PackSourceRef): Promise<LoadOutcome[]> {
    return this.#load(ref)
  }

  /** 仅由内置控制面调用，所有权来自真实登记，不采信代理的自报身份字段。 */
  async openOnlineSession(options: OnlineSessionOptions): Promise<KernelOnlineSession> {
    const { jobId, codecName, codec, outputBytes } = options
    const slot = this.config.ctx.root.get(CODEC_SLOT) as ImplSlot<CodecProxy> | undefined
    const actual = slot?.get(codecName)
    const registration = key({ kind: 'register', slot: CODEC_SLOT, name: codecName })
    const record = [...this.#units.values()].find(r => r.performed.has(registration))
    if (!actual || unwrapGuardedTarget(actual) !== unwrapGuardedTarget(codec) || !record?.unit || record.unit.state !== ACTIVE) {
      throw new Error('在线会话的翻译器登记已失效，请重新准备作业')
    }
    if (!jobId || !Number.isSafeInteger(outputBytes)
      || outputBytes < TRANSLATE_DEFAULT_BUDGET.outputBytes || outputBytes > TRANSLATE_MAX_BUDGET.outputBytes) {
      throw new Error('在线会话的作业标识或输出预算不合法')
    }
    const controller = new AbortController()
    const owner: OnlineOwner = { signal: controller.signal }
    const inflight = new Set<Promise<LoadOutcome[]>>()
    const tickets = new Map<OnlineLoadTicket, { controller: AbortController; loading?: Promise<LoadOutcome[]> }>()
    const sources = new Map<DirectorySource, Promise<ReadonlyMap<string, number>>>()
    let retainedBytes = 0
    let stopping = false
    let closing: Promise<void> | undefined
    let resolveClosed!: () => void
    let rejectClosed!: (reason: unknown) => void
    const closed = new Promise<void>((resolve, reject) => { resolveClosed = resolve; rejectClosed = reject })
    void closed.catch(() => undefined)
    const closeOwned = (): Promise<void> => {
      if (closing) return closing
      stopping = true
      closing = Promise.resolve().then(async () => {
        for (const [id, pendingOwner] of this.#pendingOnline) if (pendingOwner === owner) this.#cancelled.add(id)
        await Promise.allSettled([...inflight])
        for (const [id, owned] of [...this.#units].reverse()) {
          if (owned.onlineOwner === owner && this.#units.get(id) === owned) await this.unload(id)
        }
        sources.clear()
        retainedBytes = 0
      })
      // 同步阻止发布、取消作业；清理在下一微任务执行，重入关闭复用同一 Promise。
      controller.abort()
      void closing.then(resolveClosed, rejectClosed)
      return closing
    }
    const scope = record.unit.ctx.plugin({
      name: 'online-translation:' + jobId,
      apply(ctx: Context) { ctx.effect(() => closeOwned) },
    })
    try {
      await scope
      if (this.#units.get(record.info.id) !== record || record.unit.state !== ACTIVE || stopping) throw new Error('翻译器已卸载，在线会话未启动')
    } catch (error) {
      await closeOwned()
      await scope.dispose()
      throw error
    }
    const charge = (source: DirectorySource): Promise<ReadonlyMap<string, number>> => {
      const prior = sources.get(source)
      if (prior) return prior
      const work = abortable(() => source.list(), owner.signal).then(files => {
        if (owner.signal.aborted) throw new DOMException('在线会话已结束', 'AbortError')
        if (files.length > LISTING_LIMIT) throw new PackError('GUARD_BUDGET_EXCEEDED', '在线产物文件数超过单包上限')
        let bytes = 0
        const listing = new Map<string, number>()
        for (const file of files) {
          if (!Number.isSafeInteger(file.size) || file.size < 0) throw new PackError('LOADER_MANIFEST_INVALID', '在线产物的文件大小不合法')
          if (listing.has(file.path)) throw new PackError('LOADER_MANIFEST_INVALID', '在线产物的文件路径重复')
          listing.set(file.path, file.size)
          bytes += file.size
        }
        const next = retainedBytes + bytes
        if (!Number.isSafeInteger(next) || next > outputBytes) throw new PackError('GUARD_BUDGET_EXCEEDED', '在线会话保留的产物超过输出预算')
        retainedBytes = next
        return listing
      })
      sources.set(source, work)
      return work
    }
    return Object.freeze({
      signal: owner.signal, closed,
      owner: Object.freeze({ id: record.info.id, version: record.info.version }),
      load: (pack: { id: string; kind: string; source: DirectorySource }): Promise<LoadOutcome[]> => {
        const { id, kind, source } = pack
        if (stopping) return Promise.resolve([this.#reject(id, 'LOADER_UNLOADED')])
        // 票据先于任何来源读取建立；关闭后 inspect 的迟到结果不得进入准入。
        const operation = new AbortController()
        const abort = () => operation.abort()
        owner.signal.addEventListener('abort', abort, { once: true })
        if (owner.signal.aborted) operation.abort()
        const ticket: OnlineLoadTicket = { owner, signal: operation.signal, id, kind }
        const pending: { controller: AbortController; loading?: Promise<LoadOutcome[]> } = { controller: operation }
        tickets.set(ticket, pending)
        const loading = (async (): Promise<LoadOutcome[]> => {
          try {
            if (kind !== 'datapack' && kind !== 'resourcepack') return [this.#reject(id, 'LOADER_MANIFEST_INVALID')]
            ticket.listing = await abortable(() => charge(source), operation.signal)
            return await this.#load({ form: 'directory', source }, ticket)
          } catch (error) {
            return [this.#reject(id, operation.signal.aborted ? 'LOADER_UNLOADED' : error instanceof PackError ? error.code : 'LOADER_MANIFEST_INVALID')]
          }
        })()
        pending.loading = loading
        inflight.add(loading)
        const finished = () => {
          inflight.delete(loading)
          tickets.delete(ticket)
          owner.signal.removeEventListener('abort', abort)
        }
        void loading.then(finished, finished)
        return loading
      },
      unload: async (id: string) => {
        const owned = this.#units.get(id)
        const cancelled: Promise<LoadOutcome[]>[] = []
        for (const [ticket, pending] of tickets) if (ticket.id === id) {
          pending.controller.abort()
          if (pending.loading) cancelled.push(pending.loading)
        }
        if (this.#pendingOnline.get(id) === owner) this.#cancelled.add(id)
        await Promise.allSettled(cancelled)
        if (owned?.onlineOwner === owner && this.#units.get(id) === owned) await this.unload(id)
      },
      close: async () => { await closeOwned(); await scope.dispose() },
    })
  }


  /**
   * 受管入口只接受原始 ZIP；许可由 boot 私有绑定核对，不改变手动装载语义。
   * 调用方须持有真实执行互斥直至此 Promise 和失败清理完成；这里不提交安装图。
   */
  async loadManaged(input: Uint8Array, permit: object): Promise<LoadOutcome[]> {
    let open = true
    let bytes: Uint8Array
    const binding = this.config.managedLoad
    const host = this.config.trustedHost
    try {
      // 通过内建访问器读取真实 backing store，不能由实例上的同名属性掩盖共享内存。
      if (!(input instanceof Uint8Array)) throw new ManagedLoadError('LOADER_MANAGED_DENIED')
      const buffer = typedBuffer.call(input)
      const size = typedByteLength.call(input) as number
      // 检查原生品牌而非原型链；共享缓冲区即使伪装 ArrayBuffer.prototype 仍必须拒绝。
      arrayBufferByteLength.call(buffer)
      if (size > MANAGED_ZIP_BYTES) throw new ManagedLoadError('GUARD_BUDGET_EXCEEDED')
      bytes = new Uint8Array(size)
      bytes.set(input)
      if (!binding) throw new ManagedLoadError('LOADER_MANAGED_DENIED')
      if (this.config.host() !== host) throw new ManagedLoadError('LOADER_MANAGED_UNSUPPORTED')
      // 上面的校验与复制均在首个 await 之前；后续只有此私有副本参与哈希和内置 ZIP 读取。
      const zipHash = await sha256(bytes)
      const inspected = await inspect(await zipForm.open(bytesAccess(bytes)))
      if (!inspected.ok) return [this.#reject(undefined, inspected.code)]
      const members: Array<{ dir: string; unit: InspectedUnit }> = []
      if (inspected.kind === 'unit') members.push({ dir: '.', unit: inspected.unit })
      else {
        for (let i = 0; i < inspected.units.length; i++) {
          const result = inspected.units[i]!
          if (!result.ok) return [this.#reject(undefined, result.code)]
          if (result.kind !== 'unit') return [this.#reject(undefined, 'LOADER_MANIFEST_INVALID')]
          members.push({ dir: inspected.manifest.units[i]!, unit: result.unit })
        }
      }
      // 不允许部分取证通过后再检查后续成员；每个事实都在第一处挂载前交给可信绑定。
      const facts: ManagedLoadFacts = Object.freeze({
        zipHash, zipBytes: bytes.byteLength,
        units: Object.freeze(members.map(({ dir, unit }): ManagedUnitFact => Object.freeze({
          dir, id: unit.manifest.id, version: unit.manifest.version, kind: unit.manifest.kind,
          archiveHash: unit.archiveHash,
          signatureState: unit.signature.state === 'valid' ? 'valid' : 'unsigned',
          ...(unit.signature.fingerprint ? { fingerprint: unit.signature.fingerprint } : {}),
        }))),
      })
      if (members.some(({ unit }) => unit.manifest.registers.some(r => r.slot === CODEC_SLOT))) {
        return [this.#reject(undefined, 'LOADER_MANAGED_UNSUPPORTED')]
      }
      if (members.some(({ unit }) => unit.manifest.kind === 'plugin' || unit.manifest.kind === 'mod') && !this.#managedImporter) {
        return [this.#reject(undefined, 'LOADER_MANAGED_UNSUPPORTED')]
      }
      const authorized = await binding.authorize(permit, facts)
      const recheck = authorized.recheck
      const assertCurrent = authorized.assertCurrent
      if (typeof recheck !== 'function' || typeof assertCurrent !== 'function') throw new ManagedLoadError('LOADER_MANAGED_DENIED')
      const assert = () => {
        if (!open) throw new ManagedLoadError('LOADER_MANAGED_DENIED')
        if (this.config.host() !== host) throw new ManagedLoadError('LOADER_MANAGED_UNSUPPORTED')
        try {
          if (assertCurrent.call(authorized) !== undefined) throw new Error('执行前安全检查必须同步完成。')
        } catch (error) {
          throw error instanceof ManagedLoadError ? error : new ManagedLoadError('LOADER_MANAGED_DENIED')
        }
      }
      const execution: ManagedExecution = Object.freeze({
        owner: Object.freeze({}),
        assertCurrent: assert,
        recheck: async () => {
          assert()
          try { await recheck.call(authorized) } catch { throw new ManagedLoadError('LOADER_MANAGED_DENIED') }
          assert()
        },
      })
      assert()
      const out: LoadOutcome[] = []
      for (const { unit } of members) {
        let result = await this.#loadUnit(unit, host, false, undefined, execution)
        if (result.status === 'loaded') {
          // #loadUnit 的 finally 也会通知外壳；其同步重入卸载不能留下成功返回值。
          const record = this.#units.get(unit.manifest.id)
          try {
            execution.assertCurrent()
            if (!record || record.managedOwner !== execution.owner || record.archiveHash !== unit.archiveHash) {
              throw new ManagedLoadError('LOADER_UNLOADED')
            }
            this.#assertManagedRecord(record, execution)
          } catch (error) {
            if (record?.managedOwner === execution.owner && this.#units.get(unit.manifest.id) === record) await this.unload(unit.manifest.id)
            result = this.#reject(unit.manifest.id, error instanceof ManagedLoadError ? error.code : 'LOADER_MANAGED_DENIED')
          }
        }
        out.push(result)
      }
      return out
    } catch (error) {
      return [this.#reject(undefined, error instanceof ManagedLoadError || error instanceof PackError || error instanceof ZipError
        ? error.code : 'LOADER_MANAGED_DENIED')]
    } finally {
      // 关的是执行许可包装，不替调用方释放互斥；任何延迟 apply 都不能复用这次装载。
      open = false
    }
  }

  async #load(ref: PackSourceRef, ticket?: OnlineLoadTicket): Promise<LoadOutcome[]> {
    const signal = ticket?.signal
    if (signal?.aborted) return [this.#reject(ticket?.id, 'LOADER_UNLOADED')]
    let host: HostBackend | undefined
    try {
      host = this.config.host()
    } catch {
      return [this.#reject(undefined, 'GUARD_INDETERMINATE')]
    }
    if (!host) return [this.#reject(undefined, 'GUARD_INDETERMINATE')]
    const entry = this.config.readers().get(ref.form)
    if (!entry) return [this.#reject(undefined, 'LOADER_MANIFEST_INVALID')]
    let inspected: InspectResult
    try {
      inspected = await abortable(async () => inspect(await entry.open(ref.source)), signal)
    } catch (error) {
      // 读取器在打开阶段就判定的原因照实报出：压缩炸弹、文件数或目录数超限是 GUARD_BUDGET_EXCEEDED（TBD 15、Q77、Q79），
      // 不能一律当成清单不合法（复核审计报告 P2-05 核对时发现）
      return [this.#reject(ticket?.id, signal?.aborted ? 'LOADER_UNLOADED' : error instanceof PackError || error instanceof ZipError ? error.code : 'LOADER_MANIFEST_INVALID')]
    }
    if (signal?.aborted) return [this.#reject(ticket?.id, 'LOADER_UNLOADED')]
    if (!inspected.ok) return [this.#reject(undefined, inspected.code)]
    if (ticket && (inspected.kind !== 'unit' || inspected.unit.manifest.id !== ticket.id || inspected.unit.manifest.kind !== ticket.kind)) {
      return [this.#reject(ticket.id, 'LOADER_MANIFEST_INVALID')]
    }
    if (ticket && inspected.kind === 'unit') {
      // 初次列举用于封存前计量，inspect 的文件表来自真实读取；二者必须逐项相符。
      const actual = Object.entries(inspected.unit.fileTable)
      if (!ticket.listing || actual.length !== ticket.listing.size || actual.some(([path, file]) => ticket.listing!.get(path) !== file.size)) {
        return [this.#reject(ticket.id, 'LOADER_MANIFEST_INVALID')]
      }
    }
    if (inspected.kind === 'bundle') {
      // 分发包：各子单元分别判定、分别装载（§9）
      const out: LoadOutcome[] = []
      for (const u of inspected.units) {
        if (!u.ok) out.push(this.#reject(undefined, u.code))
        else if (u.kind === 'unit') out.push(await this.#loadUnit(u.unit, host))
      }
      return out
    }
    return [await this.#loadUnit(inspected.unit, host, false, ticket)]
  }

  /**
   * 内置包（附录 D Q42）：只由 boot 在根插件之后调用。必须是 RPM 登记的 id 与归档 hash，且只能是数据包或资源包；
   * 不符即 GUARD_RPM_HASH_MISMATCH（boot 据此拒绝启动）。符合者免 UA 批准，其余判定照常。
   */
  async loadBuiltin(id: string, ref: PackSourceRef): Promise<LoadOutcome> {
    const expected = this.config.rpm.builtinPacks.find((p) => p.id === id)
    if (!expected) return this.#reject(id, 'GUARD_RPM_HASH_MISMATCH')
    let host: HostBackend | undefined
    try {
      host = this.config.host()
    } catch {
      return this.#reject(id, 'GUARD_INDETERMINATE')
    }
    const entry = this.config.readers().get(ref.form)
    if (!host || !entry) return this.#reject(id, 'GUARD_INDETERMINATE')
    let inspected: InspectResult
    try {
      inspected = await inspect(await entry.open(ref.source))
    } catch {
      return this.#reject(id, 'GUARD_RPM_HASH_MISMATCH')
    }
    if (!inspected.ok || inspected.kind !== 'unit') return this.#reject(id, 'GUARD_RPM_HASH_MISMATCH')
    const unit = inspected.unit
    const isData = unit.manifest.kind === 'datapack' || unit.manifest.kind === 'resourcepack'
    if (unit.manifest.id !== id || unit.archiveHash !== expected.archiveHash || !isData) return this.#reject(id, 'GUARD_RPM_HASH_MISMATCH')
    return this.#loadUnit(unit, host, true)
  }

  async unload(id: string, internal?: { replacing?: boolean }): Promise<void> {
    // 装载进行中（判定、裁决、执行入口或挂载期间）：记下撤销，不再吞掉这次请求（Q76）。
    // 热更新替换自身的卸载例外：它不是「收到卸载请求」，不能把进行中的替换流程标记为取消。
    if (this.#pending.has(id) && !internal?.replacing) this.#cancelled.add(id)
    const record = this.#units.get(id)
    if (!record) return
    this.#units.delete(id)
    record.disposeEditorWatcher?.()
    const editorChanged = this.#editorUnits.delete(id)
    record.disposeWatcher?.()
    record.disposeWatcher = undefined
    if (record.state) this.#guard.unregisterUnit(record.state)
    for (const [f, r] of this.#byFiber) if (r === record) this.#byFiber.delete(f)
    if (record.disposeGuard) await record.disposeGuard()
    // 单元作用域撤下即摘除它的全部写边与运行期提权审计：仍记着的逐条记摘除（Q98）
    while (record.audited?.length) this.#auditOff(record, record.audited[0]!.key)
    for (const name of record.registries ?? []) this.#registry(name)?.removeLayer(id)
    if (editorChanged) this.#editorChanged()
    notify(this.config.ctx, 'kernel:on-unit-unloaded', this.#copyInfo(record.info))
    this.#changed()
  }

  /** 某稳定 ID 当前是否为商店受管装载（loadManaged 产物）：热更新等非商店渠道据此拒绝替换，避免吊销与重启分裂。 */
  isManaged(id: string): boolean {
    return this.#units.get(id)?.managed === true
  }

  /**
   * 热更新替换装载：先按正式准入完整判定新单元，判定与用户裁决全部通过之后才卸载旧单元、挂载新单元；
   * Guard 拒绝或用户拒绝时旧单元保持原状（不再「先卸后装」）。任一替换目标是商店受管单元时
   * 以 LOADER_MANAGED_DENIED 拒绝且不卸任何东西。replaceIds 必须与包内全部成员的稳定 ID 一一对应；
   * 未装载的成员按普通装载处理（热更新首次发布的新单元）。
   */
  async replace(ref: PackSourceRef, options: { replaceIds: readonly string[] }): Promise<LoadOutcome[]> {
    const replaceIds = [...new Set(options?.replaceIds ?? [])]
    if (replaceIds.length === 0) return [this.#reject(undefined, 'LOADER_MANIFEST_INVALID')]
    let host: HostBackend | undefined
    try {
      host = this.config.host()
    } catch {
      return [this.#reject(undefined, 'GUARD_INDETERMINATE')]
    }
    if (!host) return [this.#reject(undefined, 'GUARD_INDETERMINATE')]
    const entry = this.config.readers().get(ref.form)
    if (!entry) return [this.#reject(undefined, 'LOADER_MANIFEST_INVALID')]
    let inspected: InspectResult
    try {
      inspected = await inspect(await entry.open(ref.source))
    } catch (error) {
      return [this.#reject(undefined, error instanceof PackError || error instanceof ZipError ? error.code : 'LOADER_MANIFEST_INVALID')]
    }
    if (!inspected.ok) return [this.#reject(undefined, inspected.code)]
    const members: InspectedUnit[] = []
    const outcomes: Array<LoadOutcome | undefined> = []
    const collect = (result: InspectResult): void => {
      if (!result.ok) { outcomes.push(this.#reject(undefined, result.code)); return }
      if (result.kind === 'unit') { members.push(result.unit); outcomes.push(undefined); return }
      for (const nested of result.units) collect(nested)
    }
    collect(inspected)
    if (outcomes.some((o) => o !== undefined)) return outcomes.filter((o): o is LoadOutcome => o !== undefined)
    const memberIds = new Set(members.map(({ manifest }) => manifest.id))
    // 声明要替换的集合必须与包内成员一一对应：多声明、少声明或重名成员一律拒绝（fail-closed）。
    if (memberIds.size !== members.length || memberIds.size !== replaceIds.length || replaceIds.some((id) => !memberIds.has(id))) {
      return members.map(({ manifest }) => this.#reject(manifest.id, 'LOADER_MANIFEST_INVALID'))
    }
    // 全部目标先核验再开始装载：受管单元拒绝且不卸任何东西；判定中的同 ID 不允许被替换抢先。
    for (const id of replaceIds) {
      if (this.#pending.has(id)) return members.map(({ manifest }) => this.#reject(manifest.id, 'LOADER_VERSION_UNSATISFIED'))
      const existing = this.#units.get(id)
      if (existing?.managed) return members.map(({ manifest }) => this.#reject(manifest.id, 'LOADER_MANAGED_DENIED'))
    }
    const out: LoadOutcome[] = []
    for (const unit of members) {
      const existing = this.#units.get(unit.manifest.id)
      out.push(await this.#loadUnit(unit, host, false, undefined, undefined, existing))
    }
    return out
  }

  /**
   * 写过某 registry 条目的全部包，按叠加（装载）顺序（附录 D Q53）。只交给控制面（boot 与内置外壳），
   * 不经 registry 服务暴露给单元（Q43 不变）。
   */
  registrySources(registry: string, entryId: string): Array<{ id: string; name: string; version: string }> {
    const out: Array<{ id: string; name: string; version: string }> = []
    for (const r of this.#units.values()) {
      if (r.entries?.get(registry)?.has(entryId)) out.push({ id: r.info.id, name: r.info.name, version: r.info.version })
    }
    return out
  }

  /** 某实现位上某个实现由哪个已装载单元登记（按实际发生的写边）；框架本体登记的没有单元，为 undefined（附录 D Q86「登记它的单元」）。 */
  implSource(slot: string, name: string): { id: string; name: string; version: string } | undefined {
    const k = key({ kind: 'register', slot, name })
    for (const r of this.#units.values()) if (r.performed.has(k)) return { id: r.info.id, name: r.info.name, version: r.info.version }
    return undefined
  }

  /** kernel:unit-files：只对已装载的数据包与资源包开放；代码单元的文件不经此暴露（附录 D Q44）。 */
  async readUnitFile(unitId: string, path: string): Promise<Uint8Array> {
    const record = this.#units.get(unitId)
    if (!record?.dataReader || !record.dataFiles?.has(path)) throw new PackError('LOADER_MANIFEST_INVALID', `没有可读的文件：${unitId}/${path}`)
    return (await record.dataReader.read(path)).slice()
  }

  /** kernel:unit-files 的枚举：同上只对已装载的数据包与资源包开放（附录 D Q44，doc-v1.23.0）。 */
  unitFileList(unitId: string): string[] {
    const record = this.#units.get(unitId)
    if (!record?.dataFiles) throw new PackError('LOADER_MANIFEST_INVALID', `没有可列出的单元：${unitId}`)
    return [...record.dataFiles].sort()
  }

  // —— 内部 ——

  #copyInfo(info: UnitInfo): UnitInfo {
    return Object.freeze({ ...info, ...(info.flagNamespaces ? { flagNamespaces: Object.freeze([...info.flagNamespaces]) } : {}) })
  }

  #takenFlagNamespaces(exceptId: string): Set<string> {
    const taken = new Set<string>()
    for (const [id, record] of this.#units) if (id !== exceptId) for (const namespace of record.info.flagNamespaces ?? []) taken.add(namespace)
    for (const [id, namespaces] of this.#pending) if (id !== exceptId) for (const namespace of namespaces) taken.add(namespace)
    return taken
  }

  async #loadUnit(unit: InspectedUnit, host: HostBackend, builtin = false, ticket?: OnlineLoadTicket, managed?: ManagedExecution, replaceExisting?: UnitRecord): Promise<LoadOutcome> {
    const m = unit.manifest
    const signal = ticket?.signal
    const onlineOwner = ticket?.owner
    if (signal?.aborted) return this.#reject(m.id, 'LOADER_UNLOADED')
    // 同一稳定 ID 已装载或正在判定：版本求解失败（②）。热更新替换例外：只放行它要替换的同一旧单元记录。
    const loadedRecord = this.#units.get(m.id)
    if (this.#pending.has(m.id) || (loadedRecord && loadedRecord !== replaceExisting)) return this.#reject(m.id, 'LOADER_VERSION_UNSATISFIED')
    if ((m.flagNamespaces ?? []).some((namespace) => this.#takenFlagNamespaces(m.id).has(namespace))) return this.#reject(m.id, 'LOADER_MANIFEST_INVALID')
    this.#pending.set(m.id, m.flagNamespaces ?? [])
    if (onlineOwner) this.#pendingOnline.set(m.id, onlineOwner)
    this.#changed()
    let unitOpen = true
    const execution: ManagedExecution | undefined = managed ? {
      owner: managed.owner,
      assertCurrent: () => {
        if (!unitOpen) throw new ManagedLoadError('LOADER_MANAGED_DENIED')
        if (this.#cancelled.has(m.id)) throw new ManagedLoadError('LOADER_UNLOADED')
        managed.assertCurrent()
      },
      recheck: async () => {
        if (!unitOpen) throw new ManagedLoadError('LOADER_MANAGED_DENIED')
        await managed.recheck()
        if (this.#cancelled.has(m.id)) throw new ManagedLoadError('LOADER_UNLOADED')
      },
    } : undefined
    try {
      execution?.assertCurrent()
      let evaluation: GuardEvaluation
      try {
        evaluation = await abortable(() => this.#judge(unit, host, builtin, replaceExisting?.info.id), signal)
      } catch {
        return this.#reject(m.id, signal?.aborted ? 'LOADER_UNLOADED' : 'GUARD_INDETERMINATE')
      }
      let sourceInfo: Awaited<ReturnType<NonNullable<PackReader['sourceInfo']>>> | undefined
      if (evaluation.verdict.decision === 'pending') {
        if (this.config.editorReplica) throw new Error('扩展 ' + m.id + ' 当前缺少信任授权，请在正式装载时确认。')
        const verdict = evaluation.verdict
        // 挂起新来者，由信任页向用户展示；写入只发生在信任页内（TBD 16）
        const name = checkPublisherName(m.publisher)
        let answer: 'approved' | 'declined'
        try {
          sourceInfo = await abortable(() => unit.reader.sourceInfo?.(), signal)
          const hostCaps = host.capabilities()
          answer = await abortable(() => this.config.trust.decide({
            codes: verdict.codes,
            unit: { id: m.id, version: m.version, name: m.name, kind: m.kind, signed: unit.signature.state === 'valid' },
            request: verdict.request,
            capabilities: m.caps.map((c) => {
              const d = hostCaps.find((h) => h.name === c.name)
              return { name: c.name, optional: c.optional, available: d?.available === true, ...(d ? { sensitivity: d.sensitivity } : {}) }
            }),
            archiveHash: unit.archiveHash,
            fileTable: unit.fileTable,
            ...(sourceInfo === undefined ? {} : { sourceInfo: copySourceInfo(sourceInfo) }),
            publisherSkeleton: name.ok ? name.skeleton : '',
          }), signal)
        } catch {
          return this.#reject(m.id, signal?.aborted ? 'LOADER_UNLOADED' : 'GUARD_INDETERMINATE')
        }
        if (this.#cancelled.has(m.id) || signal?.aborted) return this.#reject(m.id, 'LOADER_UNLOADED')
        if (answer !== 'approved') return this.#reject(m.id, 'LOADER_USER_DECLINED')
        try {
          evaluation = await abortable(() => this.#judge(unit, host, builtin, replaceExisting?.info.id), signal)
        } catch {
          return this.#reject(m.id, signal?.aborted ? 'LOADER_UNLOADED' : 'GUARD_INDETERMINATE')
        }
        // 用户已裁决却仍判为待裁决：参照不完整，fail-closed（G4）
        if (evaluation.verdict.decision === 'pending') return this.#reject(m.id, signal?.aborted ? 'LOADER_UNLOADED' : 'GUARD_INDETERMINATE')
      }
      if (this.#cancelled.has(m.id) || signal?.aborted) return this.#reject(m.id, 'LOADER_UNLOADED')
      if (evaluation.verdict.decision === 'reject') return this.#reject(m.id, evaluation.verdict.code)
      // 用户批准和 Guard 重判之后重新读取协调者状态；个人批准不是商店执行许可。
      if (execution) await execution.recheck()
      // 热更新替换：判定与用户裁决全部通过之后才卸旧装新；目标旧单元已被外部卸载或撤销请求时中止替换。
      if (replaceExisting) {
        if (this.#units.get(m.id) !== replaceExisting || this.#cancelled.has(m.id)) return this.#reject(m.id, 'LOADER_UNLOADED')
        await this.unload(m.id, { replacing: true })
        if (this.#cancelled.has(m.id) || this.#units.has(m.id)) return this.#reject(m.id, 'LOADER_UNLOADED')
      }
      return await this.#mount(unit, evaluation, host, sourceInfo, ticket, execution)
    } catch (error) {
      if (!managed) throw error
      if (this.#units.get(m.id)?.managedOwner === managed.owner) await this.unload(m.id)
      return this.#reject(m.id, error instanceof ManagedLoadError ? error.code : 'LOADER_MANAGED_DENIED')
    } finally {
      unitOpen = false
      this.#pending.delete(m.id)
      this.#pendingOnline.delete(m.id)
      this.#cancelled.delete(m.id)
      this.#changed()
    }
  }

  async #judge(unit: InspectedUnit, host: HostBackend, builtin = false, replaceUnitId?: string): Promise<GuardEvaluation> {
    const m = unit.manifest
    const name = checkPublisherName(m.publisher)
    // 信任快照：每次判定前经宿主绑定读取一次，只含与待判单元相关的记录（G3、TBD 16）
    const trust: TrustSnapshot = name.ok
      ? await this.config.trust.snapshot({ publisher: { normalized: name.normalized, skeleton: name.skeleton }, stableId: m.id })
      : { publishers: [] }
    const root = this.config.ctx.root
    // 热更新替换：被替换单元自己占用的实现名不算冲突（判定通过后即卸载让出）
    const oldRecord = replaceUnitId ? this.#units.get(replaceUnitId) : undefined
    const takenImplNames = new Map<string, Set<string>>()
    for (const r of m.registers) {
      const slot = root.get(r.slot) as ImplSlot<unknown> | undefined
      if (slot && typeof slot.names === 'function') {
        const names = new Set(slot.names())
        if (oldRecord) for (const implName of names) if (this.implSource(r.slot, implName)?.id === replaceUnitId) names.delete(implName)
        takenImplNames.set(r.slot, names)
      }
    }
    const takenReplace = new Set<string>()
    for (const h of m.writes.hooks) {
      const slot = root.get(h.slot) as MechanismSlot<unknown, unknown> | undefined
      if (slot && slot.replaced) takenReplace.add(h.slot)
    }
    // 被替换单元自己占的 replace 位同样不算冲突
    if (oldRecord) for (const h of m.writes.hooks) if (oldRecord.performed.has(`hook:${h.slot}@replace`)) takenReplace.delete(h.slot)
    // 数据包要写的条目：查出已存在者的生效 policy（Q43）。
    // 热更新替换：仅被替换单元自己写过的条目不算他人已存在（它的层卸载后即让出）。
    const registryPolicies = new Map<string, 'closed' | 'public'>()
    for (const w of unit.dataWrites) {
      if (oldRecord) {
        const sources = this.registrySources(w.registry, w.entry.id)
        if (sources.length === 1 && sources[0]!.id === replaceUnitId) continue
      }
      const policy = this.#registry(w.registry)?.policyOf(w.entry.id)
      if (policy) registryPolicies.set(`${w.registry}#${w.entry.id}`, policy)
    }
    return evaluateGuard({
      target: 'unit', rpm: this.config.rpm, channel: this.config.channel, manifest: m,
      content: unit.content, signature: unit.signature, archiveHash: unit.archiveHash,
      // 落点为 translate:codec@1 的单元判为隔离运行；其余约束（只登记该位、无写边）由 judge 检查（Q48／Q52）
      isolated: m.registers.some((r) => r.slot === CODEC_SLOT),
      dataWrites: unit.dataWrites.map((w) => {
        const colon = w.entry.id.indexOf(':')
        const namespace = colon > 0 ? w.entry.id.slice(0, colon) : undefined
        return { registry: w.registry, id: w.entry.id, reservedNs: w.reservedNs, ...(namespace ? { namespace } : {}) }
      }),
      builtinPack: builtin,
      runtime: { hostCaps: host.capabilities(), takenImplNames, takenReplace, registryPolicies, takenFlagNamespaces: this.#takenFlagNamespaces(m.id) },
      signingList: await this.config.signingList(),
      trust,
    }, { pipeline: this.#pipeline })
  }

  async #mount(
    unit: InspectedUnit,
    evaluation: GuardEvaluation,
    host: HostBackend,
    sourceInfo?: Awaited<ReturnType<NonNullable<PackReader['sourceInfo']>>>,
    ticket?: OnlineLoadTicket,
    managed?: ManagedExecution,
  ): Promise<LoadOutcome> {
    const verdict = evaluation.verdict as Extract<Verdict, { decision: 'allow' }>
    const grant = evaluation.grant!
    const m = unit.manifest
    const onlineOwner = ticket?.owner
    const record: UnitRecord = {
      info: { id: m.id, version: m.version, name: m.name, publisher: m.publisher, kind: m.kind, signed: unit.signature.state === 'valid',
        ...(m.flagNamespaces ? { flagNamespaces: Object.freeze([...m.flagNamespaces]) } : {}),
        ...(m.persistence ? { persistence: m.persistence } : {}),
      },
      archiveHash: unit.archiveHash,
      declared: new Set([
        ...m.registers.map((r) => key({ kind: 'register', ...r })),
        ...m.writes.hooks.map((h) => key({ kind: 'hook', ...h })),
        ...m.writes.intercepts.map((service) => key({ kind: 'intercept', service })),
        ...m.writes.isolateProvides.map((service) => key({ kind: 'isolate-provide', service })),
      ]),
      performed: new Set(),
      grant,
      ...(onlineOwner ? { onlineOwner } : {}),
      ...(managed ? { managed: true, managedOwner: managed.owner } : {}),
    }
    const loaded = (): LoadOutcome | Promise<LoadOutcome> => {
      const outcome: LoadOutcome = { status: 'loaded', id: m.id, kind: m.kind, notices: verdict.notices }
      if (!managed) {
        notify(this.config.ctx, 'kernel:on-unit-loaded', this.#copyInfo(record.info))
        this.#changed()
        return outcome
      }
      try {
        this.#assertManagedRecord(record, managed)
        notify(this.config.ctx, 'kernel:on-unit-loaded', this.#copyInfo(record.info))
        this.#changed()
        this.#assertManagedRecord(record, managed)
        return outcome
      } catch (error) {
        const code = error instanceof ManagedLoadError ? error.code : 'LOADER_MANAGED_DENIED'
        if (this.#units.get(m.id) !== record) return this.#reject(m.id, code)
        return this.unload(m.id).then(() => this.#reject(m.id, code))
      }
    }
    if (m.kind === 'datapack' || m.kind === 'resourcepack') {
      // 数据包：按 registry 分组挂层，任一层失败即回滚已挂的层（Q43）；原地 push 避免 O(N^2) 展开复制（H-15）
      const groups = new Map<string, LayerEntry[]>()
      for (const w of unit.dataWrites) {
        let list = groups.get(w.registry)
        if (!list) {
          list = []
          groups.set(w.registry, list)
        }
        list.push(w.entry)
      }
      const mounted: string[] = []
      for (const [name, entries] of groups) {
        const registry = this.#registry(name)
        const regDecl = this.config.rpm.registries.find((r) => r.id === name)
        try {
          if (!registry) throw new RegistryError('LOADER_MANIFEST_INVALID', `registry 未提供：${name}`)
          // 挂载前原子复核：judge 到 mount 之间若有并发数据包率先写入，遵守 closed 与 overridePolicy（TOCTOU 防护）
          for (const entry of entries) {
            const existingPolicy = registry.policyOf(entry.id)
            if (existingPolicy === 'closed' || (existingPolicy !== undefined && regDecl?.overridePolicy === 'closed')) {
              throw new RegistryError('GUARD_POLICY_CLOSED', `条目 ${entry.id} 不开放覆盖`)
            }
          }
          managed?.assertCurrent()
          registry.mountLayer(m.id, entries)
          mounted.push(name)
          managed?.assertCurrent()
          // 挂层会同步通知订阅者；重入关闭必须在发布单元前撤回刚挂上的层。
          if (ticket?.signal.aborted || this.#cancelled.has(m.id)) {
            for (const done of mounted.reverse()) this.#registry(done)?.removeLayer(m.id)
            return this.#reject(m.id, 'LOADER_UNLOADED')
          }
        } catch (error) {
          for (const done of mounted) this.#registry(done)?.removeLayer(m.id)
          if (!registry) return this.#reject(m.id, 'GUARD_INDETERMINATE')
          return this.#reject(m.id, error instanceof RegistryError || error instanceof ManagedLoadError ? error.code : 'LOADER_MANIFEST_INVALID')
        }
      }
      try { managed?.assertCurrent() } catch (error) {
        for (const done of mounted) this.#registry(done)?.removeLayer(m.id)
        return this.#reject(m.id, error instanceof ManagedLoadError ? error.code : 'LOADER_MANAGED_DENIED')
      }
      record.registries = mounted
      record.entries = new Map([...groups].map(([name, list]) => [name, new Set(list.map((e) => e.id))]))
      // 资源包经 kernel:unit-files 供 Asset 读取
      record.dataReader = unit.reader
      record.dataFiles = new Set(Object.keys(unit.fileTable).filter((p) => p !== 'pack.json' && p !== 'signature.json'))
      this.#units.set(m.id, record)
      return loaded()
    }

    // ⑥ 代码单元：执行包内 ESM（只此一处，不对外暴露）。
    // 隔离 codec 单元例外（Q48／Q52）：入口字节只作 Worker 源码，主 realm 不执行；装载器以该单元身份登记代理条目，
    // 也不在其作用域里提供任何能力对象——已获准的能力只随代理条目记录，由 Translate 据此代为读取。
    const isolatedCodec = m.registers.some((r) => r.slot === CODEC_SLOT)
    let apply: unknown
    let reads: string[] = []
    if (isolatedCodec) {
      let source: string
      try {
        source = new TextDecoder('utf-8', { fatal: true }).decode(await unit.reader.read(m.entry!))
      } catch (error) {
        return this.#reject(m.id, error instanceof PackError ? error.code : 'LOADER_MANIFEST_INVALID')
      }
      const unitInfo = { id: m.id, version: m.version }
      apply = (ctx: Context) => {
        const slot = (ctx as unknown as Record<string, ImplSlot<unknown>>)[CODEC_SLOT]!
        for (const r of m.registers) slot.register(r.name, createCodecProxy({ unit: unitInfo, formats: r.formats!, caps: verdict.grantedCaps, source }))
      }
    } else {
      let mod: Record<string, unknown>
      try {
        const bytes = await unit.reader.read(m.entry!)
        if (this.#cancelled.has(m.id)) return this.#reject(m.id, 'LOADER_UNLOADED')
        if (managed) {
          // verifiedReader 已复核这次实际入口字节；异步复核之后交给受信宿主做最后的派发检查。
          await managed.recheck()
          if (!this.#managedImporter) throw new ManagedLoadError('LOADER_MANAGED_UNSUPPORTED')
          mod = await this.#managedImporter(bytes, m.id, () => managed.assertCurrent())
        } else mod = await host.importModule(bytes, m.id)
      } catch (error) {
        return this.#reject(m.id, error instanceof PackError || error instanceof ManagedLoadError ? error.code : managed ? 'LOADER_MANAGED_DENIED' : 'LOADER_MANIFEST_INVALID')
      }
      apply = mod.apply
      reads = Array.isArray(mod.inject) ? mod.inject.filter((x): x is string => typeof x === 'string') : []
    }
    if (this.#cancelled.has(m.id)) return this.#reject(m.id, 'LOADER_UNLOADED')
    if (typeof apply !== 'function') return this.#reject(m.id, 'LOADER_MANIFEST_INVALID')
    // 内置后端每次导入都会求值新模块。第三方后端若复用入口，不能让临时执行改到已有模块状态。
    if (this.config.editorReplica && this.editorEntries.has(apply)) throw new Error('扩展 ' + m.id + ' 的执行后端复用了旧模块，无法隔离播放。')
    this.editorEntries.add(apply)
    // 判定之后经过了裁决与执行入口的等待，其间别的单元可能已登记同名实现或占了替换位：
    // 挂载前按当前状态重判，给出规定的原因码，而不是在登记时报错、落成笼统的装载后核验失败（§7 多 Mod 仲裁）
    const taken = this.#slotTaken(m)
    if (taken) return this.#reject(m.id, taken)
    managed?.assertCurrent()
    const unitApply = apply as (ctx: Context, config: unknown) => unknown
    let didApply = false
    let managedFailure: ManagedLoadError | undefined
    const checkActivation = () => {
      if (!managed) return
      try {
        managed.assertCurrent()
        if (this.#units.get(m.id) !== record) throw new ManagedLoadError('LOADER_UNLOADED')
      } catch (error) {
        managedFailure = error instanceof ManagedLoadError ? error : new ManagedLoadError('LOADER_MANAGED_DENIED')
        // 装载返回后的依赖恢复不能重新激活；拒绝后回收本次记录，不触及同 ID 的后继实例。
        if (!this.#pending.has(m.id)) queueMicrotask(() => {
          if (this.#units.get(m.id) === record) void this.unload(m.id).then(() => this.#reject(m.id, managedFailure!.code))
        })
        throw managedFailure
      }
    }
    const providedCaps = isolatedCodec ? [] : verdict.grantedCaps
    const inject = [...new Set([...reads, ...m.registers.map((r) => r.slot), ...m.writes.hooks.map((h) => h.slot), ...providedCaps])]

    // ⑤ 作用域：每个已批准的能力只在本单元的 isolate 域里 provide；未批准的在此域里不存在
    const root = this.config.ctx.root
    let scopeCtx = root
    for (const cap of providedCaps) scopeCtx = scopeCtx.isolate(cap)
    const pubName = checkPublisherName(m.publisher)
    const fallbackPub: PendingRequest['publisher'] = {
      name: m.publisher,
      normalized: pubName.ok ? pubName.normalized : m.publisher,
      ascii: pubName.ok ? pubName.ascii : true,
      listed: evaluation.subject?.verifiedBy === 'official',
      ...(unit.signature.fingerprint ? { fingerprint: unit.signature.fingerprint } : {}),
    }
    const state = createGuardedUnitState({
      manifest: m,
      grant,
      signatureState: unit.signature.state,
      inOfficialList: evaluation.subject?.verifiedBy === 'official',
      hasPersonalTrust: evaluation.subject?.verifiedBy === 'personal',
      isolated: isolatedCodec,
      grantedCaps: verdict.grantedCaps,
      onAudit: (code, target, action, auditKey) => {
        const k = auditKey ?? action ?? target
        if (code === 'AUDIT_TRUSTED_WRITE_ON') this.#auditOn(record, k, target, action)
        else this.#auditOff(record, k)
      },
      escalateRuntime: async (detail: ConsentActionDetail) => {
        if (this.config.editorReplica || !this.#units.has(m.id)) return false
        const snap: TrustSnapshot = pubName.ok
          ? await this.config.trust.snapshot({ publisher: { normalized: pubName.normalized, skeleton: pubName.skeleton }, stableId: m.id })
          : { publishers: [] }
        if (snap.consent?.archiveHash === unit.archiveHash && snap.consent.approvedActions?.includes(detail.node)) {
          return true
        }
        const request: PendingRequest = {
          publisher: evaluation.publisher ?? fallbackPub,
          consent: {
            caps: [],
            trustedTargets: [detail.target],
            actions: [detail],
            runtime: true,
          },
        }
        const runtimeSourceInfo = sourceInfo ?? await unit.reader.sourceInfo?.().catch(() => undefined)
        const answer = await this.config.trust.decide({
          codes: ['GUARD_CONSENT_REQUIRED'],
          unit: { id: m.id, version: m.version, name: m.name, kind: m.kind, signed: unit.signature.state === 'valid' },
          request,
          capabilities: [],
          archiveHash: unit.archiveHash,
          fileTable: unit.fileTable,
          ...(runtimeSourceInfo === undefined ? {} : { sourceInfo: copySourceInfo(runtimeSourceInfo) }),
          publisherSkeleton: pubName.ok ? pubName.skeleton : '',
        })
        return answer === 'approved'
      },
    })
    record.state = state
    this.#guard.registerUnit(state)

    const self = this
    let unitFiber: Fiber | undefined
    const onPerformed = (_rec: unknown, k: string) => record.performed.add(k)
    this.#units.set(m.id, record)
    // caps:* 挂在直属 scopeCtx 的并行隔离作用域，避免进入 unitScope 原型链或触发 sctx 清理闭包报错
    const capScope = providedCaps.length > 0
      ? scopeCtx.plugin({
          name: `unit-caps:${m.id}`,
          apply(capCtx: Context) {
            checkActivation()
            for (const cap of providedCaps) {
              checkActivation()
              capCtx.provide(cap, host.createCap(cap, { id: m.id }))
            }
          },
        })
      : undefined
    if (capScope) record.capScope = unwrapGuardedTarget(capScope.ctx.fiber)
    // unitScope 直接挂在 root 下并把本单元 caps:* isolate 符号绑定在已加壳 sctx 上，确保 3 跳原型链只到 root 且受 §15.8 观测
    const scope = root.plugin({
      name: `unit-scope:${m.id}`,
      apply(sctx: Context) {
        checkActivation()
        // 先登记受限作用域 fiber：单元的 apply 可能很快执行，授权需沿单元 Fiber 链命中本单元记录
        self.#byFiber.set(unwrapGuardedTarget(sctx.fiber), record)
        self.#guard.hardenUnitContext(sctx, scopeCtx, state, { onPerformed, inheritIsolates: providedCaps })
        // 单元拿到的是统一的 Cordis Guard 代理上下文（拦截 ctx.get / ctx[prop] / intercept / provide / reflect / events / 方法调用）
        unitFiber = sctx.plugin({
          name: m.id,
          inject,
          apply: (uctx: Context, config: unknown) => {
            checkActivation()
            if (managed && didApply) {
              managedFailure = new ManagedLoadError('LOADER_MANAGED_UNSUPPORTED')
              throw managedFailure
            }
            didApply = true
            return unitApply(self.#guard.createUnitContext(uctx, scopeCtx, state, { onPerformed }), config)
          },
        })
        record.unit = unwrapGuardedTarget(unitFiber.ctx.fiber)
      },
    })
    record.scope = unwrapGuardedTarget(scope.ctx.fiber)
    this.#units.set(m.id, record)
    // Kernel 卸载时先撤 unitScope 再撤 capScope，释放全部依赖后再触发未加壳 caps 清理且同步回收延迟监听
    record.disposeGuard = this.config.ctx.effect(() => async () => {
      // 父作用域回收也会到达这里；按本次实例撤销，随后只运行已有释放闭包。
      this.#guard.unregisterUnit(state)
      record.disposeWatcher?.()
      record.disposeWatcher = undefined
      await scope.dispose()
      if (capScope) await capScope.dispose()
    }, `kernel:unit#${m.id}`) as () => Promise<void>

    try {
      if (capScope) await capScope
      await scope
      if (unitFiber) await unitFiber
    } catch {
      // apply 抛错：fiber 进入 FAILED，交由下面的装载后核验处理
    }
    // 挂载期间已被卸载：作用域已由 unload 撤掉，本次装载以 LOADER_UNLOADED 结束，不发装载完成通知（Q76）
    if (this.#units.get(m.id) !== record) return this.#reject(m.id, 'LOADER_UNLOADED')

    // ⑦ 装载后核验：异常、或声明的写边没有真正发生 → 卸载 + 记录
    const fiber = record.unit
    if (managedFailure) {
      await this.unload(m.id)
      return this.#reject(m.id, managedFailure.code)
    }
    if (managed && fiber && fiber.state !== ACTIVE && fiber.state !== FAILED) {
      await this.unload(m.id)
      return this.#reject(m.id, 'LOADER_MANAGED_UNSUPPORTED')
    }
    if (!fiber || fiber.state === FAILED) {
      await this.unload(m.id)
      return this.#reject(m.id, 'LOADER_POST_CHECK_FAILED')
    }
    if (fiber.state === ACTIVE && !this.#postCheck(record)) {
      await this.unload(m.id)
      return this.#reject(m.id, 'LOADER_POST_CHECK_FAILED')
    }
    if (this.config.editorReplica && fiber.state !== ACTIVE) {
      await this.unload(m.id)
      return this.#reject(m.id, 'LOADER_POST_CHECK_FAILED')
    }
    if (!this.config.editorReplica && this.config.rpm.rootPlugins.some(root => root.id === 'author')
      && (m.registers.some(r => r.slot === 'script:command-set@1') || m.writes.hooks.some(h => h.slot === 'editor:resolve-node'))) {
      const refresh = () => {
        if (this.#units.get(m.id) !== record) return
        if (fiber.state === ACTIVE && this.#postCheck(record)) {
          if (this.#editorUnits.get(m.id) === unit) return
          this.#editorUnits.set(m.id, unit)
        } else if (!this.#editorUnits.delete(m.id)) return
        this.#editorChanged()
      }
      record.disposeEditorWatcher = this.config.ctx.root.on('internal/status', f => { if (f === fiber) refresh() })
      refresh()
    }
    if (managed) {
      await managed.recheck()
      // 异步复核期间依赖可能消失；受管单元不能落回普通路径的迟到激活监听。
      this.#assertManagedRecord(record, managed)
    }
    if (fiber.state !== ACTIVE) {
      // 依赖尚未出现（软依赖）：在根上下文上监听其激活、失败或释放，补做装载后核验并防监听泄漏
      const off = this.config.ctx.root.on('internal/status', (f: Fiber) => {
        if (f !== fiber) return
        if (f.state !== ACTIVE && f.state !== FAILED && f.state !== DISPOSED) return
        off()
        record.disposeWatcher = undefined
        if (this.#units.get(m.id) !== record) return
        if (f.state === FAILED || (f.state === ACTIVE && !this.#postCheck(record))) {
          void this.unload(m.id).then(() => this.#reject(m.id, 'LOADER_POST_CHECK_FAILED'))
        }
      })
      record.disposeWatcher = off
    }
    return loaded()
  }

  #assertManagedRecord(record: UnitRecord, managed: ManagedExecution): void {
    managed.assertCurrent()
    if (this.#units.get(record.info.id) !== record || record.managedOwner !== managed.owner) throw new ManagedLoadError('LOADER_UNLOADED')
    if ((record.info.kind === 'plugin' || record.info.kind === 'mod') && record.unit?.state !== ACTIVE) {
      throw new ManagedLoadError('LOADER_MANAGED_UNSUPPORTED')
    }
  }

  /** 经 Kernel 自己的上下文取 registry 服务：调用方追踪为框架本体，写入授权据此放行（Q43）。 */
  #registry(name: string): Registry | undefined {
    const svc = this.config.ctx.get(name) as Registry | undefined
    return svc && typeof svc.mountLayer === 'function' && typeof svc.policyOf === 'function' ? svc : undefined
  }

  /** 清单要登记的实现名已被占用、或要占的替换位已有人：返回对应原因码。 */
  #slotTaken(m: UnitManifest): 'GUARD_SLOT_NAME_TAKEN' | 'GUARD_SLOT_REPLACE_TAKEN' | undefined {
    const root = this.config.ctx.root
    for (const r of m.registers) {
      const slot = root.get(r.slot) as ImplSlot<unknown> | undefined
      if (slot && typeof slot.names === 'function' && slot.names().includes(r.name)) return 'GUARD_SLOT_NAME_TAKEN'
    }
    for (const h of m.writes.hooks) {
      if (h.phase !== 'replace') continue
      const slot = root.get(h.slot) as MechanismSlot<unknown, unknown> | undefined
      if (slot?.replaced) return 'GUARD_SLOT_REPLACE_TAKEN'
    }
    return undefined
  }

  #postCheck(record: UnitRecord): boolean {
    for (const k of record.declared) if (!record.performed.has(k)) return false
    return true
  }

  #reject(id: string | undefined, code: RejectCode): LoadOutcome {
    const unitId = id ?? '(未识别)'
    pushBounded(this.#report, { unitId, code, at: Date.now() })
    notify(this.config.ctx, 'kernel:on-unit-rejected', { id: unitId, code })
    this.#changed()
    return id === undefined ? { status: 'rejected', code } : { status: 'rejected', id, code }
  }

  /** 调用方属于哪个单元；属于框架本体返回 'framework'；来路不明返回 undefined。 */
  #recordOf(ctx: Context): UnitRecord | 'framework' | undefined {
    const roots = this.config.rootFibers()
    let fiber: Fiber | undefined = ctx?.fiber ? unwrapGuardedTarget(ctx.fiber) : undefined
    while (fiber) {
      const rec = this.#byFiber.get(fiber)
      if (rec) return rec
      if (roots.has(fiber)) return 'framework'
      const parent: Context | undefined = fiber.parent
      const parentFiber = parent?.fiber ? unwrapGuardedTarget(parent.fiber) : undefined
      if (!parentFiber || parentFiber === this.config.ctx.root.fiber) return undefined
      fiber = parentFiber
    }
    return undefined
  }

  #isKnownTop(fiber: Fiber): boolean {
    if (this.config.rootFibers().has(fiber)) return true
    for (const r of this.#units.values()) if (r.scope === fiber || r.capScope === fiber) return true
    return false
  }
}
