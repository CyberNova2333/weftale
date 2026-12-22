// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Registry v1 结构与语义校验；不代替密码学验签、下载取证或用户批准。

import { REGISTRY_ID, type RegistryPackageManifestDocument, type RegistryRootDocument } from '../../shared/registry-types'
import { RegistryProtocolError, fail } from './errors'
import { canonicalize, decodeBase64Url } from './json'
import { compareSemver, isStableSemver, parseSemver, satisfiesSemver, validateSemverRange } from './semver'

const DIGEST = /^sha256:[0-9a-f]{64}$/
const ID = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+[a-z0-9]+(?:-[a-z0-9]+)*$/
const ENVIRONMENTS = ['browser', 'desktop'] as const
const UNITS = ['datapack', 'resourcepack', 'plugin', 'mod'] as const
const KINDS = [...UNITS, 'bundle'] as const
const DAILY = 'ml-dsa-65'
const OFFLINE = 'slh-dsa-sha2-192s'
const ROLES = ['root', 'release', 'catalog', 'revocation'] as const
const KEY_BYTES: Record<string, number> = { [DAILY]: 1952, [OFFLINE]: 48 }
const SIGNATURE_BYTES: Record<string, number> = { [DAILY]: 3309, [OFFLINE]: 16224 }
const FAILURES = [
  'INVALID_INTENT', 'UNSUPPORTED_ENV', 'CRYPTO_UNAVAILABLE', 'METADATA_EXPIRED',
  'METADATA_ROLLBACK', 'HASH_MISMATCH', 'SIGNATURE_INVALID', 'REVOKED',
  'PERMISSION_DENIED', 'TRUSTED_REALM_REQUIRED', 'DEPENDENCY_CONFLICT',
  'STORAGE_FULL', 'NETWORK_ERROR', 'HOST_REJECTED', 'HOST_INTEGRATION_REQUIRED',
  'ACTIVATION_DEFERRED',
] as const
const LIMITS: Record<string, number> = {
  'catalog-head': 32_768,
  'catalog-index': 32_768,
  root: 262_144,
  'catalog-page': 131_072,
}
const encoder = new TextEncoder()

type Obj = Record<string, unknown>

function invalid(message: string, path: string): never {
  fail('INVALID_DOCUMENT', message, path)
}

function requireValue(condition: boolean, message: string, path: string): asserts condition {
  if (!condition) invalid(message, path)
}

function object(value: unknown, path: string): asserts value is Obj {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), '须为对象', path)
  const proto = Object.getPrototypeOf(value)
  requireValue(proto === Object.prototype || proto === null, '须为普通数据对象', path)
}

function shape(value: unknown, required: readonly string[], optional: readonly string[] = [], path = '$'): asserts value is Obj {
  object(value, path)
  const allowed = new Set([...required, ...optional])
  requireValue(Object.keys(value).every((key) => allowed.has(key)), '出现未知字段', path)
  for (const key of required) {
    requireValue(Object.hasOwn(value, key), '缺少必需字段', `${path}.${key}`)
  }
}

function header(value: unknown, type: string, required: readonly string[], optional: readonly string[] = [], path = '$'): Obj {
  shape(value, ['schema', 'registry', 'type', ...required], optional, path)
  requireValue(value.schema === 1, '协议版本不受支持', `${path}.schema`)
  requireValue(value.registry === REGISTRY_ID, 'Registry 标识不匹配', `${path}.registry`)
  requireValue(value.type === type, '对象类型不匹配', `${path}.type`)
  return value
}

function text(value: unknown, path: string, minimum = 1): string {
  requireValue(typeof value === 'string' && value.length >= minimum, '须为有效字符串', path)
  return value
}

function integer(value: unknown, path: string, minimum = 0): number {
  requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum, '须为允许范围内的安全整数', path)
  return value
}

function boolean(value: unknown, path: string): boolean {
  requireValue(typeof value === 'boolean', '须为布尔值', path)
  return value
}

function choice<T extends string>(value: unknown, values: readonly T[], path: string): T {
  requireValue(typeof value === 'string' && (values as readonly string[]).includes(value), '枚举值不受支持', path)
  return value as T
}

function list(value: unknown, path: string, minimum = 0, maximum = Number.POSITIVE_INFINITY): unknown[] {
  requireValue(Array.isArray(value) && value.length >= minimum && value.length <= maximum, '数组长度不符合约束', path)
  return value
}

function unique<T>(value: readonly T[], keyFn: (item: T) => string, path: string): void {
  const seen = new Set<string>()
  for (let i = 0; i < value.length; i++) {
    const k = keyFn(value[i]!)
    requireValue(!seen.has(k), '集合出现重复项', `${path}[${i}]`)
    seen.add(k)
  }
}

function strings(value: unknown, path: string, minimum = 0): string[] {
  const arr = list(value, path, minimum)
  const out = arr.map((item, i) => text(item, `${path}[${i}]`))
  unique(out, (item) => item, path)
  return out
}

function digest(value: unknown, path: string): `sha256:${string}` {
  requireValue(typeof value === 'string' && DIGEST.test(value), '摘要格式不符合协议', path)
  return value as `sha256:${string}`
}

function stableId(value: unknown, path: string): string {
  requireValue(typeof value === 'string' && value.length >= 3 && value.length <= 128 && ID.test(value), '发行 ID 格式不符合协议', path)
  return value
}

function checked<T>(operation: () => T, message: string, path: string): T {
  try {
    return operation()
  } catch (error) {
    if (error instanceof RegistryProtocolError) invalid(message, path)
    throw error
  }
}

function version(value: unknown, path: string): string {
  return checked(() => { parseSemver(value); return value as string }, '版本格式不符合协议', path)
}

