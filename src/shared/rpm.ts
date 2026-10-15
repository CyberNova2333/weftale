// 根插件名单 RPM（设计文稿 §14.2，doc-v1.1.0 修订：slots[].kind 取 registry／mechanism，新增 services[]）。
// RPM 由构建脚本扫描源码生成、内嵌于产物、运行期不可变；本模块只定义形状、校验形状、计算 manifestHash。

import { canonicalize } from './jcs'
import { isTaggedHash, sha256, type TaggedHash } from './hash'
import { parseContract } from './contract'

export type Policy = 'closed' | 'public' | 'trusted'
export type BuildChannel = 'release' | 'debug'

export interface RpmRootPlugin {
  id: string
  contract: string
  entryHash: TaggedHash
}

export interface RpmService {
  owner: string
  id: string
  policy: Policy
}

export interface RpmSlot {
  owner: string
  id: string
  policy: Policy
  kind: 'registry' | 'mechanism'
}

export interface Rpm {
  buildId: string
  buildChannel: BuildChannel
  rootPlugins: RpmRootPlugin[]
  services: RpmService[]
  slots: RpmSlot[]
  manifestHash: TaggedHash
}

export type RpmBody = Omit<Rpm, 'manifestHash'>

const POLICIES: readonly string[] = ['closed', 'public', 'trusted']

/** manifestHash = SHA-256（JCS 规范化后的 RPM，去掉 manifestHash 字段本身）（TBD 1）。 */
export async function computeManifestHash(body: RpmBody): Promise<TaggedHash> {
  const { buildId, buildChannel, rootPlugins, services, slots } = body
  return sha256(canonicalize({ buildId, buildChannel, rootPlugins, services, slots }))
}

/** 只校验形状，不校验哈希；任何不认得的字段或取值都视为不合格（G4 fail-closed）。 */
export function isRpmShape(value: unknown): value is Rpm {
  if (!isPlainObject(value)) return false
  const keys = Object.keys(value).sort().join(',')
  if (keys !== 'buildChannel,buildId,manifestHash,rootPlugins,services,slots') return false
  const v = value as Record<string, unknown>
  if (typeof v.buildId !== 'string' || !v.buildId) return false
  if (v.buildChannel !== 'release' && v.buildChannel !== 'debug') return false
  if (!isTaggedHash(v.manifestHash)) return false
  if (!Array.isArray(v.rootPlugins) || !v.rootPlugins.every(isRootPlugin)) return false
  if (!Array.isArray(v.services) || !v.services.every(isService)) return false
  if (!Array.isArray(v.slots) || !v.slots.every(isSlot)) return false
  return true
}

function isRootPlugin(x: unknown): x is RpmRootPlugin {
  if (!isPlainObject(x) || Object.keys(x).length !== 3) return false
  const r = x as Record<string, unknown>
  const c = typeof r.contract === 'string' ? parseContract(r.contract) : undefined
  return typeof r.id === 'string' && !!c && c.id === r.id && isTaggedHash(r.entryHash)
}

function isService(x: unknown): x is RpmService {
  if (!isPlainObject(x) || Object.keys(x).length !== 3) return false
  const s = x as Record<string, unknown>
  return typeof s.owner === 'string' && typeof s.id === 'string' && POLICIES.includes(s.policy as string)
}

function isSlot(x: unknown): x is RpmSlot {
  if (!isPlainObject(x) || Object.keys(x).length !== 4) return false
  const s = x as Record<string, unknown>
  return typeof s.owner === 'string' && typeof s.id === 'string' && POLICIES.includes(s.policy as string)
    && (s.kind === 'registry' || s.kind === 'mechanism')
}

function isPlainObject(x: unknown): x is object {
  return typeof x === 'object' && x !== null && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype
}
