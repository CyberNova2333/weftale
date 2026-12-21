// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Explore 会话逻辑（Q112）：地图、节点与库存不接入 Save；动作经机制解析后才执行。
import { evaluateCondition } from '../../shared/conditions'
import type { FlagOp, FlagValue } from '../../shared/ir'
import type { ExploreAction, HotspotData, MapData, MapNodeData, PresentationData } from './data'
import { validateAction, validateMap } from './data'

export interface MapSnapshot { readonly map: string; readonly node: string }
export interface MapActivation { readonly action: ExploreAction; readonly applied: boolean }
export interface HotspotResolution { readonly enabled: boolean; readonly action: ExploreAction }
export interface TriggerResolution { readonly action: ExploreAction }
export interface HotspotNotice { readonly map: string; readonly node: string; readonly hotspot: string; readonly action: ExploreAction }
export interface ItemNotice { readonly item: string; readonly remaining: number; readonly action: ExploreAction }
export interface ItemCount { readonly item: string; readonly count: number }

export interface MapLogic {
  open(map: string, at?: string): MapSnapshot
  close(): void
  snapshot(): MapSnapshot | undefined
  activate(hotspot: string): MapActivation
  path(to: string): string[]
}

export interface ExploreItems {
  list(): ItemCount[]
  grant(item: string, count?: number): number
  use(item: string): ExploreAction
  reset(): void
}

export interface Pathfinder {
  find(map: MapData, from: string, to: string): string[]
}

interface EntrySource<T> { get(id: string): T | undefined }
interface Flags {
  get(name: string): FlagValue | undefined
  apply(op: FlagOp): void
}

export interface ExploreLogicDeps {
  maps: EntrySource<MapData>
  presentations: EntrySource<PresentationData>
  items: EntrySource<import('./data').ItemData>
  flags(): Flags | undefined
  mapOwner?(id: string): string | undefined
  itemOwner?(id: string): string | undefined
  assertFlagOwner?(ownerUnitId: string, flag: string): void
  resolveHotspot(input: { map: string; node: string; hotspot: string; when?: HotspotData['when']; action: ExploreAction }): unknown
  resolveTrigger(input: { item: string; remaining: number; action: ExploreAction }): unknown
  pathfinder(): Pathfinder | undefined
  hotspotEntered(payload: HotspotNotice): void
  itemUsed(payload: ItemNotice): void
}

export function findPath(map: MapData, from: string, to: string): string[] {
  if (!Object.hasOwn(map.nodes, from) || !Object.hasOwn(map.nodes, to)) return []
  if (from === to) return [from]
  const previous = new Map<string, string>([[from, '']])
  const queue = [from]
  for (let index = 0; index < queue.length && !previous.has(to); index++) {
    const at = queue[index]!
    for (const hotspot of map.nodes[at]?.hotspots ?? []) {
      if (hotspot.action.type !== 'move') continue
      const next = hotspot.action.node
      if (previous.has(next)) continue
      previous.set(next, at)
      queue.push(next)
      if (next === to) break
    }
  }
  if (!previous.has(to)) return []
  const path = [to]
  for (let at = previous.get(to)!; at; at = previous.get(at)!) path.unshift(at)
  return path
}

function checkedAction(value: unknown): ExploreAction {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('机制输出须为对象')
  const action = (value as { action?: unknown }).action
  const problem = validateAction(action)
  if (problem) throw new Error(`机制输出的动作不合格：${problem}`)
  return structuredClone(action) as ExploreAction
}

