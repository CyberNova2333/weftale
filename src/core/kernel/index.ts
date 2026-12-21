// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Kernel 根插件入口（设计文稿 §18 Kernel、§24 Phase 0）。
// 不 import cordis，只收 ctx（D5）；当前宿主后端经 Cordis 读取，信任存储绑定由 boot 直接交入（TS3）。
import type { Context, Fiber } from 'cordis'
import type { BuildChannel, Rpm } from '../../shared/rpm'
import type { HostBackend } from '../../shared/host-types'
import type { ManagedLoadBinding } from '../../shared/managed-load'
import type { TrustBinding } from '../../shared/trust-types'
import contract from './contract'
import './events'
import { judge, type GuardRule, type SigningListView } from './guard/judge'
import type { RejectCode } from '../../shared/codes'
import { sha256 } from '../../shared/hash'
import { Loader, type KernelOnlineSession, type LoadOutcome, type Observation, type OnlineSessionOptions, type PackSourceRef, type ReportEntry, type UnitInfo } from './loader'
import { builtinForm, directoryForm, zipForm, type PackReaderEntry } from './packs/reader'
import { ImplSlot, type CallerCtx, type WriteRequest } from '../../shared/slots'

export { contract }
export type { KernelOnlineSession, OnlineSessionOptions } from './loader'

/** 交给 boot 与内置外壳的控制面：装卸载、官方清单更新与只读报告。不注册进 ctx（L11、G5）。 */
export type EditorExtensionControl = Pick<Loader, 'openEditor' | 'subscribeEditor'>

export interface KernelControl extends EditorExtensionControl {
  /** 在线产物仅由实际 codec 的子作用域持有，不向扩展开放。 */
  openOnlineSession(options: OnlineSessionOptions): Promise<KernelOnlineSession>
  updateSigningList(input: unknown): Promise<boolean>
  load(ref: PackSourceRef): Promise<LoadOutcome[]>
  /** 仅 boot 受信协调者使用：ZIP 与一次性许可；不进入公开 loader 服务。 */
  loadManaged(bytes: Uint8Array, permit: object): Promise<LoadOutcome[]>
  /** 内置包（附录 D Q42）：只由 boot 在根插件之后调用；与 RPM 登记不符即 GUARD_RPM_HASH_MISMATCH。 */
  loadBuiltin(id: string, ref: PackSourceRef): Promise<LoadOutcome>
  unload(id: string): Promise<void>
  /** 某稳定 ID 当前是否为商店受管装载；热更新等非商店渠道据此拒绝替换受管单元。 */
  isManaged(id: string): boolean
  /** 热更新替换装载：先完整判定新单元，全部通过后才卸旧装新；受管单元拒绝且不卸任何东西。 */
  replace(ref: PackSourceRef, options: { replaceIds: readonly string[] }): Promise<LoadOutcome[]>
  units(): UnitInfo[]
  pending(): string[]
  report(): readonly ReportEntry[]
  observations(): readonly Observation[]
  /** 写过某 registry 条目的全部包（名称与版本，按叠加顺序）；只给控制面，单元经 registry 服务看不到（附录 D Q53）。 */
  registrySources(registry: string, entryId: string): Array<{ id: string; name: string; version: string }>
  /** 某实现位上某个实现由哪个已装载单元登记；框架本体登记的为 undefined。只给控制面（设置界面「登记单元」，附录 D Q86）。 */
  implSource(slot: string, name: string): { id: string; name: string; version: string } | undefined
  /** 装载状态变化通知（内置外壳刷新展示用）；返回取消订阅。 */
  subscribe(listener: () => void): () => void
}

/** boot 交给 Kernel 的其余根插件（除 Kernel 自己）：入口字节与执行入口分开，先核验身份再执行。 */
export interface RootModuleRef {
  id: string
  contract: string
  bytes(): Promise<Uint8Array>
  load(): Promise<Record<string, unknown>>
  config?: unknown
}

