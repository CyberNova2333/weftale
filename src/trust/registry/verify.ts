// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Registry v1 纯密码学验签原语：仅接受 ML-DSA-65 与 SLH-DSA-SHA2-192s，先试原生 WebCrypto，
// 仅在 NotSupportedError 时回退给 Boot 注入的 verifyFallback（@noble/post-quantum）。

import type { RegistryVerificationRequest } from '../../host/shared/registry-context'
import type {
  RegistryAlgorithm,
  RegistryDigest,
  RegistryHeadDocument,
  RegistryJsonRef,
  RegistryPackageManifestDocument,
  RegistryPublicKey,
  RegistryRetiredApprovals,
  RegistryRevocationsDocument,
  RegistryRole,
  RegistryRootDocument,
  RegistrySignature,
  RegistryWatermark,
} from '../../shared/registry-types'
import { REGISTRY_ID } from '../../shared/registry-types'
import { copyPlainBytes, strictByteView } from './bytes'
import { fail } from './errors'
import { canonicalize, decodeBase64Url, parseStrictJSON } from './json'
import { validateDocument } from './validate'

const encoder = new TextEncoder()
const MIB = 1024 * 1024
const CLOCK_SKEW_MS = 5 * 60 * 1000

const PROFILES: Record<RegistryAlgorithm, { readonly name: string; readonly keyBytes: number; readonly signatureBytes: number }> = {
  'ml-dsa-65': Object.freeze({ name: 'ML-DSA-65', keyBytes: 1952, signatureBytes: 3309 }),
  'slh-dsa-sha2-192s': Object.freeze({ name: 'SLH-DSA-SHA2-192s', keyBytes: 48, signatureBytes: 16224 }),
}

const ROLE_TYPES: Record<RegistryRole, readonly string[]> = {
  root: ['root'],
  publisher: ['manifest', 'yank'],
  release: ['manifest'],
  catalog: ['catalog-head'],
  revocation: ['revocation-list'],
}

export type VerifyFallbackFn = (request: RegistryVerificationRequest) => Promise<boolean>

export interface CryptoVerifyOptions {
  readonly subtle?: SubtleCrypto
  readonly fallback?: VerifyFallbackFn
  readonly now?: number
}

function freezeJSON<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) freezeJSON(item)
    Object.freeze(value)
  }
  return value
}

function documentBudget(kind: string): number {
  if (kind === 'root') return 256 * 1024
  if (kind === 'catalog-head' || kind === 'catalog-index') return 32 * 1024
  if (kind === 'catalog-page') return 128 * 1024
  return 8 * MIB
}

function plainSnapshot<T = unknown>(input: unknown, maxBytes = 8 * MIB): T {
  let doc: unknown
  if (typeof input === 'string') {
    doc = parseStrictJSON(input, { canonical: true, maxBytes, maxDepth: 64, maxNodes: 200_000 })
  } else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    doc = parseStrictJSON(copyPlainBytes(input, maxBytes), { canonical: true, maxBytes, maxDepth: 64, maxNodes: 200_000 })
  } else {
    const text = canonicalize(input, { maxBytes, maxDepth: 64, maxNodes: 200_000 })
    doc = parseStrictJSON(text, { canonical: true, maxBytes, maxDepth: 64, maxNodes: 200_000 })
  }
  return freezeJSON(doc) as T
}

function prepare<T>(input: unknown, kind: string): { document: T; text: string; data: Uint8Array } {
  const budget = documentBudget(kind)
  const document = validateDocument<T>(plainSnapshot(input, budget), { kind })
  const text = canonicalize(document, { maxBytes: budget })
  return { document, text, data: encoder.encode(text) }
}

function resolveEnv(options: CryptoVerifyOptions = {}): { subtle: SubtleCrypto | undefined; fallback: VerifyFallbackFn | undefined } {
  const subtle = options.subtle ?? globalThis.crypto?.subtle
  const fallback = options.fallback
  if (fallback !== undefined && typeof fallback !== 'function') fail('INVALID_INPUT', '兼容验签器必须是可信调用方提供的函数')
  return { subtle, fallback }
}

