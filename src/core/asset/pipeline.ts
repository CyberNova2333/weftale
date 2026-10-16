// 五段资源管线（设计文稿 §19.3–§19.6，附录 D Q35／Q45／Q50，doc-v1.24.0）。
// ① 解析 → ② 获取 → ③ 校验 → ④ 解码 → ⑤ 缓存与交付；结构不可变，Plugin 只换实现位条目，Mod 只改三个机制插槽。
// 来源栈只在 ① 段构造（A3）：② 段之后只用 ① 段交出的候选来源序列，不再回看栈。

import { isSafeRelativePath } from '../../shared/paths'
import type { CallerCtx } from '../../shared/slots'

/** Phase 1 的交付形态（Q35）；texture／stream／font 属后续阶段。 */
export type AssetAs = 'bytes' | 'text' | 'json'
export const ASSET_AS: readonly AssetAs[] = ['bytes', 'text', 'json']

export interface AcquireOptions {
  as: AssetAs
  /** Phase 1 没有变体候选：传入即报错（Q50）。 */
  variant?: string
  /** Phase 1 接收但暂不生效（Q50）。 */
  priority?: unknown
  /** Phase 1 接收但暂不生效（Q50）。 */
  cache?: unknown
}

/** 句柄（Q35）：冻结；bytes 每个句柄一份独立副本，json 深冻结（Q50）。消费者拿不到 URL（S4）。 */
export interface AssetHandle {
  readonly vpath: string
  readonly as: AssetAs
  readonly value: unknown
}

/** 来源栈的一层：一个已装载的资源包（A2：内置资源包同样是一层，位于最底）。只读视图。 */
export interface SourceLayer {
  readonly unit: string
  readonly version: string
  has(path: string): boolean
  files(): string[]
}

/** 一个候选来源：由 ① 段产出，② 段按 scheme 交给 asset:fetcher@1。 */
export interface AssetSource {
  readonly scheme: string
  readonly unit: string
  readonly version: string
  readonly path: string
}

/** asset:resolve-path 的输入；layers 为来源栈，后挂者在前。 */
export interface PathQuery {
  readonly vpath: string
  readonly as: AssetAs
  readonly layers: readonly SourceLayer[]
}

/** asset:resolve-decoding 的输入；输出为 asset:decoder@1 的条目名。 */
export interface DecodingQuery {
  readonly vpath: string
  readonly as: AssetAs
  readonly source: AssetSource
}

/** asset:resolver@1 条目。 */
export interface Resolver {
  resolve(query: PathQuery): AssetSource[]
  list(prefix: string, layers: readonly SourceLayer[]): string[]
}

/** asset:fetcher@1 条目（按 scheme 分派）。 */
export interface Fetcher {
  fetch(source: AssetSource): Promise<Uint8Array>
}

/** asset:decoder@1 条目（按格式分派）；version 进入缓存键（§19.6）。 */
export interface Decoder {
  version: string
  decode(bytes: Uint8Array): unknown
}

/** asset:budget-policy@1 条目：超限返回原因，管线即中止（S3）。 */
export interface BudgetPolicy {
  check(input: { vpath: string; size: number }): string | undefined
}

/** asset:cache-policy@1 条目：引用归零时是否常驻（§19.5）。 */
export interface CachePolicy {
  retain(input: { vpath: string; key: string }): boolean
}

/** 机制插槽在管线里只用到 run（实现见 shared/slots.ts）。 */
interface Mechanism<I, O> {
  run(input: I, impl: (input: I) => O): O
}

export interface PipelineDeps {
  resolver(): Resolver | undefined
  fetcher(scheme: string): Fetcher | undefined
  decoder(name: string): Decoder | undefined
  budget(): BudgetPolicy | undefined
  cache(): CachePolicy | undefined
  resolvePath: Mechanism<PathQuery, AssetSource[]>
  resolveSourceOrder: Mechanism<AssetSource[], AssetSource[]>
  resolveDecoding: Mechanism<DecodingQuery, string>
  hash(bytes: Uint8Array): Promise<string>
  /** asset:on-invalidate（Q50：载荷 { vpaths }）。 */
  emit(payload: { readonly vpaths: readonly string[] }): void
}

export type AssetErrorReason = 'invalid-vpath' | 'not-found' | 'unsupported' | 'budget' | 'caller-gone'

export class AssetError extends Error {
  constructor(readonly reason: AssetErrorReason, message: string) {
    super(message)
    this.name = 'AssetError'
  }
}

