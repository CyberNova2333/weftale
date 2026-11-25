// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 可选回落实现位公共基类（trusted、single、onUnload: fallback、default: builtin、selectPolicy: never）。

import { ImplSlot, SlotError } from '../../shared/slots'
import { isNetTransportName } from './transport-slot'

const ORIGINAL = Symbol.for('cordis.original')
export const unwrapSlotOriginal = <T extends object>(self: T): T =>
  ((self as unknown as Record<symbol, T | undefined>)[ORIGINAL]) ?? self

export abstract class ManagedImplSlot<TImpl extends object, TCandidate> extends ImplSlot<TImpl> {
  readonly #builtin = new Set<string>()
  readonly #listeners = new Set<() => void>()
  readonly #authorizer: ConstructorParameters<typeof ImplSlot<TImpl>>[1]
  readonly #onChanged: () => void
  readonly #label: string
  #picked: string | undefined

  constructor(
    label: string,
    decl: ConstructorParameters<typeof ImplSlot<TImpl>>[0],
    authorizer: ConstructorParameters<typeof ImplSlot<TImpl>>[1],
    onChanged: () => void = () => {},
  ) {
    let fire: (() => void) | undefined
    super(decl, authorizer, () => fire?.())
    this.#label = label
    this.#authorizer = authorizer
    this.#onChanged = onChanged
    fire = () => {
      this.#onChanged()
      for (const listener of [...this.#listeners]) {
        try {
          listener()
        } catch (error) {
          console.warn(`[online] ${this.#label}订阅者出错`, error)
        }
      }
    }
  }

  protected abstract validateImpl(name: string, entry: unknown, isBuiltin: boolean): void
  protected abstract toCandidate(name: string, impl: TImpl, isBuiltin: boolean): TCandidate

  #assertValidName(name: unknown): void {
    if (!isNetTransportName(name)) {
      throw new SlotError(`${this.#label}名称不合法：${String(name)}`)
    }
  }

  #assertControlOnly(caller: unknown): void {
    if (caller) this.#authorizer()?.authorize(caller as never, { kind: 'select', slot: this.name })
  }

  #emitChanged(): void {
    this.#onChanged()
    for (const listener of [...this.#listeners]) {
      try {
        listener()
      } catch (error) {
        console.warn(`[online] ${this.#label}订阅者出错`, error)
      }
    }
  }

  override registerBuiltin(name: string, impl: TImpl): void {
    if (this.ctx) throw new SlotError('内置条目只能由所属大插件直接登记，不能经服务代理调用')
    const self = unwrapSlotOriginal(this)
    self.#assertValidName(name)
    self.validateImpl(name, impl, true)
    const hadBuiltin = self.#builtin.has(name)
    self.#builtin.add(name)
    try {
      super.registerBuiltin(name, impl)
    } catch (error) {
      if (!hadBuiltin) self.#builtin.delete(name)
      throw error
    }
  }

  override register(name: string, impl: TImpl): () => void {
    const caller = this.ctx
    if (!caller) throw new SlotError('只能经服务代理调用 register')
    const self = unwrapSlotOriginal(this)
    self.#assertValidName(name)
    self.validateImpl(name, impl, false)
    return super.register(name, impl)
  }

  override select(name: string | undefined): void {
    const self = unwrapSlotOriginal(this)
    self.#assertControlOnly(this.ctx)
    if (name === undefined || name === 'builtin') {
      self.#picked = undefined
      self.#emitChanged()
      return
    }
    self.#assertValidName(name)
    if (!self.has(name)) throw new SlotError(`${self.#label}未登记：${name}`)
    self.#picked = name
    self.#emitChanged()
  }

  /** 启动恢复持久化选择：允许所选提供方尚未装载，装载时自动生效。 */
  restore(name: string | undefined): void {
    const self = unwrapSlotOriginal(this)
    self.#assertControlOnly(this.ctx)
    if (name === undefined || name === 'builtin') {
      self.#picked = undefined
      self.#emitChanged()
      return
    }
    self.#assertValidName(name)
    self.#picked = name
    self.#emitChanged()
  }

  override current(hostTier?: string): { name: string; impl: TImpl } | undefined {
    const self = unwrapSlotOriginal(this)
    if (self.#picked !== undefined) {
      const picked = self.get(self.#picked)
      if (picked) return { name: self.#picked, impl: picked }
      const defName = self.decl.default
      const def = defName !== undefined ? self.get(defName) : undefined
      return def ? { name: defName!, impl: def } : undefined
    }
    return super.current(hostTier)
  }

  picked(): string | undefined {
    return unwrapSlotOriginal(this).#picked
  }

  candidates(): TCandidate[] {
    const self = unwrapSlotOriginal(this)
    const out: TCandidate[] = []
    for (const name of self.names()) {
      const impl = self.get(name)
      if (!impl) continue
      out.push(self.toCandidate(name, impl, self.#builtin.has(name)))
    }
    return out
  }

  subscribe(listener: () => void): () => void {
    const self = unwrapSlotOriginal(this)
    self.#listeners.add(listener)
    return () => void self.#listeners.delete(listener)
  }
}