function resolveClock(options: { readonly now?: number }): number {
  const now = options.now ?? Date.now()
  if (!Number.isSafeInteger(now) || now < 0) fail('INVALID_INPUT', '当前时间必须是有效的毫秒整数')
  return now
}

function assertTime(body: { readonly issuedAt: string; readonly expiresAt: string }, now: number, maxLifetime = Number.POSITIVE_INFINITY, allowExpired = false): void {
  const issued = Date.parse(body.issuedAt)
  const expires = Date.parse(body.expiresAt)
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued || expires - issued > maxLifetime) {
    fail('METADATA_INVALID', '元数据有效期不符合协议')
  }
  if (issued > now + CLOCK_SKEW_MS) fail('METADATA_INVALID', '元数据签发时间超前')
  if (!allowExpired && expires <= now) fail('METADATA_EXPIRED', '元数据已经到期')
}

function roleAlgorithm(role: RegistryRole): RegistryAlgorithm {
  if (!Object.hasOwn(ROLE_TYPES, role)) fail('SIGNATURE_INVALID', '未知签名角色')
  return role === 'root' ? 'slh-dsa-sha2-192s' : 'ml-dsa-65'
}

function assertRoleBody(role: RegistryRole, body: unknown): void {
  roleAlgorithm(role)
  const b = body as { schema?: unknown; registry?: unknown; type?: unknown } | null
  if (!b || b.schema !== 1 || b.registry !== REGISTRY_ID || !ROLE_TYPES[role].includes(String(b.type))) {
    fail('SIGNATURE_INVALID', '签名角色与正文类型不一致')
  }
}

function exactRecord(value: unknown, keys: readonly string[], label: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    fail('SIGNATURE_INVALID', `${label}的字段不符合协议`)
  }
}

function signatureParts(sig: RegistrySignature, key: RegistryPublicKey, role: RegistryRole) {
  exactRecord(sig, ['role', 'keyId', 'alg', 'value'], '签名')
  exactRecord(key, ['keyId', 'alg', 'publicKey'], '公钥')
  const algorithm = roleAlgorithm(role)
  if (sig.role !== role || sig.alg !== algorithm || key.alg !== algorithm ||
      sig.keyId !== key.keyId || !/^sha256:[0-9a-f]{64}$/.test(key.keyId)) {
    fail('SIGNATURE_INVALID', '签名算法、角色或公钥指纹不一致')
  }
  const profile = PROFILES[algorithm]
  return {
    algorithm,
    profile,
    publicKey: decodeBase64Url(key.publicKey, profile.keyBytes),
    signature: decodeBase64Url(sig.value, profile.signatureBytes),
  }
}

async function digestCopy(data: Uint8Array, env: { readonly subtle: SubtleCrypto | undefined }): Promise<RegistryDigest> {
  if (!env.subtle || typeof env.subtle.digest !== 'function') fail('CRYPTO_UNAVAILABLE', '当前环境没有可信 SHA-256 实现')
  let result: Uint8Array
  try {
    result = new Uint8Array(await env.subtle.digest('SHA-256', new Uint8Array(data)))
  } catch {
    fail('CRYPTO_UNAVAILABLE', 'SHA-256 计算失败')
  }
  if (result.byteLength !== 32) fail('CRYPTO_UNAVAILABLE', 'SHA-256 返回了错误长度')
  return `sha256:${Array.from(result, (item) => item.toString(16).padStart(2, '0')).join('')}`
}

