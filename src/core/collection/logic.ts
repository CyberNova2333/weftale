// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Collection 的读取、解锁、任务与购买（Q114）：长期状态只写显式旗标，全部检查通过才提交。
import { evaluateCondition } from '../../shared/conditions'
import type { FlagOp, FlagValue } from '../../shared/ir'
import type { ArchiveEntry, Price, ProductData, QuestDefinition, QuestState } from './data'
import { validatePrice } from './data'

export interface ArchiveView {
  readonly id: string
  readonly title: ArchiveEntry['title']
  readonly description?: ArchiveEntry['description']
  readonly presentation?: string
  readonly unlocked: boolean
  readonly available: boolean
}
export interface QuestView {
  readonly id: string
  readonly title: QuestDefinition['title']
  readonly description?: QuestDefinition['description']
  readonly state: QuestState
  readonly eligible: boolean
  readonly tracked: boolean
}
export interface ProductView {
  readonly id: string
  readonly name: ProductData['name']
  readonly description?: ProductData['description']
  readonly price: readonly Price[]
  readonly owned: number
  readonly remaining?: number
}
export interface PurchaseResult {
  readonly product: string
  readonly price: readonly Price[]
  readonly remaining?: number
  readonly granted: 1
}
export interface GalleryLayout {
  layout(input: { width: number; count: number }): { columns: number }
}
export interface QuestTracker {
  select(input: { quests: readonly QuestView[]; current?: string }): string | undefined
}
export interface CollectionLogicDeps {
  entries: { ids(): string[]; get(id: string): ArchiveEntry | undefined }
  quests: { ids(): string[]; get(id: string): QuestDefinition | undefined }
  products: { ids(): string[]; get(id: string): ProductData | undefined }
  flags(): { get(name: string): FlagValue | undefined; apply(op: FlagOp): void } | undefined
  owners(): ReadonlySet<string>
  resolveCompletion(input: { quest: string; state: QuestState; when: QuestDefinition['when'] }): unknown
  resolvePrice(input: { product: string; price: readonly Price[] }): unknown
  completed(quest: string): void
  purchased(payload: PurchaseResult): void
  tracker(): QuestTracker | undefined
}

