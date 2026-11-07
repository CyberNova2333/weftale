// Growth 与 Battle 的显式数值交界（Q116）：只读当前养成结果，不写静态单位或长期旗标。
import type { EncounterData, UnitData } from './data'
import { validateUnit } from './data'

export interface GrowthLink {
  readonly unit: string
  readonly target: string
  readonly stats: Readonly<Partial<Record<'hp' | 'atk' | 'def', string>>>
  readonly level?: true
}

export interface GrowthReader {
  read(target: string): { readonly level: number; readonly stats: Readonly<Record<string, number>> }
}

export interface GrowthLinkSource {
  ids(): string[]
  get(id: string): GrowthLink | undefined
}

export type GrowthUnitResolver = (encounter: EncounterData) => ReadonlyMap<string, UnitData>

const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const STAT = /^[a-z][a-z0-9-]{0,31}$/
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function validateGrowthLink(value: unknown): string | undefined {
  if (!object(value)) return '养成关联须为对象'
  const extra = Object.keys(value).find((key) => !['unit', 'target', 'stats', 'level'].includes(key))
  if (extra) return `养成关联不认识的字段：${extra}`
  if (typeof value.unit !== 'string' || !REF.test(value.unit)) return 'unit 须为单位条目 ID'
  if (typeof value.target !== 'string' || !REF.test(value.target)) return 'target 须为养成目标 ID'
  if (!object(value.stats) || Object.keys(value.stats).length === 0) return 'stats 须为非空属性映射'
  for (const [field, stat] of Object.entries(value.stats)) {
    if (field !== 'hp' && field !== 'atk' && field !== 'def') return `养成关联不支持的单位字段：${field}`
    if (typeof stat !== 'string' || !STAT.test(stat)) return `养成关联的属性名须为小写本地 ID：${field}`
  }
  if (value.level !== undefined && value.level !== true) return 'level 只接受 true 或省略'
  return undefined
}

export function resolveGrowthUnits(
  encounter: EncounterData,
  links: GrowthLinkSource,
  growth: GrowthReader | undefined,
  unit: (id: string) => UnitData | undefined,
): ReadonlyMap<string, UnitData> {
  const allies = new Set(encounter.allies.map((entry) => entry.unit))
  const resolved = new Map<string, UnitData>()
  const reads = new Map<string, ReturnType<GrowthReader['read']>>()
  for (const id of links.ids()) {
    const link = links.get(id)
    if (!link) continue
    if (!allies.has(link.unit)) continue
    if (resolved.has(link.unit)) throw new Error(`单位有多个养成关联：${link.unit}`)
    const base = unit(link.unit)
    if (!base) throw new Error(`单位不存在：${link.unit}`)
    if (!growth) throw new Error(`养成服务不可用，不能读取 ${link.target}`)
    let current = reads.get(link.target)
    if (!current) {
      current = structuredClone(growth.read(link.target))
      reads.set(link.target, current)
    }
    const projected = { ...structuredClone(base) }
    for (const [field, stat] of Object.entries(link.stats) as ['hp' | 'atk' | 'def', string][]) {
      if (!Object.hasOwn(current.stats, stat) || typeof current.stats[stat] !== 'number') throw new Error(`养成目标 ${link.target} 缺少数值属性 ${stat}`)
      projected[field] = current.stats[stat]!
    }
    if (link.level === true) projected.level = current.level
    const problem = validateUnit(projected)
    if (problem) throw new Error(`养成关联 ${id} 的单位数值不合格：${problem}`)
    resolved.set(link.unit, projected)
  }
  return resolved
}