/** VPath：assets/<命名空间>/<类型>/<路径>（§19.2），且为安全相对路径。 */
export function isVpath(vpath: unknown): vpath is string {
  return typeof vpath === 'string' && vpath.startsWith('assets/') && vpath.split('/').length >= 4 && isSafeRelativePath(vpath)
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

interface CacheEntry {
  key: string
  vpath: string
  unit: string
  refs: number
  value: Promise<unknown>
}

interface HandleRecord {
  entry: CacheEntry
  released: boolean
  dispose?: () => void
}

interface Layer {
  unit: string
  version: string
  files: ReadonlySet<string>
  view: SourceLayer
}

export class AssetPipeline {
  readonly #layers: Layer[] = []
  readonly #cache = new Map<string, CacheEntry>()
  readonly #handles = new WeakMap<AssetHandle, HandleRecord>()

  constructor(private readonly deps: PipelineDeps) {}

  // —— 来源栈（Q45：随 kernel:on-unit-loaded／unloaded 压入与移除） ——

  /** 压入一个资源包；它遮住的已有路径与已缓存路径即失效（Q50）。 */
  pushLayer(unit: string, version: string, paths: readonly string[]): void {
    if (this.#layers.some((l) => l.unit === unit)) return
    const files = new Set(paths.filter(isVpath))
    const covered = new Set<string>()
    for (const p of files) if (this.#layers.some((l) => l.files.has(p))) covered.add(p)
    for (const e of this.#cache.values()) if (files.has(e.vpath)) covered.add(e.vpath)
    const view: SourceLayer = Object.freeze({ unit, version, has: (p: string) => files.has(p), files: () => [...files].sort() })
    this.#layers.push({ unit, version, files, view })
    this.#invalidate((e) => covered.has(e.vpath), covered)
  }

  /** 移除一个资源包；它提供过的全部路径即失效（Q45）。 */
  removeLayer(unit: string): void {
    const i = this.#layers.findIndex((l) => l.unit === unit)
    if (i < 0) return
    const [layer] = this.#layers.splice(i, 1)
    this.#invalidate((e) => e.unit === unit || layer!.files.has(e.vpath), new Set(layer!.files))
  }

  // —— 对外服务（§19.9、Q50） ——

  async acquire(caller: CallerCtx | undefined, vpath: string, opts: AcquireOptions): Promise<AssetHandle> {
    if (!isVpath(vpath)) throw new AssetError('invalid-vpath', `不是合法的虚拟路径：${String(vpath)}`)
    if (typeof opts !== 'object' || opts === null || !ASSET_AS.includes(opts.as)) throw new AssetError('unsupported', `不支持的交付形态：${String(opts?.as)}`)
    if (opts.variant !== undefined) throw new AssetError('unsupported', 'Phase 1 尚无变体候选，不能指定 variant')
    // 调用方 effect 结束时自动释放（Q35）；登记在 await 之前，调用方中途卸载也能收回
    const ticket: { handle?: AssetHandle; gone: boolean } = { gone: false }
    const dispose = caller?.effect(() => () => {
      ticket.gone = true
      if (ticket.handle) this.#drop(ticket.handle)
    }, `asset:handle:${vpath}`) as (() => void) | undefined
    try {
      const { source, fetcher, decoderName, decoder } = this.#plan(vpath, opts.as)
      const key = `${source.unit}@${source.version}|${vpath}|${decoderName}@${decoder.version}`
      let entry = this.#cache.get(key)
      if (!entry) {
        const created: CacheEntry = { key, vpath, unit: source.unit, refs: 0, value: this.#load(vpath, opts.as, source, fetcher, decoder) }
        this.#cache.set(key, created)
        entry = created
      }
      entry.refs++
      let value: unknown
      try {
        value = await entry.value
      } catch (error) {
        this.#unref(entry, true)
        throw error
      }
      const handle: AssetHandle = Object.freeze({ vpath, as: opts.as, value: opts.as === 'bytes' ? (value as Uint8Array).slice().buffer : value })
      this.#handles.set(handle, { entry, released: false, ...(dispose ? { dispose } : {}) })
      ticket.handle = handle
      if (ticket.gone) {
        this.#drop(handle)
        throw new AssetError('caller-gone', `调用方已结束，句柄已收回：${vpath}`)
      }
      return handle
    } catch (error) {
      if (!ticket.handle) dispose?.()
      throw error
    }
  }

  release(handle: AssetHandle): void {
    const record = this.#handles.get(handle)
    if (!record || record.released) return
    if (record.dispose) record.dispose()
    else this.#drop(handle)
  }

  exists(vpath: string): boolean {
    if (!isVpath(vpath)) return false
    return this.#sources(vpath, 'bytes').some((s) => this.deps.fetcher(s.scheme) !== undefined)
  }

  list(prefix: string): string[] {
    if (typeof prefix !== 'string' || !prefix.startsWith('assets/')) throw new AssetError('invalid-vpath', `前缀须以 assets/ 开头：${String(prefix)}`)
    const resolver = this.deps.resolver()
    if (!resolver) return []
    return [...new Set(resolver.list(prefix, this.#views()).filter((p) => p.startsWith(prefix) && isVpath(p)))].sort()
  }

  async fingerprint(vpath: string): Promise<string> {
    if (!isVpath(vpath)) throw new AssetError('invalid-vpath', `不是合法的虚拟路径：${String(vpath)}`)
    const { source, fetcher } = this.#pick(vpath, 'bytes')
    return this.deps.hash(await fetcher.fetch(source))
  }

  /** 显式失效：target 为一个 VPath，或以 / 结尾的前缀；通知命中的已缓存路径（Q50）。 */
  invalidate(target: string): void {
    const prefix = typeof target === 'string' && target.endsWith('/')
    if (typeof target !== 'string' || !target.startsWith('assets/') || (!prefix && !isVpath(target))) {
      throw new AssetError('invalid-vpath', `失效目标须为虚拟路径或以 / 结尾的前缀：${String(target)}`)
    }
    const hit = (p: string) => (prefix ? p.startsWith(target) : p === target)
    const matched = new Set([...this.#cache.values()].filter((e) => hit(e.vpath)).map((e) => e.vpath))
    this.#invalidate((e) => matched.has(e.vpath), matched)
  }

  // —— 内部 ——

  #views(): SourceLayer[] {
    return this.#layers.map((l) => l.view).reverse()
  }

  /** ① 段：VPath → 候选来源序列（经 asset:resolve-path 与 asset:resolve-source-order）。 */
  #sources(vpath: string, as: AssetAs): AssetSource[] {
    const query: PathQuery = Object.freeze({ vpath, as, layers: Object.freeze(this.#views()) })
    const found = this.deps.resolvePath.run(query, (q) => this.deps.resolver()?.resolve(q) ?? [])
    return this.deps.resolveSourceOrder.run(found.map((s) => Object.freeze({ ...s })), (s) => [...s])
  }

  /** 取第一个有 fetcher 的候选；其后不再回看来源栈（A3）。 */
  #pick(vpath: string, as: AssetAs): { source: AssetSource; fetcher: Fetcher } {
    for (const source of this.#sources(vpath, as)) {
      const fetcher = this.deps.fetcher(source.scheme)
      if (fetcher) return { source, fetcher }
    }
    throw new AssetError('not-found', `没有来源提供：${vpath}`)
  }

  #plan(vpath: string, as: AssetAs) {
    const { source, fetcher } = this.#pick(vpath, as)
    const decoderName = this.deps.resolveDecoding.run(Object.freeze({ vpath, as, source }), (q) => q.as)
    const decoder = this.deps.decoder(decoderName)
    if (!decoder) throw new AssetError('unsupported', `没有解码器 ${decoderName}：${vpath}`)
    return { source, fetcher, decoderName, decoder }
  }

  /** ② 获取 → ③ 校验（完整性由 Kernel 逐次复核；预算由 budget-policy 判定）→ ④ 解码。 */
  async #load(vpath: string, as: AssetAs, source: AssetSource, fetcher: Fetcher, decoder: Decoder): Promise<unknown> {
    const bytes = await fetcher.fetch(source)
    const over = this.deps.budget()?.check({ vpath, size: bytes.byteLength })
    if (over !== undefined) throw new AssetError('budget', `${vpath} 超出预算：${over}`)
    const value = decoder.decode(bytes)
    if (as === 'bytes') {
      if (value instanceof Uint8Array) return value.slice()
      if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0))
      throw new AssetError('unsupported', `解码结果不是字节：${vpath}`)
    }
    if (as === 'text') {
      if (typeof value !== 'string') throw new AssetError('unsupported', `解码结果不是文本：${vpath}`)
      return value
    }
    return deepFreeze(value)
  }

  #drop(handle: AssetHandle): void {
    const record = this.#handles.get(handle)
    if (!record || record.released) return
    record.released = true
    this.#unref(record.entry, false)
  }

  /** 引用归零即回收，除非 cache-policy 声明常驻（§19.5）；失败的条目一律不留。 */
  #unref(entry: CacheEntry, failed: boolean): void {
    entry.refs--
    if (entry.refs > 0 || this.#cache.get(entry.key) !== entry) return
    if (!failed && this.deps.cache()?.retain({ vpath: entry.vpath, key: entry.key })) return
    this.#cache.delete(entry.key)
  }

  #invalidate(hit: (e: CacheEntry) => boolean, vpaths: ReadonlySet<string>): void {
    for (const [key, e] of this.#cache) if (hit(e)) this.#cache.delete(key)
    if (vpaths.size > 0) this.deps.emit(Object.freeze({ vpaths: Object.freeze([...vpaths].sort()) }))
  }
}
