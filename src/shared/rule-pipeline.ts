// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 通用规则管线（设计文稿附录 D Q72，doc-v1.61.0）：调用方声明结算阶段，规则项以固定 id、阶段、整数优先级与输入／输出效果登记；
// 按阶段、优先级、登记先后执行，重复登记拒绝、撤销后不再执行。与 Battle 字段无关，不依赖 Cordis、Node 或 Tauri。
export interface RuleContext<State, Action, Event> {
  readonly phase: string
  readonly state: State
  readonly action: Action
  readonly events: readonly Event[]
}

export interface RuleEffect<State, Action, Event> {
  readonly state?: State
  readonly action?: Action
  readonly events?: readonly Event[]
}

export interface Rule<State, Action, Event> {
  readonly id: string
  readonly phase: string
  readonly priority?: number
  readonly run: (context: RuleContext<State, Action, Event>) => RuleEffect<State, Action, Event> | undefined
}

export interface RulePipelineInput<State, Action> {
  readonly state: State
  readonly action: Action
}

export interface RulePipelineOutput<State, Action, Event> {
  readonly state: State
  readonly action: Action
  readonly events: readonly Event[]
}

interface Entry<State, Action, Event> {
  readonly rule: Rule<State, Action, Event>
  readonly sequence: number
}

const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)

export class RulePipeline<State, Action, Event> {
  readonly #phases: readonly string[]
  readonly #phaseSet: ReadonlySet<string>
  readonly #entries = new Map<string, Entry<State, Action, Event>>()
  #sequence = 0

  constructor(phases: readonly string[]) {
    if (phases.length === 0 || phases.some((phase) => phase.length === 0)) throw new Error('规则管线须声明非空阶段名')
    if (new Set(phases).size !== phases.length) throw new Error('规则管线阶段名不得重复')
    this.#phases = Object.freeze([...phases])
    this.#phaseSet = new Set(phases)
  }

  phases(): readonly string[] {
    return this.#phases
  }

  rules(): readonly string[] {
    return Object.freeze(this.#ordered().map(({ rule }) => rule.id))
  }

  register(rule: Rule<State, Action, Event>): () => void {
    if (typeof rule.id !== 'string' || rule.id.length === 0) throw new Error('规则须给出非空 id')
    if (!this.#phaseSet.has(rule.phase)) throw new Error(`规则阶段未登记：${rule.phase}`)
    if (rule.priority !== undefined && (!Number.isFinite(rule.priority) || !Number.isInteger(rule.priority))) {
      throw new Error(`规则优先级须为有限整数：${rule.id}`)
    }
    if (typeof rule.run !== 'function') throw new Error(`规则缺少 run：${rule.id}`)
    const id = rule.id
    if (this.#entries.has(id)) throw new Error(`规则已登记：${id}`)
    const entry: Entry<State, Action, Event> = { rule: Object.freeze({ ...rule, id }), sequence: this.#sequence++ }
    this.#entries.set(id, entry)
    return () => {
      if (this.#entries.get(id) === entry) this.#entries.delete(id)
    }
  }

  run(input: RulePipelineInput<State, Action>): RulePipelineOutput<State, Action, Event> {
    let state = input.state
    let action = input.action
    const events: Event[] = []
    for (const { rule } of this.#ordered()) {
      const context: RuleContext<State, Action, Event> = Object.freeze({
        phase: rule.phase,
        state,
        action,
        events: Object.freeze([...events]),
      })
      const effect = rule.run(context)
      if (effect === undefined) continue
      if (typeof effect !== 'object' || effect === null || Array.isArray(effect)) throw new Error(`规则返回值须为对象：${rule.id}`)
      if (own(effect, 'state')) state = effect.state as State
      if (own(effect, 'action')) action = effect.action as Action
      if (effect.events !== undefined) {
        if (!Array.isArray(effect.events)) throw new Error(`规则 events 须为数组：${rule.id}`)
        events.push(...effect.events)
      }
    }
    return Object.freeze({ state, action, events: Object.freeze(events) })
  }

  #ordered(): Entry<State, Action, Event>[] {
    const phaseOrder = new Map(this.#phases.map((phase, index) => [phase, index]))
    return [...this.#entries.values()].sort((a, b) =>
      phaseOrder.get(a.rule.phase)! - phaseOrder.get(b.rule.phase)!
      || (a.rule.priority ?? 0) - (b.rule.priority ?? 0)
      || a.sequence - b.sequence)
  }
}
