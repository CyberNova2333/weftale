// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 根插件名单 RPM（设计文稿 §14.2，doc-v1.1.0 修订：slots[].kind 取 registry／mechanism，新增 services[]）。
// RPM 由构建脚本扫描源码生成、内嵌于产物、运行期不可变；本模块只定义形状、校验形状、计算 manifestHash。

import { canonicalize } from './jcs.ts'
import { isTaggedHash, sha256, type TaggedHash } from './hash.ts'
import { isImplSlotName, parseContract } from './contract.ts'
import type { ContractDecl } from './contract-decl.ts'
import type { MechanismPhase, ServiceAccessMode, ServiceMethodPolicy, ServiceWriteEdge } from './guard-types.ts'

export type Policy = 'closed' | 'public' | 'trusted'
export type BuildChannel = 'release' | 'debug'

export interface RpmRootPlugin {
  id: string
  contract: string
  entryHash: TaggedHash
}

export interface RpmServiceMethod {
  name: string
  mode: ServiceAccessMode
  policy?: ServiceMethodPolicy
  async?: boolean
}

export interface RpmService {
  owner: string
  id: string
  policy: Policy
  writePolicies?: Partial<Record<ServiceWriteEdge, Policy>>
  invokePolicy?: ServiceMethodPolicy
  methods?: RpmServiceMethod[]
}

export interface RpmSlot {
  owner: string
  id: string
  policy: Policy
  kind: 'registry' | 'mechanism'
  phasePolicies?: Partial<Record<MechanismPhase, Policy>>
  deprecated?: true
  replacedBy?: string
  deprecatedSince?: string
  decodePath?: true
  isolatedOnly?: true
  exclusiveUnit?: true
  selectPolicy?: 'never' | Policy
}

/** 数据包可写入的 registry（TBD 5，doc-v1.17.0）；policy 为新建条目的缺省值，只取 closed／public。 */
export interface RpmRegistry {
  owner: string
  id: string
  policy: 'closed' | 'public'
  overridePolicy?: Policy
  protectedNamespaces?: string[]
}

/** 随产物发布的内置包（附录 D Q42，doc-v1.19.0）。 */
export interface RpmBuiltinPack {
  id: string
  archiveHash: TaggedHash
}

export interface Rpm {
  buildId: string
  buildChannel: BuildChannel
  rootPlugins: RpmRootPlugin[]
  services: RpmService[]
  slots: RpmSlot[]
  registries: RpmRegistry[]
  builtinPacks: RpmBuiltinPack[]
  manifestHash: TaggedHash
}

export type RpmBody = Omit<Rpm, 'manifestHash'>

const POLICIES: readonly string[] = ['closed', 'public', 'trusted']

/** 参与 manifestHash 的字段（除 manifestHash 自身外的全部字段）。 */
export function hashedRpmFields(body: RpmBody): RpmBody {
  const { buildId, buildChannel, rootPlugins, services, slots, registries, builtinPacks } = body
  return { buildId, buildChannel, rootPlugins, services, slots, registries, builtinPacks }
}

/** 按单份契约声明生成 RPM 的 services / slots / registries 条目。 */
export function contractRpmEntries(c: ContractDecl): Pick<Rpm, 'services' | 'slots' | 'registries'> {
  return {
    services: c.services.map((s) => ({
      owner: c.id,
      id: s.name,
      policy: s.policy,
      ...(s.writePolicies ? { writePolicies: { ...s.writePolicies } } : {}),
      ...(s.invokePolicy !== undefined ? { invokePolicy: s.invokePolicy } : {}),
      ...(s.methods ? { methods: s.methods.map((m) => ({
        name: m.name,
        mode: m.mode,
        ...(m.policy !== undefined ? { policy: m.policy } : {}),
        ...(m.async !== undefined ? { async: m.async } : {}),
      })) } : {}),
    })),
    slots: [
      ...c.implSlots.map((s) => ({
        owner: c.id,
        id: s.name,
        policy: s.policy,
        kind: 'registry' as const,
        ...(s.deprecated ? { deprecated: true as const } : {}),
        ...(s.replacedBy !== undefined ? { replacedBy: s.replacedBy } : {}),
        ...(s.deprecatedSince !== undefined ? { deprecatedSince: s.deprecatedSince } : {}),
        ...(s.decodePath ? { decodePath: true as const } : {}),
        ...(s.isolatedOnly ? { isolatedOnly: true as const } : {}),
        ...(s.exclusiveUnit ? { exclusiveUnit: true as const } : {}),
        ...(s.selectPolicy !== undefined ? { selectPolicy: s.selectPolicy } : {}),
      })),
      ...c.mechanismSlots.map((s) => ({
        owner: c.id,
        id: s.name,
        policy: s.policy,
        kind: 'mechanism' as const,
        ...(s.phasePolicies ? { phasePolicies: { ...s.phasePolicies } } : {}),
        ...(s.decodePath ? { decodePath: true as const } : {}),
      })),
    ],
    registries: (c.registries ?? []).map((r) => ({
      owner: c.id,
      id: r.name,
      policy: r.policy,
      ...(r.overridePolicy !== undefined ? { overridePolicy: r.overridePolicy } : {}),
      ...(r.protectedNamespaces ? { protectedNamespaces: [...r.protectedNamespaces] } : {}),
    })),
  }
}

