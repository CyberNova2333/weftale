// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 宿主后端实现位 host:backend@1（设计文稿 §18 Platform、§28 Phase 4、TBD 6、TBD 10，doc-v1.127.0）。
// 遵循「用户显式选择 ＞ 能力档位匹配 ＞ 内置默认」，不开放数据包场景声明；select／restore 仅属控制面，扩展单元一律拒绝；
// 已选第三方后端卸载时回落内置后端并保留用户选择（其间不被其他带能力档后端顶替），所属插件再装载后自动恢复。
import { ImplSlot, SlotError } from '../../shared/slots'
import { isHostBackendName, isHostTier, type HostBackend, type HostTier } from '../../shared/host-types'

export interface HostBackendCandidate {
  readonly name: string
  readonly tier: HostTier
  readonly builtin: boolean
  readonly tiers?: readonly HostTier[]
}

const ORIGINAL = Symbol.for('cordis.original')
const original = <T extends object>(self: T): T => ((self as unknown as Record<symbol, T | undefined>)[ORIGINAL]) ?? self

function checkName(name: unknown): asserts name is string {
  if (!isHostBackendName(name)) throw new SlotError(`宿主后端名不合法：${String(name)}`)
}

function checkBackend(entry: unknown): asserts entry is HostBackend {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new SlotError('宿主后端条目须为对象')
  }
  const raw = entry as Partial<HostBackend>
  if (!isHostTier(raw.tier)) throw new SlotError(`宿主后端的能力档不合法：${String(raw.tier)}`)
  if (typeof raw.capabilities !== 'function') throw new SlotError('宿主后端条目缺少 capabilities 函数')
  if (typeof raw.createCap !== 'function') throw new SlotError('宿主后端条目缺少 createCap 函数')
  if (typeof raw.importModule !== 'function') throw new SlotError('宿主后端条目缺少 importModule 函数')
}

function normalizeTiers(tiers: readonly string[] | undefined): readonly HostTier[] | undefined {
  if (tiers === undefined) return undefined
  if (!Array.isArray(tiers)) throw new SlotError('宿主后端的能力档匹配列表须为数组')
  const valid: HostTier[] = []
  for (const tier of tiers) {
    if (!isHostTier(tier)) throw new SlotError(`宿主后端声明的能力档不合法：${String(tier)}`)
    if (!valid.includes(tier)) valid.push(tier)
  }
  return valid.length ? Object.freeze(valid) : undefined
}

export class HostBackendSlot extends ImplSlot<HostBackend> {
  readonly #builtin = new Set<string>()
  readonly #tiers = new Map<string, readonly HostTier[] | undefined>()
  readonly #listeners = new Set<() => void>()
  readonly #authorizer: ConstructorParameters<typeof ImplSlot<HostBackend>>[1]
  readonly #onChanged: () => void
  #picked: string | undefined

  constructor(
    decl: ConstructorParameters<typeof ImplSlot<HostBackend>>[0],
    authorizer: ConstructorParameters<typeof ImplSlot<HostBackend>>[1],
    onChanged: () => void = () => {},
  ) {
    let emit: (() => void) | undefined
    super(decl, authorizer, () => emit?.())
    this.#authorizer = authorizer
    this.#onChanged = onChanged
    emit = () => this.#notify()
  }

