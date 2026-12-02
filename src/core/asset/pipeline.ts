// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 五段资源管线（设计文稿 §19.3–§19.6，附录 D Q35／Q45／Q50／Q56／Q57；§18 Platform 包内地址重定向契约，doc-v1.45.0）。
// ① 解析 → ② 获取 → ③ 校验 → ④ 解码 → ⑤ 缓存与交付；结构不可变，Plugin 只换实现位条目，Mod 只改三个机制插槽。
// 来源栈只在 ① 段构造（A3）：② 段之后只用 ① 段交出的候选来源序列，不再回看栈。
// ① 段末尾对每个 pack 候选经 platform:host.resolveAssetUrl 重定向，目标按本次快照核对（契约 ①②③）。
// ④ 段走解码器还是旁路的变体生成器，由 asset:resolve-decoding 一并决定（Q57）。

import { isVpath } from '../../shared/paths'
import { deepFreeze } from '../../shared/freeze'
import { canonicalize } from '../../shared/jcs'
import type { CallerCtx } from '../../shared/slots'
import { matchingVariants, normalizeLanguage, parseVariantRules, VARIANT_RULE_BYTES, type VariantEnvironment } from './variant-rules'

/** 交付形态（Q35、Q56）。 */
export type AssetAs = 'bytes' | 'text' | 'json' | 'texture' | 'stream' | 'font'
export const ASSET_AS: readonly AssetAs[] = ['bytes', 'text', 'json', 'texture', 'stream', 'font']

/** 变体（Q57）：字符串为消费者声明的变体名（同目录、扩展名前插 @v，缺则回退原文件）；{ subset } 为字体子集。 */
export type AssetVariant = string | { readonly subset: string }

export interface AcquireOptions {
  as: AssetAs
  variant?: AssetVariant
  /** 接收但暂不生效（Q50、Q57）。 */
  priority?: unknown
  /** 接收但暂不生效（Q50、Q57）。 */
  cache?: unknown
}

/** stream 的交付物（Q56）：整段解码的 PCM；loop 为采样位置（Q57），end 不含。 */
export interface Pcm {
  readonly sampleRate: number
  readonly channels: readonly Float32Array[]
  readonly loop?: { readonly start: number; readonly end: number }
}

/** 句柄（Q35）：冻结；bytes／texture／stream／font 每个句柄一份副本，json 深冻结（Q50、Q57）。消费者拿不到 URL（S4）。 */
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
  readonly variant: AssetVariant | undefined
  readonly layers: readonly SourceLayer[]
}

/** asset:resolve-decoding 的输入。 */
export interface DecodingQuery {
  readonly vpath: string
  readonly as: AssetAs
  readonly variant: AssetVariant | undefined
  readonly source: AssetSource
}

/** asset:resolve-decoding 的输出（Q57）：asset:decoder@1 的条目名，或 asset:variant-producer@1 的条目。 */
export type DecodingPlan = string | { readonly producer: string }

/** asset:resolver@1 条目（Q57）。 */
export interface Resolver {
  resolve(query: PathQuery): AssetSource[]
  list(prefix: string, layers: readonly SourceLayer[]): string[]
}

/** asset:fetcher@1 条目（按 scheme 分派，Q57）。 */
export interface Fetcher {
  fetch(source: AssetSource): Promise<Uint8Array>
}

export interface DecodeContext {
  readonly vpath: string
  readonly as: AssetAs
}

/** asset:decoder@1 条目（按格式分派，Q57）；version 进入缓存键（§19.6）；decode 可返回 Promise。 */
export interface Decoder {
  version: string
  decode(bytes: Uint8Array, ctx: DecodeContext): unknown
}

export type BudgetStage = 'file' | 'decoded'

/** asset:budget-policy@1 条目（Q57）：获取后按文件字节、解码后按解码体积各判一次；超限返回原因，管线即中止（S3）。 */
export interface BudgetPolicy {
  check(input: { readonly vpath: string; readonly stage: BudgetStage; readonly size: number }): string | undefined
}

export interface CacheItem {
  readonly key: string
  readonly vpath: string
  readonly size: number
}

/** asset:cache-policy@1 条目（Q57）：引用归零时先问 retain；保留的进入空闲表，再把空闲表（由旧到新）交给 evict。 */
export interface CachePolicy {
  retain(input: CacheItem): boolean
  evict(idle: readonly CacheItem[]): readonly string[]
}

export interface ProduceInput {
  readonly vpath: string
  readonly as: AssetAs
  readonly variant: AssetVariant | undefined
  readonly bytes: Uint8Array
}

export interface ProduceContext {
  /** 与源文件同一资源包内的 <源文件路径>.meta.json（Q56）；没有则为 undefined。 */
  meta(): Promise<unknown>
  /** 复用 asset:decoder@1 的条目（Q57）。 */
  decode(decoder: string, bytes: Uint8Array): Promise<unknown>
  /** 缓存条目失效或被丢弃时中止。 */
  readonly signal: AbortSignal
}

/** asset:variant-producer@1 条目（Q57）；version 进入缓存键。 */
export interface VariantProducer {
  version: string
  produce(input: ProduceInput, ctx: ProduceContext): Promise<unknown>
}

/** 机制插槽在管线里只用到 run（实现见 shared/slots.ts）。 */
interface Mechanism<I, O> {
  run(input: I, impl: (input: I) => O): O
}