/** 根据契约列表与入口哈希构建未签摘要的 RPM 正文（构建期与测试装置共用）。 */
export function createRpmBody(
  contracts: readonly ContractDecl[],
  channel: BuildChannel,
  buildId: string,
  entryHashes: Readonly<Record<string, string>>,
  builtinPacks: RpmBuiltinPack[] = [],
): RpmBody {
  const entries = contracts.map(contractRpmEntries)
  return {
    buildId,
    buildChannel: channel,
    rootPlugins: contracts.map((c) => ({ id: c.id, contract: c.contract, entryHash: entryHashes[c.id] as TaggedHash })),
    services: entries.flatMap((e) => e.services),
    slots: entries.flatMap((e) => e.slots),
    registries: entries.flatMap((e) => e.registries),
    builtinPacks,
  }
}

/** manifestHash = SHA-256（JCS 规范化后的 RPM，去掉 manifestHash 字段本身）（TBD 1）。 */
export async function computeManifestHash(body: RpmBody): Promise<TaggedHash> {
  return sha256(canonicalize(hashedRpmFields(body)))
}

/** 只校验形状，不校验哈希；任何不认得的字段或取值都视为不合格（G4 fail-closed）。 */
export function isRpmShape(value: unknown): value is Rpm {
  if (!isPlainObject(value)) return false
  const keys = Object.keys(value).sort().join(',')
  if (keys !== 'buildChannel,buildId,builtinPacks,manifestHash,registries,rootPlugins,services,slots') return false
  const v = value as Record<string, unknown>
  if (typeof v.buildId !== 'string' || !v.buildId) return false
  if (v.buildChannel !== 'release' && v.buildChannel !== 'debug') return false
  if (!isTaggedHash(v.manifestHash)) return false
  if (!Array.isArray(v.rootPlugins) || !v.rootPlugins.every(isRootPlugin)) return false
  if (!Array.isArray(v.services) || !v.services.every(isService)) return false
  if (!Array.isArray(v.slots) || !v.slots.every(isSlot)) return false
  if (!Array.isArray(v.registries) || !v.registries.every(isRegistry)) return false
  if (!Array.isArray(v.builtinPacks) || !v.builtinPacks.every(isBuiltinPack)) return false
  return true
}

const MODES: readonly string[] = ['read', 'write', 'admin']
const METHOD_POLICIES: readonly string[] = ['closed', 'public', 'trusted', 'ask-on-use']
const PHASES: readonly string[] = ['before', 'after', 'replace']
const WRITE_EDGES: readonly string[] = ['intercept', 'isolate-provide']

function onlyAllowedKeys(obj: object, required: readonly string[], optional: readonly string[]): boolean {
  const keys = Object.keys(obj)
  for (const r of required) if (!keys.includes(r)) return false
  for (const k of keys) if (!required.includes(k) && !optional.includes(k)) return false
  return true
}

function isPolicyMap(value: unknown, allowedKeys: readonly string[]): boolean {
  if (!isPlainObject(value)) return false
  for (const [k, v] of Object.entries(value)) {
    if (!allowedKeys.includes(k) || !POLICIES.includes(v as string)) return false
  }
  return true
}