const namespace = (flag: string) => flag.slice(0, flag.indexOf(':'))
const count = (value: FlagValue | undefined, label: string): number => {
  if (value === undefined) return 0
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} 须为非负安全整数`)
  return value as number
}
const own = (deps: CollectionLogicDeps, flags: readonly string[]): void => {
  const owners = deps.owners()
  for (const flag of flags) if (!owners.has(namespace(flag))) throw new Error(`旗标命名空间没有已装载的所有者：${namespace(flag)}`)
}
const write = (deps: CollectionLogicDeps, flags: { get(name: string): FlagValue | undefined; apply(op: FlagOp): void }, ops: readonly FlagOp[]): void => {
  const names = ops.map((op) => op.flag)
  if (new Set(names).size !== names.length) throw new Error('一次操作的写入旗标必须互不相同')
  own(deps, names)
  for (const op of ops) flags.apply(op)
}
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export const builtinLayout: GalleryLayout = Object.freeze({
  layout({ width, count }: { width: number; count: number }) {
    if (!Number.isFinite(width) || width < 0 || !Number.isSafeInteger(count) || count < 0) throw new Error('布局输入须为非负宽度与条目数')
    return { columns: count === 0 ? 1 : Math.max(1, Math.min(count, Math.floor(width / 240))) }
  },
})
export const builtinTracker: QuestTracker = Object.freeze({
  select({ quests, current }: { quests: readonly QuestView[]; current?: string }) { return current !== undefined && quests.some((quest) => quest.id === current) ? current : undefined },
})

export function createCollectionLogic(deps: CollectionLogicDeps) {
  const flags = () => {
    const service = deps.flags()
    if (!service) throw new Error('旗标服务不可用，不能读写集合进度')
    return service
  }
  const gallery = Object.freeze({
    list(): ArchiveView[] {
      const service = flags()
      return deps.entries.ids().map((id) => {
        const entry = deps.entries.get(id)
        if (!entry) throw new Error(`图鉴条目不存在：${id}`)
        const unlocked = service.get(entry.unlocked)
        if (unlocked !== undefined && typeof unlocked !== 'boolean') throw new Error(`图鉴解锁旗标 ${entry.unlocked} 须为布尔值`)
        return { id, title: structuredClone(entry.title), ...(entry.description === undefined ? {} : { description: structuredClone(entry.description) }), ...(entry.presentation === undefined ? {} : { presentation: entry.presentation }), unlocked: unlocked === true, available: unlocked === true || (entry.when !== undefined && evaluateCondition(entry.when, service)) }
      })
    },
    unlock(id: string): { id: string; unlocked: true; changed: boolean } {
      const service = flags()
      const entry = deps.entries.get(id)
      if (!entry) throw new Error(`图鉴条目不存在：${id}`)
      const unlocked = service.get(entry.unlocked)
      if (unlocked === true) return { id, unlocked: true, changed: false }
      if (unlocked !== undefined && typeof unlocked !== 'boolean') throw new Error(`图鉴解锁旗标 ${entry.unlocked} 须为布尔值`)
      if (entry.when !== undefined && !evaluateCondition(entry.when, service)) throw new Error(`图鉴条目尚不可解锁：${id}`)
      write(deps, service, [{ flag: entry.unlocked, op: 'set', value: true }])
      return { id, unlocked: true, changed: true }
    },
  })
  const resolveTrackingFlag = (): string | undefined => {
    let tracking: string | undefined
    for (const other of deps.quests.ids()) {
      const candidate = deps.quests.get(other)?.tracking
      if (candidate !== undefined && tracking !== undefined && candidate !== tracking) throw new Error('任务追踪旗标必须一致')
      tracking = candidate ?? tracking
    }
    return tracking
  }
  const view = (id: string, resolvedTracking?: () => string | undefined): Omit<QuestView, 'tracked'> => {
    const definition = deps.quests.get(id)
    if (!definition) throw new Error(`任务不存在：${id}`)
    const service = flags()
    const state = service.get(definition.state) ?? 'pending'
    if (state !== 'pending' && state !== 'completed' && state !== 'claimed') throw new Error(`任务状态旗标 ${definition.state} 的值不合法：${String(state)}`)
    const result = deps.resolveCompletion({ quest: id, state, when: structuredClone(definition.when) })
    if (!object(result) || typeof result.eligible !== 'boolean') throw new Error('任务完成机制输出的 eligible 须为布尔值')
    const tracking = resolvedTracking ? resolvedTracking() : resolveTrackingFlag()
    const current = tracking === undefined ? undefined : service.get(tracking)
    if (current !== undefined && typeof current !== 'string') throw new Error(`任务追踪旗标 ${tracking} 须为字符串`)
    return { id, title: structuredClone(definition.title), ...(definition.description === undefined ? {} : { description: structuredClone(definition.description) }), state, eligible: result.eligible }
  }
  const quests = Object.freeze({
    list: (): QuestView[] => {
      let cachedTracking: { done: boolean; value: string | undefined } | undefined
      const resolveOnce = () => {
        if (!cachedTracking) cachedTracking = { done: true, value: resolveTrackingFlag() }
        return cachedTracking.value
      }
      const views = deps.quests.ids().map((id) => view(id, resolveOnce))
      const tracking = resolveOnce()
      const current = tracking === undefined ? undefined : flags().get(tracking)
      if (current !== undefined && typeof current !== 'string') throw new Error('任务追踪旗标须为字符串')
      const tracker = deps.tracker()
      if (!tracker) throw new Error('没有可用的任务追踪实现')
      const selected = tracker.select({ quests: views.map((entry) => ({ ...entry, tracked: false })), ...(current === undefined ? {} : { current }) })
      if (selected !== undefined && !views.some((entry) => entry.id === selected)) throw new Error('追踪实现输出了不存在的任务')
      return views.map((entry) => ({ ...entry, tracked: entry.id === selected }))
    },
    read(id: string): QuestView {
      const found = quests.list().find((entry) => entry.id === id)
      if (!found) throw new Error(`任务不存在：${id}`)
      return found
    },
    complete(id: string): QuestView {
      const current = view(id)
      if (current.state !== 'pending') return quests.read(id)
      if (!current.eligible) throw new Error(`任务条件尚未满足：${id}`)
      write(deps, flags(), [{ flag: deps.quests.get(id)!.state, op: 'set', value: 'completed' }])
      deps.completed(id)
      return quests.read(id)
    },
    claim(id: string): QuestView {
      const current = view(id)
      if (current.state === 'claimed') return quests.read(id)
      if (current.state !== 'completed') throw new Error(`任务尚未完成，不能领取：${id}`)
      write(deps, flags(), [{ flag: deps.quests.get(id)!.state, op: 'set', value: 'claimed' }])
      return quests.read(id)
    },
    track(id: string): QuestView {
      const definition = deps.quests.get(id)
      if (!definition) throw new Error(`任务不存在：${id}`)
      if (!definition.tracking) throw new Error(`任务不支持追踪：${id}`)
      write(deps, flags(), [{ flag: definition.tracking, op: 'set', value: id }])
      return quests.read(id)
    },
  })
  const product = (id: string): ProductView => {
    const definition = deps.products.get(id)
    if (!definition) throw new Error(`商品不存在：${id}`)
    const service = flags()
    return { id, name: structuredClone(definition.name), ...(definition.description === undefined ? {} : { description: structuredClone(definition.description) }), price: structuredClone(definition.price), owned: count(service.get(definition.grant), `交付旗标 ${definition.grant}`), ...(definition.stock === undefined ? {} : { remaining: count(service.get(definition.stock), `余量旗标 ${definition.stock}`) }) }
  }
  const shop = Object.freeze({
    list: (): ProductView[] => deps.products.ids().map((id) => product(id)),
    read: (id: string): ProductView => product(id),
    purchase(id: string): PurchaseResult {
      const current = product(id)
      const definition = deps.products.get(id)!
      const service = flags()
      const resolved = deps.resolvePrice({ product: id, price: structuredClone(current.price) })
      const price = object(resolved) ? resolved.price : undefined
      const problem = validatePrice(price, '价格机制输出')
      if (problem) throw new Error(problem)
      const ops: FlagOp[] = []
      for (const entry of price as readonly Price[]) {
        const balance = count(service.get(entry.flag), `货币旗标 ${entry.flag}`)
        if (balance < entry.count) throw new Error(`货币不足：${entry.flag} 需要 ${entry.count}，持有 ${balance}`)
        ops.push({ flag: entry.flag, op: 'set', value: balance - entry.count })
      }
      if (definition.stock !== undefined && current.remaining === 0) throw new Error(`商品已售罄：${id}`)
      const owned = count(service.get(definition.grant), `交付旗标 ${definition.grant}`)
      if (!Number.isSafeInteger(owned + 1)) throw new Error('交付数量超出可精确表示的范围')
      if (definition.stock !== undefined) ops.push({ flag: definition.stock, op: 'set', value: current.remaining! - 1 })
      ops.push({ flag: definition.grant, op: 'set', value: owned + 1 })
      write(deps, service, ops)
      const result: PurchaseResult = { product: id, price: structuredClone(price as readonly Price[]), ...(definition.stock === undefined ? {} : { remaining: current.remaining! - 1 }), granted: 1 }
      deps.purchased(result)
      return structuredClone(result)
    },
  })
  return { gallery, quests, shop }
}