export interface PipelineDeps {
  resolver(): Resolver | undefined
  fetcher(scheme: string): Fetcher | undefined
  decoder(name: string): Decoder | undefined
  producer(name: string): VariantProducer | undefined
  budget(): BudgetPolicy | undefined
  cache(): CachePolicy | undefined
  resolvePath: Mechanism<PathQuery, AssetSource[]>
  resolveSourceOrder: Mechanism<AssetSource[], AssetSource[]>
  resolveDecoding: Mechanism<DecodingQuery, DecodingPlan>
  /** 包内逻辑地址重定向（经 platform:host.resolveAssetUrl；Platform 不在时原样返回）。 */
  redirect(query: { readonly vpath: string; readonly as: AssetAs; readonly source: AssetSource }): AssetSource
  hash(bytes: Uint8Array): Promise<string>
  /** 仅内部读取既有语言和性能服务；未接入时保留确定的基线环境。 */
  environment?(): VariantEnvironment
  /** 纹理的句柄副本（Q56：每个句柄一份 ImageBitmap；网页为 createImageBitmap(主份)）。 */
  copyTexture(master: unknown): Promise<unknown>
  /** asset:on-invalidate（Q50：载荷 { vpaths }）。 */
  emit(payload: { readonly vpaths: readonly string[] }): void
}

export type AssetErrorReason = 'invalid-vpath' | 'not-found' | 'unsupported' | 'budget' | 'caller-gone' | 'redirect-invalid' | 'invalidated'

export class AssetError extends Error {
  constructor(readonly reason: AssetErrorReason, message: string) {
    super(message)
    this.name = 'AssetError'
  }
}

/** VPath：assets/<命名空间>/<类型>/<路径>（§19.2），且为安全相对路径。 */
export { isVpath }

/** 字符串变体对应的文件（Q57）：在最后一段的扩展名前插入 @v（a.png → a@2x.png）；结果不是合法 VPath 时为 undefined。 */
export function variantPath(vpath: string, variant: string): string | undefined {
  const slash = vpath.lastIndexOf('/')
  const name = vpath.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  const path = `${vpath.slice(0, slash + 1)}${stem}@${variant}${ext}`
  return isVpath(path) ? path : undefined
}

/** asset:resolve-decoding 的默认实现（Q57）。 */
export function defaultDecoding(q: DecodingQuery): DecodingPlan {
  const subset = typeof q.variant === 'object'
  if (subset && q.as !== 'font') throw new AssetError('unsupported', `字体子集只用于 font：${q.vpath}`)
  switch (q.as) {
    case 'texture': return 'image'
    case 'font': return subset ? { producer: 'font-subset' } : 'font'
    case 'stream': return /\.hca$/i.test(q.vpath) ? { producer: 'hca-pcm' } : 'audio'
    default: return q.as
  }
}

/** 规范化变体：字符串原样；{ subset } 的字符去重并按码位排序，缓存键按其摘要（Q57）。 */
function normalizeVariant(vpath: string, variant: unknown): AssetVariant | undefined {
  if (variant === undefined) return undefined
  if (typeof variant === 'string') {
    if (variant === '' || variant.includes('/') || !variantPath(vpath, variant)) throw new AssetError('unsupported', `变体名不合法：${variant}`)
    return variant
  }
  if (typeof variant === 'object' && variant !== null && Object.keys(variant).length === 1 && typeof (variant as { subset?: unknown }).subset === 'string') {
    const chars = [...new Set(Array.from((variant as { subset: string }).subset))].sort((a, b) => a.codePointAt(0)! - b.codePointAt(0)!)
    return Object.freeze({ subset: chars.join('') })
  }
  throw new AssetError('unsupported', `变体须为字符串或 { subset }：${String(variant)}`)
}


const utf8 = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()

type Step =
  | { readonly kind: 'decoder'; readonly name: string; readonly impl: Decoder }
  | { readonly kind: 'producer'; readonly name: string; readonly impl: VariantProducer }

interface AutoSelection extends VariantEnvironment {
  readonly rule: { readonly unit: string; readonly version: string; readonly path: string; readonly sha256: string }
  readonly candidates: readonly string[]
  /** 原文件用 null，避免 JCS 中出现 undefined。 */
  readonly selected: string | null
}

interface PreparedSelection {
  readonly views: readonly SourceLayer[]
  readonly dependencies: readonly string[]
  readonly auto?: Omit<AutoSelection, 'selected'>
}

interface RuleSnapshot {
  readonly rules: ReturnType<typeof parseVariantRules>
  readonly sha256: string
}

/** 只用于①段异步准备期间的重试，不交给消费者。 */
class Replan extends Error {}

interface Plan {
  readonly source: AssetSource
  readonly origin: string
  readonly fetcher: Fetcher
  readonly views: readonly SourceLayer[]
  readonly variant: AssetVariant | undefined
  readonly effectiveVariant: AssetVariant | undefined
  readonly dependencies: readonly string[]
  readonly autoSelection?: AutoSelection
  readonly step: Step
}

/** 缓存里的主份：交付时按形态另做句柄副本。 */
interface Master {
  value: unknown
  /** 解码体积（Q57）。 */
  size: number
  /** font：交给字体解码器的字节，每个句柄重新解码一份 FontFace（Q57）。 */
  font?: { decoder: Decoder; bytes: Uint8Array; ctx: DecodeContext }
  /** font：首份解码结果，交给第一个句柄。 */
  spare?: unknown
}

