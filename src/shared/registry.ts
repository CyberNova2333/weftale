// registry（设计文稿 TBD 5／7、附录 D Q43，doc-v1.19.0）：大插件以同名服务提供，对外只读。
// 写入只经装载器：每个数据包是独立的一层，生效值按装载顺序逐层计算；卸载即移除该层后重算（§4 还原义务）。
// 写入经调用方追踪授权（与实现位同一方式）：框架本体可写，单元直接写一律拒绝。

import type { RegistryDecl } from './contract-decl'
import type { CallerCtx, WriteAuthorizer } from './slots'
import { SlotError } from './slots'

const TRACKER = Symbol.for('cordis.tracker')
const ORIGINAL = Symbol.for('cordis.original')
const own = <T extends object>(x: T): T => ((x as Record<symbol, unknown>)[ORIGINAL] as T | undefined) ?? x

export type EntryPolicy = 'closed' | 'public'
export type Strategy = 'replace' | 'merge' | 'append'

/** 数据包中的一个条目文件（TBD 7）。 */
export interface LayerEntry {
  id: string
  value: unknown
  strategy?: Readonly<Record<string, Strategy>>
  policy?: EntryPolicy
}

/** 写入失败的原因码（映射到 TBD 2 码表）。 */
export class RegistryError extends Error {
  constructor(readonly code: 'LOADER_MANIFEST_INVALID' | 'GUARD_POLICY_CLOSED' | 'LOADER_REGISTRY_CYCLE' | 'GUARD_BUDGET_EXCEEDED', message: string) {
    super(message)
    this.name = 'RegistryError'
  }
}

/** 校验不通过的原因：超出预算单独成码（TBD 11 预算默认值 → GUARD_BUDGET_EXCEEDED）。 */
export interface RegistryProblem {
  code: 'LOADER_MANIFEST_INVALID' | 'GUARD_BUDGET_EXCEEDED'
  detail: string
}

export interface RegistryOptions {
  /** 单条生效值的 schema 校验；返回错误说明（字符串视为 LOADER_MANIFEST_INVALID）或 undefined。 */
  validate?(value: unknown): string | RegistryProblem | undefined
  /** 跨条目约束（如章节插入成环、条目正文与条目 ID 一致）；返回原因码或 undefined。 */
  crossCheck?(entries: ReadonlyMap<string, unknown>): 'LOADER_REGISTRY_CYCLE' | 'LOADER_MANIFEST_INVALID' | undefined
}

interface Layer {
  unitId: string
  entries: readonly LayerEntry[]
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const setOwn = (target: Record<string, unknown>, key: string, value: unknown): void => {
  // Assignment to "__proto__" changes the prototype instead of creating a data
  // property on ordinary objects. Registry values come from untrusted package JSON.
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true })
}

/** RFC 6901：把 JSON Pointer 拆成段。 */
function pointerSegments(pointer: string): string[] {
  if (pointer === '') return []
  if (!pointer.startsWith('/')) throw new RegistryError('LOADER_MANIFEST_INVALID', `strategy 的 JSON Pointer 须以 / 开头：${pointer}`)
  return pointer.slice(1).split('/').map((s) => {
    if (/~(?![01])/.test(s)) throw new RegistryError('LOADER_MANIFEST_INVALID', `strategy 的 JSON Pointer 转义不合法：${pointer}`)
    return s.replace(/~1/g, '/').replace(/~0/g, '~')
  })
}

const join = (ptr: string, key: string) => `${ptr}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`

/**
 * 字段级覆盖（TBD 7）：未写 strategy 等于根路径 replace；merge 只合并对象、不允许借 null 删字段；append 只用于数组。
 * 某处未显式声明时：父级为 merge 且两侧都是对象则继续 merge，否则 replace。
 */
