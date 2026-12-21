// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 剧本 VM（设计文稿 §12、TBD 11，附录 D Q36／Q46，doc-v1.21.0）。
// 单线程按输入逐条推进；指令处理可返回 Promise。核心指令也经指令集分派，处理函数以「指示」告诉 VM 控制流。
// 机制插槽：resolve-command（解析处理函数）、resolve-condition（条件求值）、resolve-presentation（演出执行者）、
// resolve-flow（出边选择）；条件求值复用 src/shared/conditions.ts，其余默认实现在本文件。
import type { Condition, Edge, Instruction, IrText, ScriptGraph } from '../../shared/ir'
import { pushBounded } from '../../shared/records'
import type { MechanismSlot } from '../../shared/slots'
import { copySaveState, type SaveState } from '../../shared/save-state'
import { nextRandom } from '../../shared/random'
import { assertActive, interruptible, waitForDelay } from './abort'
import { FlagError, type FlagsService } from './flags'
import { evaluateCondition } from '../../shared/conditions'
export { evaluateCondition } from '../../shared/conditions'

export interface SayLine { speaker?: IrText | null; text: IrText; voice?: string }
export interface ChoiceOption { text: IrText; enabled: boolean; hint?: IrText }
/** dialog:renderer@1 条目（Q46）：用户推进后兑现。 */
export interface DialogRenderer { say(line: SayLine, signal?: AbortSignal): Promise<void> }
/** choice:renderer@1 条目（Q46）：兑现为所选选项的序号。 */
export interface ChoiceRenderer { choose(request: { prompt?: IrText; options: ChoiceOption[] }, signal?: AbortSignal): Promise<number> }

/** 处理函数返回的控制流指示；不返回即继续下一条。 */
export type Directive = { jump: string } | { edge: string } | { end: true }
export type CommandHandler = (args: Record<string, unknown>, vm: VmContext) => void | Directive | Promise<void | Directive>
/** script:command-set@1 条目（Q46）：按命名空间分派。 */
export interface CommandSet { ns: string; commands: Readonly<Record<string, CommandHandler>> }
/** 演出执行者的上下文（Q56）：signal 在停止或读档时中止；fast 为真表示快进中，执行者应立即完成。 */
export interface PresentationContext {
  readonly signal: AbortSignal
  readonly fast: boolean
}
/** script:presentation@1 条目（Q56）：实现名即指令名。 */
export interface PresentationEntry {
  run(args: Record<string, unknown>, ctx: PresentationContext): Promise<void>
}
/** script:resolve-presentation 的输出：演出执行函数。 */
export type PresentationHandler = (args: Record<string, unknown>, ctx: PresentationContext) => void | Promise<void>

export interface VmContext {
  readonly signal: AbortSignal
  flags: FlagsService
  evaluate(condition: Condition): boolean
  say(line: SayLine): Promise<void>
  /** 渲染选项并返回所选选项在 core:choice 原选项中的序号。 */
  choose(prompt: IrText | undefined, options: ReadonlyArray<{ text: IrText; edge: string }>): Promise<number>
  /** 演出类指令：有执行者即执行，否则留降级提示照常推进（TBD 11）。 */
  present(ins: Instruction): Promise<void>
  /** 延时等待（ms > 0 时重置单实例连续步数预算；wait(0) 只让出宏任务）。 */
  wait?(ms: number): Promise<void>
  readonly position: Position
}

export interface Position { graph: string; node: string; pc: number; chapter?: string }
export type VmSnapshot = SaveState
export type VmNotice = { kind: 'presentation-degraded'; op: string; at: Position } | { kind: 'optional-skipped'; op: string; at: Position }
export type VmResult =
  | { status: 'ended'; at: Position }
  | { status: 'halted'; code: 'SCRIPT_UNKNOWN_COMMAND'; op: string; at: Position }
  | { status: 'stopped'; at: Position }
  | { status: 'error'; detail: string; at: Position }

