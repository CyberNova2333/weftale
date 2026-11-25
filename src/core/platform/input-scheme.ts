// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 第三方输入方案实现位 input:scheme@1（设计文稿 §18 Platform、§28 Phase 4，doc-v1.126.0）。
// 遵循「注册＋用户选择」：新登记的插件方案不自动替换 builtin；select／restore 只属控制面，扩展单元一律拒绝；
// 已选插件卸载后立即回落 builtin 并保留用户选择，插件重新装载后自动恢复。
import { ImplSlot, SlotError } from '../../shared/slots'
import { isInputSchemeName, type InputScheme, type InputSignal, type InputTarget } from '../../shared/input-route'

export type { InputScheme }

export interface InputSchemeCandidate {
  readonly name: string
  readonly label?: string
  readonly builtin: boolean
}

const MAX_LABEL_LENGTH = 64
const ORIGINAL = Symbol.for('cordis.original')
const original = <T extends object>(self: T): T => ((self as unknown as Record<symbol, T | undefined>)[ORIGINAL]) ?? self

function checkName(name: unknown): asserts name is string {
  if (!isInputSchemeName(name)) throw new SlotError(`输入方案名不合法：${String(name)}`)
}

function normalizeScheme(entry: unknown): InputScheme {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new SlotError('输入方案条目须为对象')
  }
  const raw = entry as { label?: unknown; resolve?: unknown }
  if (typeof raw.resolve !== 'function') throw new SlotError('输入方案条目缺少 resolve 函数')
  let label: string | undefined
  if (raw.label !== undefined) {
    if (typeof raw.label !== 'string') throw new SlotError('输入方案的显示名须为字符串')
    const trimmed = raw.label.trim()
    if (!trimmed || trimmed.length > MAX_LABEL_LENGTH) {
      throw new SlotError(`输入方案的显示名须为 1–${MAX_LABEL_LENGTH} 个非空字符`)
    }
    label = trimmed
  }
  const resolveFn = raw.resolve as InputScheme['resolve']
  return Object.freeze({
    ...(label !== undefined ? { label } : {}),
    resolve: (target: InputTarget, signal: InputSignal) => resolveFn.call(entry, target, signal),
  })
}

export class InputSchemeSlot extends ImplSlot<InputScheme> {
  readonly #builtin = new Set<string>()
  readonly #listeners = new Set<() => void>()
  readonly #authorizer: ConstructorParameters<typeof ImplSlot<InputScheme>>[1]
  #picked: string | undefined

  constructor(
    decl: ConstructorParameters<typeof ImplSlot<InputScheme>>[0],
    authorizer: ConstructorParameters<typeof ImplSlot<InputScheme>>[1],
  ) {
    let emit: (() => void) | undefined
    super(decl, authorizer, () => emit?.())
    this.#authorizer = authorizer
    emit = () => this.#notify()
  }

  /** 代用户选择只属控制面：经服务代理调用的（单元）交给装载器核对，单元一律拒绝；外壳持直接引用。 */
  #controlOnly(caller: unknown): void {
    if (caller) original(this).#authorizer()?.authorize(caller as never, { kind: 'select', slot: this.name })
  }

  #notify(): void {
    const self = original(this)
    for (const listener of [...self.#listeners]) {
      try {
        listener()
      } catch (error) {
        console.warn('[platform] 输入方案订阅者出错', error)
      }
    }
  }

  override registerBuiltin(name: string, impl: InputScheme, tiers?: readonly string[]): void {
    if (this.ctx) throw new SlotError('内置条目只能由所属大插件直接登记，不能经服务代理调用')
    checkName(name)
    const normalized = normalizeScheme(impl)
    const self = original(this)
    if (this.has(name)) throw new SlotError(`实现位 ${this.name} 已有实现 ${name}`)
    const hadBuiltin = self.#builtin.has(name)
    self.#builtin.add(name)
    try {
      super.registerBuiltin(name, normalized, tiers)
    } catch (error) {
      if (hadBuiltin) self.#builtin.add(name)
      else self.#builtin.delete(name)
      throw error
    }
  }

  override register(name: string, impl: InputScheme, options: { tiers?: readonly string[] } = {}): () => void {
    checkName(name)
    const normalized = normalizeScheme(impl)
    return super.register(name, normalized, options)
  }

  /** 按登记先后列出全部候选方案（含内置与已装载的第三方方案）。 */
  candidates(): InputSchemeCandidate[] {
    const self = original(this)
    return this.names().map((name) => {
      const entry = this.get(name)
      return {
        name,
        ...(entry?.label !== undefined ? { label: entry.label } : {}),
        builtin: self.#builtin.has(name),
      }
    })
  }

  /**
   * 用户显式选择输入方案（仅控制面可用）：undefined 或 'builtin' 切回内置方案；
   * 其余名称须当前已登记。
   */
  override select(name: string | undefined): void {
    const self = original(this)
    self.#controlOnly(this.ctx)
    if (name === undefined || name === 'builtin') {
      self.#picked = undefined
      self.#notify()
      return
    }
    checkName(name)
    if (!this.has(name)) throw new SlotError(`实现位 ${this.name} 没有实现 ${name}`)
    self.#picked = name
    self.#notify()
  }

  /**
   * 外壳启动时设回长期保存的选择（仅控制面可用）：所选方案此时可尚未登记或已卸载，
   * 只核对写法并记下；当前未登记时自动回落 builtin，所属插件装载后立即生效。
   */
  restore(name: string | undefined): void {
    const self = original(this)
    self.#controlOnly(this.ctx)
    if (name === undefined || name === 'builtin') {
      self.#picked = undefined
      self.#notify()
      return
    }
    checkName(name)
    self.#picked = name
    self.#notify()
  }

  /** 用户记下的第三方方案名（使用内置方案时为 undefined；可能指向已卸载的插件方案）。 */
  picked(): string | undefined {
    return original(this).#picked
  }

  /** 当前生效方案：仅当用户所选方案当前已登记时采用，否则固定回落 builtin，绝不自动切换至第三方方案。 */
  override current(): { name: string; impl: InputScheme } | undefined {
    const self = original(this)
    if (self.#picked !== undefined) {
      const pickedImpl = this.get(self.#picked)
      if (pickedImpl) return { name: self.#picked, impl: pickedImpl }
    }
    const defName = this.decl.default
    const defImpl = defName !== undefined ? this.get(defName) : undefined
    return defImpl ? { name: defName!, impl: defImpl } : undefined
  }

  /** 订阅方案登记、撤销、切换或恢复通知；返回退订函数。 */
  subscribe(listener: () => void): () => void {
    const self = original(this)
    self.#listeners.add(listener)
    return () => void self.#listeners.delete(listener)
  }
}