function range(value: unknown, path: string): string {
  return checked(() => validateSemverRange(value), '版本区间不符合协议', path)
}

function timestamp(value: unknown, path: string): number {
  requireValue(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value), '时间须为 UTC 整秒', path)
  const ms = Date.parse(value)
  requireValue(Number.isFinite(ms) && new Date(ms).toISOString() === `${value.slice(0, -1)}.000Z`, '时间不是有效日历时刻', path)
  return ms
}

function validity(value: Obj, path: string, maximum = Number.POSITIVE_INFINITY): void {
  const issued = timestamp(value.issuedAt, `${path}.issuedAt`)
  const expires = timestamp(value.expiresAt, `${path}.expiresAt`)
  requireValue(expires > issued && expires - issued <= maximum, '有效期不符合协议', `${path}.expiresAt`)
}

function environments(value: unknown, path: string, minimum = 1): string[] {
  const arr = list(value, path, minimum, 2)
  const out = arr.map((item, i) => choice(item, ENVIRONMENTS, `${path}[${i}]`))
  unique(out, (item) => item, path)
  return out
}

function ref(value: unknown, path: string): { sha256: `sha256:${string}`; bytes: number } {
  shape(value, ['sha256', 'bytes'], [], path)
  return {
    sha256: digest(value.sha256, `${path}.sha256`),
    bytes: integer(value.bytes, `${path}.bytes`, 1),
  }
}

function zipRef(value: unknown, path: string): void {
  shape(value, ['sha256', 'bytes', 'url', 'mediaType'], [], path)
  const sha = digest(value.sha256, `${path}.sha256`)
  integer(value.bytes, `${path}.bytes`, 1)
  requireValue(value.mediaType === 'application/zip', '归档媒体类型不匹配', `${path}.mediaType`)
  requireValue(value.url === `/v1/blobs/sha256/${sha.slice(7)}.zip`, '归档 URL 必须由自身摘要唯一推导', `${path}.url`)
}

function base64Url(value: unknown, path: string, expectedBytes?: number): Uint8Array {
  return checked(() => decodeBase64Url(value, expectedBytes), 'Base64url 编码或字节长度不符合协议', path)
}

function publicKey(value: unknown, path: string, expectedAlg?: string): { keyId: `sha256:${string}`; alg: string } {
  shape(value, ['keyId', 'alg', 'publicKey'], [], path)
  const keyId = digest(value.keyId, `${path}.keyId`)
  const alg = choice(value.alg, expectedAlg ? [expectedAlg] : [DAILY, OFFLINE], `${path}.alg`)
  base64Url(value.publicKey, `${path}.publicKey`, KEY_BYTES[alg])
  return { keyId, alg }
}

function signature(value: unknown, role: (typeof ROLES)[number] | 'publisher', path: string): { keyId: `sha256:${string}` } {
  shape(value, ['role', 'keyId', 'alg', 'value'], [], path)
  requireValue(value.role === role, '签名角色不匹配', `${path}.role`)
  const alg = role === 'root' ? OFFLINE : DAILY
  requireValue(value.alg === alg, '角色签名算法不匹配', `${path}.alg`)
  const keyId = digest(value.keyId, `${path}.keyId`)
  base64Url(value.value, `${path}.value`, SIGNATURE_BYTES[alg])
  return { keyId }
}

function envelope(value: unknown, path: string): asserts value is Obj {
  shape(value, ['signed', 'signatures'], [], path)
}

function oneSignature(value: unknown, role: (typeof ROLES)[number] | 'publisher', path: string): void {
  const arr = list(value, path, 1, 1)
  signature(arr[0], role, `${path}[0]`)
}

function commit(value: unknown, path: string): void {
  requireValue(typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value), '须为完整 Git 对象 ID', path)
}

const BIDI_OR_INVISIBLE_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\uE000-\uF8FF]/u
const HAS_LATIN_RE = /\p{Script=Latin}/u
const HAS_CYRILLIC_OR_GREEK_RE = /(?:\p{Script=Cyrillic}|\p{Script=Greek})/u

function safeDisplayName(value: unknown, path: string, maxLen = 128): string {
  const s = text(value, path)
  requireValue(s.length <= maxLen && s === s.trim(), '显示名称长度越界或存在首尾空白', path)
  requireValue(!BIDI_OR_INVISIBLE_RE.test(s), '显示名称禁止包含控制字符、方向控制符或零宽字符', path)
  requireValue(!(HAS_LATIN_RE.test(s) && HAS_CYRILLIC_OR_GREEK_RE.test(s)), '显示名称禁止混用拉丁字母与西里尔／希腊形近脚本', path)
  return s
}

function parseIPv4Octets(hostname: string): number[] | null {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return null
  const parts = hostname.split('.').map(Number)
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return parts
}

function isPrivateIPv4Octets(parts: readonly number[]): boolean {
  const a = parts[0] ?? 0
  const b = parts[1] ?? 0
  const c = parts[2] ?? 0
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
}

function isPrivateIPv4(hostname: string): boolean {
  const parts = parseIPv4Octets(hostname)
  return parts !== null && isPrivateIPv4Octets(parts)
}

function parseIPv6Hextets(raw: string): number[] | null {
  const ip = raw.toLowerCase()
  const doubleColon = ip.indexOf('::')
  if (doubleColon !== -1 && ip.indexOf('::', doubleColon + 2) !== -1) return null
  const expandSide = (part: string): number[] | null => {
    if (!part) return []
    const pieces = part.split(':')
    const out: number[] = []
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!
      if (i === pieces.length - 1 && piece.includes('.')) {
        const octets = parseIPv4Octets(piece)
        if (!octets) return null
        out.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!)
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(piece)) return null
        out.push(Number.parseInt(piece, 16))
      }
    }
    return out
  }
  if (doubleColon === -1) {
    const groups = expandSide(ip)
    return groups && groups.length === 8 ? groups : null
  }
  const left = expandSide(ip.slice(0, doubleColon))
  const right = expandSide(ip.slice(doubleColon + 2))
  if (!left || !right || left.length + right.length >= 8) return null
  return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right]
}