async function fingerprint(key: RegistryPublicKey, env: { readonly subtle: SubtleCrypto | undefined }): Promise<void> {
  exactRecord(key, ['keyId', 'alg', 'publicKey'], '公钥')
  if (!Object.hasOwn(PROFILES, key.alg) || !/^sha256:[0-9a-f]{64}$/.test(key.keyId)) {
    fail('SIGNATURE_INVALID', '公钥算法或指纹不符合协议')
  }
  const bytes = decodeBase64Url(key.publicKey, PROFILES[key.alg].keyBytes)
  if (await digestCopy(bytes, env) !== key.keyId) fail('SIGNATURE_INVALID', '公钥字节与指纹不一致')
}

function messageFor(role: RegistryRole, signed: unknown): Uint8Array {
  assertRoleBody(role, signed)
  const prefix = encoder.encode(`weftale.registry/v1/${role}\0`)
  const body = encoder.encode(canonicalize(signed))
  const result = new Uint8Array(prefix.length + body.length)
  result.set(prefix)
  result.set(body, prefix.length)
  return result
}

async function verifyOne(
  signed: unknown,
  sig: RegistrySignature,
  key: RegistryPublicKey,
  role: RegistryRole,
  env: { readonly subtle: SubtleCrypto | undefined; readonly fallback: VerifyFallbackFn | undefined },
): Promise<void> {
  const parts = signatureParts(sig, key, role)
  assertRoleBody(role, signed)
  if (await digestCopy(parts.publicKey, env) !== key.keyId) fail('SIGNATURE_INVALID', '公钥字节与指纹不一致')
  const message = messageFor(role, signed)
  if (!env.subtle || typeof env.subtle.importKey !== 'function' || typeof env.subtle.verify !== 'function') {
    fail('CRYPTO_UNAVAILABLE', '当前环境没有原生验签接口')
  }
  const algName = parts.profile.name
  let nativeKey: CryptoKey | undefined
  let unsupported = false
  try {
    nativeKey = await (env.subtle.importKey as (format: string, keyData: BufferSource, alg: AlgorithmIdentifier, extractable: boolean, keyUsages: KeyUsage[]) => Promise<CryptoKey>)(
      'raw-public',
      new Uint8Array(parts.publicKey),
      { name: algName },
      false,
      ['verify'],
    )
  } catch (error) {
    const name = (error as { name?: unknown })?.name
    if (name === 'NotSupportedError') {
      unsupported = true
    } else if (name === 'TypeError') {
      // WebKit / Safari 在 WebIDL 枚举转换阶段即因不认识 raw-public 抛出 TypeError；
      // 仅当使用标准 raw 再次探测并明确收到 NotSupportedError 时才确认为引擎不支持该 PQ 算法。
      let probeUnsupported = false
      try {
        await env.subtle.importKey('raw', new Uint8Array(parts.publicKey), { name: algName }, false, ['verify'])
      } catch (probeError) {
        if ((probeError as { name?: unknown })?.name === 'NotSupportedError') {
          probeUnsupported = true
        }
      }
      if (probeUnsupported) unsupported = true
      else fail('SIGNATURE_INVALID', '原生验签失败')
    } else {
      fail('SIGNATURE_INVALID', '原生验签失败')
    }
  }

  let valid: boolean
  if (!unsupported) {
    try {
      valid = await env.subtle.verify({ name: algName }, nativeKey!, new Uint8Array(parts.signature), new Uint8Array(message))
    } catch (error) {
      if ((error as { name?: unknown })?.name === 'NotSupportedError') {
        unsupported = true
        valid = false
      } else {
        fail('SIGNATURE_INVALID', '原生验签失败')
      }
    }
  } else {
    valid = false
  }

  if (unsupported) {
    if (!env.fallback) fail('CRYPTO_UNAVAILABLE', '当前环境不支持指定算法，且未配置可信兼容验签器')
    try {
      valid = await env.fallback({
        algorithm: parts.algorithm,
        publicKey: new Uint8Array(parts.publicKey),
        signature: new Uint8Array(parts.signature),
        message: new Uint8Array(message),
      })
    } catch {
      fail('SIGNATURE_INVALID', '兼容验签失败')
    }
  }
  if (valid !== true) fail('SIGNATURE_INVALID', '签名无效')
}

