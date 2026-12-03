// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 实现位与机制插槽（设计文稿 §13、L5、L7、L9，TBD 5／6，§7 多 Mod 叠加仲裁）。
//
// 插槽对象由所属大插件以服务名 provide；单元经 ctx[插槽名] 拿到的是 Cordis 追踪代理，
// 方法里的 this.ctx 即调用方上下文（不 import cordis，靠 Symbol.for('cordis.tracker') 约定）。
// 一切写边先交装载器授权（与清单声明比对，未声明即报错），并挂在调用方的 effect 上：
// 单元卸载时登记自动撤销，「卸载即还原」由此成立。

import type { ImplSlotDecl, MechanismSlotDecl } from './contract-decl'

const TRACKER = Symbol.for('cordis.tracker')
const ORIGINAL = Symbol.for('cordis.original')

/** 经 Cordis 追踪代理调用时 this 是 Proxy，读不到 #私有字段；取回原实例。这不构成同 realm 的安全隔离。 */
function own<T extends object>(x: T): T {
  return ((x as Record<symbol, unknown>)[ORIGINAL] as T | undefined) ?? x
}

/** 调用方上下文中本模块用到的最小形状。 */
export interface CallerCtx {
  effect(execute: () => () => void, label?: string): unknown
}

export type WriteRequest =
  | { kind: 'register'; slot: string; name: string }
  | { kind: 'hook'; slot: string; phase: 'before' | 'after' | 'replace' }
  /** 代用户选择实现（TBD 6 第 ① 优先级）：只属控制面，框架本体与外壳可以，单元一律拒绝。 */
  | { kind: 'select'; slot: string }
  /** registry 写入（附录 D Q43）：单元无从声明这类写边；可携带命名空间与覆盖标志供策略审计。 */
  | { kind: 'registry'; registry: string; namespace?: string; isOverride?: boolean }

/** 标准槽位先 check，插入后 commit；省略阶段保留旧单阶段授权，不能据此推断写入已成功。 */
export interface WriteAuthorizer {
  authorize(caller: CallerCtx, request: WriteRequest, phase?: 'check' | 'commit'): string | void
  /** 已生效的写边被摘除（如 hook 撤销）：装载器据此记审计（附录 D Q98）。 */
  released?(caller: CallerCtx, request: WriteRequest): void
}

export class SlotError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SlotError'
  }
}

/** 先登记清理，再发布条目与通知；闭包仅留在共享槽位内部，不交给授权服务。 */
function installSlotWrite(
  caller: CallerCtx,
  authorizer: WriteAuthorizer | undefined,
  request: WriteRequest,
  prepare: () => { insert(): void; remove(): boolean },
  changed: (active: boolean, owner: string | void) => void,
  label: string,
): () => void {
  const owner = authorizer?.authorize(caller, request, 'check')
  let write: ReturnType<typeof prepare> | undefined
  let closed = false
  let entered = false
  let effectRelease: unknown
  const cleanup = () => {
    if (closed) return
    closed = true
    const removed = write?.remove() ?? false
    let failed = false
    let failure: unknown
    try {
      authorizer?.released?.(caller, request)
    } catch (error) {
      failed = true
      failure = error
    }
    try {
      if (removed) changed(false, undefined)
    } catch (error) {
      if (!failed) { failed = true; failure = error }
    }
    if (failed) throw failure
  }
  const release = () => {
    try {
      if (typeof effectRelease === 'function') effectRelease()
    } finally {
      cleanup()
    }
  }
  try {
    write = prepare()
    effectRelease = caller.effect(() => { entered = true; return cleanup }, label)
    if (!entered || closed || typeof effectRelease !== 'function') {
      throw new SlotError('写边清理未在调用方同步登记')
    }
    authorizer?.authorize(caller, request, 'check')
    if (closed) throw new SlotError('写边登记已被撤销')
    write.insert()
    authorizer?.authorize(caller, request, 'commit')
    if (closed) throw new SlotError('写边登记已被撤销')
    changed(true, owner)
    // 通知可能只启动了卸载、尚未执行 effect；不能仅检查本地 closed。
    authorizer?.authorize(caller, request, 'check')
    if (closed) throw new SlotError('写边登记已被撤销')
    return release
  } catch (error) {
    try { release() } catch { /* 已尝试本条目释放，保留注册的原失败。 */ }
    throw error
  }
}

