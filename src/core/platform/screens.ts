// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 界面层（设计文稿附录 D Q73／Q74／Q84，doc-v1.76.0）：ui:screen@1、ui:navigator 与 ui:screen-defaults。核心层只记状态，画界面归外壳。
// 条目以自己的实现名登记，声明所充当的界面名；同一界面名下按 TBD 6 选择生效者（L5「注册＋选择」）：
// ① 用户选择 ＞ ② 数据包声明（registry ui:screen-defaults，最后装载的为准）＞ ④ 内置条目；
// 所选或所声明的实现未登记即往下一级回落；没有内置条目的新界面不替换任何东西，取最早登记的条目。
import { ImplSlot, SlotError } from '../../shared/slots'
import { deepFreeze } from '../../shared/freeze'

/** ui:screen@1 条目（Q74）。 */
export interface ScreenEntry {
  readonly screen: string
  render(container: unknown, options: { readonly params: Readonly<Record<string, unknown>>; navigate(name: string, params?: Record<string, unknown>): void; back(): boolean }): () => void
}

export interface ScreenState {
  readonly name: string
  readonly params: Readonly<Record<string, unknown>>
}

/** ui:navigator（Q74）：导航为栈。 */
export interface NavigatorService {
  open(name: string, params?: Record<string, unknown>): void
  /** 弹出当前界面；已在栈底时不动并返回 false。 */
  back(): boolean
  current(): ScreenState | undefined
  subscribe(listener: (state: ScreenState | undefined) => void): () => void
}

/** 界面名写法与指令名相同：<ns>:<名>。 */
const SCREEN_NAME = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z][a-z0-9-]{0,63}$/
export const isScreenName = (v: unknown): v is string => typeof v === 'string' && SCREEN_NAME.test(v)

/** registry ui:screen-defaults 的条目（Q84）：数据包声明某界面默认用哪个实现。 */
export interface ScreenDefault {
  readonly screen: string
  readonly impl: string
}

const IMPL_NAME = /^[a-z0-9][a-z0-9._:-]{0,127}$/

/** 保留前缀实现名（H-9 决策 A2）：core:／sui: 开头的界面实现名只有框架本体可用，第三方单元不得冒充官方界面。 */
export const isReservedScreenImpl = (name: string): boolean => name.startsWith('core:') || name.startsWith('sui:')

/** ui:screen-defaults 的条目校验；合格返回 undefined，否则返回原因。 */
export function validateScreenDefault(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return '界面声明须为对象'
  const v = value as Record<string, unknown>
  for (const key of Object.keys(v)) if (key !== 'screen' && key !== 'impl') return `界面声明不认识的字段：${key}`
  if (!isScreenName(v.screen)) return `界面名须写作 <ns>:<名>：${String(v.screen)}`
  if (typeof v.impl !== 'string' || !IMPL_NAME.test(v.impl)) return `实现名不合法：${String(v.impl)}`
  return undefined
}

/**
 * 数据包声明的取舍（Q84）：按 registry 交来的层次（装载顺序），从最后装载的层往前找第一条充当该界面的生效条目；
 * 同一层里有多条时取后写的一条。卸层即随层次一起还原。
 */
export class ScreenDefaults {
  #order: ReadonlyArray<readonly string[]> = []

  constructor(private readonly read: (id: string) => ScreenDefault | undefined) {}

  /** 交给 Registry 的 layers 选项。 */
  readonly layers = (order: ReadonlyArray<readonly string[]>): void => {
    this.#order = order
  }

  declared(screen: string): string | undefined {
    for (let i = this.#order.length - 1; i >= 0; i--) {
      const ids = this.#order[i]!
      for (let j = ids.length - 1; j >= 0; j--) {
        const entry = this.read(ids[j]!)
        if (entry?.screen === screen) return entry.impl
      }
    }
    return undefined
  }
}