async function checkRootKeys(root: RegistryRootDocument, env: { readonly subtle: SubtleCrypto | undefined }): Promise<void> {
  for (const key of root.signed.keys) await fingerprint(key, env)
  for (const retired of root.signed.retiredReleaseKeys) await fingerprint(retired.key, env)
}

function roleKey(root: RegistryRootDocument, role: 'root' | 'release' | 'catalog' | 'revocation', keyId: RegistryDigest): RegistryPublicKey {
  if (!root.signed.roles[role].keyIds.includes(keyId)) fail('SIGNATURE_INVALID', '该公钥未获指定角色授权')
  const key = root.signed.keys.find((item) => item.keyId === keyId)
  if (!key) fail('SIGNATURE_INVALID', '根缺少指定角色的公钥')
  return key
}

async function checkThreshold(document: RegistryRootDocument, authority: RegistryRootDocument, env: { readonly subtle: SubtleCrypto | undefined; readonly fallback: VerifyFallbackFn | undefined }): Promise<void> {
  const policy = authority.signed.roles.root
  const seen = new Set<string>()
  for (const sig of document.signatures) {
    if (!policy.keyIds.includes(sig.keyId)) continue
    if (seen.has(sig.keyId)) fail('SIGNATURE_INVALID', '同一公钥不能重复计入阈值')
    await verifyOne(document.signed, sig, roleKey(authority, 'root', sig.keyId), 'root', env)
    seen.add(sig.keyId)
  }
  if (seen.size < policy.threshold) fail('SIGNATURE_INVALID', '未满足根签名阈值')
}

function trustedRootFrom(options: { readonly trustedRoot?: unknown }): { document: RegistryRootDocument; text: string; data: Uint8Array } {
  if (options.trustedRoot === undefined) fail('TRUST_REQUIRED', '必须显式提供可信根锚或已接受的根状态')
  return prepare<RegistryRootDocument>(options.trustedRoot, 'root')
}

export function signatureMessage(role: RegistryRole, signed: unknown): Uint8Array {
  return messageFor(role, plainSnapshot(signed))
}

export async function registrySha256(input: unknown, options: CryptoVerifyOptions = {}): Promise<RegistryDigest> {
  const data = copyPlainBytes(input)
  return digestCopy(data, resolveEnv(options))
}

export async function verifyReference(input: unknown, reference: RegistryJsonRef | unknown, options: CryptoVerifyOptions & { readonly maxBytes?: number } = {}): Promise<Readonly<{ sha256: RegistryDigest; bytes: number }>> {
  const ref = plainSnapshot<Record<string, unknown>>(reference, 8192)
  const env = resolveEnv(options)
  const allowed = ['sha256', 'bytes', 'url', 'mediaType']
  if (!ref || typeof ref !== 'object' || Array.isArray(ref) ||
      Object.keys(ref).some((key) => !allowed.includes(key)) ||
      typeof ref.sha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(ref.sha256) ||
      typeof ref.bytes !== 'number' || !Number.isSafeInteger(ref.bytes) || ref.bytes < 1) {
    fail('HASH_MISMATCH', '内容引用不符合协议')
  }
  if (Object.hasOwn(ref, 'url') || Object.hasOwn(ref, 'mediaType')) {
    if (ref.mediaType !== 'application/zip' || ref.url !== `/v1/blobs/sha256/${ref.sha256.slice(7)}.zip`) {
      fail('HASH_MISMATCH', 'ZIP 位置与内容摘要不一致')
    }
  }
  const limit = options.maxBytes ?? (ref.mediaType === 'application/zip' ? 256 * MIB : 8 * MIB)
  const view = typeof input === 'string' ? encoder.encode(input) : strictByteView(input)
  if (!Number.isSafeInteger(limit) || limit < 1 || view.byteLength > limit || view.byteLength !== ref.bytes) {
    fail('HASH_MISMATCH', '实际字节数与引用或预算不一致')
  }
  const data = new Uint8Array(view)
  const digest = await digestCopy(data, env)
  if (digest !== ref.sha256) fail('HASH_MISMATCH', '实际字节与内容摘要不一致')
  return Object.freeze({ sha256: digest, bytes: data.length })
}