/**
 * 连续同步推进的上限（附录 D Q78）：只统计其间没有任何真实等待的推进步数，某条指令确实等过
 * （用户点击、计时、演出执行者）即归零；超过即视为死循环，本次播放以 error 结束。合法的有条件环不受影响。
 */
const VM_STEP_BUDGET = 100_000
/** 每推进这么多步让出一次宏任务，保证界面输入、计时器与 stop() 能执行（Q78）。 */
const VM_YIELD_INTERVAL = 256

export interface VmDeps {
  /** 单节点播放在离开当前节点前结束，节点内部跳转及 continue 照常执行。 */
  singleNode?: boolean
  onNotice?(notice: VmNotice, detail?: string): void
  graph(id: string): ScriptGraph | undefined
  commandSet(ns: string): CommandSet | undefined
  resolveCommand: MechanismSlot<Instruction, CommandHandler | undefined>
  resolveCondition: MechanismSlot<Condition, boolean>
  resolvePresentation: MechanismSlot<Instruction, PresentationHandler | undefined>
  /** script:presentation@1 按指令名取条目（Q55 B1：resolve-presentation 的默认实现查这个实现位）。 */
  presentation?(op: string): PresentationEntry | undefined
  /** autoplay:policy@1 的生效条目（Q65）。 */
  autoplay?(): { get(): { mode: 'off' | 'auto' | 'fast'; fastUnread: boolean }; set(partial: { mode: 'off' }, reason: 'unread' | 'choice'): void } | undefined
  /** Save 的 progress:stats（Q65）；没有 Save 时视为一律未读。 */
  progress?(): { isRead(key: string): boolean; markRead(key: string): void } | undefined
  /** 新开一局（start 带种子）或读档：历史等本次游玩的状态随之清空（Q65）。 */
  reset?(reason: 'start' | 'restore'): void
  resolveFlow: MechanismSlot<{ graph: ScriptGraph; node: string; candidates: readonly Edge[]; rng: () => number }, Edge | undefined>
  dialog(): DialogRenderer | undefined
  choice(): ChoiceRenderer | undefined
  flags: FlagsService & { setInternal(name: string, value: boolean | number | string): void }
  /** 返回剧本图所属单元 ID（只来自内置 Registry 内部追踪，不经公共服务暴露）。 */
  graphOwner?(id: string): string | undefined
  /** 校验数据条目所属单元是否声明目标旗标命名空间。 */
  assertFlagOwner?(ownerUnitId: string, flag: string): void
  emit(event: 'script:on-command' | 'script:on-scene-enter' | 'script:on-choice' | 'script:on-advance', payload: unknown): void
}

/** 可存档的伪随机数（mulberry32）：状态即种子，随存档保存，读档后抽取结果一致（TBD 11）。 */
export { nextRandom }

export const edgeKey = (graphId: string, e: Edge, index: number) => `${graphId}#${e.id ?? `${e.from}->${e.to}@${index}`}`

interface VmFrame {
  position: Position | undefined
  cycle: SaveState['cycle']
  rng: number
  readonly visited: Set<string>
  running: boolean
  /** 对话、选项与演出执行者等完的次数（Q78）：判断两步之间是否有过真实等待。 */
  waits: number
  /** 当前挂起等待外部命令返回的深度（例如 explore:map 期间允许打开嵌套剧情会话）。 */
  commandDepth: number
  controller: AbortController | undefined
  completion: Promise<VmResult> | undefined
}

const createFrame = (): VmFrame => ({
  position: undefined,
  cycle: undefined,
  rng: 1,
  visited: new Set<string>(),
  running: false,
  waits: 0,
  commandDepth: 0,
  controller: undefined,
  completion: undefined,
})

export class ScriptVm {
  #frame: VmFrame = createFrame()
  readonly #parents: VmFrame[] = []
  readonly #unwinding = new Set<{ readonly frame: VmFrame; readonly done: Promise<void> }>()
  readonly #notices: VmNotice[] = []