function isPrivateIPv6(hostname: string): boolean {
  if (!hostname.startsWith('[') || !hostname.endsWith(']')) return false
  const groups = parseIPv6Hextets(hostname.slice(1, -1))
  if (!groups) return true
  const g0 = groups[0]!
  const g1 = groups[1]!
  const g2 = groups[2]!
  const g3 = groups[3]!
  const g4 = groups[4]!
  const g5 = groups[5]!
  const g6 = groups[6]!
  const g7 = groups[7]!
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0
  // 未指定 :: 与回环 ::1
  if (firstFiveZero && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true
  // IPv4 映射 ::ffff:0:0/96（含完整 8 段展开）与兼容 ::/96
  if (firstFiveZero && (g5 === 0xffff || g5 === 0)) {
    return isPrivateIPv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff])
  }
  // IPv4-Translated ::ffff:0:0:0/96
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isPrivateIPv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff])
  }
  // NAT64 Well-Known Prefix 64:ff9b::/96 与 Local-Use Prefix 64:ff9b:1::/48
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPrivateIPv4Octets([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff])
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true
  // Discard 0100::/64、Teredo 2001:0000::/32、Documentation 2001:0db8::/32
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true
  if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8)) return true
  // 6to4 2002::/16 内嵌私有 IPv4
  if (g0 === 0x2002 && isPrivateIPv4Octets([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff])) return true
  // ULA fc00::/7、Link-Local fe80::/10、Site-Local fec0::/10、Multicast ff00::/8
  if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0 || (g0 & 0xff00) === 0xff00) {
    return true
  }
  return false
}

function sourceURL(value: unknown, path: string): void {
  const s = text(value, path)
  requireValue(s === s.trim() && !/[\u0000-\u0020\u007f\\]/.test(s), '来源 URL 不得包含空白、控制字符或反斜线', path)
  let url: URL
  try {
    url = new URL(s)
  } catch {
    invalid('来源须为有效 HTTPS URL', path)
  }
  requireValue(url.protocol === 'https:' && !url.username && !url.password && !!url.hostname, '来源须为无凭据 HTTPS URL', path)
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  requireValue(
    hostname !== 'localhost' && !hostname.endsWith('.localhost') && !isPrivateIPv4(hostname) && !isPrivateIPv6(hostname),
    '来源不得指向字面本机或非公开地址',
    path,
  )
}

function source(value: unknown, path: string): void {
  object(value, path)
  const mode = choice(value.mode, ['prebuilt', 'build'], `${path}.mode`)
  shape(value, ['mode', 'repository', 'commit', ...(mode === 'prebuilt' ? ['url'] : ['recipeId', 'lockfileSha256'])], [], path)
  sourceURL(value.repository, `${path}.repository`)
  commit(value.commit, `${path}.commit`)
  if (mode === 'prebuilt') sourceURL(value.url, `${path}.url`)
  else {
    text(value.recipeId, `${path}.recipeId`)
    digest(value.lockfileSha256, `${path}.lockfileSha256`)
  }
}

function relativePath(value: unknown, path: string, allowDot = false): string {
  const s = text(value, path)
  if (allowDot && s === '.') return s
  requireValue(
    !/[\u0000-\u001f\u007f\\]/.test(s) && !s.startsWith('/') &&
    s.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
    !/^[A-Za-z]:/.test(s),
    '须为安全的相对归档路径',
    path,
  )
  return s
}

function permissions(value: unknown, path: string) {
  shape(value, ['caps', 'registers', 'writes', 'flagNamespaces', 'persistence'], [], path)
  const capsArr = list(value.caps, `${path}.caps`) as Obj[]
  capsArr.forEach((item, i) => {
    const p = `${path}.caps[${i}]`
    shape(item, ['name', 'optional'], [], p)
    text(item.name, `${p}.name`)
    boolean(item.optional, `${p}.optional`)
  })
  unique(capsArr, (item) => String(item.name), `${path}.caps`)
  const regsArr = list(value.registers, `${path}.registers`) as Obj[]
  regsArr.forEach((item, i) => {
    const p = `${path}.registers[${i}]`
    shape(item, ['slot', 'name'], ['formats'], p)
    text(item.slot, `${p}.slot`)
    text(item.name, `${p}.name`)
    if (Object.hasOwn(item, 'formats')) strings(item.formats, `${p}.formats`, 1)
  })
  unique(regsArr, (item) => `${String(item.slot)}\0${String(item.name)}`, `${path}.registers`)
  shape(value.writes, ['hooks', 'intercepts', 'isolateProvides', 'invokes'], [], `${path}.writes`)
  const writes = value.writes
  const hooksArr = list(writes.hooks, `${path}.writes.hooks`) as Obj[]
  hooksArr.forEach((item, i) => {
    const p = `${path}.writes.hooks[${i}]`
    shape(item, ['slot', 'phase'], [], p)
    text(item.slot, `${p}.slot`)
    choice(item.phase, ['before', 'after', 'replace'], `${p}.phase`)
  })
  unique(hooksArr, (item) => `${String(item.slot)}\0${String(item.phase)}`, `${path}.writes.hooks`)
  const intercepts = strings(writes.intercepts, `${path}.writes.intercepts`)
  const isolateProvides = strings(writes.isolateProvides, `${path}.writes.isolateProvides`)
  const invokes = strings(writes.invokes, `${path}.writes.invokes`)
  strings(value.flagNamespaces, `${path}.flagNamespaces`)
  requireValue(
    value.persistence === 'none' || value.persistence === 'closed' || value.persistence === 'public' || value.persistence === null,
    '持久化等级不受支持',
    `${path}.persistence`,
  )
  return { caps: capsArr, registers: regsArr, hooks: hooksArr, intercepts, isolateProvides, invokes, persistence: value.persistence }
}

