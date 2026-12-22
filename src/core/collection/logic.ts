// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Collection 的读取、解锁、任务与购买（Q114、Q122）：长期状态只写显式旗标，全部检查通过才提交。
import { evaluateCondition } from '../../shared/conditions'
import type { FlagOp, FlagValue } from '../../shared/ir'
import type { ArchiveEntry, Price, ProductData, QuestDefinition, QuestRewardItem, QuestState } from './data'
import { validatePrice, validateQuestRewards } from './data'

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
  readonly rewards?: readonly QuestRewardItem[]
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
  /** 按数据条目所属单元校验旗标写入命名空间所有权（防止跨包数据写他包旗标）。 */
  entryOwner?(id: string): string | undefined
  questOwner?(id: string): string | undefined
  productOwner?(id: string): string | undefined
  unitOwnsNamespace?(unitId: string, namespace: string): boolean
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
const own = (deps: CollectionLogicDeps, flags: readonly string[], ownerUnitId?: string): void => {
  const owners = deps.owners()
  for (const flag of flags) {
    const ns = namespace(flag)
    if (!owners.has(ns)) throw new Error(`旗标命名空间没有已装载的所有者：${ns}`)
    if (ownerUnitId !== undefined && deps.unitOwnsNamespace && !deps.unitOwnsNamespace(ownerUnitId, ns)) {
      throw new Error(`数据条目所属单元 ${ownerUnitId} 未声明旗标命名空间：${ns}`)
    }
  }
}
const write = (deps: CollectionLogicDeps, flags: { get(name: string): FlagValue | undefined; apply(op: FlagOp): void }, ops: readonly FlagOp[], ownerUnitId?: string): void => {
  const names = ops.map((op) => op.flag)
  if (new Set(names).size !== names.length) throw new Error('一次操作的写入旗标必须互不相同')
  own(deps, names, ownerUnitId)
  for (const op of ops) flags.apply(op)
}
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
function sameJsonValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => (i in a) === (i in b) && sameJsonValue(v, b[i]))
  }
  const objA = a as Record<string, unknown>
  const objB = b as Record<string, unknown>
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined)
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined)
  if (keysA.length !== keysB.length) return false
  return keysA.every((k) => keysB.includes(k) && sameJsonValue(objA[k], objB[k]))
}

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
      write(deps, service, [{ flag: entry.unlocked, op: 'set', value: true }], deps.entryOwner?.(id))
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
  const reservedQuestFlags = (): Set<string> => {
    const reserved = new Set<string>()
    for (const otherId of deps.quests.ids()) {
      const def = deps.quests.get(otherId)
      if (!def) continue
      reserved.add(def.state)
      if (def.tracking !== undefined) reserved.add(def.tracking)
    }
    return reserved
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
    return {
      id,
      title: structuredClone(definition.title),
      ...(definition.description === undefined ? {} : { description: structuredClone(definition.description) }),
      ...(definition.rewards === undefined ? {} : { rewards: structuredClone(definition.rewards) }),
      state,
      eligible: result.eligible,
    }
  }
  let questMutating = false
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
      // 内置追踪实现只读任务 ID；仅在外部自定义实现时再额外深拷贝一次，避免重复 O(Q) 深拷贝（H-18）
      const selected = tracker === builtinTracker
        ? (current !== undefined && views.some((entry) => entry.id === current) ? current : undefined)
        : tracker.select({ quests: views.map((entry) => structuredClone({ ...entry, tracked: false })), ...(current === undefined ? {} : { current }) })
      if (selected !== undefined && !views.some((entry) => entry.id === selected)) throw new Error('追踪实现输出了不存在的任务')
      return views.map((entry) => ({ ...entry, tracked: entry.id === selected }))
    },
    read(id: string): QuestView {
      const tracker = deps.tracker()
      if (!tracker) throw new Error('没有可用的任务追踪实现')
      if (tracker === builtinTracker) {
        const tracking = resolveTrackingFlag()
        const entry = view(id, () => tracking)
        const current = tracking === undefined ? undefined : flags().get(tracking)
        if (current !== undefined && typeof current !== 'string') throw new Error('任务追踪旗标须为字符串')
        return { ...entry, tracked: current === id }
      }
      const found = quests.list().find((entry) => entry.id === id)
      if (!found) throw new Error(`任务不存在：${id}`)
      return found
    },
    complete(id: string): QuestView {
      if (questMutating) throw new Error('任务写入进行中，禁止重入调用任务服务')
      questMutating = true
      try {
        const current = view(id)
        if (current.state !== 'pending') return quests.read(id)
        if (!current.eligible) throw new Error(`任务条件尚未满足：${id}`)
        write(deps, flags(), [{ flag: deps.quests.get(id)!.state, op: 'set', value: 'completed' }], deps.questOwner?.(id))
        deps.completed(id)
        return quests.read(id)
      } finally {
        questMutating = false
      }
    },
    claim(id: string): QuestView {
      if (questMutating) throw new Error('任务写入进行中，禁止重入调用任务服务')
      questMutating = true
      try {
        const initialDef = deps.quests.get(id)
        if (!initialDef) throw new Error(`任务不存在：${id}`)
        const service = flags()
        const readState = (flag: string): QuestState => {
          const raw = service.get(flag) ?? 'pending'
          if (raw !== 'pending' && raw !== 'completed' && raw !== 'claimed') {
            throw new Error(`任务状态旗标 ${flag} 的值不合法：${String(raw)}`)
          }
          return raw
        }
        const initialState = readState(initialDef.state)
        const initialRewards = initialDef.rewards === undefined ? undefined : structuredClone(initialDef.rewards)
        const prepareCommit = () => {
          const ops: FlagOp[] = []
          const rawBalances: Array<FlagValue | undefined> = []
          const writeFlags: string[] = []
          if (initialRewards !== undefined) {
            const rewardProblem = validateQuestRewards(initialRewards, [initialDef.state, initialDef.tracking])
            if (rewardProblem) throw new Error(rewardProblem)
            const reserved = reservedQuestFlags()
            for (const item of initialRewards) {
              if (reserved.has(item.flag)) throw new Error(`任务奖励旗标与任务状态或追踪旗标冲突：${item.flag}`)
              const raw = service.get(item.flag)
              const balance = count(raw, `任务奖励旗标 ${item.flag}`)
              const next = balance + item.count
              if (!Number.isSafeInteger(next)) throw new Error(`任务奖励数量超出可精确表示的范围：${item.flag}`)
              rawBalances.push(raw)
              writeFlags.push(item.flag)
              ops.push({ flag: item.flag, op: 'set', value: next })
            }
          }
          writeFlags.push(initialDef.state)
          ops.push({ flag: initialDef.state, op: 'set', value: 'claimed' })
          if (new Set(writeFlags).size !== writeFlags.length) throw new Error('一次操作的写入旗标必须互不相同')
          own(deps, writeFlags, deps.questOwner?.(id))
          return { ops, rawBalances }
        }
        const planned = initialState === 'completed' ? prepareCommit() : undefined
        // 写入前获取预检 QuestView（完成机制与追踪实现坏值或异常均在第一次写入前拒绝）
        const preView = quests.read(id)
        const currentDef = deps.quests.get(id)
        if (!currentDef || !sameJsonValue(currentDef, initialDef)) {
          throw new Error(`任务定义在领取预检期间发生变化：${id}`)
        }
        const currentState = readState(initialDef.state)
        if (currentState !== initialState) {
          throw new Error(`任务状态在领取预检期间发生变化：${id}`)
        }
        if (initialState === 'claimed') return preView
        if (initialState !== 'completed') throw new Error(`任务尚未完成，不能领取：${id}`)
        // 视图扩展完成后重核依赖：奖励余额、跨任务冲突与所有者不得在预检期间被外部修改
        const rechecked = prepareCommit()
        if (
          !planned
          || rechecked.rawBalances.length !== planned.rawBalances.length
          || rechecked.rawBalances.some((value, index) => !Object.is(value, planned.rawBalances[index]))
        ) {
          throw new Error(`任务奖励余额在领取预检期间发生变化：${id}`)
        }
        write(deps, service, planned.ops, deps.questOwner?.(id))
        return {
          id: preView.id,
          title: structuredClone(preView.title),
          ...(preView.description === undefined ? {} : { description: structuredClone(preView.description) }),
          ...(initialRewards === undefined ? {} : { rewards: structuredClone(initialRewards) }),
          state: 'claimed',
          eligible: preView.eligible,
          tracked: preView.tracked,
        }
      } finally {
        questMutating = false
      }
    },
    track(id: string): QuestView {
      if (questMutating) throw new Error('任务写入进行中，禁止重入调用任务服务')
      questMutating = true
      try {
        const definition = deps.quests.get(id)
        if (!definition) throw new Error(`任务不存在：${id}`)
        if (!definition.tracking) throw new Error(`任务不支持追踪：${id}`)
        write(deps, flags(), [{ flag: definition.tracking, op: 'set', value: id }], deps.questOwner?.(id))
        return quests.read(id)
      } finally {
        questMutating = false
      }
    },
  })
  const product = (id: string): ProductView => {
    const definition = deps.products.get(id)
    if (!definition) throw new Error(`商品不存在：${id}`)
    const service = flags()
    return { id, name: structuredClone(definition.name), ...(definition.description === undefined ? {} : { description: structuredClone(definition.description) }), price: structuredClone(definition.price), owned: count(service.get(definition.grant), `交付旗标 ${definition.grant}`), ...(definition.stock === undefined ? {} : { remaining: count(service.get(definition.stock), `余量旗标 ${definition.stock}`) }) }
  }
  let shopMutating = false
  const shop = Object.freeze({
    list: (): ProductView[] => deps.products.ids().map((id) => product(id)),
    read: (id: string): ProductView => product(id),
    purchase(id: string): PurchaseResult {
      if (shopMutating) throw new Error('商店交易进行中，禁止重入调用商店服务')
      shopMutating = true
      try {
        const current = product(id)
        const initialDef = deps.products.get(id)!
        const service = flags()
        const resolved = deps.resolvePrice({ product: id, price: structuredClone(current.price) })
        const price = object(resolved) ? resolved.price : undefined
        const problem = validatePrice(price, '价格机制输出')
        if (problem) throw new Error(problem)
        // 价格机制执行完毕后重核商品定义、余量、货币与持有数，防止钩子期间状态漂移（H-10）
        const definition = deps.products.get(id)
        if (!definition || !sameJsonValue(definition, initialDef)) {
          throw new Error(`商品定义在价格结算期间发生变化：${id}`)
        }
        const remainingNow = definition.stock === undefined
          ? undefined
          : count(service.get(definition.stock), `余量旗标 ${definition.stock}`)
        if (definition.stock !== undefined && remainingNow === 0) throw new Error(`商品已售罄：${id}`)
        const ops: FlagOp[] = []
        for (const entry of price as readonly Price[]) {
          const balance = count(service.get(entry.flag), `货币旗标 ${entry.flag}`)
          if (balance < entry.count) throw new Error(`货币不足：${entry.flag} 需要 ${entry.count}，持有 ${balance}`)
          ops.push({ flag: entry.flag, op: 'set', value: balance - entry.count })
        }
        const owned = count(service.get(definition.grant), `交付旗标 ${definition.grant}`)
        if (!Number.isSafeInteger(owned + 1)) throw new Error('交付数量超出可精确表示的范围')
        if (definition.stock !== undefined) ops.push({ flag: definition.stock, op: 'set', value: remainingNow! - 1 })
        ops.push({ flag: definition.grant, op: 'set', value: owned + 1 })
        write(deps, service, ops, deps.productOwner?.(id))
        const result: PurchaseResult = { product: id, price: structuredClone(price as readonly Price[]), ...(definition.stock === undefined ? {} : { remaining: remainingNow! - 1 }), granted: 1 }
        deps.purchased(result)
        return structuredClone(result)
      } finally {
        shopMutating = false
      }
    },
  })
  return { gallery, quests, shop }
}