function isServiceMethod(x: unknown): x is RpmServiceMethod {
  if (!isPlainObject(x)) return false
  if (!onlyAllowedKeys(x, ['name', 'mode'], ['policy', 'async'])) return false
  const m = x as Record<string, unknown>
  if (typeof m.name !== 'string' || !m.name) return false
  if (!MODES.includes(m.mode as string)) return false
  if (m.policy !== undefined && !METHOD_POLICIES.includes(m.policy as string)) return false
  if (m.async !== undefined && typeof m.async !== 'boolean') return false
  if (m.policy === 'ask-on-use' && m.async !== true) return false
  return true
}

function isRegistry(x: unknown): x is RpmRegistry {
  if (!isPlainObject(x) || !onlyAllowedKeys(x, ['owner', 'id', 'policy'], ['overridePolicy', 'protectedNamespaces'])) return false
  const s = x as Record<string, unknown>
  if (typeof s.owner !== 'string' || typeof s.id !== 'string' || (s.policy !== 'closed' && s.policy !== 'public')) return false
  if (s.overridePolicy !== undefined && !POLICIES.includes(s.overridePolicy as string)) return false
  if (s.protectedNamespaces !== undefined && (!Array.isArray(s.protectedNamespaces) || !s.protectedNamespaces.every((n) => typeof n === 'string' && n.length > 0))) return false
  return true
}

function isBuiltinPack(x: unknown): x is RpmBuiltinPack {
  if (!isPlainObject(x) || Object.keys(x).length !== 2) return false
  const s = x as Record<string, unknown>
  return typeof s.id === 'string' && isTaggedHash(s.archiveHash)
}

function isRootPlugin(x: unknown): x is RpmRootPlugin {
  if (!isPlainObject(x) || Object.keys(x).length !== 3) return false
  const r = x as Record<string, unknown>
  const c = typeof r.contract === 'string' ? parseContract(r.contract) : undefined
  return typeof r.id === 'string' && !!c && c.id === r.id && isTaggedHash(r.entryHash)
}

function isService(x: unknown): x is RpmService {
  if (!isPlainObject(x) || !onlyAllowedKeys(x, ['owner', 'id', 'policy'], ['writePolicies', 'invokePolicy', 'methods'])) return false
  const s = x as Record<string, unknown>
  if (typeof s.owner !== 'string' || typeof s.id !== 'string' || !POLICIES.includes(s.policy as string)) return false
  if (s.writePolicies !== undefined && !isPolicyMap(s.writePolicies, WRITE_EDGES)) return false
  if (s.invokePolicy !== undefined && (!POLICIES.includes(s.invokePolicy as string))) return false
  if (s.methods !== undefined && (!Array.isArray(s.methods) || !s.methods.every(isServiceMethod))) return false
  return true
}

function isSlot(x: unknown): x is RpmSlot {
  if (!isPlainObject(x) || !onlyAllowedKeys(
    x,
    ['owner', 'id', 'policy', 'kind'],
    ['phasePolicies', 'deprecated', 'replacedBy', 'deprecatedSince', 'decodePath', 'isolatedOnly', 'exclusiveUnit', 'selectPolicy'],
  )) return false
  const s = x as Record<string, unknown>
  if (typeof s.owner !== 'string' || typeof s.id !== 'string' || !POLICIES.includes(s.policy as string)) return false
  if (s.kind !== 'registry' && s.kind !== 'mechanism') return false
  if (s.phasePolicies !== undefined && !isPolicyMap(s.phasePolicies, PHASES)) return false
  if (s.deprecated !== undefined && (s.kind !== 'registry' || s.deprecated !== true)) return false
  if (s.replacedBy !== undefined) {
    if (s.kind !== 'registry' || s.deprecated !== true || typeof s.replacedBy !== 'string' || !isImplSlotName(s.replacedBy) || s.replacedBy === s.id) return false
  }
  if (s.deprecatedSince !== undefined) {
    if (s.kind !== 'registry' || s.deprecated !== true || typeof s.deprecatedSince !== 'string' || !parseContract(s.deprecatedSince)) return false
  }
  if (s.decodePath !== undefined && s.decodePath !== true) return false
  if (s.isolatedOnly !== undefined && s.isolatedOnly !== true) return false
  if (s.exclusiveUnit !== undefined && s.exclusiveUnit !== true) return false
  if (s.selectPolicy !== undefined && s.selectPolicy !== 'never' && !POLICIES.includes(s.selectPolicy as string)) return false
  return true
}

function isPlainObject(x: unknown): x is object {
  return typeof x === 'object' && x !== null && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype
}