export async function verifyRegistrySignature(signed: unknown, sig: unknown, key: unknown, options: CryptoVerifyOptions = {}): Promise<boolean> {
  const body = plainSnapshot(signed)
  const s = plainSnapshot<RegistrySignature>(sig, 64 * 1024)
  const pub = plainSnapshot<RegistryPublicKey>(key, 8192)
  await verifyOne(body, s, pub, s.role, resolveEnv(options))
  return true
}

export interface RootProof {
  readonly document: RegistryRootDocument
  readonly sha256: RegistryDigest
  readonly bytes: number
  readonly transition: 'anchor' | 'rotation'
  readonly recoveryRequired: boolean
}

export async function verifyRoot(
  input: unknown,
  options: CryptoVerifyOptions & { readonly trustedRoot: unknown; readonly allowExpiredIntermediate?: boolean },
): Promise<RootProof> {
  const prepared = prepare<RegistryRootDocument>(input, 'root')
  const anchor = trustedRootFrom(options)
  const env = resolveEnv(options)
  const now = resolveClock(options)
  const intermediate = options.allowExpiredIntermediate === true
  const root = prepared.document
  const trusted = anchor.document
  if (root.signed.version === trusted.signed.version) {
    if (prepared.text !== anchor.text) fail('METADATA_ROLLBACK', '同版本根与可信锚不一致')
  } else if (root.signed.version !== trusted.signed.version + 1) {
    fail('METADATA_ROLLBACK', '根更新必须逐代连续验证')
  }
  const rotation = root.signed.version !== trusted.signed.version
  const recoveryRequired = rotation && Object.hasOwn(root.signed, 'recoveryRevocations')
  if (rotation && !recoveryRequired && (root.signed.minCatalogSequence < trusted.signed.minCatalogSequence ||
      root.signed.minRevocationSequence < trusted.signed.minRevocationSequence)) {
    fail('METADATA_ROLLBACK', '常规换根不能降低既有序号下限')
  }
  assertTime(root.signed, now, Number.POSITIVE_INFINITY, intermediate)
  await checkRootKeys(trusted, env)
  await checkRootKeys(root, env)
  const allowed = new Set([...trusted.signed.roles.root.keyIds, ...root.signed.roles.root.keyIds])
  for (const sig of root.signatures) {
    if (rotation && !allowed.has(sig.keyId)) fail('SIGNATURE_INVALID', '根签名不属于旧根或新根的根角色')
  }
  await checkThreshold(root, trusted, env)
  await checkThreshold(root, root, env)
  return Object.freeze({
    document: prepared.document,
    sha256: await digestCopy(prepared.data, env),
    bytes: prepared.data.length,
    transition: rotation ? 'rotation' : 'anchor',
    recoveryRequired,
  })
}

export interface ManifestProof {
  readonly document: RegistryPackageManifestDocument
  readonly sha256: RegistryDigest
  readonly bytes: number
}