export interface KernelConfig {
  rpm: Rpm
  channel: BuildChannel
  /** boot 选择的内置后端，仅用于实现位选择的基线能力档；执行后端每次经 Cordis 读取。 */
  host: HostBackend
  trust: TrustBinding
  /** 私有执行准入绑定，与框架签名名单和个人信任存储分离。 */
  managedLoad?: ManagedLoadBinding
  signingList: () => SigningListView | Promise<SigningListView>
  roots: readonly RootModuleRef[]
  onControl(control: KernelControl): void
  /** boot 交入的动态代码拦截来源（§15.8 留痕）；Kernel 不自己判断运行环境。 */
  watchDynamicCode?(record: (source: string) => void): void
  /** 可选扩展 Guard 规则（组合进 Rule Pipeline）。 */
  guardRules?: readonly GuardRule[]
  /** 可选启动期限中止信号；超时或释放时阻止继续挂载剩余根插件。 */
  abortSignal?: AbortSignal
}

/** 启动期拒绝（拒绝启动）。 */
export class StartupRejected extends Error {
  constructor(readonly code: RejectCode, readonly rootId: string) {
    super(`拒绝启动：${code}（${rootId}）`)
    this.name = 'StartupRejected'
  }
}

/** kernel:loader 服务：只读查询与写边授权，没有任何「接收代码并挂载」的接口（L11）。 */
export interface LoaderService {
  units(): UnitInfo[]
  pending(): string[]
  authorize(caller: CallerCtx, request: WriteRequest, phase?: 'check' | 'commit'): string | void
  /** 已生效的写边被摘除：记审计（附录 D Q98）。 */
  released(caller: CallerCtx, request: WriteRequest): void
}

/** kernel:unit-files 服务（closed，只读）：已装载数据包与资源包的文件读取，每次读取复核 sha256（附录 D Q44）。 */
export interface UnitFilesService {
  read(unitId: string, path: string): Promise<Uint8Array>
  /** 该包的内容文件路径（不含 pack.json／signature.json），按字典序。 */
  files(unitId: string): string[]
}

/** guard:report 服务：只读；只在 Kernel 自己的 isolate 域里 provide，不对四类可变单元可见（G5）。 */
export interface GuardReportService {
  entries(): readonly ReportEntry[]
}

const implSlot = (name: string) => {
  const decl = contract.implSlots.find((s) => s.name === name)
  if (!decl) throw new Error(`契约未登记实现位：${name}`)
  return decl
}

export const name = 'kernel'