interface ImplEntry<T> {
  impl: T
  builtin: boolean
  /** 该实现适用的宿主能力档（TBD 6 第 ③ 优先级）；缺省即不限。 */
  tiers?: readonly string[]
  seq: number
}

let seqCounter = 0

/**
 * 实现位：registry 型（Map<实现名, 实现> + 选择规则），不是「一个服务名只能被一个 provider 占据」（§13.3）。
 * single：同时只有一个生效，按 TBD 6 的优先序选择；multi：全部生效，实现名即分派键。
 */
export class ImplSlot<T> {
  declare ctx: CallerCtx
  readonly [TRACKER] = { property: 'ctx' }
  readonly #entries = new Map<string, ImplEntry<T>>()
  readonly #decl: Readonly<ImplSlotDecl>
  readonly #authorizer: () => WriteAuthorizer | undefined
  readonly #changed: (registration?: { name: string; owner: string | void }) => void
  #userPick: string | undefined

  constructor(decl: ImplSlotDecl, authorizer: () => WriteAuthorizer | undefined, changed: (registration?: { name: string; owner: string | void }) => void = () => {}) {
    this.#decl = Object.freeze({ ...decl })
    this.#authorizer = authorizer
    this.#changed = changed
  }

  get decl(): Readonly<ImplSlotDecl> {
    return own(this).#decl
  }

  get name(): string {
    return this.decl.name
  }

