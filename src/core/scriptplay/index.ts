// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// ScriptPlay 根插件入口（设计文稿 §18 ScriptPlay、TBD 9／11，附录 D Q36／Q46，doc-v1.22.0）。
// 不 import cordis（D5）；registry 写入只经装载器（Q43），剧本图按 IR v1 校验，章节按章节 schema 校验并检查成环。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl, MechanismSlotDecl } from '../../shared/contract-decl'
import { Registry } from '../../shared/registry'
import { validateIr, type ScriptGraph } from '../../shared/ir'
import { chapterCycle, orderChapters, validateChapter, type Chapter } from './chapters'
import { createFlags, FlagError, type FlagsService } from './flags'
import { CORE_COMMAND_SET } from './core-commands'
import { builtinRenderers } from './renderers'
import { builtinAutoplay, type AutoplayPolicy } from './autoplay'
import { HistoryLog } from './history'
import { builtinHistoryView, type HistoryView } from './history-view'
import { ScriptVm, type ChoiceRenderer, type CommandSet, type DialogRenderer, type PresentationEntry, type VmDeps, type VmResult, type VmSnapshot } from './vm'
import { notify } from '../../shared/notify'
import { storyScreen, type FlowEnd } from './story'

export { contract }
export type { AutoplayMode, AutoplayPolicy, AutoplayReason, AutoplayState } from './autoplay'
export type { HistoryEntry } from './history'
export type { HistoryView } from './history-view'
export type { FlowEnd, StoryParams } from './story'
export type { ChoiceRenderer, CommandSet, DialogRenderer, PresentationContext, PresentationEntry, PresentationHandler, VmResult, VmSnapshot } from './vm'

declare module 'cordis' {
  interface Events {
    'script:on-command'(payload: unknown): void
    'script:on-scene-enter'(payload: unknown): void
    'script:on-choice'(payload: unknown): void
    'script:on-advance'(payload: unknown): void
    'script:on-flow-end'(payload: FlowEnd): void
  }
}

/** script:vm：播放、读档快照与降级记录。 */
export interface VmService {
  start(graphId: string, seed?: number): void
  play(): Promise<VmResult>
  stop(): Promise<void>
  snapshot(): VmSnapshot | undefined
  restore(snapshot: VmSnapshot): void
  notices(): ReturnType<ScriptVm['notices']>
}

/** script:flow：按章节序列推进（TBD 9：一章播完自动接下一章，全部播完或其后无可用章节即结束）。 */
export interface FlowService {
  chapters(): Array<{ id: string; chapter: Chapter; available: boolean }>
  hidden(): string[]
  /** 从某章开始依次播放；兑现为最后一张剧本图的结果与停下时所在章节。 */
  play(chapterId: string, seed?: number, options?: { signal?: AbortSignal }): Promise<{ result: VmResult; chapter: string }>
  resume(options?: { signal?: AbortSignal }): Promise<{ result: VmResult; chapter?: string }>
}

/** 四个机制插槽的输入与输出（默认实现见 vm.ts）。 */
interface MechanismSlots {
  'script:resolve-command': VmDeps['resolveCommand']
  'script:resolve-condition': VmDeps['resolveCondition']
  'script:resolve-presentation': VmDeps['resolvePresentation']
  'script:resolve-flow': VmDeps['resolveFlow']
}

const implDecl = (name: string): ImplSlotDecl => {
  const d = contract.implSlots.find((s) => s.name === name)
  if (!d) throw new Error(`契约未登记实现位：${name}`)
  return d
}
const mechDecl = (name: string): MechanismSlotDecl => {
  const d = contract.mechanismSlots.find((s) => s.name === name)
  if (!d) throw new Error(`契约未登记机制插槽：${name}`)
  return d
}

export const name = 'scriptplay'
export const inject = ['kernel:loader']

