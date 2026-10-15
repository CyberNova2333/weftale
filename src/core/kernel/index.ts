// Kernel 根插件入口（设计文稿 §18 Kernel、§24 Phase 0）。
// 不 import cordis，只收 ctx（D5）；宿主后端与信任存储绑定由 boot 经配置直接交入，不经 ctx（TS3）。
import type { Context, Fiber } from 'cordis'
import type { BuildChannel, Rpm } from '../../shared/rpm'
import type { HostBackend } from '../../shared/host-types'
import type { TrustBinding } from '../../shared/trust-types'
import contract from './contract'
import './events'
import type { SigningListView } from './guard/judge'
import { Loader, type LoadOutcome, type Observation, type PackSourceRef, type ReportEntry, type UnitInfo } from './loader'
import { builtinForm, directoryForm, zipForm, type PackReaderEntry } from './packs/reader'
import { ImplSlot, type CallerCtx, type WriteRequest } from './slots'

export { contract }

/** 交给 boot 与内置外壳的控制面：装载、卸载与只读报告。不注册进 ctx（L11、G5）。 */
export interface KernelControl {
  load(ref: PackSourceRef): Promise<LoadOutcome[]>
  unload(id: string): Promise<void>
  units(): UnitInfo[]
  pending(): string[]
  report(): readonly ReportEntry[]
  observations(): readonly Observation[]
}

export interface KernelConfig {
  rpm: Rpm
  channel: BuildChannel
  host: HostBackend
  trust: TrustBinding
  signingList: () => SigningListView
  rootFibers: () => ReadonlySet<Fiber>
  onControl(control: KernelControl): void
}

/** kernel:loader 服务：只读查询与写边授权，没有任何「接收代码并挂载」的接口（L11）。 */
export interface LoaderService {
  units(): UnitInfo[]
  pending(): string[]
  authorize(caller: CallerCtx, request: WriteRequest): void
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

export function apply(ctx: Context, config: KernelConfig): void {
  let loader: Loader | undefined
  const readers = new ImplSlot<PackReaderEntry>(implSlot('kernel:pack-reader@1'), () => loader)
  for (const form of [zipForm, directoryForm, builtinForm]) readers.registerBuiltin(form.form, form)

  loader = new Loader({
    ctx, rpm: config.rpm, channel: config.channel, host: config.host, trust: config.trust,
    signingList: config.signingList, readers: () => readers, rootFibers: config.rootFibers,
  })
  const l = loader

  ctx.provide('kernel:pack-reader@1', readers)
  const service: LoaderService = {
    units: () => l.units(),
    pending: () => l.pending(),
    authorize: (caller, request) => l.authorize(caller, request),
  }
  ctx.provide('kernel:loader', service)
  const report: GuardReportService = { entries: () => l.report() }
  ctx.isolate('guard:report').provide('guard:report', report)

  config.onControl({
    load: (ref) => l.load(ref),
    unload: (id) => l.unload(id),
    units: () => l.units(),
    pending: () => l.pending(),
    report: () => l.report(),
    observations: () => l.observations(),
  })
}