  /** 代用户选择只属控制面：经服务代理调用的（单元）交给装载器核对，单元一律拒绝；外壳持直接引用。 */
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
        console.warn('[platform] 宿主后端订阅者出错', error)
      }
    }
  }

  override registerBuiltin(name: string, impl: HostBackend, tiers?: readonly string[]): void {
    if (this.ctx) throw new SlotError('内置条目只能由所属大插件直接登记，不能经服务代理调用')
    checkName(name)
    checkBackend(impl)
    const normalizedTiers = normalizeTiers(tiers)
    const self = original(this)
    if (this.has(name)) throw new SlotError(`实现位 ${this.name} 已有实现 ${name}`)
    const hadBuiltin = self.#builtin.has(name)
    const hadTiers = self.#tiers.has(name)
    const prevTiers = self.#tiers.get(name)
    self.#builtin.add(name)
    self.#tiers.set(name, normalizedTiers)
    try {
      super.registerBuiltin(name, impl, normalizedTiers)
    } catch (error) {
      if (hadBuiltin) self.#builtin.add(name)
      else self.#builtin.delete(name)
      if (hadTiers) self.#tiers.set(name, prevTiers)
      else self.#tiers.delete(name)
      throw error
    }
  }

  override register(name: string, impl: HostBackend, options: { tiers?: readonly string[] } = {}): () => void {
    const caller = this.ctx
    if (!caller) throw new SlotError('只能经服务代理调用 register')
    checkName(name)
    checkBackend(impl)
    const normalizedTiers = normalizeTiers(options.tiers)
    const self = original(this)
    let registered = false
    const dispose = caller.effect(() => {
      self.#tiers.set(name, normalizedTiers)
      let revoke: (() => void) | undefined
      try {
        revoke = super.register(name, impl, normalizedTiers ? { tiers: normalizedTiers } : {})
        registered = true
      } catch (error) {
        self.#tiers.delete(name)
        throw error
      }
      return () => {
        self.#tiers.delete(name)
        revoke?.()
      }
    }, `platform:backend#${name}`)
    if (!registered) self.#tiers.delete(name)
    return () => void (dispose as () => unknown)()
  }

  /** 按登记先后列出全部当前已装载候选后端（含内置与第三方插件后端）。 */
  candidates(): HostBackendCandidate[] {
    const self = original(this)
    return this.names().map((name) => {
      const impl = this.get(name)!
      const tiers = self.#tiers.get(name)
      return {
        name,
        tier: impl.tier,
        builtin: self.#builtin.has(name),
        ...(tiers ? { tiers } : {}),
      }
    })
  }

  /**
   * 用户显式选择宿主后端（仅控制面可用）：
   * - undefined：跟随自动（能力档位匹配 ＞ 内置）；
   * - 'builtin'：显式锁定内置后端（忽略带能力档的第三方后端自动匹配）；
   * - 其余名称：须当前已登记。
   */
  override select(name: string | undefined): void {
    const self = original(this)
    self.#controlOnly(this.ctx)
    if (name === undefined) {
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
   * 外壳启动时设回长期保存的选择（仅控制面可用）：
   * - undefined：跟随自动；
   * - 'builtin'：显式锁定内置后端；
   * - 其余合法实现名：所选后端此时可尚未登记或已卸载，当前回落 builtin（不被其他能力档后端顶替），所属插件装载后立即生效。
   */
  restore(name: string | undefined): void {
    const self = original(this)
    self.#controlOnly(this.ctx)
    if (name === undefined) {
      self.#picked = undefined
      self.#notify()
      return
    }
    checkName(name)
    self.#picked = name
    self.#notify()
  }

  /** 用户记下的选择：undefined 为跟随自动，'builtin' 为显式锁定内置，其余为所选第三方后端名（可能已卸载）。 */
  picked(): string | undefined {
    return original(this).#picked
  }

  /**
   * 当前生效后端（TBD 6，doc-v1.127.0）：
   * ① 用户显式选择（若已卸载则直接回落内置默认后端，不转由其他带能力档第三方后端顶替）
   * ＞ ③ 能力档位匹配（仅在未显式选择时生效）
   * ＞ ④ 内置默认后端。
   */
  override current(hostTier?: string): { name: string; impl: HostBackend } | undefined {
    const self = original(this)
    if (self.#picked !== undefined) {
      const picked = this.get(self.#picked)
      if (picked) return { name: self.#picked, impl: picked }
      const defName = this.decl.default
      const def = defName !== undefined ? this.get(defName) : undefined
      return def ? { name: defName!, impl: def } : undefined
    }
    return super.current(hostTier)
  }

  /** 候选登记、撤销或用户选择变化时通知订阅者（供独立设置界面重画）。 */
  subscribe(listener: () => void): () => void {
    const self = original(this)
    self.#listeners.add(listener)
    return () => {
      self.#listeners.delete(listener)
    }
  }
}