  /** 所属大插件登记内置条目（默认实现），不经授权、不可卸载。 */
  registerBuiltin(name: string, impl: T, tiers?: readonly string[]): void {
    if (this.ctx) throw new SlotError('内置条目只能由所属大插件直接登记，不能经服务代理调用')
    const self = own(this)
    if (self.#entries.has(name)) throw new SlotError(`实现位 ${this.name} 已有实现 ${name}`)
    self.#entries.set(name, { impl, builtin: true, seq: seqCounter++, ...(tiers ? { tiers } : {}) })
    self.#changed()
  }

  /** 单元登记一个实现（Plugin 的唯一落点）。返回撤销函数；单元卸载时自动撤销。 */
  register(name: string, impl: T, options: { tiers?: readonly string[] } = {}): () => void {
    const caller = this.ctx
    const self = own(this)
    if (!caller) throw new SlotError('只能经服务代理调用 register')
    const request: WriteRequest = Object.freeze({ kind: 'register', slot: self.name, name })
    const authorizer = self.#authorizer()
    return installSlotWrite(caller, authorizer, request, () => {
      // 同名会顶替在用实现，这里继续拒绝；读取选项后还需防止同步重入占位。
      if (self.#entries.has(name)) throw new SlotError(`实现位 ${self.name} 已有实现 ${name}`)
      const tiers = options.tiers
      const entry: ImplEntry<T> = { impl, builtin: false, seq: seqCounter++, ...(tiers ? { tiers } : {}) }
      return {
        insert() {
          if (self.#entries.has(name)) throw new SlotError(`实现位 ${self.name} 已有实现 ${name}`)
          self.#entries.set(name, entry)
        },
        remove() {
          if (self.#entries.get(name) !== entry) return false
          self.#entries.delete(name)
          if (self.#userPick === name) self.#userPick = undefined
          return true
        },
      }
    }, (active, owner) => active ? self.#changed({ name, owner }) : self.#changed(), `slot:${self.name}#${name}`)
  }

  names(): string[] {
    return [...own(this).#entries.keys()]
  }

  has(name: string): boolean {
    return own(this).#entries.has(name)
  }

  /** multi：按分派键取实现。 */
  get(name: string): T | undefined {
    return own(this).#entries.get(name)?.impl
  }

  /** single：用户显式选择（TBD 6 第 ① 优先级）；undefined 清除选择。 */
  select(name: string | undefined): void {
    const self = own(this)
    if (this.ctx) self.#authorizer()?.authorize(this.ctx, { kind: 'select', slot: self.name })
    if (name !== undefined && !self.#entries.has(name)) throw new SlotError(`实现位 ${self.name} 没有实现 ${name}`)
    self.#userPick = name
    self.#changed()
  }

  /**
   * single：当前生效条目。优先序：① 用户选择 ＞ ② 场景／数据声明（Phase 1 起）＞ ③ 能力档位匹配 ＞ ④ 默认条目；
   * 全不可用时按 onUnload：fallback 回落默认（若默认仍在），vacant 则空缺（返回 undefined）。
   */
  current(hostTier?: string): { name: string; impl: T } | undefined {
    const self = own(this)
    const pick = self.#userPick !== undefined ? self.#entries.get(self.#userPick) : undefined
    if (pick) return { name: self.#userPick!, impl: pick.impl }
    if (hostTier) {
      const matched = [...self.#entries.entries()]
        .filter(([, e]) => e.tiers?.includes(hostTier))
        .sort((a, b) => a[1].seq - b[1].seq)[0]
      if (matched) return { name: matched[0], impl: matched[1].impl }
    }
    const def = self.decl.default !== undefined ? self.#entries.get(self.decl.default) : undefined
    if (def) return { name: self.decl.default!, impl: def.impl }
    return undefined
  }
}

interface HookEntry<F> {
  fn: F
  seq: number
}

/**
 * 机制插槽（改写型）。多 Mod 叠加仲裁（§7，doc-v1.1.0）：@before 按装载顺序依次改写输入；
 * @replace 同时只允许一个；@after 按装载顺序依次改写输出。三者都是叠加层，卸载即摘除。
 */
export class MechanismSlot<I, O> {
  declare ctx: CallerCtx
  readonly [TRACKER] = { property: 'ctx' }
  readonly #before: Array<HookEntry<(input: I) => I>> = []
  readonly #after: Array<HookEntry<(output: O, input: I) => O>> = []
  readonly #decl: Readonly<MechanismSlotDecl>
  readonly #authorizer: () => WriteAuthorizer | undefined
  readonly #changed: () => void
  #replace: HookEntry<(input: I) => O> | undefined

  constructor(decl: MechanismSlotDecl, authorizer: () => WriteAuthorizer | undefined, changed: () => void = () => {}) {
    this.#decl = Object.freeze({ ...decl })
    this.#authorizer = authorizer
    this.#changed = changed
  }

  get decl(): Readonly<MechanismSlotDecl> {
    return own(this).#decl
  }

  get name(): string {
    return this.decl.name
  }

  get hooked(): boolean {
    const self = own(this)
    return self.#before.length > 0 || self.#after.length > 0 || self.#replace !== undefined
  }

  get replaced(): boolean {
    return own(this).#replace !== undefined
  }

  hook(phase: 'before', fn: (input: I) => I): () => void
  hook(phase: 'after', fn: (output: O, input: I) => O): () => void
  hook(phase: 'replace', fn: (input: I) => O): () => void
  hook(phase: 'before' | 'after' | 'replace', fn: (...args: never[]) => unknown): () => void {
    const caller = this.ctx
    const self = own(this)
    if (!caller) throw new SlotError('只能经服务代理调用 hook')
    const request: WriteRequest = Object.freeze({ kind: 'hook', slot: self.name, phase })
    const authorizer = self.#authorizer()
    return installSlotWrite(caller, authorizer, request, () => {
      if (phase === 'replace' && self.#replace) throw new SlotError(`机制插槽 ${self.name} 的替换位已被占用`)
      const entry = { fn, seq: seqCounter++ } as HookEntry<never>
      return {
        insert() {
          if (phase === 'replace' && self.#replace) throw new SlotError(`机制插槽 ${self.name} 的替换位已被占用`)
          if (phase === 'before') self.#before.push(entry)
          else if (phase === 'after') self.#after.push(entry)
          else self.#replace = entry
        },
        remove() {
          if (phase === 'before') return removeFrom(self.#before, entry)
          if (phase === 'after') return removeFrom(self.#after, entry)
          if (self.#replace !== entry) return false
          self.#replace = undefined
          return true
        },
      }
    }, () => self.#changed(), `hook:${self.name}@${phase}`)
  }

  /** 所属大插件执行本机制：默认实现 impl 只在无 @replace 时使用。 */
  run(input: I, impl: (input: I) => O, normalize?: { input(value: I): I; output(value: O): O }): O {
    const self = own(this)
    let x = input
    for (const h of self.#before) {
      x = h.fn(x)
      if (normalize) x = normalize.input(x)
    }
    let out = self.#replace ? self.#replace.fn(x) : impl(x)
    if (normalize) out = normalize.output(out)
    for (const h of self.#after) {
      out = h.fn(out, x)
      if (normalize) out = normalize.output(out)
    }
    return out
  }
}

function removeFrom<T>(list: T[], item: T): boolean {
  const i = list.indexOf(item)
  if (i < 0) return false
  list.splice(i, 1)
  return true
}