function validateUnit(value: unknown, path: string): { id: string; dir: string; version: string; kind: string } {
  object(value, path)
  const kind = choice(value.kind, UNITS, `${path}.kind`)
  const isData = kind === 'datapack' || kind === 'resourcepack'
  shape(value, ['dir', 'id', 'version', 'targets', 'archiveHash', 'permissions', 'kind', 'execution', isData ? 'ir' : 'entry'], [], path)
  const dir = relativePath(value.dir, `${path}.dir`, true)
  const uid = stableId(value.id, `${path}.id`)
  const ver = version(value.version, `${path}.version`)
  strings(value.targets, `${path}.targets`)
  digest(value.archiveHash, `${path}.archiveHash`)
  const perm = permissions(value.permissions, `${path}.permissions`)
  if (isData) {
    requireValue(value.execution === 'data', '声明式单元不得采用代码执行等级', `${path}.execution`)
    text(value.ir, `${path}.ir`)
    requireValue(perm.caps.length === 0 && perm.registers.length === 0, '数据单元不得声明代码能力或登记位', `${path}.permissions`)
    requireValue(
      perm.hooks.length === 0 && perm.intercepts.length === 0 && perm.isolateProvides.length === 0 && perm.invokes.length === 0,
      '数据单元不得声明代码写边或受控调用',
      `${path}.permissions.writes`,
    )
  } else {
    const execution = choice(value.execution, kind === 'plugin' ? ['isolated-codec', 'trusted-realm'] : ['trusted-realm'], `${path}.execution`)
    const entry = relativePath(value.entry, `${path}.entry`)
    requireValue(entry.startsWith('code/') && entry.length > 5, '代码入口须在 code 目录内', `${path}.entry`)
    requireValue(perm.persistence !== null, '代码单元须明确持久化声明', `${path}.permissions.persistence`)
    const hasWrites = perm.hooks.length > 0 || perm.intercepts.length > 0 || perm.isolateProvides.length > 0
    requireValue(kind === (hasWrites ? 'mod' : 'plugin'), '代码档位与宿主写边推导不一致', `${path}.kind`)
    const hasCodec = perm.registers.some((item) => item.slot === 'translate:codec@1')
    requireValue((execution === 'isolated-codec') === hasCodec, '执行等级与宿主 codec 装载路径不一致', `${path}.execution`)
    if (execution === 'isolated-codec') {
      requireValue(perm.registers.length > 0, '隔离 codec 须声明格式登记', `${path}.permissions.registers`)
      perm.registers.forEach((item, i) => {
        const p = `${path}.permissions.registers[${i}]`
        requireValue(item.slot === 'translate:codec@1', '隔离 codec 不得声明其它登记位', `${p}.slot`)
        strings(item.formats, `${p}.formats`, 1)
      })
      requireValue(
        perm.hooks.length === 0 && perm.intercepts.length === 0 && perm.isolateProvides.length === 0,
        '隔离 codec 不得声明该写边',
        `${path}.permissions.writes`,
      )
    }
  }
  return { id: uid, dir, version: ver, kind }
}

function validateDependency(value: unknown, path: string): { id: string; environments: string[] } {
  shape(value, ['id', 'range', 'version', 'manifest', 'environments', 'optional'], [], path)
  const depId = stableId(value.id, `${path}.id`)
  const r = range(value.range, `${path}.range`)
  const v = version(value.version, `${path}.version`)
  requireValue(satisfiesSemver(v, r), '锁定版本不在声明区间内', `${path}.version`)
  ref(value.manifest, `${path}.manifest`)
  const envs = environments(value.environments, `${path}.environments`)
  boolean(value.optional, `${path}.optional`)
  return { id: depId, environments: envs }
}

