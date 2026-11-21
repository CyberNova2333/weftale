// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { IR_V1_SCHEMA, type Condition, type FlagValue } from '../../shared/ir'
import { evaluateCondition } from '../../shared/conditions'
import type { GrowthGroupKind, GrowthProjection, GrowthSaveService } from '../../shared/growth-save'
import { validateSchema } from '../../shared/json-schema'
import { sha256 } from '../../shared/hash'
import { canonicalize } from '../../shared/jcs'
import type { SaveState, CycleCount } from '../../shared/save-state'
import { blockId, type SaveRecord, type Provenance } from './data'
import type { SaveUnit } from './manager'

interface Group { kind: GrowthGroupKind | 'currency'; label: string; entries: string[]; required?: boolean }
export interface InheritanceRule {
  title: string
  fromGraphs: string[]
  startChapter: string
  endings?: Array<{ flag: string; value: FlagValue }>
  permanent?: string[]
  groups?: Group[]
}
const ref = { type: 'string', pattern: '^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$' }
const flag = { type: 'string', pattern: '^(?!core:|sui:)[a-z0-9][a-z0-9_.-]{0,63}:[^\\s#]{1,256}$' }
const storyId = IR_V1_SCHEMA.$defs.nsName
const label = { type: 'string', minLength: 1 }
const list = (items: unknown) => ({ type: 'array', minItems: 1, items })
const schema = {
  type: 'object', required: ['title', 'fromGraphs', 'startChapter'], additionalProperties: false,
  properties: { title: label, fromGraphs: list(storyId), startChapter: storyId, permanent: list(flag),
    endings: list({ type: 'object', required: ['flag', 'value'], additionalProperties: false,
      properties: { flag, value: { anyOf: [{ type: 'boolean' }, { type: 'string' }, { type: 'number' }] } } }),
    groups: list({ type: 'object', required: ['label', 'kind', 'entries'], additionalProperties: false,
      properties: { label, kind: { enum: ['levels', 'skills', 'equipment', 'items', 'currency'] }, entries: list(storyId), required: { type: 'boolean' } } }) },
}
export function validateInheritance(value: unknown): string | undefined {
  const problem = validateSchema(schema, value)
  if (problem) return problem
  const seen = new Set<string>()
  for (const group of (value as InheritanceRule).groups ?? []) {
    for (const id of group.entries) {
      const key = `${group.kind}/${id}`
      if (seen.has(key)) return '继承组重复引用同一条目'
      seen.add(key)
    }
    const allowed = new RegExp(group.kind === 'currency' ? flag.pattern : ref.pattern)
    if (group.entries.some(id => !allowed.test(id))) return '继承组须引用有效的货币旗标或养成定义 ID'
  }
  return undefined
}
export interface InheritanceCatalog {
  ids(): string[]
  get(id: string): InheritanceRule | undefined
  start(id: string): { position: SaveState['position']; requires?: Condition } | undefined
}
export interface InheritancePreview {
  id: string
  title: string
  chapter: string
  cycle: CycleCount
  kept: string[]
  skipped: string[]
  blocked: string[]
  token: string
}

/** 预览和确认共用此计算；所有读数都来自选中的原槽。 */
export async function planInheritance(id: string, rule: InheritanceRule, catalog: InheritanceCatalog, source: SaveRecord,
  units: SaveUnit[], records: Provenance[], backend: string, growth?: GrowthSaveService, storeId?: string) {
  const kept: string[] = [], skipped: string[] = [], blocked: string[] = []
  const projection: GrowthProjection = { flags: {}, awakenings: [], skillUps: [] }
  const owners = new Map(units.flatMap(u => (u.flagNamespaces ?? []).map(ns => [ns, u.id] as const)))
  const priorUnits = new Set(source.units.map(u => u.id))
  const evidence = new Map(records.filter(p => p.cleanable === 'closed').map(p => [p.blockId, p.unitId]))
  function checkOwner(name: string) {
    const namespace = name.split(':', 1)[0]!
    const owner = owners.get(namespace)
    const prior = evidence.get(blockId(backend, source.slot, namespace))
    if (!owner || !priorUnits.has(owner) || (prior !== undefined && prior !== owner)) throw new Error(`请装回拥有 ${name} 的原数据包`)
  }
  const start = catalog.start(rule.startChapter)
  if (!start) blocked.push(`找不到起始章节或剧本图：${rule.startChapter}`)
  if (rule.endings && !rule.endings.some(({ flag, value }) => {
    if (source.flags[flag] !== value) return false
    try { checkOwner(flag); return true } catch { return false }
  })) blocked.push('原槽缺少作者指定的通关记录，可以继续读取原档')
  for (const name of rule.permanent ?? []) {
    const value = source.flags[name]
    if (value === undefined) continue
    try { checkOwner(name); projection.flags[name] = value; kept.push(name) }
    catch (error) { blocked.push((error as Error).message) }
  }
  for (const group of rule.groups ?? []) {
    try {
      let part: GrowthProjection = { flags: {}, awakenings: [], skillUps: [] }
      if (group.kind === 'currency') {
        for (const name of group.entries) {
          const value = source.flags[name]
          if (value === undefined) continue
          if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(`货币数值不合法：${name}`)
          part.flags[name] = value
        }
      } else {
        if (!growth?.project) throw new Error('养成定义服务不可用')
        part = growth.project(group.kind, group.entries, source)
      }
      const fields = Object.entries(part.flags)
      for (const [name] of fields) checkOwner(name)
      Object.assign(projection.flags, part.flags)
      projection.awakenings.push(...part.awakenings)
      projection.skillUps.push(...part.skillUps)
      kept.push(fields.length ? `${group.label}（${fields.map(([k, v]) => `${k} = ${v}`).join('、')}）` : `${group.label}（原槽未记录数值，使用开局值）`)
    } catch (error) {
      const reason = `${group.label}：${(error as Error).message}`
      if (group.required) blocked.push(reason)
      else skipped.push(reason)
    }
  }
  if (start?.requires && !evaluateCondition(start.requires, { get: name => projection.flags[name] })) blocked.push('带入的进度未满足起始章节条件')
  const cycle = { kind: source.cycle?.kind ?? 'inheritance', count: (source.cycle?.count ?? 0) + 1 } satisfies CycleCount
  if (!Number.isSafeInteger(cycle.count)) blocked.push('周目计数已达上限')
  const details = { id, title: rule.title, chapter: rule.startChapter, cycle, kept, skipped, blocked }
  const token = await sha256(canonicalize({ source, backend, storeId: storeId ?? '', rule, start: start ?? null, projection, details, units: units.map(u => [u.id, u.version]) }))
  return { preview: { ...details, token }, position: start?.position, projection }
}