export function combine(prev: unknown, next: unknown, strategy: Readonly<Record<string, Strategy>> = {}): unknown {
  for (const ptr of Object.keys(strategy)) {
    let node: unknown = next
    for (const seg of pointerSegments(ptr)) {
      if (!isObject(node) || !Object.hasOwn(node, seg)) throw new RegistryError('LOADER_MANIFEST_INVALID', `strategy 指向的路径不存在：${ptr}`)
      node = node[seg]
    }
  }
  const walk = (a: unknown, b: unknown, ptr: string, parentMerge: boolean): unknown => {
    const op = strategy[ptr] ?? (parentMerge && isObject(a) && isObject(b) ? 'merge' : 'replace')
    if (a === undefined) return structuredClone(b)
    if (op === 'replace') {
      // 整体替换处之下再声明覆盖方式是自相矛盾的写法，按 fail-closed 拒绝而不是静默忽略
      if (Object.keys(strategy).some((k) => k.startsWith(`${ptr}/`))) {
        throw new RegistryError('LOADER_MANIFEST_INVALID', `${ptr || '/'} 处为整体替换，其下的 strategy 不会生效`)
      }
      return structuredClone(b)
    }
    if (op === 'append') {
      if (!Array.isArray(a) || !Array.isArray(b)) throw new RegistryError('LOADER_MANIFEST_INVALID', `append 只用于数组：${ptr || '/'}`)
      return [...structuredClone(a), ...structuredClone(b)]
    }
    if (!isObject(a) || !isObject(b)) throw new RegistryError('LOADER_MANIFEST_INVALID', `merge 只合并对象：${ptr || '/'}`)
    const out: Record<string, unknown> = structuredClone(a)
    for (const [k, v] of Object.entries(b)) {
      if (v === null) throw new RegistryError('LOADER_MANIFEST_INVALID', `merge 不允许以 null 删除字段：${join(ptr, k)}`)
      setOwn(out, k, Object.hasOwn(a, k) ? walk(a[k], v, join(ptr, k), true) : structuredClone(v))
    }
    return out
  }
  return walk(prev, next, '', false)
}

export class Registry<T = unknown> {
  declare ctx: CallerCtx
  readonly [TRACKER] = { property: 'ctx' }
  readonly #decl: Readonly<RegistryDecl>
  readonly #authorizer: () => WriteAuthorizer | undefined
  readonly #options: RegistryOptions
  readonly #layers: Layer[] = []
  #effective = new Map<string, { value: unknown; policy: EntryPolicy }>()
  readonly #listeners = new Set<(changed: readonly string[]) => void>()

  constructor(decl: RegistryDecl, authorizer: () => WriteAuthorizer | undefined, options: RegistryOptions = {}) {
    this.#decl = Object.freeze({ ...decl })
    this.#authorizer = authorizer
    this.#options = options
  }

  get name(): string {
    return own(this).#decl.name
  }

  // —— 只读（对单元开放） ——

  get(id: string): T | undefined {
    const e = own(this).#effective.get(id)
    return e === undefined ? undefined : (structuredClone(e.value) as T)
  }