function checkEntry(entry: unknown): asserts entry is ScreenEntry {
  const e = entry as Partial<ScreenEntry> | null
  if (typeof e !== 'object' || e === null) throw new SlotError('界面条目须为对象')
  if (!isScreenName(e.screen)) throw new SlotError(`界面名须写作 <ns>:<名>：${String(e.screen)}`)
  if (typeof e.render !== 'function') throw new SlotError(`界面条目缺少 render：${e.screen}`)
}

const ORIGINAL = Symbol.for('cordis.original')
const original = <T extends object>(self: T): T => ((self as unknown as Record<symbol, T | undefined>)[ORIGINAL]) ?? self

export class ScreenSlot extends ImplSlot<ScreenEntry> {
  readonly #builtin = new Set<string>()
  readonly #picks = new Map<string, string>()
  readonly #declared: (screen: string) => string | undefined
  readonly #authorizer: ConstructorParameters<typeof ImplSlot<ScreenEntry>>[1]

  /** declared：数据包声明（Q84）；只由 Platform 在构造时交入，不经服务对外。 */
  constructor(decl: ConstructorParameters<typeof ImplSlot<ScreenEntry>>[0], authorizer: ConstructorParameters<typeof ImplSlot<ScreenEntry>>[1],
    declared: (screen: string) => string | undefined = () => undefined, changed?: () => void) {
    super(decl, authorizer, (registration) => {
      if (registration) {
        // 装载器对框架根插件（scriptplay/battle/explore/collection/growth）返回 owner=undefined，对单元返回其 ID
        if (registration.owner === undefined && authorizer()) this.#builtin.add(registration.name)
      } else {
        for (const n of [...this.#builtin]) if (!this.has(n)) this.#builtin.delete(n)
      }
      changed?.()
    })
    this.#declared = declared
    this.#authorizer = authorizer
  }

  /** 代用户选择只属控制面：经服务代理调用的（单元）交给装载器核对，单元一律拒绝；外壳持有直接引用。 */
  #controlOnly(caller: unknown): void {
    if (caller) original(this).#authorizer()?.authorize(caller as never, { kind: 'select', slot: this.name })
  }

  override registerBuiltin(name: string, entry: ScreenEntry, tiers?: readonly string[]): void {
    checkEntry(entry)
    super.registerBuiltin(name, entry, tiers)
    original(this).#builtin.add(name)
  }

  override register(name: string, entry: ScreenEntry, options: { tiers?: readonly string[] } = {}): () => void {
    checkEntry(entry)
    // 保留前缀实现名只有框架本体可用（A2）：调用方身份经装载器核对——装载器对框架根插件返回 undefined、
    // 对单元返回其 ID；核对不了的一律按第三方拒绝。单元（identity 为字符串）冒充官方界面即拒绝。
    if (isReservedScreenImpl(name)) {
      const self = original(this)
      const authorizer = self.#authorizer()
      if (!authorizer) throw new SlotError(`无法核对调用方身份，拒绝保留前缀实现名：${name}`)
      const caller = this.ctx
      if (!caller) throw new SlotError('只能经服务代理调用 register')
      const identity = authorizer.authorize(caller as never, { kind: 'register', slot: self.name, name }, 'check')
      if (typeof identity === 'string') {
        throw new SlotError(`单元 ${identity} 不得登记保留前缀的界面实现名：${name}`)
      }
    }
    return super.register(name, entry, options)
  }

  /** 某界面名下的全部条目（供设置界面列出可选项），按登记先后；declared 标出数据包声明的那一条（Q86「由数据包指定」）。
   *  core:* 内置界面忽略数据包的默认声明（A2）：只有用户显式 choose／restore 才能替换内置界面。 */
  candidates(screen: string): Array<{ name: string; builtin: boolean; declared: boolean }> {
    const self = original(this)
    const declared = screen.startsWith('core:') ? undefined : self.#declared(screen)
    return this.names().filter((n) => this.get(n)?.screen === screen).map((n) => ({ name: n, builtin: self.#builtin.has(n), declared: n === declared }))
  }

  /** 用户为某界面选用的条目（TBD 6 ①）；undefined 清除选择。只属控制面。选择由外壳长期保存，启动时经 restore 设回。 */
  choose(screen: string, name: string | undefined): void {
    original(this).#controlOnly(this.ctx)
    const self = original(this)
    if (!isScreenName(screen)) throw new SlotError(`界面名须写作 <ns>:<名>：${String(screen)}`)
    if (name === undefined) return void self.#picks.delete(screen)
    if (this.get(name)?.screen !== screen) throw new SlotError(`条目 ${name} 不充当界面 ${screen}`)
    self.#picks.set(screen, name)
  }

  /**
   * 外壳启动时设回长期保存的选择（Q88）：所选实现此时可能尚未登记或已卸载，只核对写法、照样记下；
   * resolve 只在它登记且充当该界面时采用，单元再装载即恢复。只属控制面。
   */
  restore(screen: string, name: string): void {
    original(this).#controlOnly(this.ctx)
    if (!isScreenName(screen)) throw new SlotError(`界面名须写作 <ns>:<名>：${String(screen)}`)
    if (typeof name !== 'string' || !IMPL_NAME.test(name)) throw new SlotError(`实现名不合法：${String(name)}`)
    original(this).#picks.set(screen, name)
  }

  /** 用户为某界面记下的选择（可能已卸载：不在 candidates 里即是，设置界面据此标「已卸载」，Q88）。 */
  picked(screen: string): string | undefined {
    return original(this).#picks.get(screen)
  }

  /** 当前充当某界面的条目；没有即 undefined。① 用户选择 ＞ ② 数据包声明 ＞ ④ 内置条目，所选或所声明的实现未登记即往下回落。 */
  resolve(screen: string): { name: string; impl: ScreenEntry; builtin: boolean } | undefined {
    const self = original(this)
    const candidates = this.candidates(screen)
    const picked = self.#picks.get(screen)
    const chosen = candidates.find((c) => c.name === picked) ?? candidates.find((c) => c.declared) ?? candidates.find((c) => c.builtin) ?? candidates[0]
    return chosen ? { name: chosen.name, impl: this.get(chosen.name)!, builtin: chosen.builtin } : undefined
  }
}


export class Navigator implements NavigatorService {
  readonly #screens: ScreenSlot
  readonly #emit: (payload: { from?: string; to: string }) => void
  readonly #stack: ScreenState[] = []
  readonly #listeners = new Set<(state: ScreenState | undefined) => void>()

  constructor(screens: ScreenSlot, emit: (payload: { from?: string; to: string }) => void) {
    this.#screens = screens
    this.#emit = emit
  }

  open(name: string, params: Record<string, unknown> = {}): void {
    const self = original(this)
    if (!isScreenName(name)) throw new SlotError(`界面名须写作 <ns>:<名>：${String(name)}`)
    if (!self.#screens.resolve(name)) throw new SlotError(`没有登记界面：${name}`)
    if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new SlotError('界面参数须为对象')
    let copy: Record<string, unknown>
    try {
      copy = deepFreeze(structuredClone(params))
    } catch (error) {
      throw new SlotError(`界面参数须可结构化克隆：${String(error)}`)
    }
    const from = self.#stack.at(-1)?.name
    self.#stack.push(Object.freeze({ name, params: copy }))
    self.#changed(from, name)
  }

  back(): boolean {
    const self = original(this)
    if (self.#stack.length <= 1) return false
    const from = self.#stack.pop()!.name
    self.#changed(from, self.#stack.at(-1)!.name)
    return true
  }

  current(): ScreenState | undefined {
    return original(this).#stack.at(-1)
  }

  subscribe(listener: (state: ScreenState | undefined) => void): () => void {
    const self = original(this)
    self.#listeners.add(listener)
    return () => void self.#listeners.delete(listener)
  }

  #changed(from: string | undefined, to: string): void {
    this.#emit(Object.freeze({ ...(from !== undefined ? { from } : {}), to }))
    const state = this.#stack.at(-1)
    for (const listener of [...this.#listeners]) {
      try {
        listener(state)
      } catch (error) {
        console.warn('[platform] 导航订阅者出错', error)
      }
    }
  }
}