/** 启动层为编辑器的独立播放实例提供只读剧图和章节快照。 */
export interface PlaybackSource {
  graph(id: string): ScriptGraph | undefined
  chapters: ReadonlyMap<string, Chapter>
  singleNode: boolean
}

export function apply(ctx: Context, config: { source?: PlaybackSource; onNotice?: VmDeps['onNotice'] } = {}): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const commandSets = new ImplSlot<CommandSet>(implDecl('script:command-set@1'), auth)
  commandSets.registerBuiltin('core', CORE_COMMAND_SET)
  const presentations = new ImplSlot<PresentationEntry>(implDecl('script:presentation@1'), auth)
  const dialog = new ImplSlot<DialogRenderer>(implDecl('dialog:renderer@1'), auth)
  const choice = new ImplSlot<ChoiceRenderer>(implDecl('choice:renderer@1'), auth)
  const autoplay = new ImplSlot<AutoplayPolicy>(implDecl('autoplay:policy@1'), auth)
  autoplay.registerBuiltin('builtin', builtinAutoplay())
  const builtin = builtinRenderers(ctx, { focusOnRender: !config.source?.singleNode, autoplay: () => autoplay.current()?.impl })
  dialog.registerBuiltin('builtin', builtin.dialog)
  choice.registerBuiltin('builtin', builtin.choice)
  // 历史（Q65）：监听推进通知，保留最近 500 条；新开一局与读档时清空；内置条目把它画进外壳给的容器
  const historyLog = new HistoryLog()
  const history = new ImplSlot<HistoryView>(implDecl('history:view@1'), auth)
  history.registerBuiltin('builtin', builtinHistoryView(ctx, historyLog))

  const mech = <K extends keyof MechanismSlots>(n: K): MechanismSlots[K] => new MechanismSlot(mechDecl(n), auth) as MechanismSlots[K]
  const resolveCommand = mech('script:resolve-command')
  const resolveCondition = mech('script:resolve-condition')
  const resolvePresentation = mech('script:resolve-presentation')
  const resolveFlow = mech('script:resolve-flow')

  let graphOwners: ReadonlyMap<string, string> = new Map()
  const graphs = new Registry<ScriptGraph>(contract.registries[0]!, auth, {
    validate: (v) => {
      const r = validateIr(v)
      return r.ok ? undefined : { code: r.code, detail: r.detail }
    },
    // 剧本图正文的 id 必须与条目 ID（由 data/ 路径决定）一致，跨图引用「<图 ID>#<节点 ID>」才不会指错
    crossCheck: (entries) => ([...entries].some(([id, g]) => (g as ScriptGraph).id !== id) ? 'LOADER_MANIFEST_INVALID' : undefined),
    owners: (owners) => { graphOwners = owners },
  })
  const chapters = new Registry<Chapter>(contract.registries[1]!, auth, { validate: validateChapter, crossCheck: chapterCycle })

  ctx.provide('script:command-set@1', commandSets)
  ctx.provide('script:presentation@1', presentations)
  ctx.provide('dialog:renderer@1', dialog)
  ctx.provide('choice:renderer@1', choice)
  ctx.provide('history:view@1', history)
  ctx.provide('autoplay:policy@1', autoplay)
  ctx.provide('script:resolve-command', resolveCommand)
  ctx.provide('script:resolve-condition', resolveCondition)
  ctx.provide('script:resolve-presentation', resolvePresentation)
  ctx.provide('script:resolve-flow', resolveFlow)
  ctx.provide('script:graphs', graphs)
  ctx.provide('script:chapters', chapters)

  const loaderService = () => ctx.get('kernel:loader') as { units(): Array<{ id: string; flagNamespaces?: readonly string[] }> }
  const assertUnitFlagOwner = (ownerUnitId: string, flag: string) => {
    const sep = flag.indexOf(':')
    if (sep <= 0) throw new FlagError(`旗标名不合法：${flag}`)
    const namespace = flag.slice(0, sep)
    const owner = loaderService().units().find((unit) => unit.id === ownerUnitId)
    if (!owner?.flagNamespaces?.includes(namespace)) {
      throw new FlagError(`数据条目所属单元 ${ownerUnitId} 未声明旗标命名空间：${namespace}`)
    }
  }
  const flags = createFlags((flag) => {
    const namespace = flag.slice(0, flag.indexOf(':'))
    if (!loaderService().units().some((unit) => unit.flagNamespaces?.includes(namespace))) throw new Error(`旗标命名空间没有已装载的所有者：${namespace}`)
  })
  const flagsService: FlagsService = {
    get: (n) => flags.get(n), has: (n) => flags.has(n), apply: (op) => flags.apply(op),
    snapshot: () => flags.snapshot(), restore: (d) => flags.restore(d), subscribe: (l) => flags.subscribe(l),
  }
  ctx.provide('state:flags', flagsService)

  const vm = new ScriptVm({
    graph: (id) => config.source ? config.source.graph(id) : graphs.get(id),
    singleNode: config.source?.singleNode === true,
    onNotice: config.onNotice,
    commandSet: (ns) => commandSets.get(ns),
    resolveCommand,
    resolveCondition,
    resolvePresentation,
    presentation: (op) => presentations.get(op),
    resolveFlow,
    dialog: () => dialog.current()?.impl,
    choice: () => choice.current()?.impl,
    flags,
    graphOwner: config.source ? undefined : (id) => graphOwners.get(id),
    assertFlagOwner: assertUnitFlagOwner,
    emit: (event, payload) => notify(ctx, event, payload),
    autoplay: () => autoplay.current()?.impl,
    progress: () => ctx.get('progress:stats') as ReturnType<NonNullable<VmDeps['progress']>>,
    reset: () => historyLog.clear(),
  })
  ctx.on('script:on-advance', (payload) => historyLog.push(payload as Parameters<HistoryLog['push']>[0]))
  // 停播连同章节衔接一并停下：两章之间（当前图已播完、下一张尚未开始）调 stop 时，flow 不再接下一章
  let flowEpoch = 0
  const stop = () => {
    flowEpoch++
    return vm.stop()
  }
  const vmService: VmService = {
    start: (g, seed) => vm.start(g, seed),
    play: () => vm.play(),
    stop,
    snapshot: () => vm.snapshot(),
    restore: (s) => vm.restore(s),
    notices: () => vm.notices(),
  }
  ctx.provide('script:vm', vmService)
  ctx.effect(() => () => vm.stop())

  const evaluate = (c: Chapter['requires']) => c === undefined || vm.evaluate(c)
  const listed = () => {
    const all = config.source?.chapters ?? new Map(chapters.ids().map((id) => [id, chapters.get(id)!]))
    return { all, ...orderChapters(all) }
  }
  const flow: FlowService = {
    chapters() {
      const { all, order } = listed()
      return order.map((id) => ({ id, chapter: all.get(id)!, available: evaluate(all.get(id)!.requires) }))
    },
    hidden: () => listed().hidden,
    async play(chapterId, seed, options?: { signal?: AbortSignal }) {
      const epoch = flowEpoch
      const signal = options?.signal
      const draining = vm.waitAborted()
      if (draining) await draining
      if (signal?.aborted || epoch !== flowEpoch) {
        return { result: { status: 'stopped', at: vm.position ?? { graph: chapterId, node: '', pc: 0, chapter: chapterId } }, chapter: chapterId }
      }
      const nested = vm.running
      let popNested: (() => void) | undefined
      const onAbortNested = () => popNested?.()
      let current = chapterId
      let first = true
      try {
        for (;;) {
          if (signal?.aborted || epoch !== flowEpoch) {
            return { result: { status: 'stopped', at: vm.position ?? { graph: current, node: '', pc: 0, chapter: current } }, chapter: current }
          }
          const { all, order, hidden } = listed()
          const chapter = all.get(current)
          if (!chapter) throw new Error(`没有这个章节：${current}`)
          if (first) {
            if (hidden.includes(current) || !order.includes(current)) {
              throw new Error(`章节不可直接进入（隐藏或锚点缺失）：${current}`)
            }
            if (!evaluate(chapter.requires)) {
              throw new Error(`章节前置条件尚未满足：${current}`)
            }
          }
          if (first && nested) {
            popNested = vm.startNested(chapter.entry, seed, current)
            if (signal) {
              if (signal.aborted) {
                const at = vm.position ?? { graph: chapter.entry, node: '', pc: 0, chapter: current }
                popNested()
                return { result: { status: 'stopped', at }, chapter: current }
              }
              signal.addEventListener('abort', onAbortNested, { once: true })
            }
          } else {
            vm.start(chapter.entry, first ? seed : undefined, current)
          }
          first = false
          const result = await vm.play(signal)
          if (result.status !== 'ended') return { result, chapter: current }
          // 一章播完：取序列中其后第一个 requires 成立的章节（TBD 9，doc-v1.22.0）
          const currentIndex = order.indexOf(current)
          // 播放期间章节条目可能已被卸载：按终止处理，不能因 indexOf 为 -1 而从首章重新开始
          if (currentIndex < 0) return { result: { status: 'error', detail: `当前章节已卸载：${current}`, at: result.at }, chapter: current }
          const next = order.slice(currentIndex + 1).find((id) => evaluate(all.get(id)!.requires))
          if (!next) return { result, chapter: current }
          if (signal?.aborted || epoch !== flowEpoch) return { result: { status: 'stopped', at: result.at }, chapter: current }
          current = next
        }
      } finally {
        signal?.removeEventListener('abort', onAbortNested)
        popNested?.()
      }
    },
    async resume(options?: { signal?: AbortSignal }) {
      const epoch = flowEpoch
      const signal = options?.signal
      const draining = vm.waitAborted()
      if (draining) await draining
      if (signal?.aborted || epoch !== flowEpoch) {
        return { result: { status: 'stopped', at: vm.position ?? { graph: '', node: '', pc: 0 } }, chapter: vm.position?.chapter }
      }
      const position = vm.position
      if (!position) throw new Error('尚未恢复播放位置')
      const current = position.chapter
      if (current === undefined) return { result: await vm.play(signal) }
      if (!listed().all.has(current)) return { result: { status: 'error', detail: `存档所属章节不存在或已卸载：${current}`, at: position }, chapter: current }
      const result = await vm.play(signal)
      if (result.status !== 'ended') return { result, chapter: current }
      const { all, order } = listed()
      if (!all.has(current) || !order.includes(current)) return { result: { status: 'error', detail: `当前章节不在可用序列中：${current}`, at: result.at }, chapter: current }
      const next = order.slice(order.indexOf(current) + 1).find((id) => evaluate(all.get(id)!.requires))
      if (next && (signal?.aborted || epoch !== flowEpoch)) return { result: { status: 'stopped', at: result.at }, chapter: current }
      return next ? flow.play(next, undefined, { signal }) : { result, chapter: current }
    },
  }
  ctx.provide('script:flow', flow)

  // 剧情界面（附录 D Q74、Q89）：登记进 Platform 的界面实现位；Platform 排在前面装载，按服务就位再登记
  ctx.inject(['ui:screen@1'], (sub) => {
    const slot = sub.get('ui:screen@1') as { register(name: string, entry: ReturnType<typeof storyScreen>): () => void }
    slot.register('core:story', storyScreen({
      flow,
      stop,
      signalStop: true,
      emit: (payload) => notify(ctx, 'script:on-flow-end', payload),
      seed: () => crypto.getRandomValues(new Uint32Array(1))[0]!,
    }))
  })
}
