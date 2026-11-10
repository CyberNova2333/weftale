// 觉醒定义在撤层及重启后仍有诊断依据；进度事实始终来自旗标。
import type { FlagValue } from '../../shared/ir'
import { copyGrowthSnapshot, copyGrowthUnits, type GrowthDependency, type GrowthSaveService, type GrowthSaveUnit } from '../../shared/growth-save'
import type { GrowthAwakening } from './data'

interface Dependencies {
  entries: { ids(): string[]; get(id: string): GrowthAwakening | undefined; subscribe?(listener: () => void): () => void }
  flag(name: string): FlagValue | undefined
  units(): readonly GrowthSaveUnit[]
}
const key = (d: GrowthDependency) => JSON.stringify([d.id, d.profile, d.tier, d.flag])

export function createGrowthProgress(deps: Dependencies): { save: GrowthSaveService; check(target: string): void; dispose(): void } {
  let known = new Map<string, GrowthDependency>()
  let unresolved: GrowthSaveUnit[] = []
  const current = () => deps.entries.ids().flatMap(id => {
    const entry = deps.entries.get(id)
    return entry ? [{ id, profile: entry.profile, tier: entry.tier, flag: entry.flag }] : []
  })
  const observe = () => {
    // 旧档原包尚未齐全时，当前条目可能属于错误版本，不把它们变成持久诊断依据。
    if (unresolved.length) return
    for (const d of current()) known.set(key(d), d)
  }
  const resolve = () => {
    const loaded = new Map(deps.units().map(unit => [unit.id, unit.version]))
    // 整份未解决清单同时满足才解除旧档限制，避免先后装卸造成信息缺口。
    if (unresolved.every(unit => loaded.get(unit.id) === unit.version)) unresolved = []
    observe()
  }
  observe()
  const dispose = deps.entries.subscribe?.(observe) ?? (() => {})
  const save: GrowthSaveService = {
    snapshot(flags) {
      resolve()
      for (const d of known.values()) {
        const value = flags[d.flag]
        if (value !== undefined && typeof value !== 'boolean') throw new Error(`觉醒旗标 ${d.flag} 须为布尔，不能保存非法进度`)
      }
      return copyGrowthSnapshot({ schema: 1, awakenings: [...known.values()].filter(d => flags[d.flag] === true),
        ...(unresolved.length ? { unresolvedUnits: unresolved } : {}) })
    },
    restore(input) {
      const snapshot = input.growth === undefined ? undefined : copyGrowthSnapshot(input.growth)
      const units = copyGrowthUnits(input.units)
      const loaded = new Map(deps.units().map(unit => [unit.id, unit.version]))
      const incomplete = units.some(unit => loaded.get(unit.id) !== unit.version)
      // 旧档不能定位缺失定义；保存整份原包要求，避免核对期间卸载另一个包后丢失依据。
      const pending = snapshot?.unresolvedUnits ?? (snapshot || !incomplete ? [] : units)
      const next = new Map((pending.length ? [] : current()).map(d => [key(d), d]))
      for (const d of snapshot?.awakenings ?? []) next.set(key(d), d)
      // 全部校验后才替换上下文；不携带另一个槽位的历史、不写进度。
      known = next
      unresolved = pending
    },
  }
  return {
    save, dispose,
    check(target) {
      resolve()
      if (unresolved.length) throw new Error(`旧存档的觉醒依赖尚未确认，请补齐原数据包及版本：${unresolved.map(unit => `${unit.id}@${unit.version}`).join('、')}`)
      for (const d of known.values()) {
        if (d.profile !== target) continue
        const value = deps.flag(d.flag)
        if (value !== undefined && typeof value !== 'boolean') throw new Error(`觉醒旗标 ${d.flag} 的值须为布尔`)
        if (value !== true) continue
        const live = deps.entries.get(d.id)
        if (!live) throw new Error(`已觉醒条目缺失：${d.id}；进度已保留`)
        if (live.profile !== d.profile || live.tier !== d.tier || live.flag !== d.flag) throw new Error(`已觉醒条目绑定不相容：${d.id}；进度已保留`)
      }
    },
  }
}