function validateManifestBody(value: unknown, path: string): { publisherKeyId: `sha256:${string}` } {
  const body = header(value, 'manifest', ['id', 'version', 'kind', 'name', 'summary', 'category', 'tags', 'license', 'publisher', 'hostRange', 'environments', 'units', 'dependencies', 'artifact', 'source'], [], path)
  const pkgId = stableId(body.id, `${path}.id`)
  const pkgVer = version(body.version, `${path}.version`)
  const pkgKind = choice(body.kind, KINDS, `${path}.kind`)
  safeDisplayName(body.name, `${path}.name`)
  for (const field of ['category', 'license']) text(body[field], `${path}.${field}`)
  text(body.summary, `${path}.summary`, 0)
  strings(body.tags, `${path}.tags`)
  shape(body.publisher, ['name', 'key'], [], `${path}.publisher`)
  safeDisplayName(body.publisher.name, `${path}.publisher.name`)
  const pubKey = publicKey(body.publisher.key, `${path}.publisher.key`, DAILY)
  range(body.hostRange, `${path}.hostRange`)
  const pkgEnvs = environments(body.environments, `${path}.environments`)
  const unitsArr = list(body.units, `${path}.units`, 1)
  const parsedUnits = unitsArr.map((item, i) => validateUnit(item, `${path}.units[${i}]`))
  unique(parsedUnits, (item) => item.id, `${path}.units`)
  unique(parsedUnits, (item) => item.dir, `${path}.units`)
  if (pkgKind !== 'bundle') {
    requireValue(parsedUnits.length === 1, '独立单元包只能包含一个单元', `${path}.units`)
    const only = parsedUnits[0]!
    requireValue(only.dir === '.' && only.id === pkgId && only.version === pkgVer && only.kind === pkgKind, '独立单元与外层发行身份不一致', `${path}.units[0]`)
  } else {
    const pkgNs = pkgId.split('.')[0]!
    parsedUnits.forEach((item, i) => {
      requireValue(item.id.split('.')[0] === pkgNs, '组合包所有子单元 ID 必须与外层包同属同一命名空间', `${path}.units[${i}].id`)
    })
    const dirs = parsedUnits.map((item) => item.dir.replaceAll('/', '\0')).sort()
    dirs.forEach((dir, i) => {
      requireValue(dir !== '.', '组合包单元须处于独立子目录', `${path}.units`)
      requireValue(i === 0 || !dir.startsWith(`${dirs[i - 1]!}\0`), '组合包单元目录不得相互包含', `${path}.units`)
    })
  }
  const depsArr = list(body.dependencies, `${path}.dependencies`)
  const used = new Set<string>()
  const counts = new Map<string, number>(ENVIRONMENTS.map((e) => [e, 0]))
  depsArr.forEach((item, i) => {
    const p = `${path}.dependencies[${i}]`
    const dep = validateDependency(item, p)
    requireValue(dep.id !== pkgId, '包不得依赖自身', `${p}.id`)
    for (const env of dep.environments) {
      requireValue(pkgEnvs.includes(env), '依赖环境超出当前发行环境', `${p}.environments`)
      const coordinate = `${dep.id}\0${env}`
      requireValue(!used.has(coordinate), '同环境出现重复依赖 ID', `${p}.id`)
      used.add(coordinate)
      const nextCount = (counts.get(env) ?? 0) + 1
      counts.set(env, nextCount)
      requireValue(nextCount < 128, '单环境直接依赖已超出闭包预算', `${p}.environments`)
    }
  })
  zipRef(body.artifact, `${path}.artifact`)
  source(body.source, `${path}.source`)
  return { publisherKeyId: pubKey.keyId }
}

function validateManifestDoc(value: unknown, proposal: boolean, path: string): void {
  envelope(value, path)
  const { publisherKeyId } = validateManifestBody(value.signed, `${path}.signed`)
  const sigs = list(value.signatures, `${path}.signatures`, proposal ? 1 : 2, proposal ? 1 : 2)
  const pubSig = signature(sigs[0], 'publisher', `${path}.signatures[0]`)
  requireValue(pubSig.keyId === publisherKeyId, '发布者签名指纹与正文公钥不一致', `${path}.signatures[0].keyId`)
  if (!proposal) {
    const relSig = signature(sigs[1], 'release', `${path}.signatures[1]`)
    requireValue(pubSig.keyId !== relSig.keyId, '发布者与商店发行角色不得复用密钥', `${path}.signatures`)
  }
}

function validateYank(value: unknown, path: string): void {
  envelope(value, path)
  const body = header(value.signed, 'yank', ['id', 'versions', 'reason'], [], `${path}.signed`)
  stableId(body.id, `${path}.signed.id`)
  const vers = list(body.versions, `${path}.signed.versions`, 1).map((item, i) => version(item, `${path}.signed.versions[${i}]`))
  unique(vers, (item) => item, `${path}.signed.versions`)
  text(body.reason, `${path}.signed.reason`)
  oneSignature(value.signatures, 'publisher', `${path}.signatures`)
}

function validateSubmission(value: unknown, path: string): void {
  object(value, path)
  const action = choice(value.action, ['publish', 'yank'], `${path}.action`)
  shape(value, ['action', action === 'publish' ? 'proposal' : 'request'], [], path)
  if (action === 'publish') validateManifestDoc(value.proposal, true, `${path}.proposal`)
  else validateYank(value.request, `${path}.request`)
}

function validateRoot(value: unknown, path: string): void {
  envelope(value, path)
  const p = `${path}.signed`
  const body = header(value.signed, 'root', ['version', 'issuedAt', 'expiresAt', 'keys', 'roles', 'retiredReleaseKeys', 'minCatalogSequence', 'minRevocationSequence'], ['recoveryRevocations'], p)
  integer(body.version, `${p}.version`, 1)
  validity(body, p)
  const keyItems = list(body.keys, `${p}.keys`, 1)
  const parsedKeys = keyItems.map((item, i) => publicKey(item, `${p}.keys[${i}]`))
  unique(parsedKeys, (item) => item.keyId, `${p}.keys`)
  const keysMap = new Map(parsedKeys.map((item) => [item.keyId, item]))
  shape(body.roles, ROLES, [], `${p}.roles`)
  const rolesObj = body.roles
  const assigned = new Set<string>()
  for (const role of ROLES) {
    const rp = `${p}.roles.${role}`
    const policy = rolesObj[role]
    shape(policy, ['threshold', 'keyIds'], [], rp)
    const thresh = integer(policy.threshold, `${rp}.threshold`, 1)
    if (role !== 'root') requireValue(thresh === 1, 'v1 在线角色阈值固定为 1', `${rp}.threshold`)
    const keyIds = list(policy.keyIds, `${rp}.keyIds`, 1)
    keyIds.forEach((item, i) => {
      const kp = `${rp}.keyIds[${i}]`
      const kd = digest(item, kp)
      const kEntry = keysMap.get(kd)
      requireValue(!!kEntry, '角色引用未登记公钥', kp)
      requireValue(!assigned.has(kd), '角色不得重复或跨角色复用公钥', kp)
      requireValue(kEntry.alg === (role === 'root' ? OFFLINE : DAILY), '公钥算法与根角色不匹配', kp)
      assigned.add(kd)
    })
    requireValue(thresh <= keyIds.length, '根阈值超过可用公钥数', `${rp}.threshold`)
  }
  const retiredArr = list(body.retiredReleaseKeys, `${p}.retiredReleaseKeys`)
  const retiredIds = retiredArr.map((item, i) => {
    const rp = `${p}.retiredReleaseKeys[${i}]`
    shape(item, ['key', 'accepted'], [], rp)
    const kEntry = publicKey(item.key, `${rp}.key`, DAILY)
    ref(item.accepted, `${rp}.accepted`)
    requireValue(!assigned.has(kEntry.keyId), '退役发行密钥不得仍获当前角色授权', `${rp}.key.keyId`)
    return kEntry.keyId
  })
  unique(retiredIds, (item) => item, `${p}.retiredReleaseKeys`)
  integer(body.minCatalogSequence, `${p}.minCatalogSequence`)
  const minRevSeq = integer(body.minRevocationSequence, `${p}.minRevocationSequence`)
  if (Object.hasOwn(body, 'recoveryRevocations')) {
    ref(body.recoveryRevocations, `${p}.recoveryRevocations`)
    requireValue(minRevSeq >= 1, '恢复基线序号必须至少为 1', `${p}.minRevocationSequence`)
  }
  const sigs = list(value.signatures, `${path}.signatures`, 1)
  const parsedSigs = sigs.map((item, i) => signature(item, 'root', `${path}.signatures[${i}]`))
  unique(parsedSigs, (item) => item.keyId, `${path}.signatures`)
}