interface CacheEntry {
  key: string
  vpath: string
  as: AssetAs
  variant: AssetVariant | undefined
  dependencies: readonly string[]
  autoSelection?: AutoSelection
  /** 实际读取的目标包；origin 为重定向前的来源包（契约 ⑤：两者卸载都令其失效）。 */
  unit: string
  origin: string
  /** 产出本条的解码器或生成器；条目被替换即视为过期。 */
  impl: Decoder | VariantProducer
  /** 生成器经 decode 用过的解码器；任一被替换即视为过期（§19.6 解码器版本须进缓存键）。 */
  uses: Array<{ name: string; impl: Decoder }>
  refs: number
  value: Promise<Master>
  master?: Master
  /** 已被失效：加载尚未完成的取用不再交付（契约 ⑥）。 */
  invalidated: boolean
  disposed: boolean
  abort: AbortController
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
  /** 仅合并当前代次的在途规则读取，完成或代次变化即移除，不长期保留第二套元数据缓存。 */
  readonly #ruleReads = new Map<string, Promise<RuleSnapshot>>()
  /** 来源栈／重定向快照代次；异步变体摘要完成后用来拒绝旧计划。 */
  #epoch = 0
  /** 引用归零而按 cache-policy 保留的条目；Map 的插入顺序即由旧到新。 */
  readonly #idle = new Map<string, CacheEntry>()
  readonly #handles = new WeakMap<AssetHandle, HandleRecord>()

  constructor(private readonly deps: PipelineDeps) {}

  /** 外部解析来源或实现生命周期变化时递增代次；进行中的异步计划不可跨变化提交。 */
  touch(): void {
    this.#advanceEpoch()
  }

  /** Asset 实现位或机制发生变化：正在加载和已缓存的结果都不能继续代表旧实现。 */
  invalidateImplementations(): void {
    this.#advanceEpoch()
    this.#invalidate(() => true, new Set([...this.#cache.values()].map((e) => e.vpath)))
  }

  // —— 来源栈（Q45：随 kernel:on-unit-loaded／unloaded 压入与移除） ——