  ids(): string[] {
    return [...own(this).#effective.keys()]
  }

  /** 条目的生效 policy；不存在返回 undefined。 */
  policyOf(id: string): EntryPolicy | undefined {
    return own(this).#effective.get(id)?.policy
  }

  /** 订阅变化：通知只含变化的条目 ID，不含层的来源（Q43）。订阅属读边。 */
  subscribe(listener: (changed: readonly string[]) => void): () => void {
    const self = own(this)
    self.#listeners.add(listener)
    return () => void self.#listeners.delete(listener)
  }

  // —— 写入（只经装载器） ——

  /** 挂上一个数据包的层；任一条目不合格即整层不挂并抛 RegistryError。 */
  mountLayer(unitId: string, entries: readonly LayerEntry[]): void {
    const self = own(this)
    self.#authorize(this.ctx)
    if (self.#layers.some((l) => l.unitId === unitId)) throw new RegistryError('LOADER_MANIFEST_INVALID', `单元 ${unitId} 已在 ${self.#decl.name} 挂过层`)
    const layers = [...self.#layers, { unitId, entries: structuredClone(entries) as LayerEntry[] }]
    const next = self.#compute(layers, true)
    self.#layers.push(layers[layers.length - 1]!)
    self.#commit(next)
  }

  /** 移除某数据包的层并重算；后挂层依赖被移除条目而失效的，暂不出现（§7 条目级级联）。 */
  removeLayer(unitId: string): void {
    const self = own(this)
    self.#authorize(this.ctx)
    const i = self.#layers.findIndex((l) => l.unitId === unitId)
    if (i < 0) return
    // 先按快照重算：自定义校验或跨条目检查在非严格重建时也可能抛错，先改 #layers 会让层列表与生效表对不上
    const layers = self.#layers.filter((_, index) => index !== i)
    const next = self.#compute(layers, false)
    self.#layers.splice(i, 1)
    self.#commit(next)
  }

  #authorize(caller: CallerCtx | undefined): void {
    if (!caller) throw new SlotError('只能经服务代理写入 registry')
    this.#authorizer()?.authorize(caller, { kind: 'registry', registry: this.#decl.name })
  }

  /** strict：挂新层时任何不合格都抛错；重算时（卸载后）不合格的条目暂不出现。 */
  #compute(layers: readonly Layer[], strict: boolean): Map<string, { value: unknown; policy: EntryPolicy }> {
    const out = new Map<string, { value: unknown; policy: EntryPolicy }>()
    const broken = new Set<string>()
    for (const layer of layers) {
      for (const e of layer.entries) {
        if (broken.has(e.id)) continue
        const prev = out.get(e.id)
        try {
          if (prev) {
            if (prev.policy === 'closed') throw new RegistryError('GUARD_POLICY_CLOSED', `条目 ${e.id} 不开放覆盖`)
            if (e.policy !== undefined && e.policy !== prev.policy) throw new RegistryError('LOADER_MANIFEST_INVALID', `覆盖既有条目时不得改 policy：${e.id}`)
          }
          const value = prev ? combine(prev.value, e.value, e.strategy) : structuredClone(e.value)
          const problem = this.#options.validate?.(value)
          if (typeof problem === 'string') throw new RegistryError('LOADER_MANIFEST_INVALID', `${e.id}：${problem}`)
          if (problem) throw new RegistryError(problem.code, `${e.id}：${problem.detail}`)
          out.set(e.id, { value, policy: prev?.policy ?? e.policy ?? this.#decl.policy })
        } catch (error) {
          if (strict && layer === layers[layers.length - 1]) throw error
          // 重算或旧层：该条目在本层之后失效，暂不出现
          out.delete(e.id)
          broken.add(e.id)
        }
      }
    }
    const code = this.#options.crossCheck?.(new Map([...out].map(([k, v]) => [k, v.value])))
    if (code) {
      if (strict) throw new RegistryError(code, `${this.#decl.name} 的条目关系不合法`)
    }
    return out
  }

  #commit(next: Map<string, { value: unknown; policy: EntryPolicy }>): void {
    const changed: string[] = []
    for (const id of new Set([...this.#effective.keys(), ...next.keys()])) {
      const a = this.#effective.get(id)
      const b = next.get(id)
      let equal = false
      try {
        equal = JSON.stringify(a) === JSON.stringify(b)
      } catch {
        // A generic registry value may contain a cycle or a non-JSON primitive.
        // It is still a valid state transition; comparison must not throw after
        // mountLayer has accepted the new layer.
        equal = a === b
      }
      if (!equal) changed.push(id)
    }
    this.#effective = next
    if (changed.length === 0) return
    for (const l of [...this.#listeners]) {
      try {
        l(changed)
      } catch {
        // 订阅者的错误不影响写入
      }
    }
  }
}