function validateCatalogHead(value: unknown, path: string): void {
  envelope(value, path)
  const p = `${path}.signed`
  const body = header(value.signed, 'catalog-head', ['sequence', 'rootVersion', 'issuedAt', 'expiresAt', 'minRevocationSequence', 'index'], [], p)
  integer(body.sequence, `${p}.sequence`, 1)
  integer(body.rootVersion, `${p}.rootVersion`, 1)
  integer(body.minRevocationSequence, `${p}.minRevocationSequence`)
  validity(body, p, 86_400_000)
  ref(body.index, `${p}.index`)
  oneSignature(value.signatures, 'catalog', `${path}.signatures`)
}

function validateSelector(value: unknown, path: string): void {
  object(value, path)
  const kind = choice(value.kind, ['id', 'versions', 'zip', 'unit-hash', 'key'], `${path}.kind`)
  const fields: Record<string, readonly string[]> = {
    id: ['id'],
    versions: ['id', 'range'],
    zip: ['sha256'],
    'unit-hash': ['archiveHash'],
    key: ['role', 'keyId'],
  }
  shape(value, ['kind', ...fields[kind]!], [], path)
  if (kind === 'id' || kind === 'versions') stableId(value.id, `${path}.id`)
  if (kind === 'versions') range(value.range, `${path}.range`)
  if (kind === 'zip') digest(value.sha256, `${path}.sha256`)
  if (kind === 'unit-hash') digest(value.archiveHash, `${path}.archiveHash`)
  if (kind === 'key') {
    choice(value.role, ['publisher', 'release'], `${path}.role`)
    digest(value.keyId, `${path}.keyId`)
  }
}

function validateRevocations(value: unknown, path: string): void {
  envelope(value, path)
  const p = `${path}.signed`
  const body = header(value.signed, 'revocation-list', ['sequence', 'rootVersion', 'issuedAt', 'expiresAt', 'entries'], [], p)
  integer(body.sequence, `${p}.sequence`, 1)
  integer(body.rootVersion, `${p}.rootVersion`, 1)
  validity(body, p, 21_600_000)
  const entries = list(body.entries, `${p}.entries`) as Obj[]
  const ruleIds: string[] = []
  entries.forEach((item, i) => {
    const ep = `${p}.entries[${i}]`
    shape(item, ['ruleId', 'selector', 'reason', 'notice', 'issuedAt'], [], ep)
    ruleIds.push(text(item.ruleId, `${ep}.ruleId`))
    validateSelector(item.selector, `${ep}.selector`)
    choice(item.reason, ['malware', 'vulnerability', 'key-compromise', 'integrity'], `${ep}.reason`)
    text(item.notice, `${ep}.notice`)
    requireValue(timestamp(item.issuedAt, `${ep}.issuedAt`) <= Date.parse(String(body.issuedAt)), '吊销规则签发时间不得晚于列表', `${ep}.issuedAt`)
  })
  unique(ruleIds, (item) => item, `${p}.entries`)
  oneSignature(value.signatures, 'revocation', `${path}.signatures`)
}

function validateCard(value: unknown, path: string): string {
  shape(value, ['id', 'name', 'summary', 'kind', 'category', 'tags', 'environments', 'latestStable', 'listed', 'detail'], [], path)
  const cid = stableId(value.id, `${path}.id`)
  safeDisplayName(value.name, `${path}.name`)
  text(value.summary, `${path}.summary`, 0)
  choice(value.kind, KINDS, `${path}.kind`)
  text(value.category, `${path}.category`)
  strings(value.tags, `${path}.tags`)
  const listed = boolean(value.listed, `${path}.listed`)
  const envs = environments(value.environments, `${path}.environments`, listed ? 1 : 0)
  if (value.latestStable !== null) {
    const ls = version(value.latestStable, `${path}.latestStable`)
    requireValue(isStableSemver(ls), '稳定版字段不得指向预发行版', `${path}.latestStable`)
  }
  requireValue(listed || (envs.length === 0 && value.latestStable === null), '全撤架卡片不得保留可装环境或稳定版', path)
  ref(value.detail, `${path}.detail`)
  return cid
}

