// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// §18 Save／Q125：手动、自动与快速存档槽位分类、轮转选取、状态去重指纹与自动存档配置纯逻辑。
import { canonicalize } from '../../shared/jcs'
import { copySaveState, type SaveState } from '../../shared/save-state'

export const MANUAL_SLOT_COUNT = 20
export const AUTO_SLOT_COUNT = 10
export const QUICK_SLOT_COUNT = 6

export const MANUAL_SLOTS: readonly string[] = Object.freeze(
  Array.from({ length: MANUAL_SLOT_COUNT }, (_, i) => String(i + 1).padStart(2, '0')),
)
export const AUTO_SLOTS: readonly string[] = Object.freeze(
  Array.from({ length: AUTO_SLOT_COUNT }, (_, i) => `auto-${String(i + 1).padStart(2, '0')}`),
)
export const QUICK_SLOTS: readonly string[] = Object.freeze(
  Array.from({ length: QUICK_SLOT_COUNT }, (_, i) => `quick-${String(i + 1).padStart(2, '0')}`),
)

export const FIXED_AUTO_SLOT_RE = /^auto-(0[1-9]|10)$/
export const FIXED_QUICK_SLOT_RE = /^quick-0[1-6]$/

export type SlotKind = 'manual' | 'auto' | 'quick'

export const isAutoSlot = (slot: string): boolean => slot.startsWith('auto-')
export const isQuickSlot = (slot: string): boolean => slot.startsWith('quick-')
export const isFixedAutoSlot = (slot: string): boolean => FIXED_AUTO_SLOT_RE.test(slot)
export const isFixedQuickSlot = (slot: string): boolean => FIXED_QUICK_SLOT_RE.test(slot)

export function slotKind(slot: string): SlotKind {
  if (isAutoSlot(slot)) return 'auto'
  if (isQuickSlot(slot)) return 'quick'
  return 'manual'
}

/** 自动存档槽只限框架自动维护，禁止手动写入或覆盖。 */
export const isReservedAutoSlot = (slot: string): boolean => isAutoSlot(slot)

/** 自动存档槽与快速存档槽均会轮转覆盖，禁止作为新周目继承的目标槽。 */
export const isReservedInheritanceTarget = (slot: string): boolean => isAutoSlot(slot) || isQuickSlot(slot)

/** 手动槽与快速槽参与云同步及默认跨端导出包；自动槽仅限本机保留。 */
export const isCloudSyncedSlot = (slot: string): boolean => !isAutoSlot(slot)

const AUTO_SYNC_COPY_RE = /^auto-([^-]+)-sync-(\d+)$/
const QUICK_SYNC_COPY_RE = /^quick-([^-]+)-sync-(\d+)$/

/** 为界面卡片生成可读的槽位标题；手动槽保留原始槽号。 */
export function slotDisplayLabel(slot: string): string {
  const autoCopy = AUTO_SYNC_COPY_RE.exec(slot)
  if (autoCopy) return `自动 ${autoCopy[1]}（同步副本 ${autoCopy[2]}）`
  const quickCopy = QUICK_SYNC_COPY_RE.exec(slot)
  if (quickCopy) return `快速 ${quickCopy[1]}（同步副本 ${quickCopy[2]}）`
  if (isAutoSlot(slot)) return `自动 ${slot.slice('auto-'.length)}`
  if (isQuickSlot(slot)) return `快速 ${slot.slice('quick-'.length)}`
  return slot
}

/**
 * 从固定滚动槽位表中选出下一次写入目标：
 * 优先使用首个尚未保存的空槽；若已全部占用，覆盖 `savedAt` 最旧的槽位（相同时取列表靠前者）。
 */
export function pickNextRotatingSlot(
  fixedSlots: readonly string[],
  existing: ReadonlyArray<{ slot: string; savedAt: number }>,
): string {
  if (fixedSlots.length === 0) throw new Error('轮转槽位列表不能为空')
  const bySlot = new Map<string, number>()
  for (const item of existing) bySlot.set(item.slot, item.savedAt)
  for (const slot of fixedSlots) {
    if (!bySlot.has(slot)) return slot
  }
  let oldestSlot = fixedSlots[0]!
  let oldestAt = bySlot.get(oldestSlot)!
  for (let i = 1; i < fixedSlots.length; i++) {
    const slot = fixedSlots[i]!
    const at = bySlot.get(slot)!
    if (at < oldestAt) {
      oldestAt = at
      oldestSlot = slot
    }
  }
  return oldestSlot
}

/** 选出最近一次保存的快速存档（含同名同步副本），按 `savedAt` 降序、再按槽号降序。 */
export function pickLatestQuickSlot<T extends { slot: string; savedAt: number }>(existing: readonly T[]): T | undefined {
  let latest: T | undefined
  for (const item of existing) {
    if (!isQuickSlot(item.slot)) continue
    if (!latest || item.savedAt > latest.savedAt || (item.savedAt === latest.savedAt && item.slot > latest.slot)) {
      latest = item
    }
  }
  return latest
}

export type AutoSaveTrigger = 'scene-enter' | 'before-choice'

/** 闭环保存于 adv-save 库的自动存档配置（扩展单元不可读写或改写）。 */
export interface AutoSaveConfig {
  readonly schema: 1
  readonly enabled: boolean
  readonly onSceneEnter: boolean
  readonly onBeforeChoice: boolean
}

export type AutoSaveConfigPatch = Partial<Pick<AutoSaveConfig, 'enabled' | 'onSceneEnter' | 'onBeforeChoice'>>

export const DEFAULT_AUTO_SAVE_CONFIG: Readonly<AutoSaveConfig> = Object.freeze({
  schema: 1,
  enabled: true,
  onSceneEnter: true,
  onBeforeChoice: true,
})

/** 读取并校验闭环自动存档配置；缺失时回落默认，损坏则 fail-closed 抛错。 */
export function copyAutoSaveConfig(input: unknown): AutoSaveConfig {
  if (input === undefined) return { ...DEFAULT_AUTO_SAVE_CONFIG }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('自动存档配置损坏')
  const raw = input as Record<string, unknown>
  if (raw.schema !== 1
    || typeof raw.enabled !== 'boolean'
    || typeof raw.onSceneEnter !== 'boolean'
    || typeof raw.onBeforeChoice !== 'boolean') {
    throw new Error('自动存档配置损坏或格式不受支持')
  }
  return {
    schema: 1,
    enabled: raw.enabled,
    onSceneEnter: raw.onSceneEnter,
    onBeforeChoice: raw.onBeforeChoice,
  }
}

export function patchAutoSaveConfig(current: AutoSaveConfig, patch: AutoSaveConfigPatch): AutoSaveConfig {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('无效的自动存档配置修改')
  for (const key of Object.keys(patch)) {
    if (!['enabled', 'onSceneEnter', 'onBeforeChoice'].includes(key)) throw new Error(`不允许通过用户设置修改字段：${key}`)
  }
  return copyAutoSaveConfig({
    ...current,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.onSceneEnter !== undefined ? { onSceneEnter: patch.onSceneEnter } : {}),
    ...(patch.onBeforeChoice !== undefined ? { onBeforeChoice: patch.onBeforeChoice } : {}),
  })
}

/** 用于自动存档连续触发与读档恢复首帧去重的状态规范化指纹。 */
export function autoSaveFingerprint(state: SaveState): string {
  const clean = copySaveState(state)
  return canonicalize({
    ...(clean.cycle !== undefined ? { cycle: clean.cycle } : {}),
    position: clean.position,
    flags: clean.flags,
    rng: clean.rng,
    visited: clean.visited,
  })
}
