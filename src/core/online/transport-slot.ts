// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网络传输实现位 net:transport@1（设计文稿 §18 Online、TBD 6／13，doc-v1.129.0）。
//
// - 策略：trusted、single、onUnload: fallback、default: builtin、selectPolicy: never；
// - 注册第三方适配器绝不自动替换内置传输，须由用户在设置页手动选用；
// - 第三方适配器卸载后自动回落内置传输并保留用户选择（标「已卸载」），重新装载后自动恢复；
// - 扩展单元直接调用 select／restore 一律经装载器核验拒绝。

import { ImplSlot, SlotError } from '../../shared/slots'
import type { NetTransport } from '../../shared/online-types'

const TRANSPORT_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const isNetTransportName = (value: unknown): value is string =>
  typeof value === 'string' && TRANSPORT_NAME.test(value)

export interface NetTransportCandidate {
  readonly name: string
  readonly label?: string
  readonly builtin: boolean
  readonly supportsAccount: boolean
}

const ORIGINAL = Symbol.for('cordis.original')
const original = <T extends object>(self: T): T =>
  ((self as unknown as Record<symbol, T | undefined>)[ORIGINAL]) ?? self

function checkName(name: unknown): asserts name is string {
  if (!isNetTransportName(name)) throw new SlotError(`网络传输适配器名不合法：${String(name)}`)
}

function checkTransport(entry: unknown): asserts entry is NetTransport {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new SlotError('网络传输条目须为对象')
  }
  const raw = entry as Partial<NetTransport>
  if (typeof raw.send !== 'function') {
    throw new SlotError('网络传输条目缺少 send 函数')
  }
  if (raw.account !== undefined) {
    const acc = raw.account as Partial<NonNullable<NetTransport['account']>>
    const required = [
      'status',
      'login',
      'session',
      'refresh',
      'logout',
      'issueTransfer',
      'redeemTransfer',
      'realnameStatus',
      'submitRealname',
    ] as const
    for (const key of required) {
      if (typeof acc[key] !== 'function') {
        throw new SlotError(`网络传输适配器的 account 缺少方法：${key}`)
      }
    }
  }
}

export class NetTransportSlot extends ImplSlot<NetTransport> {
  readonly #builtin = new Set<string>()
  readonly #listeners = new Set<() => void>()
  readonly #authorizer: ConstructorParameters<typeof ImplSlot<NetTransport>>[1]
  readonly #onChanged: () => void
  #picked: string | undefined

  constructor(
    decl: ConstructorParameters<typeof ImplSlot<NetTransport>>[0],
    authorizer: ConstructorParameters<typeof ImplSlot<NetTransport>>[1],
    onChanged: () => void = () => {},
  ) {
    let emit: (() => void) | undefined
    super(decl, authorizer, () => emit?.())
    this.#authorizer = authorizer
    this.#onChanged = onChanged
    emit = () => this.#notify()
  }

  #controlOnly(caller: unknown): void {
    if (caller) original(this).#authorizer()?.authorize(caller as never, { kind: 'select', slot: this.name })
  }

  #notify(): void {
    const self = original(this)
    self.#onChanged()
    for (const listener of [...self.#listeners]) {
      try {
        listener()
      } catch (error) {
        console.warn('[online] 网络传输订阅者出错', error)
      }
    }
  }

  override registerBuiltin(name: string, impl: NetTransport): void {
    if (this.ctx) throw new SlotError('内置条目只能由所属大插件直接登记，不能经服务代理调用')
    checkName(name)
    checkTransport(impl)
    const self = original(this)
    const hadBuiltin = self.#builtin.has(name)
    self.#builtin.add(name)
    try {
      super.registerBuiltin(name, impl)
    } catch (error) {
      if (!hadBuiltin) self.#builtin.delete(name)
      throw error
    }
  }

  override register(name: string, impl: NetTransport): () => void {
    const caller = this.ctx
    if (!caller) throw new SlotError('只能经服务代理调用 register')
    checkName(name)
    checkTransport(impl)
    return super.register(name, impl)
  }

  override select(name: string | undefined): void {
    this.#controlOnly(this.ctx)
    const self = original(this)
    if (name === undefined || name === 'builtin') {
      self.#picked = undefined
      self.#notify()
      return
    }
    checkName(name)
    if (!self.has(name)) throw new SlotError(`网络传输适配器未登记：${name}`)
    self.#picked = name
    self.#notify()
  }

  /** 启动恢复持久化选择：允许所选适配器尚未装载，装载时自动生效。 */
  restore(name: string | undefined): void {
    this.#controlOnly(this.ctx)
    const self = original(this)
    if (name === undefined || name === 'builtin') {
      self.#picked = undefined
      self.#notify()
      return
    }
    checkName(name)
    self.#picked = name
    self.#notify()
  }

  override current(hostTier?: string): { name: string; impl: NetTransport } | undefined {
    const self = original(this)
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
    return original(this).#picked
  }

  candidates(): NetTransportCandidate[] {
    const self = original(this)
    return self.names().map((name) => {
      const impl = self.get(name)
      return Object.freeze({
        name,
        ...(impl?.label ? { label: impl.label } : {}),
        builtin: self.#builtin.has(name),
        supportsAccount: Boolean(impl?.account),
      })
    })
  }

  subscribe(listener: () => void): () => void {
    const self = original(this)
    self.#listeners.add(listener)
    return () => void self.#listeners.delete(listener)
  }
}