export async function apply(ctx: Context, config: KernelConfig): Promise<void> {
  let loader: Loader | undefined
  let disposed = false
  const rootFibers = new Set<Fiber>([ctx.fiber])
  const spawnedRootFibers = new Set<Fiber>()
  const ensureAlive = () => {
    if (disposed || config.abortSignal?.aborted) {
      throw new StartupRejected('GUARD_INDETERMINATE', '启动已中止或超时')
    }
  }
  const raceAbort = async <T>(promise: Promise<T>): Promise<T> => {
    ensureAlive()
    const signal = config.abortSignal
    if (!signal) return promise
    let onAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new StartupRejected('GUARD_INDETERMINATE', '启动已中止或超时'))
      signal.addEventListener('abort', onAbort, { once: true })
    })
    promise.catch(() => undefined)
    try {
      return await Promise.race([promise, aborted])
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
  }
  ctx.effect(() => () => {
    disposed = true
    for (const fiber of [...spawnedRootFibers].reverse()) {
      try {
        fiber.dispose()
      } catch {
        // 清理已挂根插件时的二次异常不阻断逆序撤销
      }
    }
    spawnedRootFibers.clear()
  })
  const readers = new ImplSlot<PackReaderEntry>(implSlot('kernel:pack-reader@1'), () => loader)
  for (const form of [zipForm, directoryForm, builtinForm]) readers.registerBuiltin(form.form, form)

  loader = new Loader({
    ctx, rpm: config.rpm, channel: config.channel, trust: config.trust, trustedHost: config.host,
    ...(config.managedLoad ? { managedLoad: config.managedLoad } : {}),
    host: () => (ctx.get('host:backend@1') as ImplSlot<HostBackend> | undefined)?.current(config.host.tier)?.impl,
    signingList: config.signingList, readers: () => readers, rootFibers: () => rootFibers,
    ...(config.guardRules ? { guardRules: config.guardRules } : {}),
  })
  const l = loader
  config.watchDynamicCode?.((source) => l.observe('dynamic-code', source))

  ctx.provide('kernel:pack-reader@1', readers)
  const service: LoaderService = {
    units: () => l.units(),
    pending: () => l.pending(),
    authorize: (caller, request, phase) => l.authorize(caller, request, phase),
    released: (caller, request) => l.released(caller, request),
  }
  ctx.provide('kernel:loader', service)
  const unitFiles: UnitFilesService = { read: (unitId, path) => l.readUnitFile(unitId, path), files: (unitId) => l.unitFileList(unitId) }
  ctx.provide('kernel:unit-files', unitFiles)
  const report: GuardReportService = { entries: () => l.report() }
  ctx.isolate('guard:report').provide('guard:report', report)

  // 启动 = 装载根结构（一次），与装载单元走同一个 judge（§15.2）；任一不符即拒绝启动
  const expected = config.rpm.rootPlugins.filter((p) => p.id !== 'kernel')
  const given = new Map(config.roots.map((r) => [r.id, r]))
  for (const r of config.roots) if (!expected.some((p) => p.id === r.id)) throw new StartupRejected('GUARD_ROOT_ENTRY_MISMATCH', r.id)
  for (const p of expected) {
    ensureAlive()
    const ref = given.get(p.id)
    if (!ref) throw new StartupRejected('GUARD_INDETERMINATE', p.id)
    const entryHash = await sha256(await raceAbort(ref.bytes()))
    ensureAlive()
    const verdict = judge({ target: 'root', rpm: config.rpm, id: ref.id, contract: ref.contract, actualEntryHash: entryHash })
    if (verdict.decision !== 'allow') throw new StartupRejected(verdict.decision === 'reject' ? verdict.code : 'GUARD_INDETERMINATE', p.id)
    const mod = await raceAbort(ref.load())
    ensureAlive()
    const fiber = ctx.root.plugin(mod as never, ref.config as never)
    spawnedRootFibers.add(fiber)
    rootFibers.add(fiber.ctx.fiber)
    try {
      await raceAbort(Promise.resolve(fiber))
    } finally {
      if (disposed || config.abortSignal?.aborted) {
        try {
          fiber.dispose()
        } catch {}
      }
    }
    ensureAlive()
  }

  ensureAlive()
  config.onControl({
    openOnlineSession: (options) => l.openOnlineSession(options),
    openEditor: (ctx, roots) => l.openEditor(ctx, roots),
    subscribeEditor: listener => l.subscribeEditor(listener),
    updateSigningList: (input) => config.trust.updateSigningList(input),
    load: (ref) => l.load(ref),
    loadManaged: (bytes, permit) => l.loadManaged(bytes, permit),
    loadBuiltin: (id, ref) => l.loadBuiltin(id, ref),
    unload: (id) => l.unload(id),
    isManaged: (id) => l.isManaged(id),
    replace: (ref, options) => l.replace(ref, options),
    units: () => l.units(),
    pending: () => l.pending(),
    report: () => l.report(),
    observations: () => l.observations(),
    subscribe: (listener) => l.subscribe(listener),
    registrySources: (registry, entryId) => l.registrySources(registry, entryId),
    implSource: (slot, name) => l.implSource(slot, name),
  })
}
