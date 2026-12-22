// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 伤害实现位的同步契约与每次提交的选择边界（Q119）。这里只编排和校验，不解释具体伤害规则。
import { deepFreeze } from '../../shared/freeze'
import { readEvents, type FormulaInput, type FormulaOutput } from './mechanisms'

export interface DamageInput extends FormulaInput {
  readonly expected: boolean
}

export interface DamagePipeline {
  resolve(input: DamageInput): FormulaOutput
}

export type FormulaSource = { readonly kind: 'implementation'; readonly name: string } | { readonly kind: 'replace' }
export interface DamageResolution {
  readonly output: FormulaOutput
  readonly source: FormulaSource
}

/** 最近一次真实成功提交的公式事实；不包含推演或外部插件的可变引用。 */
export interface FormulaTrace {
  readonly t: 'formula'
  readonly slot: 'battle:resolve-formula'
  readonly source: FormulaSource
  readonly input: { readonly actor: string; readonly targets: readonly string[]; readonly actionKind: FormulaInput['action']['kind'] }
  readonly events: FormulaOutput['events']
  readonly random: { readonly before: number; readonly after: number }
}

type Entry = { readonly name: string; readonly impl: DamagePipeline }
type FormulaRunner = (input: FormulaInput, fallback: (input: FormulaInput) => FormulaOutput) => unknown

const isPlainData = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * 快速检查纯数据 FormulaOutput（无 getter、无额外字段、无空洞数组、无非原始值）：
 * 命中时已保证可结构化克隆且无副作用，直接交由 readEvents 深复制冻结，避免推演热路径频繁跨入 C++ structuredClone（C-6）；
 * 任一不满足（额外键、自定义原型、getter、特殊对象）回退完整 structuredClone 保持严格一致。
 */
function isSimpleCloneableFormulaOutput(value: unknown, expected: boolean): boolean {
  if (!isPlainData(value)) return false
  const keys = Object.keys(value)
  for (const k of keys) {
    if (k !== 'events' && k !== 'random') return false
    const desc = Object.getOwnPropertyDescriptor(value, k)
    if (!desc || !('value' in desc)) return false
  }
  if (expected && Object.hasOwn(value, 'random')) return false
  const random = value.random
  if (random !== undefined) {
    if (!isPlainData(random)) return false
    for (const k of Object.keys(random)) {
      if (k !== 'algorithm' && k !== 'state') return false
      const desc = Object.getOwnPropertyDescriptor(random, k)
      if (!desc || !('value' in desc)) return false
    }
    if (typeof random.algorithm !== 'string' || typeof random.state !== 'number') return false
  }
  const events = value.events
  if (!Array.isArray(events) || Object.getPrototypeOf(events) !== Array.prototype) return false
  for (let i = 0; i < events.length; i++) {
    if (!Object.hasOwn(events, i)) return false
    const ev = events[i]
    if (!isPlainData(ev)) return false
    for (const k of Object.keys(ev)) {
      if (k !== 'type' && k !== 'target' && k !== 'amount' && k !== 'tags') return false
      const desc = Object.getOwnPropertyDescriptor(ev, k)
      if (!desc || !('value' in desc)) return false
    }
    if (typeof ev.type !== 'string') return false
    if (ev.target !== undefined && typeof ev.target !== 'string') return false
    if (ev.amount !== undefined && typeof ev.amount !== 'number') return false
    if (ev.tags !== undefined) {
      if (!Array.isArray(ev.tags) || Object.getPrototypeOf(ev.tags) !== Array.prototype) return false
      for (let j = 0; j < ev.tags.length; j++) {
        if (!Object.hasOwn(ev.tags, j) || typeof ev.tags[j] !== 'string') return false
      }
    }
  }
  return true
}

/** 副本隔离、稠密事件及推演随机约束；不改变 Q94 的通用事件词表与有限数语义。 */
export function readDamageOutput(input: FormulaInput, value: unknown, expected: boolean): FormulaOutput {
  if (isSimpleCloneableFormulaOutput(value, expected)) {
    return readEvents(input, value)
  }
  let copy: unknown
  try { copy = structuredClone(value) } catch { throw new Error('伤害公式输出须为可结构化克隆的同步数据') }
  if (copy && typeof copy === 'object') {
    if (expected && Object.hasOwn(copy, 'random')) throw new Error('期望推演的伤害公式不得交回随机状态')
    const events = (copy as { events?: unknown }).events
    if (Array.isArray(events)) {
      for (let i = 0; i < events.length; i++) {
        if (!Object.hasOwn(events, i)) throw new Error('伤害事件数组不得有空洞')
        const tags: unknown = events[i]?.tags
        if (Array.isArray(tags)) for (let j = 0; j < tags.length; j++) {
          if (!Object.hasOwn(tags, j)) throw new Error('伤害事件标记数组不得有空洞')
        }
      }
    }
  }
  return readEvents(input, copy)
}

/** 只保留当前同步提交的实现引用；变更回调由 Battle 自己的 ImplSlot 提供。 */
export function createDamageResolver(
  current: () => Entry | undefined,
  formula: FormulaRunner,
  isHooked?: () => boolean,
  builtinFastPath?: (input: FormulaInput) => FormulaOutput,
) {
  let observed = current()
  let generation = 0
  let active: { chosen?: Entry; generation?: number } | undefined
  const changed = () => {
    const next = current()
    if (next?.name !== observed?.name || next?.impl !== observed?.impl) generation++
    observed = next
  }
  const check = () => {
    changed()
    if (active?.generation !== undefined && active.generation !== generation) throw new Error('伤害实现位在本次提交期间发生变更')
  }
  const selected = () => {
    if (!active) throw new Error('伤害实现须在战斗提交期间调用')
    check()
    if (active.generation === undefined) {
      active.chosen = current()
      active.generation = generation
    }
    return active.chosen
  }
  return {
    changed,
    dispatch<T>(run: () => T): T {
      if (active) throw new Error('伤害计算不允许重入当前战斗提交')
      active = {}
      try {
        const result = run()
        check()
        return result
      } finally { active = undefined }
    },
    resolve(input: FormulaInput, expected: boolean): DamageResolution {
      const chosen = selected()
      // 推演热路径（C-6）：无外部公式钩子且使用内置纯函数公式时免去对静态 ruleset 的三次全帧深拷贝与冻结；
      // 一旦挂载任何钩子、切换第三方实现或进入真实提交，立即走完整隔离校验路径。
      if (expected && chosen?.name === 'builtin' && isHooked?.() === false && builtinFastPath) {
        check()
        const raw = builtinFastPath(input)
        check()
        const output = readEvents(input, raw)
        check()
        return { output, source: { kind: 'implementation', name: 'builtin' } }
      }
      const original = deepFreeze(structuredClone(input))
      let source: FormulaSource = { kind: 'replace' }
      const result = formula(structuredClone(original), (adjusted) => {
        check()
        const resolve = chosen?.impl?.resolve
        if (typeof resolve !== 'function') throw new Error('伤害实现缺少同步 resolve 方法')
        const data = deepFreeze(structuredClone({ ...adjusted, expected }))
        check()
        const raw = resolve.call(chosen!.impl, data)
        check()
        const output = readDamageOutput(original, raw, expected)
        check()
        source = { kind: 'implementation', name: chosen!.name }
        // 校验副本可交给旧 after hook 原地改写；最终结果还会重新隔离并完整校验。
        return structuredClone(output)
      })
      check()
      const output = readDamageOutput(original, result, expected)
      check()
      return { output, source }
    },
  }
}