export async function verifyManifest(
  input: unknown,
  options: CryptoVerifyOptions & { readonly trustedRoot: unknown; readonly retiredApprovals?: readonly unknown[] },
): Promise<ManifestProof> {
  const prepared = prepare<RegistryPackageManifestDocument>(input, 'manifest')
  const trusted = trustedRootFrom(options)
  const approvalsInput = options.retiredApprovals ?? []
  if (!Array.isArray(approvalsInput) || approvalsInput.length > trusted.document.signed.retiredReleaseKeys.length) {
    fail('INVALID_INPUT', '历史审批对象数量不符合根配置')
  }
  const approvals = approvalsInput.map((value) => prepare<RegistryRetiredApprovals>(value, 'retired-approvals'))
  const env = resolveEnv(options)
  const now = resolveClock(options)
  const root = trusted.document
  const manifest = prepared.document
  const publisherId = manifest.signed.publisher.key.keyId
  if (root.signed.keys.some((key) => key.keyId === publisherId) ||
      root.signed.retiredReleaseKeys.some((item) => item.key.keyId === publisherId)) {
    fail('SIGNATURE_INVALID', '开发者密钥不能复用商店信任角色密钥')
  }
  assertTime(root.signed, now)
  await checkRootKeys(root, env)
  await verifyOne(manifest.signed, manifest.signatures[0], manifest.signed.publisher.key, 'publisher', env)
  const release = manifest.signatures[1]
  let key: RegistryPublicKey
  if (root.signed.roles.release.keyIds.includes(release.keyId)) {
    key = roleKey(root, 'release', release.keyId)
  } else {
    const retired = root.signed.retiredReleaseKeys.find((item) => item.key.keyId === release.keyId)
    if (!retired) fail('SIGNATURE_INVALID', '发行密钥未获当前根或历史审批授权')
    const approval = approvals.find((item) => item.document.keyId === release.keyId)
    if (!approval || approval.data.length !== retired.accepted.bytes ||
        await digestCopy(approval.data, env) !== retired.accepted.sha256) {
      fail('SIGNATURE_INVALID', '历史审批对象与可信根引用不一致')
    }
    if (!approval.document.manifestDigests.includes(await digestCopy(prepared.data, env))) {
      fail('SIGNATURE_INVALID', '该完整清单未被历史审批固定')
    }
    key = retired.key
  }
  await verifyOne(manifest.signed, release, key, 'release', env)
  return Object.freeze({
    document: prepared.document,
    sha256: await digestCopy(prepared.data, env),
    bytes: prepared.data.length,
  })
}

export interface OnlineAcceptedProof<T> {
  readonly document: T
  readonly sha256: RegistryDigest
  readonly bytes: number
  readonly watermark: RegistryWatermark
}

async function verifyOnlineDocument<T extends { readonly signed: { readonly rootVersion: number; readonly sequence: number; readonly issuedAt: string; readonly expiresAt: string; readonly entries?: readonly { readonly ruleId: string }[] }; readonly signatures: readonly [RegistrySignature] }>(
  input: unknown,
  options: CryptoVerifyOptions & { readonly trustedRoot: unknown; readonly previous?: unknown; readonly minSequence?: number },
  kind: 'catalog-head' | 'revocation-list',
  role: 'catalog' | 'revocation',
  lifetime: number,
): Promise<OnlineAcceptedProof<T>> {
  const prepared = prepare<T>(input, kind)
  const trusted = trustedRootFrom(options)
  const previous = options.previous === undefined ? undefined : prepare<T>(options.previous, kind)
  const env = resolveEnv(options)
  const now = resolveClock(options)
  const minimum = options.minSequence ?? 0
  if (!Number.isSafeInteger(minimum) || minimum < 0) fail('INVALID_INPUT', '序号下限必须是非负安全整数')
  const root = trusted.document
  const document = prepared.document
  const body = document.signed
  assertTime(root.signed, now)
  assertTime(body, now, lifetime)
  if (body.rootVersion !== root.signed.version) fail('METADATA_ROLLBACK', '在线元数据不属于当前可信根')
  const floor = role === 'catalog' ? root.signed.minCatalogSequence : root.signed.minRevocationSequence
  if (body.sequence < Math.max(floor, minimum)) fail('METADATA_ROLLBACK', '在线元数据低于规定水位')
  if (previous) {
    const old = previous.document.signed
    if (old.rootVersion > body.rootVersion || body.sequence < old.sequence ||
        (body.sequence === old.sequence && prepared.text !== previous.text)) {
      fail('METADATA_ROLLBACK', '在线元数据回退或出现同序异文')
    }
    if (role === 'revocation' && Array.isArray(old.entries) && Array.isArray(body.entries)) {
      const rules = new Map(body.entries.map((rule) => [rule.ruleId, canonicalize(rule)]))
      for (const rule of old.entries) {
        if (rules.get(rule.ruleId) !== canonicalize(rule)) fail('METADATA_ROLLBACK', '日常吊销列表不能删除或改写已接受规则')
      }
    }
  }
  await checkRootKeys(root, env)
  await verifyOne(body, document.signatures[0], roleKey(root, role, document.signatures[0].keyId), role, env)
  const digest = await digestCopy(prepared.data, env)
  return Object.freeze({
    document,
    sha256: digest,
    bytes: prepared.data.length,
    watermark: Object.freeze({ rootVersion: body.rootVersion, sequence: body.sequence, sha256: digest }),
  })
}