function validateCatalogIndex(value: unknown, path: string): void {
  const body = header(value, 'catalog-index', ['listedCount', 'featured', 'directory'], [], path)
  const count = integer(body.listedCount, `${path}.listedCount`)
  const featured = list(body.featured, `${path}.featured`, 0, 12) as Obj[]
  const ids: string[] = []
  featured.forEach((item, i) => {
    ids.push(validateCard(item, `${path}.featured[${i}]`))
    requireValue(item.listed === true, '精选卡片必须仍在架', `${path}.featured[${i}].listed`)
  })
  unique(ids, (item) => item, `${path}.featured`)
  requireValue(count >= featured.length, '在架数量少于精选卡片数', `${path}.listedCount`)
  ref(body.directory, `${path}.directory`)
}

function validateCatalogDirectory(value: unknown, path: string): void {
  const body = header(value, 'catalog-directory', ['pages'], [], path)
  const pages = list(body.pages, `${path}.pages`)
  const parsedPages: Array<{ firstId: string; lastId: string; pageSha: string }> = []
  pages.forEach((item, i) => {
    const p = `${path}.pages[${i}]`
    shape(item, ['firstId', 'lastId', 'page'], [], p)
    const firstId = stableId(item.firstId, `${p}.firstId`)
    const lastId = stableId(item.lastId, `${p}.lastId`)
    requireValue(firstId <= lastId, '分页区间必须正向', p)
    requireValue(i === 0 || parsedPages[i - 1]!.lastId < firstId, '分页区间必须有序且不重叠', p)
    const pageRef = ref(item.page, `${p}.page`)
    parsedPages.push({ firstId, lastId, pageSha: pageRef.sha256 })
  })
  unique(parsedPages, (item) => item.pageSha, `${path}.pages`)
}

function validateCatalogPage(value: unknown, path: string): void {
  const body = header(value, 'catalog-page', ['items'], [], path)
  const items = list(body.items, `${path}.items`, 1)
  const ids: string[] = []
  items.forEach((item, i) => {
    const cid = validateCard(item, `${path}.items[${i}]`)
    requireValue(i === 0 || ids[i - 1]! < cid, '卡片必须按唯一 ID 升序排列', `${path}.items[${i}]`)
    ids.push(cid)
  })
}

function validateCatalogDetail(value: unknown, path: string): void {
  const body = header(value, 'catalog-detail', ['id', 'versions'], [], path)
  stableId(body.id, `${path}.id`)
  const versions = list(body.versions, `${path}.versions`, 1)
  const seenVersions: string[] = []
  versions.forEach((item, i) => {
    const p = `${path}.versions[${i}]`
    object(item, p)
    const st = choice(item.state, ['listed', 'yanked'], `${p}.state`)
    shape(item, ['state', 'version', 'environments', 'hostRange', 'manifest', ...(st === 'yanked' ? ['reason'] : [])], [], p)
    const ver = version(item.version, `${p}.version`)
    requireValue(i === 0 || compareSemver(seenVersions[i - 1]!, ver) > 0, '历史版本必须按 SemVer 严格降序排列', `${p}.version`)
    seenVersions.push(ver)
    environments(item.environments, `${p}.environments`)
    range(item.hostRange, `${p}.hostRange`)
    ref(item.manifest, `${p}.manifest`)
    if (st === 'yanked') text(item.reason, `${p}.reason`)
  })
}

function validateApprovals(value: unknown, path: string): void {
  const body = header(value, 'retired-approvals', ['keyId', 'manifestDigests'], [], path)
  digest(body.keyId, `${path}.keyId`)
  const digests = list(body.manifestDigests, `${path}.manifestDigests`).map((item, i) => digest(item, `${path}.manifestDigests[${i}]`))
  unique(digests, (item) => item, `${path}.manifestDigests`)
}

function validateVersionBinding(value: unknown, path: string): void {
  const body = header(value, 'version-binding', ['id', 'version', 'proposalSha256', 'manifest', 'mergeCommit'], [], path)
  stableId(body.id, `${path}.id`)
  version(body.version, `${path}.version`)
  digest(body.proposalSha256, `${path}.proposalSha256`)
  ref(body.manifest, `${path}.manifest`)
  commit(body.mergeCommit, `${path}.mergeCommit`)
}

function validateUnitBinding(value: unknown, path: string): void {
  const body = header(value, 'unit-binding', ['id', 'version', 'archiveHash', 'publisherKeyId'], [], path)
  stableId(body.id, `${path}.id`)
  version(body.version, `${path}.version`)
  digest(body.archiveHash, `${path}.archiveHash`)
  digest(body.publisherKeyId, `${path}.publisherKeyId`)
}

function validateIntent(value: unknown, path: string): void {
  const body = header(value, 'install-intent', ['id', 'version'], ['manifestSha256'], path)
  stableId(body.id, `${path}.id`)
  version(body.version, `${path}.version`)
  if (Object.hasOwn(body, 'manifestSha256')) digest(body.manifestSha256, `${path}.manifestSha256`)
}

function validateMessage(value: unknown, type: 'install-challenge' | 'install-request' | 'install-result', path: string): void {
  if (type === 'install-result') {
    object(value, path)
    const status = choice(value.status, ['awaiting-confirmation', 'installed', 'cancelled', 'failed'], `${path}.status`)
    const body = header(value, type, ['requestId', 'status', ...(status === 'failed' ? ['code'] : [])], [], path)
    base64Url(body.requestId, `${path}.requestId`, 16)
    if (status === 'failed') choice(body.code, FAILURES, `${path}.code`)
    return
  }
  const body = header(value, type, ['requestId', 'challenge', ...(type === 'install-request' ? ['intent'] : [])], [], path)
  base64Url(body.requestId, `${path}.requestId`, 16)
  requireValue(base64Url(body.challenge, `${path}.challenge`).length >= 16, 'challenge 随机值至少需要 128 位', `${path}.challenge`)
  requireValue(body.challenge !== body.requestId, 'challenge 与请求 ID 须独立生成', `${path}.challenge`)
  if (type === 'install-request') validateIntent(body.intent, `${path}.intent`)
}