export function createExploreLogic(deps: ExploreLogicDeps): { map: MapLogic; items: ExploreItems } {
  let session: MapSnapshot | undefined
  const inventory = new Map<string, number>()
  const snapshot = (): MapSnapshot | undefined => session ? { ...session } : undefined
  const data = (id: string): MapData => {
    const map = deps.maps.get(id)
    if (!map) throw new Error(`地图不存在：${id}`)
    const problem = validateMap(map)
    if (problem) throw new Error(`地图 ${id} 不合格：${problem}`)
    return map
  }
  const node = (map: MapData, at: string): MapNodeData => {
    const current = map.nodes[at]
    if (!current) throw new Error(`地图节点不存在：${at}`)
    const presentation = deps.presentations.get(current.presentation)
    if (!presentation) throw new Error(`地图表现条目不存在：${current.presentation}`)
    if (presentation.background === undefined) throw new Error(`地图表现缺少背景：${current.presentation}`)
    for (const hotspot of current.hotspots ?? []) {
      if (presentation.hotspots?.[hotspot.id] === undefined) throw new Error(`地图表现缺少热区 ${hotspot.id} 的几何：${current.presentation}`)
    }
    return current
  }
  const current = (): { at: MapSnapshot; map: MapData; node: MapNodeData } => {
    if (!session) throw new Error('尚未打开地图')
    const map = data(session.map)
    return { at: session, map, node: node(map, session.node) }
  }
  const perform = (action: ExploreAction, ownerUnitId?: string): void => {
    if (action.type === 'flags') {
      const flags = deps.flags()
      if (!flags) throw new Error('旗标服务不可用，不能执行地图或道具动作')
      if (ownerUnitId !== undefined && deps.assertFlagOwner) {
        for (const op of action.ops) deps.assertFlagOwner(ownerUnitId, op.flag)
      }
      for (const op of action.ops) flags.apply(structuredClone(op))
    } else if (action.type === 'move') {
      const active = current()
      node(active.map, action.node)
      session = { map: active.at.map, node: action.node }
    }
  }
  const mapService: MapLogic = Object.freeze({
    open(id: string, at?: string) {
      const map = data(id)
      const selected = at ?? map.start
      node(map, selected)
      session = { map: id, node: selected }
      return { ...session }
    },
    close() { session = undefined },
    snapshot,
    activate(hotspot: string) {
      const active = current()
      const declared = active.node.hotspots?.find((entry) => entry.id === hotspot)
      if (!declared) throw new Error(`当前节点没有热区：${hotspot}`)
      const input = { map: active.at.map, node: active.at.node, hotspot, ...(declared.when === undefined ? {} : { when: structuredClone(declared.when) }), action: structuredClone(declared.action) }
      const result = deps.resolveHotspot(input)
      if (typeof result !== 'object' || result === null || Array.isArray(result) || typeof (result as { enabled?: unknown }).enabled !== 'boolean') throw new Error('热区机制输出的 enabled 须为布尔值')
      const action = checkedAction(result)
      if (!(result as HotspotResolution).enabled) return { action, applied: false }
      perform(action, deps.mapOwner?.(active.at.map))
      deps.hotspotEntered({ map: active.at.map, node: active.at.node, hotspot, action: structuredClone(action) })
      return { action, applied: true }
    },
    path(to: string) {
      const active = current()
      if (!Object.hasOwn(active.map.nodes, to)) return []
      const finder = deps.pathfinder()
      if (!finder) throw new Error('没有可用的地图寻路实现')
      const path = finder.find(active.map, active.at.node, to)
      if (!Array.isArray(path) || path.some((id) => typeof id !== 'string' || !Object.hasOwn(active.map.nodes, id))) throw new Error('寻路实现输出了不存在的节点')
      if (path.length > 0 && (path[0] !== active.at.node || path.at(-1) !== to)) throw new Error('寻路实现输出的路径须包含起终点')
      return [...path]
    },
  })
  let itemMutating = false
  const itemService: ExploreItems = Object.freeze({
    list: () => [...inventory].map(([item, count]) => ({ item, count })),
    grant(item: string, count = 1) {
      if (!Number.isSafeInteger(count) || count <= 0) throw new Error('道具授予数量须为正整数')
      if (!deps.items.get(item)) throw new Error(`道具不存在：${item}`)
      const total = (inventory.get(item) ?? 0) + count
      if (!Number.isSafeInteger(total)) throw new Error('道具数量超出可精确表示的范围')
      inventory.set(item, total)
      return total
    },
    use(item: string) {
      if (itemMutating) throw new Error('道具使用进行中，禁止重入调用道具服务')
      itemMutating = true
      try {
        const definition = deps.items.get(item)
        if (!definition) throw new Error(`道具不存在：${item}`)
        const remaining = inventory.get(item) ?? 0
        if (remaining <= 0) throw new Error(`没有道具库存：${item}`)
        const original = definition.action ?? { type: 'inspect', text: definition.description ?? definition.name } satisfies ExploreAction
        const action = checkedAction(deps.resolveTrigger({ item, remaining, action: structuredClone(original) }))
        // 触发机制执行完后重核库存；消耗品先扣减再执行动作，动作失败则回滚（H-10）
        const currentRemaining = inventory.get(item) ?? 0
        if (currentRemaining <= 0) throw new Error(`没有道具库存：${item}`)
        const after = definition.consumable === true ? currentRemaining - 1 : currentRemaining
        if (definition.consumable === true) {
          if (after === 0) inventory.delete(item)
          else inventory.set(item, after)
        }
        try {
          perform(action, deps.itemOwner?.(item))
        } catch (error) {
          if (definition.consumable === true) inventory.set(item, currentRemaining)
          throw error
        }
        deps.itemUsed({ item, remaining: after, action: structuredClone(action) })
        return action
      } finally {
        itemMutating = false
      }
    },
    reset() { inventory.clear() },
  })
  return { map: mapService, items: itemService }
}

export function defaultHotspot(input: { when?: HotspotData['when']; action: ExploreAction }, getFlags: () => Flags | undefined): HotspotResolution {
  const flags = input.when === undefined ? undefined : getFlags()
  if (input.when !== undefined && !flags) throw new Error('旗标服务不可用，不能求值热区条件')
  return { enabled: input.when === undefined || evaluateCondition(input.when, flags!), action: structuredClone(input.action) }
}
