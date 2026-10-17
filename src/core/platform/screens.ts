// 界面层（设计文稿附录 D Q73／Q74，doc-v1.64.0）：ui:screen@1 与 ui:navigator。核心层只记状态，画界面归外壳。
// 条目以自己的实现名登记，声明所充当的界面名；同一界面名下按 TBD 6 选择生效者（L5「注册＋选择」）：
// ① 用户选择 ＞ ④ 内置条目；没有内置条目的新界面不替换任何东西，取最早登记的条目。② 数据包声明暂无登记方式，未实现。
import { ImplSlot, SlotError } from '../../shared/slots'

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

  override registerBuiltin(name: string, entry: ScreenEntry, tiers?: readonly string[]): void {
    checkEntry(entry)
    super.registerBuiltin(name, entry, tiers)
    original(this).#builtin.add(name)
  }

  override register(name: string, entry: ScreenEntry, options: { tiers?: readonly string[] } = {}): () => void {
    checkEntry(entry)
    return super.register(name, entry, options)
  }

  /** 某界面名下的全部条目（供设置界面列出可选项），按登记先后。 */
  candidates(screen: string): Array<{ name: string; builtin: boolean }> {
    const self = original(this)
    return this.names().filter((n) => this.get(n)?.screen === screen).map((n) => ({ name: n, builtin: self.#builtin.has(n) }))
  }

  /** 用户为某界面选用的条目（TBD 6 ①）；undefined 清除选择。选择由外壳长期保存，启动时再设回。 */
  choose(screen: string, name: string | undefined): void {
    const self = original(this)
    if (!isScreenName(screen)) throw new SlotError(`界面名须写作 <ns>:<名>：${String(screen)}`)
    if (name === undefined) return void self.#picks.delete(screen)
    if (this.get(name)?.screen !== screen) throw new SlotError(`条目 ${name} 不充当界面 ${screen}`)
    self.#picks.set(screen, name)
  }

  /** 当前充当某界面的条目；没有即 undefined。所选条目已卸载时回落内置条目。 */
  resolve(screen: string): { name: string; impl: ScreenEntry } | undefined {
    const self = original(this)
    const candidates = this.candidates(screen)
    const picked = self.#picks.get(screen)
    const chosen = candidates.find((c) => c.name === picked) ?? candidates.find((c) => c.builtin) ?? candidates[0]
    return chosen ? { name: chosen.name, impl: this.get(chosen.name)! } : undefined
  }
}

function freezeDeep<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) freezeDeep(child)
    Object.freeze(value)
  }
  return value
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
      copy = freezeDeep(structuredClone(params))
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