  /** 压入一个资源包；它遮住的已有路径与已缓存路径即失效（Q50）。 */
  pushLayer(unit: string, version: string, paths: readonly string[]): void {
    if (this.#layers.some((l) => l.unit === unit)) return
    this.#advanceEpoch()
    const files = new Set(paths.filter(isVpath))
    const covered = new Set<string>()
    for (const p of files) if (this.#layers.some((l) => l.files.has(p))) covered.add(p)
    for (const e of this.#cache.values()) if (files.has(e.vpath)) covered.add(e.vpath)
    const view: SourceLayer = Object.freeze({ unit, version, has: (p: string) => files.has(p), files: () => [...files].sort() })
    this.#layers.push({ unit, version, files, view })
    // 新包带来某个字符串变体的文件：此前按该变体取用（可能回退到了原文件）的结果一并失效
    const coversVariant = (e: CacheEntry) => e.dependencies.some((path) => files.has(path))
      || (typeof e.variant === 'string' && files.has(variantPath(e.vpath, e.variant) ?? ''))
    for (const e of this.#cache.values()) if (coversVariant(e)) covered.add(e.vpath)
    this.#invalidate((e) => covered.has(e.vpath), covered)
  }

  /** 移除一个资源包；它提供过的全部路径即失效（Q45）。 */
  removeLayer(unit: string): void {
    const i = this.#layers.findIndex((l) => l.unit === unit)
    if (i < 0) return
    this.#advanceEpoch()
    const [layer] = this.#layers.splice(i, 1)
    const affected = new Set(layer!.files)
    const hit = (e: CacheEntry) => e.unit === unit || e.origin === unit || e.autoSelection?.rule.unit === unit
      || e.dependencies.some((path) => layer!.files.has(path))
    for (const e of this.#cache.values()) if (hit(e)) affected.add(e.vpath)
    this.#invalidate(hit, affected)
  }

  /** platform:on-asset-url-change：重定向规则可能已变，保守清空缓存并通知已缓存的路径（契约 ⑤）。 */
  resetRedirects(): void {
    this.#advanceEpoch()
    this.#invalidate(() => true, new Set([...this.#cache.values()].map((e) => e.vpath)))
  }

  // —— 对外服务（§19.9、Q50） ——

  /** 语言服务出现、消失或切换时，使自动选择失效；显式变体与无规则取用保持原状。 */
  resetEnvironment(): void {
    this.#advanceEpoch()
    const paths = new Set([...this.#cache.values()].filter((e) => e.autoSelection !== undefined).map((e) => e.vpath))
    this.#invalidate((e) => e.autoSelection !== undefined, paths)
  }

  async acquire(caller: CallerCtx | undefined, vpath: string, opts: AcquireOptions): Promise<AssetHandle> {
    if (!isVpath(vpath)) throw new AssetError('invalid-vpath', `不是合法的虚拟路径：${String(vpath)}`)
    if (typeof opts !== 'object' || opts === null || !ASSET_AS.includes(opts.as)) throw new AssetError('unsupported', `不支持的交付形态：${String(opts?.as)}`)
    const as = opts.as
    const variant = normalizeVariant(vpath, opts.variant)
    if (variant === undefined) this.#refreshEnvironment()
    // 调用方 effect 结束时自动释放（Q35）；登记在 await 之前，调用方中途卸载也能收回
    const ticket: { handle?: AssetHandle; gone: boolean } = { gone: false }
    const dispose = caller?.effect(() => () => {
      ticket.gone = true
      if (ticket.handle) this.#drop(ticket.handle)
    }, `asset:handle:${vpath}`) as (() => void) | undefined
    try {
      let key: string
      let plan: Plan
      // 字体子集的摘要计算会让出执行权；来源栈或重定向规则可能在这段时间变化。
      // 重新取一次计划，避免在尚未建立 CacheEntry 时把旧快照写入缓存（Q18／§19.5）。
      for (;;) {
        const epoch = this.#epoch
        if (ticket.gone) throw new AssetError('caller-gone', `调用方已结束：${vpath}`)
        try {
          const preparation = this.#prepare(vpath, as, variant)
          const prepared = preparation instanceof Promise ? await preparation : preparation
          if (ticket.gone) throw new AssetError('caller-gone', `调用方已结束：${vpath}`)
          if (epoch !== this.#epoch || (prepared.auto && !this.#sameEnvironment(prepared.auto))) continue
          plan = this.#plan(vpath, as, variant, prepared)
          const pending = this.#key(vpath, as, plan)
          key = typeof pending === 'string' ? pending : await pending
          if (ticket.gone) throw new AssetError('caller-gone', `调用方已结束：${vpath}`)
          if (epoch === this.#epoch && (!plan.autoSelection || this.#sameEnvironment(plan.autoSelection))) break
        } catch (error) {
          if (error instanceof Replan || epoch !== this.#epoch) continue
          throw error
        }
      }
      let entry = this.#cache.get(key)
      if (entry && this.#stale(entry, plan)) {
        this.#discard(entry)
        entry = undefined
      }
      if (!entry) entry = this.#create(key, vpath, as, plan)
      this.#idle.delete(key)
      entry.refs++
      let master: Master
      try {
        master = await entry.value
      } catch (error) {
        this.#unref(entry, true)
        throw error
      }
      // 加载期间发生相关失效：本次结果不交付，由调用方重新取用（契约 ⑥）
      if (this.#entryInvalidated(entry)) {
        this.#unref(entry, true)
        throw new AssetError('invalidated', `读取期间资源已失效，请重新取用：${vpath}`)
      }
      let value: unknown
      try {
        value = await this.#copy(entry, master)
      } catch (error) {
        this.#unref(entry, false)
        throw error
      }
      if (this.#entryInvalidated(entry)) {
        closeValue(as, value)
        this.#unref(entry, true)
        throw new AssetError('invalidated', `读取期间资源已失效，请重新取用：${vpath}`)
      }
      const handle: AssetHandle = Object.freeze({ vpath, as, value })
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

  /** 与取用同一套解析与重定向（契约 ④）：没有来源返回 false；重定向目标不合法照样明确报错。 */
  exists(vpath: string): boolean {
    if (!isVpath(vpath)) return false
    try {
      this.#pick(vpath, 'bytes', undefined)
      return true
    } catch (error) {
      if (error instanceof AssetError && error.reason === 'not-found') return false
      throw error
    }
  }

  list(prefix: string): string[] {
    if (typeof prefix !== 'string' || !prefix.startsWith('assets/')) throw new AssetError('invalid-vpath', `前缀须以 assets/ 开头：${String(prefix)}`)
    const resolver = this.deps.resolver()
    if (!resolver) return []
    return [...new Set(resolver.list(prefix, this.#views()).filter((p) => p.startsWith(prefix) && isVpath(p)))].sort()
  }

  async fingerprint(vpath: string): Promise<string> {
    if (!isVpath(vpath)) throw new AssetError('invalid-vpath', `不是合法的虚拟路径：${String(vpath)}`)
    // 取字节与算摘要期间发生失效（来源栈、重定向、显式失效）：旧摘要不交付，按当前状态重算（复核审计报告 P2-44）
    for (;;) {
      const epoch = this.#epoch
      const { source, fetcher } = this.#pick(vpath, 'bytes', undefined)
      const bytes = await fetcher.fetch(source)
      this.#check(vpath, 'file', bytes.byteLength)
      const digest = await this.deps.hash(bytes)
      if (epoch === this.#epoch) return digest
    }
  }

  /** 显式失效：target 为一个 VPath，或以 / 结尾的前缀；通知命中的已缓存路径（Q50）。 */
  invalidate(target: string): void {
    const prefix = typeof target === 'string' && target.endsWith('/')
    if (typeof target !== 'string' || !target.startsWith('assets/') || (!prefix && !isVpath(target))) {
      throw new AssetError('invalid-vpath', `失效目标须为虚拟路径或以 / 结尾的前缀：${String(target)}`)
    }
    const hit = (p: string) => (prefix ? p.startsWith(target) : p === target)
    const matched = new Set([...this.#cache.values()].filter((e) => hit(e.vpath) || e.dependencies.some(hit)).map((e) => e.vpath))
    // 代次也要递增：还在等摘要、尚未建立缓存条目的取用（字体子集）与 fingerprint 据此重来（复核审计报告 P2-39）
    this.#advanceEpoch()
    this.#invalidate((e) => matched.has(e.vpath), matched)
  }

  // —— 内部 ——

  #advanceEpoch(): void {
    this.#epoch++
    this.#ruleReads.clear()
  }

  #views(): SourceLayer[] {
    return this.#layers.map((l) => l.view).reverse()
  }

  #environment(): VariantEnvironment {
    const value = this.deps.environment?.()
    return Object.freeze({
      language: normalizeLanguage(typeof value?.language === 'string' && value.language ? value.language : 'und'),
      tier: value?.tier === 'low' || value?.tier === 'standard' ? value.tier : 'unknown',
    })
  }

  #sameEnvironment(snapshot: VariantEnvironment): boolean {
    const current = this.#environment()
    return snapshot.language === current.language && snapshot.tier === current.tier
  }

  /** 性能没有订阅：只在新取用与已有异步结果交付前核对，不启动轮询。 */
  #refreshEnvironment(): void {
    const stale = [...this.#cache.values()].filter((e) => e.autoSelection && !this.#sameEnvironment(e.autoSelection))
    if (stale.length === 0) return
    this.#advanceEpoch()
    const entries = new Set(stale)
    this.#invalidate((e) => entries.has(e), new Set(stale.map((e) => e.vpath)))
  }

  #entryInvalidated(entry: CacheEntry): boolean {
    if (!entry.invalidated && entry.autoSelection && !this.#sameEnvironment(entry.autoSelection)) this.#refreshEnvironment()
    return entry.invalidated || entry.abort.signal.aborted
  }

  /** 无规则和显式变体仍同步计划；只有真实存在的旁文件才需要异步读取。 */
  #prepare(vpath: string, as: AssetAs, variant: AssetVariant | undefined): PreparedSelection | Promise<PreparedSelection> {
    const views = this.#views()
    const dependencies = [vpath]
    if (variant !== undefined) {
      if (typeof variant === 'string') dependencies.push(variantPath(vpath, variant)!)
      return { views, dependencies }
    }
    const path = `${vpath}.variants.json`
    dependencies.push(path)
    const layer = views.find((candidate) => candidate.has(path))
    if (!layer) return { views, dependencies }
    const source: AssetSource = Object.freeze({ scheme: 'pack', unit: layer.unit, version: layer.version, path })
    const fetcher = this.deps.fetcher('pack')
    if (!fetcher) throw new AssetError('unsupported', `无法读取自动变体规则：${path}`)
    const environment = this.#environment()
    const epoch = this.#epoch
    const ensureSnapshot = () => {
      if (epoch !== this.#epoch || !this.#sameEnvironment(environment)) throw new Replan()
    }
    return (async () => {
      try {
        const { rules, sha256 } = await this.#readRules(vpath, source, fetcher, epoch)
        ensureSnapshot()
        const candidates = matchingVariants(rules, as, environment)
        dependencies.push(...candidates.map((name) => variantPath(vpath, name)!))
        return {
          views,
          dependencies: Object.freeze(dependencies),
          auto: Object.freeze({ ...environment, candidates, rule: Object.freeze({ unit: source.unit, version: source.version, path, sha256 }) }),
        }
      } catch (error) {
        // 卸包引起的读取失败属于旧快照；若环境未变，完整性／格式／预算错误原样失败。
        ensureSnapshot()
        throw error
      }
    })()
  }

  #readRules(vpath: string, source: AssetSource, fetcher: Fetcher, epoch: number): Promise<RuleSnapshot> {
    const key = sourceIdentity(source)
    const existing = this.#ruleReads.get(key)
    if (existing) return existing
    const pending = (async () => {
      const bytes = await fetcher.fetch(source)
      if (epoch !== this.#epoch) throw new Replan()
      this.#check(source.path, 'file', bytes.byteLength)
      if (bytes.byteLength > VARIANT_RULE_BYTES) throw new AssetError('budget', `自动变体规则超过 64 KiB：${source.path}`)
      let rules: ReturnType<typeof parseVariantRules>
      try {
        rules = parseVariantRules(bytes, (name) => name !== '' && !name.includes('/') && variantPath(vpath, name) !== undefined)
      } catch {
        throw new AssetError('unsupported', `自动变体规则格式不合法：${source.path}`)
      }
      const sha256 = await this.deps.hash(bytes)
      if (epoch !== this.#epoch) throw new Replan()
      return Object.freeze({ rules, sha256 })
    })()
    this.#ruleReads.set(key, pending)
    const forget = () => { if (this.#ruleReads.get(key) === pending) this.#ruleReads.delete(key) }
    void pending.then(forget, forget)
    return pending
  }

  /** ① 段：VPath → 候选来源序列（经 asset:resolve-path 与 asset:resolve-source-order）；views 为本次解析快照。 */
  #sources(vpath: string, as: AssetAs, variant: AssetVariant | undefined, views: readonly SourceLayer[], automatic?: readonly string[]): { sources: AssetSource[]; variants: ReadonlyMap<string, string> } {
    const query: PathQuery = Object.freeze({ vpath, as, variant, layers: Object.freeze([...views]) })
    const variants = new Map<string, string>()
    const found = this.deps.resolvePath.run(query, (q) => {
      const resolver = this.deps.resolver()
      if (!resolver) return []
      if (automatic === undefined || q.variant !== undefined) return resolver.resolve(q)
      const originals = resolver.resolve(q)
      const originalKeys = new Set(originals.map(sourceIdentity))
      const all: AssetSource[] = []
      const seen = new Set<string>()
      const add = (sources: AssetSource[], selected?: string) => {
        for (const source of sources) {
          // 同步 resolver 仍保留显式变体的原文件回落；自动候选先全部排完，再单独加入原文件。
          const key = sourceIdentity(source)
          if (selected !== undefined && (source.path === q.vpath || originalKeys.has(key))) continue
          if (seen.has(key)) continue
          seen.add(key)
          if (selected !== undefined) variants.set(key, selected)
          all.push(source)
        }
      }
      for (const selected of automatic) add(resolver.resolve(Object.freeze({ ...q, variant: selected })), selected)
      add(originals)
      return all
    })
    const sources = this.deps.resolveSourceOrder.run(found.map((s) => Object.freeze({ ...s })), (s) => [...s])
    return { sources, variants }
  }

  /**
   * ① 段末尾：pack 候选经 Platform 重定向（契约 ①②）。目标若有变化，须是本次快照中已装载资源包的文件，
   * 包不在快照、版本不符、路径不合法或文件不存在一律明确报错，不静默改读其他文件（契约 ③）。
   */
  #redirect(vpath: string, as: AssetAs, candidate: AssetSource, views: readonly SourceLayer[]): AssetSource {
    if (candidate.scheme !== 'pack') return candidate
    const target = this.deps.redirect(Object.freeze({ vpath, as, source: candidate }))
    if (target.scheme === 'pack' && target.unit === candidate.unit && target.version === candidate.version && target.path === candidate.path) return candidate
    const layer = views.find((l) => l.unit === target.unit)
    if (target.scheme !== 'pack' || !layer || layer.version !== target.version || !isVpath(target.path) || !layer.has(target.path)) {
      throw new AssetError('redirect-invalid', `重定向目标不在本次解析快照中：${String(target.unit)}@${String(target.version)} ${String(target.path)}`)
    }
    return Object.freeze({ scheme: 'pack', unit: target.unit, version: target.version, path: target.path })
  }

  /** 取第一个有 fetcher 的候选（重定向后）；其后不再回看来源栈（A3）。origin 为重定向前的来源包。 */
  #pick(vpath: string, as: AssetAs, variant: AssetVariant | undefined, prepared?: PreparedSelection): { source: AssetSource; origin: string; fetcher: Fetcher; views: readonly SourceLayer[]; selected: string | undefined } {
    const views = prepared?.views ?? this.#views()
    const { sources, variants } = this.#sources(vpath, as, variant, views, prepared?.auto?.candidates)
    for (const candidate of sources) {
      const source = this.#redirect(vpath, as, candidate, views)
      const fetcher = this.deps.fetcher(source.scheme)
      if (fetcher) {
        const selected = variants.get(sourceIdentity(candidate))
          ?? prepared?.auto?.candidates.find((name) => variantPath(vpath, name) === candidate.path)
        return { source, origin: candidate.unit, fetcher, views, selected }
      }
    }
    throw new AssetError('not-found', `没有来源提供：${vpath}`)
  }

  /** ④ 段的决定（Q57）：解码器名，或 { producer }。 */
  #plan(vpath: string, as: AssetAs, variant: AssetVariant | undefined, prepared: PreparedSelection): Plan {
    const picked = this.#pick(vpath, as, variant, prepared)
    const effectiveVariant = prepared.auto ? picked.selected : variant
    const selection = {
      variant,
      effectiveVariant,
      dependencies: Object.freeze([...new Set([...prepared.dependencies, picked.source.path])]),
      ...(prepared.auto ? { autoSelection: Object.freeze({ ...prepared.auto, selected: picked.selected ?? null }) } : {}),
    }
    const decoding: unknown = this.deps.resolveDecoding.run(Object.freeze({ vpath, as, variant: effectiveVariant, source: picked.source }), defaultDecoding)
    if (typeof decoding === 'string') {
      const impl = this.deps.decoder(decoding)
      if (!impl) throw new AssetError('unsupported', `没有解码器 ${decoding}：${vpath}`)
      return { ...picked, ...selection, step: { kind: 'decoder', name: decoding, impl } }
    }
    const producer = typeof decoding === 'object' && decoding !== null ? (decoding as { producer?: unknown }).producer : undefined
    if (typeof producer === 'string') {
      const impl = this.deps.producer(producer)
      if (!impl) throw new AssetError('unsupported', `没有变体生成器 ${producer}：${vpath}`)
      return { ...picked, ...selection, step: { kind: 'producer', name: producer, impl } }
    }
    throw new AssetError('unsupported', `asset:resolve-decoding 的结果不是解码器名或 { producer }：${vpath}`)
  }

  /**
   * 缓存键 = 来源包身份 + 版本 + 路径 + 变体 + 形态 + 解码器（或生成器）版本（§19.6）。
   * 字体子集与自动规则快照需要摘要；无规则及显式字符串仍同步算出，并发取用合并到同一条目。
   */
  #key(vpath: string, as: AssetAs, plan: Plan): string | Promise<string> {
    const { source, effectiveVariant: variant, step } = plan
    const key = (v: string) => `${source.unit}@${source.version}|${source.path}|${vpath}|${v}|${as}|${step.kind === 'decoder' ? 'd' : 'p'}:${step.name}@${step.impl.version}`
    if (plan.autoSelection) {
      const base = key(variant === undefined ? '-' : `v:${String(variant)}`)
      return this.deps.hash(encoder.encode(canonicalize(plan.autoSelection))).then((digest) => `${base}|auto:${digest}`)
    }
    if (typeof variant === 'object') return this.deps.hash(encoder.encode(variant.subset)).then((digest) => key(`s:${digest}`))
    return key(variant === undefined ? '-' : `v:${variant}`)
  }

  #stale(entry: CacheEntry, plan: Plan): boolean {
    return entry.impl !== plan.step.impl || entry.uses.some((u) => this.deps.decoder(u.name) !== u.impl)
  }

  #create(key: string, vpath: string, as: AssetAs, plan: Plan): CacheEntry {
    const entry: CacheEntry = {
      key, vpath, as, variant: plan.effectiveVariant, unit: plan.source.unit, origin: plan.origin, impl: plan.step.impl, uses: [],
      dependencies: plan.dependencies,
      ...(plan.autoSelection ? { autoSelection: plan.autoSelection } : {}),
      refs: 0, value: Promise.resolve(undefined as never), invalidated: false, disposed: false, abort: new AbortController(),
    }
    entry.value = this.#load(entry, plan)
    this.#cache.set(key, entry)
    return entry
  }

  /** ② 获取 → ③ 校验（完整性由 Kernel 逐次复核；预算由 budget-policy 判定）→ ④ 解码或生成 → 再判解码体积。 */
  async #load(entry: CacheEntry, plan: Plan): Promise<Master> {
    const { vpath, as } = entry
    const ensureActive = () => {
      if (this.#entryInvalidated(entry)) {
        throw new AssetError('invalidated', `读取期间资源已失效，请重新取用：${vpath}`)
      }
    }
    ensureActive()
    const bytes = await plan.fetcher.fetch(plan.source)
    ensureActive()
    this.#check(vpath, 'file', bytes.byteLength)
    const ctx: DecodeContext = Object.freeze({ vpath, as })
    let font: Master['font']
    const decodeWith = async (name: string, decoder: Decoder, input: Uint8Array): Promise<unknown> => {
      ensureActive()
      if (plan.step.kind === 'producer') entry.uses.push({ name, impl: decoder })
      if (as === 'font') font = { decoder, bytes: input.slice(), ctx }
      const decodedValue = await decoder.decode(as === 'font' ? input.slice() : input, ctx)
      if (this.#entryInvalidated(entry)) {
        closeValue(as, decodedValue)
        throw new AssetError('invalidated', `读取期间资源已失效，请重新取用：${vpath}`)
      }
      return decodedValue
    }
    let value: unknown
    if (plan.step.kind === 'decoder') {
      value = await decodeWith(plan.step.name, plan.step.impl, bytes)
    } else {
      let decoded: { value: unknown } | undefined
      const produceCtx: ProduceContext = Object.freeze({
        meta: () => this.#meta(plan),
        decode: async (name: string, input: Uint8Array) => {
          const decoder = typeof name === 'string' ? this.deps.decoder(name) : undefined
          if (!decoder) throw new AssetError('unsupported', `没有解码器 ${String(name)}：${vpath}`)
          if (!(input instanceof Uint8Array)) throw new AssetError('unsupported', `交给解码器的不是字节：${vpath}`)
          const out = await decodeWith(name, decoder, input)
          decoded = { value: out }
          return out
        },
        signal: entry.abort.signal,
      })
      value = await plan.step.impl.produce(Object.freeze({ vpath, as, variant: plan.effectiveVariant, bytes: bytes.slice() }), produceCtx)
      if (this.#entryInvalidated(entry)) {
        closeValue(as, value)
        throw new AssetError('invalidated', `读取期间资源已失效，请重新取用：${vpath}`)
      }
      // 每个句柄要重新解码一份 FontFace，故字体生成器须经 decode 交付（Q57）
      if (as === 'font' && (decoded === undefined || decoded.value !== value)) throw new AssetError('unsupported', `字体生成器须经 decode 交付结果：${vpath}`)
    }
    const master = settle(vpath, as, value, bytes, font)
    try {
      this.#check(vpath, 'decoded', master.size)
    } catch (error) {
      closeValue(as, master.value)
      throw error
    }
    entry.master = master
    return master
  }

  /** 与源文件同一资源包内的 <源文件路径>.meta.json（Q56）。 */
  async #meta(plan: Plan): Promise<unknown> {
    const { source, fetcher, views } = plan
    const path = `${source.path}.meta.json`
    if (source.scheme !== 'pack' || !isVpath(path) || !views.find((l) => l.unit === source.unit)?.has(path)) return undefined
    const bytes = await fetcher.fetch(Object.freeze({ ...source, path }))
    // 元数据也是输入文件：先过单文件预算再解析，超大或恶意的 .meta.json 不能绕过 256 MiB 上限
    this.#check(path, 'file', bytes.byteLength)
    return deepFreeze(JSON.parse(utf8.decode(bytes)) as unknown)
  }

  #check(vpath: string, stage: BudgetStage, size: number): void {
    const over = this.deps.budget()?.check(Object.freeze({ vpath, stage, size }))
    if (over !== undefined) throw new AssetError('budget', `${vpath} 超出预算：${over}`)
  }

  /** 句柄副本（Q50、Q57）。 */
  async #copy(entry: CacheEntry, master: Master): Promise<unknown> {
    if (this.#entryInvalidated(entry)) {
      throw new AssetError('invalidated', `读取期间资源已失效，请重新取用：${entry.vpath}`)
    }
    switch (entry.as) {
      case 'bytes':
        return (master.value as Uint8Array).slice().buffer
      case 'texture':
        return this.deps.copyTexture(master.value)
      case 'stream': {
        const pcm = master.value as Pcm
        return Object.freeze({ sampleRate: pcm.sampleRate, channels: Object.freeze(pcm.channels.map((c) => c.slice())), ...(pcm.loop ? { loop: pcm.loop } : {}) })
      }
      case 'font': {
        if (master.spare !== undefined) {
          const first = master.spare
          master.spare = undefined
          return first
        }
        const f = master.font!
        if (this.#entryInvalidated(entry)) {
          throw new AssetError('invalidated', `读取期间资源已失效，请重新取用：${entry.vpath}`)
        }
        return checkFont(entry.vpath, await f.decoder.decode(f.bytes.slice(), f.ctx))
      }
      default:
        return master.value
    }
  }

  #drop(handle: AssetHandle): void {
    const record = this.#handles.get(handle)
    if (!record || record.released) return
    record.released = true
    try {
      closeValue(handle.as, handle.value)
    } finally {
      // 第三方纹理的 close() 可能抛错；引用计数仍须照常递减，否则缓存条目会被一直钉住
      this.#unref(record.entry, false)
    }
  }

  /** 引用归零：按 cache-policy 保留进空闲表并按其 evict 丢弃（Q57）；不保留或失败的条目即回收。 */
  #unref(entry: CacheEntry, failed: boolean): void {
    entry.refs--
    if (entry.refs > 0) return
    if (this.#cache.get(entry.key) !== entry) return this.#dispose(entry)
    const size = entry.master?.size
    const policy = this.deps.cache()
    if (!failed && !entry.invalidated && size !== undefined && policy) {
      const item: CacheItem = Object.freeze({ key: entry.key, vpath: entry.vpath, size })
      let keep = false
      try {
        keep = policy.retain(item) === true
      } catch {
        keep = false
      }
      if (keep) {
        this.#idle.set(entry.key, entry)
        let drop: readonly string[] = [entry.key]
        try {
          const out = policy.evict(Object.freeze([...this.#idle.values()].map((e) => Object.freeze({ key: e.key, vpath: e.vpath, size: e.master!.size }))))
          drop = Array.isArray(out) ? out : []
        } catch {
          // 策略出错时只丢掉本条，不让空闲表无界增长
        }
        for (const k of drop) {
          const e = this.#idle.get(k)
          if (e) this.#discard(e)
        }
        return
      }
    }
    this.#cache.delete(entry.key)
    this.#dispose(entry)
  }

  /** 移出缓存并标记失效；无人引用即回收主份。 */
  #discard(entry: CacheEntry): void {
    this.#idle.delete(entry.key)
    if (this.#cache.get(entry.key) === entry) this.#cache.delete(entry.key)
    entry.invalidated = true
    entry.abort.abort()
    if (entry.refs === 0) this.#dispose(entry)
  }

  /** 回收主份（纹理 close()，Q57）；加载未完成的等它结束再回收。 */
  #dispose(entry: CacheEntry): void {
    if (entry.disposed) return
    entry.disposed = true
    entry.abort.abort()
    entry.value.then((m) => closeValue(entry.as, m.value), () => undefined)
  }

  #invalidate(hit: (e: CacheEntry) => boolean, vpaths: ReadonlySet<string>): void {
    for (const e of [...this.#cache.values()]) if (hit(e)) this.#discard(e)
    if (vpaths.size > 0) this.deps.emit(Object.freeze({ vpaths: Object.freeze([...vpaths].sort()) }))
  }
}

function sourceIdentity(source: AssetSource): string {
  return JSON.stringify([source.scheme, source.unit, source.version, source.path])
}

function closeValue(as: AssetAs, value: unknown): void {
  if (as === 'texture' && typeof value === 'object' && value !== null && typeof (value as { close?: unknown }).close === 'function') {
    try {
      (value as { close(): void }).close()
    } catch {
      // 关闭只是尽力而为：平台的 ImageBitmap 拒绝 close() 时，也不能让缓存计数出错
    }
  }
}

function checkFont(vpath: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || typeof (value as { family?: unknown }).family !== 'string') {
    throw new AssetError('unsupported', `解码结果不是字体：${vpath}`)
  }
  return value
}

function checkPcm(vpath: string, value: unknown): Pcm {
  const pcm = value as Partial<Pcm> | null
  const channels = pcm?.channels
  const ok = typeof pcm === 'object' && pcm !== null
    && typeof pcm.sampleRate === 'number' && pcm.sampleRate > 0 && Number.isFinite(pcm.sampleRate)
    && Array.isArray(channels) && channels.length > 0 && channels.every((c) => c instanceof Float32Array && c.length === channels[0]!.length)
  if (!ok) throw new AssetError('unsupported', `解码结果不是 PCM：${vpath}`)
  const length = channels![0]!.length
  const loop = pcm!.loop
  if (loop !== undefined && !(Number.isInteger(loop.start) && Number.isInteger(loop.end) && loop.start >= 0 && loop.start < loop.end && loop.end <= length)) {
    throw new AssetError('unsupported', `PCM 循环点不合法：${vpath}`)
  }
  return Object.freeze({
    sampleRate: pcm!.sampleRate!,
    channels: Object.freeze([...channels!]),
    ...(loop ? { loop: Object.freeze({ start: loop.start, end: loop.end }) } : {}),
  })
}

/** 校验解码结果并计量解码体积（Q57：纹理 宽×高×4、PCM 各声道字节之和、字节按长度、其余按文件字节）。 */
function settle(vpath: string, as: AssetAs, value: unknown, file: Uint8Array, font: Master['font']): Master {
  switch (as) {
    case 'bytes': {
      const bytes = value instanceof Uint8Array ? value.slice() : value instanceof ArrayBuffer ? new Uint8Array(value.slice(0)) : undefined
      if (!bytes) throw new AssetError('unsupported', `解码结果不是字节：${vpath}`)
      return { value: bytes, size: bytes.byteLength }
    }
    case 'text':
      if (typeof value !== 'string') throw new AssetError('unsupported', `解码结果不是文本：${vpath}`)
      return { value, size: file.byteLength }
    case 'json':
      return { value: deepFreeze(value), size: file.byteLength }
    case 'texture': {
      const t = value as { width?: unknown; height?: unknown } | null
      const width = t?.width
      const height = t?.height
      if (typeof t !== 'object' || t === null || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
        || (width as number) <= 0 || (height as number) <= 0 || !Number.isSafeInteger((width as number) * (height as number) * 4)) {
        closeValue(as, value)
        throw new AssetError('unsupported', `解码结果不是纹理：${vpath}`)
      }
      return { value, size: (t.width as number) * (t.height as number) * 4 }
    }
    case 'stream': {
      const pcm = checkPcm(vpath, value)
      return { value: pcm, size: pcm.channels.reduce((n, c) => n + c.byteLength, 0) }
    }
    case 'font':
      if (!font) throw new AssetError('unsupported', `字体须经解码器交付：${vpath}`)
      return { value: undefined, size: file.byteLength, font, spare: checkFont(vpath, value) }
  }
}