function validateReceipt(value: unknown, path: string): void {
  shape(value, ['registry', 'packageId', 'generation', 'environment', 'graph', 'grantedPermissionsSha256', 'rootVersion', 'catalogSequence', 'revocationSequence'], [], path)
  requireValue(value.registry === REGISTRY_ID, 'Registry 标识不匹配', `${path}.registry`)
  const packageId = stableId(value.packageId, `${path}.packageId`)
  integer(value.generation, `${path}.generation`, 1)
  choice(value.environment, ENVIRONMENTS, `${path}.environment`)
  for (const field of ['rootVersion', 'catalogSequence', 'revocationSequence']) integer(value[field], `${path}.${field}`, 1)
  digest(value.grantedPermissionsSha256, `${path}.grantedPermissionsSha256`)
  const graphArr = list(value.graph, `${path}.graph`, 1, 128)
  const parsedNodes = graphArr.map((item, i) => {
    const p = `${path}.graph[${i}]`
    shape(item, ['id', 'version', 'manifest', 'zipSha256', 'dependencies'], [], p)
    const gid = stableId(item.id, `${p}.id`)
    version(item.version, `${p}.version`)
    ref(item.manifest, `${p}.manifest`)
    digest(item.zipSha256, `${p}.zipSha256`)
    const deps = list(item.dependencies, `${p}.dependencies`, 0, 128).map((dep, j) => stableId(dep, `${p}.dependencies[${j}]`))
    unique(deps, (dep) => dep, `${p}.dependencies`)
    return { id: gid, dependencies: deps }
  })
  unique(parsedNodes, (item) => item.id, `${path}.graph`)
  const graphMap = new Map(parsedNodes.map((item) => [item.id, item]))
  requireValue(graphMap.has(packageId), '回执图缺少根包', `${path}.packageId`)
  for (const item of parsedNodes) {
    for (const dep of item.dependencies) requireValue(graphMap.has(dep), '回执依赖不在闭包内', `${path}.graph`)
  }
  const visiting = new Set<string>()
  const heights = new Map<string, number>()
  function visit(current: string, depth: number): number {
    requireValue(depth <= 16, '回执依赖深度超过预算', `${path}.graph`)
    requireValue(!visiting.has(current), '回执依赖出现环', `${path}.graph`)
    const cached = heights.get(current)
    if (cached !== undefined) {
      requireValue(depth + cached - 1 <= 16, '回执依赖深度超过预算', `${path}.graph`)
      return cached
    }
    visiting.add(current)
    let height = 1
    for (const child of graphMap.get(current)!.dependencies) height = Math.max(height, 1 + visit(child, depth + 1))
    visiting.delete(current)
    heights.set(current, height)
    return height
  }
  visit(packageId, 1)
  requireValue(heights.size === graphMap.size, '回执图包含根包不可达的单元', `${path}.graph`)
}

const VALIDATORS: Record<string, (value: unknown, path: string) => void> = {
  manifest: (value, path) => validateManifestDoc(value, false, path),
  proposal: (value, path) => validateManifestDoc(value, true, path),
  submission: validateSubmission,
  root: validateRoot,
  'catalog-head': validateCatalogHead,
  'revocation-list': validateRevocations,
  'catalog-index': validateCatalogIndex,
  'catalog-directory': validateCatalogDirectory,
  'catalog-page': validateCatalogPage,
  'catalog-detail': validateCatalogDetail,
  'retired-approvals': validateApprovals,
  'version-binding': validateVersionBinding,
  'unit-binding': validateUnitBinding,
  'install-intent': validateIntent,
  'install-challenge': (value, path) => validateMessage(value, 'install-challenge', path),
  'install-request': (value, path) => validateMessage(value, 'install-request', path),
  'install-result': (value, path) => validateMessage(value, 'install-result', path),
  'install-receipt': validateReceipt,
}

export const DOCUMENT_KINDS = Object.freeze(Object.keys(VALIDATORS))

export function validateDocument<T = unknown>(value: unknown, options: { readonly kind?: string } = {}): T {
  const serialized = canonicalize(value)
  object(value, '$')
  let kind = options.kind
  if (kind === undefined) {
    if (Object.hasOwn(value, 'action')) kind = 'submission'
    else if (Object.hasOwn(value, 'signed')) {
      const signed = value.signed as Obj | undefined
      const type = signed?.type
      kind = type === 'manifest' && Array.isArray(value.signatures) && value.signatures.length === 1 ? 'proposal' : String(type ?? '')
    } else if (Object.hasOwn(value, 'type')) kind = String(value.type)
    else if (Object.hasOwn(value, 'packageId') && Object.hasOwn(value, 'graph')) kind = 'install-receipt'
  }
  if (typeof kind !== 'string' || !Object.hasOwn(VALIDATORS, kind)) {
    fail('INVALID_KIND', '对象类型无法识别或不受支持', '$')
  }
  requireValue(encoder.encode(serialized).byteLength <= (LIMITS[kind] ?? 8_388_608), '对象超过该类型的字节预算', '$')
  VALIDATORS[kind]!(value, '$')
  return value as T
}

export type ValidatedRoot = RegistryRootDocument
export type ValidatedManifest = RegistryPackageManifestDocument