  constructor(private readonly deps: VmDeps) {}

  get position(): Position | undefined {
    return this.#frame.position ? { ...this.#frame.position } : undefined
  }

  get running(): boolean {
    return this.#frame.running
  }

  get canNest(): boolean {
    return this.#frame.running && this.#frame.commandDepth > 0
  }

  notices(): readonly VmNotice[] {
    return this.#notices.map((n) => ({ ...n, at: { ...n.at } }))
  }

  snapshot(): VmSnapshot | undefined {
    const frame = this.#frame
    if (!frame.position) return undefined
    return { ...(frame.cycle && { cycle: { ...frame.cycle } }), position: { ...frame.position }, flags: this.deps.flags.snapshot(), rng: frame.rng, visited: [...frame.visited] }
  }

  /** 读档：恢复位置、旗标、随机数状态与已走过的 once 边；之后调用 play() 从该位置继续。 */
  restore(s: VmSnapshot): void {
    if (this.#frame.running || this.#parents.length > 0 || this.#unwinding.size > 0) throw new Error('剧本运行中不能读档')
    const snapshot = copySaveState(s)
    const frame = this.#frame
    frame.position = snapshot.position
    this.deps.flags.restore(snapshot.flags)
    frame.cycle = snapshot.cycle
    frame.rng = snapshot.rng
    frame.visited.clear()
    for (const value of snapshot.visited) frame.visited.add(value)
    this.deps.reset?.('restore')
  }

  /**
   * 从某张图的入口开始播放。给了 seed 即新开一局：随机数状态取 seed、清空已走过的 once 边；
   * 不给则沿用当前状态（章节之间衔接，TBD 9）。
   */
  start(graphId: string, seed?: number, chapter?: string): void {
    if (this.#frame.running) throw new Error('剧本运行中')
    const g = this.deps.graph(graphId)
    if (!g) throw new Error(`没有这张剧本图：${graphId}`)
    const frame = this.#frame
    frame.position = { graph: graphId, node: g.entry, pc: 0, ...(chapter === undefined ? {} : { chapter }) }
    if (seed !== undefined) {
      frame.cycle = { kind: 'round', count: 1 }
      frame.rng = seed >>> 0
      frame.visited.clear()
      this.deps.reset?.('start')
    }
  }

  /** 在外部命令挂起等待期间推入嵌套子会话，保留父会话位置、随机状态、分支记录与台词历史。 */
  startNested(graphId: string, seed?: number, chapter?: string): () => void {
    if (!this.canNest) throw new Error('剧本运行中')
    const g = this.deps.graph(graphId)
    if (!g) throw new Error(`没有这张剧本图：${graphId}`)
    const child = createFrame()
    child.position = { graph: graphId, node: g.entry, pc: 0, ...(chapter === undefined ? {} : { chapter }) }
    if (seed !== undefined) {
      child.cycle = { kind: 'round', count: 1 }
      child.rng = seed >>> 0
    }
    this.#parents.push(this.#frame)
    this.#frame = child
    let popped = false
    return () => {
      if (popped) return
      popped = true
      child.controller?.abort()
      if (this.#frame === child) {
        const parent = this.#parents.pop()
        if (parent) this.#frame = parent
      } else {
        const index = this.#parents.indexOf(child)
        if (index >= 0) this.#parents.splice(index, 1)
      }
    }
  }

  /** 若存在已中止或已弹栈但仍在退卷中的帧，返回等待其结束的 Promise；否则同步返回 undefined。 */
  waitAborted(): Promise<void> | undefined {
    const pending = () => [...this.#unwinding]
      .filter((entry) => entry.frame.controller?.signal.aborted || (entry.frame !== this.#frame && !this.#parents.includes(entry.frame)))
      .map((entry) => entry.done)
    const initial = pending()
    if (initial.length === 0) return undefined
    return (async () => {
      for (let list = initial; list.length > 0; list = pending()) await Promise.all(list)
    })()
  }

  /** 条件求值（经 script:resolve-condition），供章节 requires 判定使用。 */
  evaluate(c: Condition): boolean {
    return this.#evaluate(c)
  }

  async stop(): Promise<void> {
    const frames = [this.#frame, ...this.#parents]
    for (const frame of frames) frame.controller?.abort()
    for (const entry of this.#unwinding) entry.frame.controller?.abort()
    await Promise.all([
      ...frames.map((frame) => frame.completion?.then(() => undefined, () => undefined)),
      ...[...this.#unwinding].map((entry) => entry.done),
    ])
  }

  async play(externalSignal?: AbortSignal): Promise<VmResult> {
    const frame = this.#frame
    if (frame.running) throw new Error('剧本运行中')
    if (!frame.position) throw new Error('尚未开始')
    frame.running = true
    const controller = new AbortController()
    frame.controller = controller
    const onAbort = () => controller.abort()
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort()
      else externalSignal.addEventListener('abort', onAbort, { once: true })
    }
    const entry = { frame, done: Promise.resolve() }
    const completion = Promise.resolve().then(() => this.#loop(frame, controller.signal)).finally(() => {
      externalSignal?.removeEventListener('abort', onAbort)
      frame.running = false
      frame.controller = undefined
      controller.abort()
      this.#unwinding.delete(entry)
    })
    entry.done = completion.then(() => undefined, () => undefined)
    this.#unwinding.add(entry)
    frame.completion = completion
    return completion
  }

  async #loop(frame: VmFrame, signal: AbortSignal): Promise<VmResult> {
    const deps = this.deps
    let enteredNode = true
    let steps = 0
    let sinceYield = 0
    for (;;) {
      const at = frame.position!
      if (signal.aborted) return { status: 'stopped', at: { ...at } }
      if (++steps > VM_STEP_BUDGET) return { status: 'error', detail: `连续同步推进超过 ${VM_STEP_BUDGET} 步，判为死循环`, at: { ...at } }
      if (++sinceYield >= VM_YIELD_INTERVAL) {
        sinceYield = 0
        // 让出到宏任务，保证 stop()、计时器和界面输入有机会执行；微任务不能打破自环饿死。
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        if (signal.aborted) return { status: 'stopped', at: { ...frame.position! } }
      }
      const graph = deps.graph(at.graph)
      if (!graph) return { status: 'error', detail: `剧本图不存在或已卸载：${at.graph}`, at: { ...at } }
      const node = Object.hasOwn(graph.nodes, at.node) ? graph.nodes[at.node] : undefined
      if (!node || !Array.isArray(node.body)) return { status: 'error', detail: `节点不存在：${at.node}`, at: { ...at } }
      if (enteredNode && at.pc === 0) deps.emit('script:on-scene-enter', { graph: at.graph, node: at.node })
      enteredNode = false
      if (signal.aborted) return { status: 'stopped', at: { ...at } }

      if (at.pc >= node.body.length) {
        if (deps.singleNode) return { status: 'ended', at: { ...at } }
        // 节点体执行完：按出边求值（TBD 11）
        const candidates = graph.edges.map((e, i) => ({ e, i })).filter(({ e, i }) =>
          e.from === at.node && (e.when === undefined || this.#evaluate(e.when)) && !(e.once && frame.visited.has(edgeKey(at.graph, e, i))))
        const rng = () => { assertActive(signal); return this.#random(frame) }
        const edges = candidates.map((c) => c.e)
        const chosen = deps.resolveFlow.run({ graph, node: at.node, candidates: edges, rng }, (input) => defaultFlow(input.candidates, input.rng))
        if (signal.aborted) return { status: 'stopped', at: { ...at } }
        if (!chosen) return { status: 'ended', at: { ...at } }
        // 机制插槽的结果须是本次候选之一（复核审计报告 P2-43）：候选已按 when／once 过滤，
        // 不在其中的（伪造的去处、已走过的 once 边）告警后按默认规则重选
        let edge = edges.find((e) => e === chosen) ?? edges.find((e) => sameEdge(e, chosen))
        if (!edge) {
          console.warn('[scriptplay] script:resolve-flow 的结果不在本次候选出边之内，按默认规则选择', at.node)
          edge = defaultFlow(edges, rng)
          if (!edge) return { status: 'ended', at: { ...at } }
        }
        const takeErr = this.#take(frame, graph, edge)
        if (takeErr) return { status: 'error', detail: takeErr, at: { ...at } }
        enteredNode = true
        continue
      }

      const ins = node.body[at.pc]!
      if (!ins || typeof ins.op !== 'string') return { status: 'error', detail: '指令缺少名称', at: { ...at } }
      deps.emit('script:on-command', { op: ins.op, at: { ...at } })
      if (signal.aborted) return { status: 'stopped', at: { ...at } }
      const handler = deps.resolveCommand.run(ins, (i) => this.#defaultHandler(i))
      if (!handler) {
        if (ins.optional) {
          this.#notice({ kind: 'optional-skipped', op: ins.op, at: { ...at } })
          at.pc++
          continue
        }
        return { status: 'halted', code: 'SCRIPT_UNKNOWN_COMMAND', op: ins.op, at: { ...at } }
      }
      let directive: void | Directive
      // 这一步里有过真实等待（对话、选项、演出执行者或 ms > 0 计时到点），仅针对本帧计数归零（Q78）
      const waitsBefore = frame.waits
      frame.commandDepth++
      try {
        // 扩展可以用自己的参数副本作临时计算；同一预览图的重播或自环仍读取原指令。
        const args = ins.op.startsWith('core:') ? ins.args : structuredClone(ins.args)
        directive = await interruptible(signal, () => handler(args ?? {}, this.#context(frame, graph, signal)))
      } catch (e) {
        if (signal.aborted) return { status: 'stopped', at: { ...at } }
        return { status: 'error', detail: e instanceof Error ? e.message : String(e), at: { ...at } }
      } finally {
        frame.commandDepth--
      }
      if (frame.waits !== waitsBefore) steps = 0
      if (signal.aborted) return { status: 'stopped', at: { ...frame.position! } }
      if (!directive) {
        at.pc++
      } else if ('end' in directive) {
        return { status: 'ended', at: { ...at } }
      } else if ('jump' in directive) {
        const target = node.body.findIndex((x) => x.label === directive.jump)
        if (target < 0) return { status: 'error', detail: `标签不存在：${directive.jump}`, at: { ...at } }
        at.pc = target
      } else {
        if (directive.edge === 'continue') {
          at.pc++
          continue
        }
        const edge = graph.edges.find((e) => e.id === directive.edge)
        if (!edge) return { status: 'error', detail: `边不存在：${directive.edge}`, at: { ...at } }
        if (deps.singleNode) return { status: 'ended', at: { ...at } }
        const takeErr = this.#take(frame, graph, edge)
        if (takeErr) return { status: 'error', detail: takeErr, at: { ...at } }
        enteredNode = true
      }
    }
  }

  #notice(notice: VmNotice, detail?: string): void {
    pushBounded(this.#notices, notice)
    this.deps.onNotice?.(notice, detail)
  }

  #take(frame: VmFrame, graph: ScriptGraph, edge: Edge): string | undefined {
    const hash = edge.to.indexOf('#')
    if (hash >= 0) {
      const targetGraph = edge.to.slice(0, hash)
      const targetNode = edge.to.slice(hash + 1)
      const srcOwner = this.deps.graphOwner?.(graph.id)
      const dstOwner = this.deps.graphOwner?.(targetGraph)
      if (srcOwner !== undefined && dstOwner !== undefined && srcOwner !== dstOwner) {
        const dest = this.deps.graph(targetGraph)
        if (!dest || targetNode !== dest.entry) {
          return `跨单元跨图跳转只允许指向目标图入口节点：${edge.to}`
        }
      }
    }
    const index = graph.edges.indexOf(edge)
    if (edge.once) frame.visited.add(edgeKey(frame.position!.graph, edge, index))
    const chapter = frame.position!.chapter
    frame.position = hash >= 0
      ? { graph: edge.to.slice(0, hash), node: edge.to.slice(hash + 1), pc: 0 }
      : { graph: frame.position!.graph, node: edge.to, pc: 0 }
    if (chapter !== undefined) frame.position.chapter = chapter
    return undefined
  }

  #random(frame: VmFrame): number {
    const r = nextRandom(frame.rng)
    frame.rng = r.state
    return r.value
  }

  #evaluate(c: Condition): boolean {
    const recurse = (x: Condition): boolean => this.deps.resolveCondition.run(x, (y) => evaluateCondition(y, this.deps.flags, recurse))
    return recurse(c)
  }

  #defaultHandler(ins: Instruction): CommandHandler | undefined {
    const at = ins.op.indexOf(':')
    const set = this.deps.commandSet(ins.op.slice(0, at))
    const name = ins.op.slice(at + 1)
    return set && Object.hasOwn(set.commands, name) ? set.commands[name] : undefined
  }

  #context(frame: VmFrame, graph: ScriptGraph, signal: AbortSignal): VmContext {
    const vm = this
    const deps = this.deps
    return {
      get signal() { return signal },
      flags: {
        get(name) { assertActive(signal); return deps.flags.get(name) },
        has(name) { assertActive(signal); return deps.flags.has(name) },
        apply(op) {
          assertActive(signal)
          const owner = deps.graphOwner?.(graph.id)
          if (owner !== undefined) deps.assertFlagOwner?.(owner, op.flag)
          deps.flags.apply(op)
        },
        snapshot() { assertActive(signal); return deps.flags.snapshot() },
        restore(data) {
          assertActive(signal)
          if (deps.graphOwner?.(graph.id) !== undefined) throw new FlagError('剧本指令不允许经 restore 覆盖全局旗标状态')
          deps.flags.restore(data)
        },
        subscribe(listener) {
          assertActive(signal)
          const remove = deps.flags.subscribe((name) => { if (!signal.aborted) listener(name) })
          const dispose = () => { remove(); signal.removeEventListener('abort', dispose) }
          signal.addEventListener('abort', dispose, { once: true })
          return dispose
        },
      },
      evaluate: (condition) => { assertActive(signal); return vm.#evaluate(condition) },
      async say(line) {
        assertActive(signal)
        const r = deps.dialog()
        if (!r) throw new Error('没有可用的对话框渲染器')
        const at = { ...frame.position! }
        // 已读的键：<剧本图 ID>#<节点 ID>#<指令位置>（Q55 F2、Q65）
        const key = `${at.graph}#${at.node}#${at.pc}`
        const progress = deps.progress?.()
        const policy = deps.autoplay?.()
        const state = policy?.get()
        // 快进只跳已读：遇到未读台词即切回 off、停在这句（Q55、Q65）
        if (state?.mode === 'fast' && !state.fastUnread && !(progress?.isRead(key) ?? false)) policy!.set({ mode: 'off' }, 'unread')
        await interruptible(signal, () => r.say(line, signal))
        frame.waits++
        assertActive(signal)
        progress?.markRead(key)
        deps.emit('script:on-advance', { at, line: { ...(line.speaker !== undefined ? { speaker: line.speaker } : {}), text: line.text, ...(line.voice !== undefined ? { voice: line.voice } : {}) } })
      },
      async choose(prompt, options) {
        assertActive(signal)
        // 遇到选项：快进停下，自动保持（Q65）
        const policy = deps.autoplay?.()
        if (policy?.get().mode === 'fast') policy.set({ mode: 'off' }, 'choice')
        const r = deps.choice()
        if (!r) throw new Error('没有可用的选项渲染器')
        const shown: Array<{ index: number; option: ChoiceOption }> = []
        options.forEach((o, index) => {
          if (o.edge === 'continue') return void shown.push({ index, option: { text: o.text, enabled: true } })
          const ei = graph.edges.findIndex((e) => e.id === o.edge)
          const e = graph.edges[ei]
          const met = !!e && (e.when === undefined || vm.#evaluate(e.when)) && !(e.once && frame.visited.has(edgeKey(frame.position!.graph, e, ei)))
          if (met) shown.push({ index, option: { text: o.text, enabled: true } })
          else if (e?.unmet === 'disable') shown.push({ index, option: { text: o.text, enabled: false, hint: e.unmetText ?? '条件未达成' } })
          // unmet 缺省为 hide：不显示（TBD 11）
        })
        if (!shown.some((s) => s.option.enabled)) throw new Error('选项全部不可选')
        let retries = 0
        for (;;) {
          if (++retries > 32) throw new Error('选项渲染器连续返回无效序号')
          if (retries % 8 === 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0))
            assertActive(signal)
          }
          const picked = await interruptible(signal, () => r.choose({ ...(prompt === undefined ? {} : { prompt }), options: shown.map((s) => s.option) }, signal))
          frame.waits++
          assertActive(signal)
          const s = shown[picked]
          if (s?.option.enabled) {
            deps.emit('script:on-choice', { at: { ...frame.position! }, index: s.index })
            return s.index
          }
          // 渲染器返回了不可选的选项：不接受，重新请求
        }
      },
      async present(ins) {
        assertActive(signal)
        const handler = deps.resolvePresentation.run(ins, (input) => {
          const entry = deps.presentation?.(input.op)
          return entry ? (args, ctx) => entry.run(args, ctx) : undefined
        })
        assertActive(signal)
        if (!handler) return void vm.#notice({ kind: 'presentation-degraded', op: ins.op, at: { ...frame.position! } })
        // Q56：VM 逐条等待演出指令完成；执行者报错即留降级记录、照常推进（与「查不到执行者」同一口径）
        try {
          const fast = deps.autoplay?.()?.get().mode === 'fast'
          await interruptible(signal, () => handler(ins.args ?? {}, Object.freeze({ signal, fast })))
          frame.waits++
        } catch (error) {
          if (signal.aborted) throw error
          console.warn('[scriptplay] 演出执行者报错，已跳过：' + ins.op, error)
          vm.#notice({ kind: 'presentation-degraded', op: ins.op, at: { ...frame.position! } }, error instanceof Error ? error.message : String(error))
        }
      },
      async wait(ms) {
        assertActive(signal)
        await waitForDelay(ms, signal, () => { frame.waits++ })
      },
      get position() {
        assertActive(signal)
        return { ...frame.position! }
      },
    }
  }
}

/** 出边选择的默认实现（TBD 11，doc-v1.22.0）：有带 weight 的候选即按权重抽取（未写 weight 的按 1 计），否则取第一条。 */
/** 机制插槽可能交回候选边的副本：按内容比较（结果含环等无法比较即视为不同）。 */
function sameEdge(edge: Edge, other: unknown): boolean {
  try {
    return JSON.stringify(edge) === JSON.stringify(other)
  } catch {
    return false
  }
}

export function defaultFlow(candidates: readonly Edge[], rng: () => number): Edge | undefined {
  if (candidates.length === 0) return undefined
  if (!candidates.some((e) => e.weight !== undefined)) return candidates[0]
  // 先按最大权重归一：权重都是有限正数，但合计仍可能溢出成 Infinity（漏洞审计报告 P2-23）
  const raw = candidates.map((e) => e.weight ?? 1)
  const max = Math.max(...raw)
  const weights = raw.map((w) => w / max)
  const total = weights.reduce((n, w) => n + w, 0)
  let x = rng() * total
  for (let i = 0; i < candidates.length; i++) {
    x -= weights[i]!
    if (x < 0) return candidates[i]
  }
  return candidates[candidates.length - 1]
}