export async function acceptCatalogHead(
  input: unknown,
  options: CryptoVerifyOptions & { readonly trustedRoot: unknown; readonly previous?: unknown; readonly minSequence?: number },
): Promise<OnlineAcceptedProof<RegistryHeadDocument>> {
  return verifyOnlineDocument<RegistryHeadDocument>(input, options, 'catalog-head', 'catalog', 24 * 60 * 60 * 1000)
}

export async function acceptRevocationList(
  input: unknown,
  options: CryptoVerifyOptions & { readonly trustedRoot: unknown; readonly previous?: unknown; readonly minSequence?: number },
): Promise<OnlineAcceptedProof<RegistryRevocationsDocument>> {
  return verifyOnlineDocument<RegistryRevocationsDocument>(input, options, 'revocation-list', 'revocation', 6 * 60 * 60 * 1000)
}

export async function verifyRecoveryBaseline(
  input: unknown,
  options: CryptoVerifyOptions & { readonly trustedRoot: RegistryRootDocument },
): Promise<OnlineAcceptedProof<RegistryRevocationsDocument> & { readonly recoveryOnly: true }> {
  const prepared = prepare<RegistryRevocationsDocument>(input, 'revocation-list')
  if (options.trustedRoot === undefined) fail('TRUST_REQUIRED', '恢复基线需要已验证的恢复根候选')
  const root = prepare<RegistryRootDocument>(options.trustedRoot, 'root').document
  const env = resolveEnv(options)
  const now = resolveClock(options)
  const reference = root.signed.recoveryRevocations
  if (!reference) fail('RECOVERY_REQUIRED', '该根未授权恢复基线')
  const document = prepared.document
  const body = document.signed
  if (body.rootVersion !== root.signed.version ||
      body.sequence < 1 || body.sequence !== root.signed.minRevocationSequence) {
    fail('RECOVERY_INVALID', '恢复基线须属于该根且序号精确等于其正整数下限')
  }
  assertTime(root.signed, now, Number.POSITIVE_INFINITY, true)
  assertTime(body, now, 6 * 60 * 60 * 1000, true)
  const sig = document.signatures[0]
  if (!root.signed.roles.revocation.keyIds.includes(sig.keyId)) {
    fail('SIGNATURE_INVALID', '恢复基线没有使用新根的吊销角色')
  }
  const key = root.signed.keys.find((item) => item.keyId === sig.keyId)
  if (!key) fail('SIGNATURE_INVALID', '恢复根缺少对应吊销公钥')
  const checked = await verifyReference(encoder.encode(prepared.text), reference, env)
  await verifyRegistrySignature(body, sig, key, env)
  return Object.freeze({
    document,
    sha256: checked.sha256,
    bytes: checked.bytes,
    watermark: Object.freeze({ rootVersion: body.rootVersion, sequence: body.sequence, sha256: checked.sha256 }),
    recoveryOnly: true as const,
  })
}

export { assertTime, CLOCK_SKEW_MS, freezeJSON, prepare }
