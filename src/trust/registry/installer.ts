// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Registry 安装闭环核心：意图解析、128 位 challenge、闭包求解、权限 Diff、单次操作批准、安全卸载与运行期吊销判定。

import type {
  InstallChallengeMessage,
  InstallFailureCode,
  InstallIntent,
  InstallIntentMessage,
  InstallReceipt,
  InstallResultMessage,
  LockedRelease,
  RegistryCatalogDetail,
  RegistryCatalogDirectory,
  RegistryCatalogIndex,
  RegistryCatalogPage,
  RegistryClosureNode,
  RegistryClosurePlan,
  RegistryDigest,
  RegistryEnvironment,
  RegistryExecutionTier,
  RegistryHeadDocument,
  RegistryJsonRef,
  RegistryOperationApproval,
  RegistryPackageManifestDocument,
  RegistryPermissionDiff,
  RegistryPermissionSummary,
  RegistryPermissionUnitChange,
  RegistryRevocation,
  RegistryRevocationSelector,
  RegistryRevocationsDocument,
  RegistryRevokedHit,
  RegistryRootDocument,
  RegistryRuntimeSweepResult,
  RegistrySummarizedPackagePermission,
  RegistrySummarizedUnitPermission,
  RegistryUninstallPlan,
} from '../../shared/registry-types'
import { REGISTRY_ID } from '../../shared/registry-types'
import { RegistryProtocolError, fail } from './errors'
import { canonicalBytes, canonicalize, encodeBase64Url, parseStrictJSON } from './json'
import { satisfiesSemver } from './semver'
import { validateDocument } from './validate'
import {
  acceptCatalogHead,
  acceptRevocationList,
  type CryptoVerifyOptions,
  registrySha256,
  verifyManifest,
  verifyReference,
} from './verify'

export const MAX_CLOSURE_PACKAGES = 128
export const MAX_CLOSURE_DEPTH = 16

const MAX_INTENT_URL_BYTES = 2048
const ALLOWED_INTENT_PARAMS = new Set(['v', 'registry', 'id', 'version', 'manifestSha256'])
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/
const encoder = new TextEncoder()

const TIER_RANK: Readonly<Record<RegistryExecutionTier, number>> = {
  data: 0,
  'isolated-codec': 1,
  'trusted-realm': 2,
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}

function parseStrictPairs(rawQuery: string): Map<string, string> {
  const clean = rawQuery.startsWith('#') || rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery
  if (!clean) fail('INVALID_INTENT', '安装意图参数不能为空')
  const map = new Map<string, string>()
  for (const segment of clean.split('&')) {
    if (!segment) fail('INVALID_INTENT', '安装意图存在空参数段')
    const eq = segment.indexOf('=')
    if (eq <= 0) fail('INVALID_INTENT', '安装意图参数缺少键值分隔符')
    let key: string
    let val: string
    try {
      key = decodeURIComponent(segment.slice(0, eq).replaceAll('+', ' '))
      val = decodeURIComponent(segment.slice(eq + 1).replaceAll('+', ' '))
    } catch {
      fail('INVALID_INTENT', '安装意图参数 URI 编码无效')
    }
    if (!ALLOWED_INTENT_PARAMS.has(key)) fail('INVALID_INTENT', `安装意图包含未授权参数：${key}`)
    if (map.has(key)) fail('INVALID_INTENT', `安装意图不允许重复参数键：${key}`)
    map.set(key, val)
  }
  return map
}

/** 严格解析跨 Origin HTTPS fragment（`/install#...`）或 `weftale://install?...` 入口，只产出只读定位意图。 */
export function parseInstallIntentUrl(rawUrl: string): InstallIntent {
  if (typeof rawUrl !== 'string' || !rawUrl || CONTROL_CHAR_PATTERN.test(rawUrl)) {
    fail('INVALID_INTENT', '安装链接格式非法')
  }
  if (encoder.encode(rawUrl).byteLength > MAX_INTENT_URL_BYTES) {
    fail('INVALID_INTENT', '安装链接超过最大长度限制')
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    fail('INVALID_INTENT', '无法解析安装链接 URL')
  }
  if (parsed.username || parsed.password) fail('INVALID_INTENT', '安装链接不得包含用户信息凭据')

  let paramText: string
  const loopbackHttpHost = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
  if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopbackHttpHost(parsed.hostname.toLowerCase()))) {
    // 非加密 http 仅允许本机回环开发调试；生产环境或任意远端域一律强制 HTTPS
    if (!parsed.pathname.endsWith('/install')) fail('INVALID_INTENT', 'HTTPS 安装入口路径必须为 /install')
    if (parsed.search) fail('INVALID_INTENT', 'HTTPS 安装入口不得把参数放入查询串')
    paramText = parsed.hash
  } else if (parsed.protocol === 'weftale:') {
    const modernOk =
      parsed.hostname === 'install' && !parsed.port && (parsed.pathname === '' || parsed.pathname === '/')
    const legacyOpaqueOk =
      parsed.hostname === '' &&
      !parsed.port &&
      (parsed.pathname === '//install' || parsed.pathname === '//install/')
    if (!modernOk && !legacyOpaqueOk) {
      fail('INVALID_INTENT', 'weftale:// 深链入口必须为 install')
    }
    if (parsed.hash) fail('INVALID_INTENT', 'weftale:// 深链不得附加 fragment')
    paramText = parsed.search
  } else {
    fail('INVALID_INTENT', `不支持的安装链接协议：${parsed.protocol}`)
  }

  const pairs = parseStrictPairs(paramText)
  if (pairs.get('v') !== '1') fail('INVALID_INTENT', '仅支持 v=1 安装意图格式')
  if (pairs.get('registry') !== REGISTRY_ID) fail('INVALID_INTENT', '未登记或不受支持的 Registry 标识')
  const id = pairs.get('id')
  const version = pairs.get('version')
  if (!id || !version) fail('INVALID_INTENT', '安装意图缺少 id 或 version')

  const intent: InstallIntent = {
    schema: 1,
    registry: REGISTRY_ID,
    type: 'install-intent',
    id,
    version,
    ...(pairs.has('manifestSha256') ? { manifestSha256: pairs.get('manifestSha256') as RegistryDigest } : {}),
  }
  try {
    validateDocument(intent, { kind: 'install-intent' })
  } catch (err) {
    if (err instanceof RegistryProtocolError) fail('INVALID_INTENT', err.message, err.path)
    throw err
  }
  return deepFreeze(intent)
}

function normalizeHttpsOrigin(originText: string): string {
  let url: URL
  try {
    url = new URL(String(originText ?? ''))
  } catch {
    fail('INVALID_INTENT', '通信对端 Origin 非法')
  }
  if (url.protocol !== 'https:' || url.username || url.password ||
      (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    fail('INVALID_INTENT', 'postMessage 对端必须是纯净的 https:// Origin')
  }
  return url.origin
}

function defaultRandomBytes(len: number): Uint8Array {
  const cryptoObj = globalThis.crypto
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    fail('CRYPTO_UNAVAILABLE', '当前环境缺少安全随机数生成器')
  }
  return cryptoObj.getRandomValues(new Uint8Array(len))
}

export interface ChallengeBrokerOptions {
  readonly allowedOrigin: string
  readonly ttlMs?: number
  readonly randomBytes?: (len: number) => Uint8Array
  readonly now?: () => number
}

export function createChallengeBroker(options: ChallengeBrokerOptions) {
  const originExpected = normalizeHttpsOrigin(options.allowedOrigin)
  const ttlMs = options.ttlMs ?? 60_000
  const randomBytes = options.randomBytes ?? defaultRandomBytes
  const now = options.now ?? (() => Date.now())
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > 10 * 60_000) {
    fail('INVALID_INPUT', 'challenge 有效期参数不合理')
  }
  const pending = new Map<string, { readonly challenge: string; readonly expiresAt: number }>()

  function pruneExpired(nowMs: number): void {
    for (const [reqId, record] of pending.entries()) {
      if (record.expiresAt <= nowMs) pending.delete(reqId)
    }
  }

  return Object.freeze({
    allowedOrigin: originExpected,

    issueChallenge(nowMs = now()): InstallChallengeMessage {
      pruneExpired(nowMs)
      const reqRaw = new Uint8Array(randomBytes(16))
      const chRaw = new Uint8Array(randomBytes(16))
      if (reqRaw.byteLength !== 16 || chRaw.byteLength < 16) {
        fail('CRYPTO_UNAVAILABLE', '随机数生成字节长度不足 128 位')
      }
      const requestId = encodeBase64Url(reqRaw)
      const challenge = encodeBase64Url(chRaw)
      if (requestId === challenge) fail('CRYPTO_UNAVAILABLE', 'requestId 与 challenge 必须独立生成')
      const msg: InstallChallengeMessage = {
        schema: 1,
        registry: REGISTRY_ID,
        type: 'install-challenge',
        requestId,
        challenge,
      }
      validateDocument(msg, { kind: 'install-challenge' })
      pending.set(requestId, { challenge, expiresAt: nowMs + ttlMs })
      return deepFreeze(msg)
    },

    verifyReply(rawMessage: unknown, ctx: { readonly origin?: string; readonly sourceMatches?: boolean; readonly now?: number } = {}): Readonly<{ requestId: string; intent: InstallIntent }> {
      const nowMs = ctx.now ?? now()
      pruneExpired(nowMs)
      if (ctx.origin !== originExpected || ctx.sourceMatches !== true) {
        fail('INVALID_INTENT', 'postMessage 发送方 Origin 或窗口句柄校验未通过')
      }
      let msg: InstallIntentMessage
      try {
        const snapshot = parseStrictJSON(canonicalize(rawMessage), { canonical: true, maxBytes: 32 * 1024 })
        msg = validateDocument<InstallIntentMessage>(snapshot, { kind: 'install-request' })
      } catch (err) {
        if (err instanceof RegistryProtocolError) fail('INVALID_INTENT', err.message, err.path)
        throw err
      }
      const record = pending.get(msg.requestId)
      if (!record) fail('INVALID_INTENT', 'requestId 不存在、已过期或已消费')
      pending.delete(msg.requestId)
      if (record.expiresAt <= nowMs) fail('INVALID_INTENT', 'challenge 已超过 60 秒有效期')
      if (record.challenge !== msg.challenge) fail('INVALID_INTENT', 'challenge 值不匹配')
      return deepFreeze({ requestId: msg.requestId, intent: msg.intent })
    },

    buildResultMessage(
      requestId: string,
      outcome: { readonly status: 'awaiting-confirmation' | 'installed' | 'cancelled' } | { readonly status: 'failed'; readonly code: InstallFailureCode },
    ): InstallResultMessage {
      const msg: InstallResultMessage = outcome.status === 'failed'
        ? { schema: 1, registry: REGISTRY_ID, type: 'install-result', requestId, status: 'failed', code: outcome.code }
        : { schema: 1, registry: REGISTRY_ID, type: 'install-result', requestId, status: outcome.status }
      validateDocument(msg, { kind: 'install-result' })
      return deepFreeze(msg)
    },
  })
}

function selectorMatchesManifest(manifest: RegistryPackageManifestDocument, sel: RegistryRevocationSelector): boolean {
  const body = manifest?.signed
  if (!body || !sel) return false
  const units = body.units
  if (sel.kind === 'id') return body.id === sel.id || units.some((u) => u.id === sel.id)
  if (sel.kind === 'versions') {
    try {
      if (body.id === sel.id && satisfiesSemver(body.version, sel.range)) return true
    } catch {}
    return units.some((u) => {
      if (u.id !== sel.id) return false
      try {
        return satisfiesSemver(u.version, sel.range)
      } catch {
        return false
      }
    })
  }
  if (sel.kind === 'zip') return body.artifact.sha256 === sel.sha256
  if (sel.kind === 'unit-hash') return units.some((u) => u.archiveHash === sel.archiveHash)
  if (sel.kind === 'key') {
    if (sel.role === 'publisher') {
      return body.publisher.key.keyId === sel.keyId || manifest.signatures[0].keyId === sel.keyId
    }
    if (sel.role === 'release') {
      return manifest.signatures[1]?.keyId === sel.keyId
    }
  }
  return false
}

export function matchRevocation(manifest: RegistryPackageManifestDocument, revocations: readonly RegistryRevocation[] = []): RegistryRevocation[] {
  if (!manifest || revocations.length === 0) return []
  const matched: RegistryRevocation[] = []
  const seen = new Set<string>()
  for (const rule of revocations) {
    if (!selectorMatchesManifest(manifest, rule.selector)) continue
    if (seen.has(rule.ruleId)) continue
    seen.add(rule.ruleId)
    matched.push(rule)
  }
  return matched
}

export function highestExecutionTier(manifest: RegistryPackageManifestDocument): RegistryExecutionTier {
  let highest: RegistryExecutionTier = 'data'
  for (const unit of manifest.signed.units) {
    if (TIER_RANK[unit.execution] > TIER_RANK[highest]) highest = unit.execution
  }
  return highest
}

export function findCatalogPageForId(directory: RegistryCatalogDirectory, id: string): RegistryJsonRef | null {
  const pages = directory.pages
  let lo = 0
  let hi = pages.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const entry = pages[mid]!
    if (id < entry.firstId) hi = mid - 1
    else if (id > entry.lastId) lo = mid + 1
    else return entry.page
  }
  return null
}

export type FetchObjectFn = (ref: RegistryJsonRef, kind: string) => Promise<Uint8Array | string>

async function loadVerifiedObject<T>(params: { readonly fetchObject: FetchObjectFn; readonly ref: RegistryJsonRef; readonly kind: string; readonly crypto: CryptoVerifyOptions }): Promise<T> {
  const raw = await params.fetchObject(params.ref, params.kind)
  await verifyReference(raw, params.ref, params.crypto)
  const doc = parseStrictJSON(raw, { canonical: true, maxBytes: Math.max(params.ref.bytes, 1024) })
  return validateDocument<T>(doc, { kind: params.kind })
}

export interface ResolveClosureOptions extends CryptoVerifyOptions {
  readonly target: InstallIntent
  readonly environment: RegistryEnvironment
  readonly hostVersion: string
  readonly trustedRoot: RegistryRootDocument | unknown
  readonly retiredApprovals?: readonly unknown[]
  readonly signedHead: RegistryHeadDocument | unknown
  readonly signedRevocationList: RegistryRevocationsDocument | unknown
  readonly fetchObject: FetchObjectFn
  readonly previousHead?: RegistryHeadDocument
  readonly previousRevocations?: RegistryRevocationsDocument
  readonly existingUnitOwners?: Readonly<Record<string, string>>
  readonly existingPackageSpecs?: Readonly<Record<string, { readonly version: string; readonly manifestSha256: RegistryDigest }>>
}

export async function resolveInstallClosure(options: ResolveClosureOptions): Promise<RegistryClosurePlan> {
  const { environment, hostVersion, trustedRoot, retiredApprovals = [], signedHead, signedRevocationList, fetchObject, now = Date.now(), subtle, fallback } = options
  if (environment !== 'browser' && environment !== 'desktop') fail('UNSUPPORTED_ENV', `不支持的目标宿主环境：${environment}`)
  if (typeof hostVersion !== 'string' || !hostVersion) fail('UNSUPPORTED_ENV', '必须提供有效的宿主版本号')
  if (typeof fetchObject !== 'function') fail('INVALID_INPUT', '缺少 fetchObject(ref, kind) 获取回调函数')

  const intent = validateDocument<InstallIntent>(options.target, { kind: 'install-intent' })
  const cryptoOpts: CryptoVerifyOptions = { ...(subtle !== undefined ? { subtle } : {}), ...(fallback !== undefined ? { fallback } : {}), now }

  const headAccepted = await acceptCatalogHead(signedHead, { ...cryptoOpts, trustedRoot, previous: options.previousHead })
  const revAccepted = await acceptRevocationList(signedRevocationList, {
    ...cryptoOpts,
    trustedRoot,
    previous: options.previousRevocations,
    minSequence: headAccepted.document.signed.minRevocationSequence,
  })

  const revocations = revAccepted.document.signed.entries
  const rootVersion = headAccepted.document.signed.rootVersion
  const catalogSequence = headAccepted.document.signed.sequence
  const revocationSequence = revAccepted.document.signed.sequence

  const indexDoc = await loadVerifiedObject<RegistryCatalogIndex>({ fetchObject, ref: headAccepted.document.signed.index, kind: 'catalog-index', crypto: cryptoOpts })
  const dirDoc = await loadVerifiedObject<RegistryCatalogDirectory>({ fetchObject, ref: indexDoc.directory, kind: 'catalog-directory', crypto: cryptoOpts })
  const pageRef = findCatalogPageForId(dirDoc, intent.id)
  if (!pageRef) fail('HOST_REJECTED', `目录中不存在扩展：${intent.id}`)
  const pageDoc = await loadVerifiedObject<RegistryCatalogPage>({ fetchObject, ref: pageRef, kind: 'catalog-page', crypto: cryptoOpts })
  const card = pageDoc.items.find((item) => item.id === intent.id)
  if (!card) fail('HOST_REJECTED', `对应分片中不存在扩展卡片：${intent.id}`)
  const detailDoc = await loadVerifiedObject<RegistryCatalogDetail>({ fetchObject, ref: card.detail, kind: 'catalog-detail', crypto: cryptoOpts })
  const pageDocCache = new Map<string, RegistryCatalogPage>([[pageRef.sha256, pageDoc]])
  const detailDocCache = new Map<string, RegistryCatalogDetail | null>([[intent.id, detailDoc]])

  async function lookupCatalogVersionRow(pkgId: string, ver: string) {
    if (detailDocCache.has(pkgId)) {
      return detailDocCache.get(pkgId)?.versions.find((v) => v.version === ver) ?? null
    }
    const pRef = findCatalogPageForId(dirDoc, pkgId)
    if (!pRef) {
      detailDocCache.set(pkgId, null)
      return null
    }
    let pDoc = pageDocCache.get(pRef.sha256)
    if (!pDoc) {
      pDoc = await loadVerifiedObject<RegistryCatalogPage>({ fetchObject, ref: pRef, kind: 'catalog-page', crypto: cryptoOpts })
      pageDocCache.set(pRef.sha256, pDoc)
    }
    const itemCard = pDoc.items.find((item) => item.id === pkgId)
    if (!itemCard) {
      detailDocCache.set(pkgId, null)
      return null
    }
    const dDoc = await loadVerifiedObject<RegistryCatalogDetail>({ fetchObject, ref: itemCard.detail, kind: 'catalog-detail', crypto: cryptoOpts })
    detailDocCache.set(pkgId, dDoc)
    return dDoc.versions.find((v) => v.version === ver) ?? null
  }

  const versionRow = detailDoc.versions.find((v) => v.version === intent.version)
  if (!versionRow) fail('HOST_REJECTED', `详情中不存在目标版本：${intent.id}@${intent.version}`)
  if (versionRow.state !== 'listed') fail('HOST_REJECTED', `目标版本 ${intent.id}@${intent.version} 已被撤架（${versionRow.state}）`)
  if (intent.manifestSha256 && versionRow.manifest.sha256 !== intent.manifestSha256) {
    fail('HASH_MISMATCH', '安装意图携带的清单摘要与当前签名快照不符')
  }
  if (!versionRow.environments.includes(environment) || !satisfiesSemver(hostVersion, versionRow.hostRange)) {
    fail('UNSUPPORTED_ENV', `目标版本不支持当前 ${environment} 宿主版本 ${hostVersion}`)
  }

  async function loadAndVerifyManifest(mRef: RegistryJsonRef, expectedId: string, expectedVersion: string) {
    const raw = await fetchObject(mRef, 'manifest')
    await verifyReference(raw, mRef, cryptoOpts)
    const verified = await verifyManifest(raw, { ...cryptoOpts, trustedRoot, retiredApprovals })
    const body = verified.document.signed
    if (body.id !== expectedId) fail('HASH_MISMATCH', `清单 ID (${body.id}) 与预期 ${expectedId} 不符`)
    if (body.version !== expectedVersion) fail('HASH_MISMATCH', `清单版本 (${body.version}) 与预期 ${expectedVersion} 不符`)
    return { manifest: verified.document, manifestRef: mRef }
  }

  const rootLoaded = await loadAndVerifyManifest(versionRow.manifest, intent.id, intent.version)
  const rootBody = rootLoaded.manifest.signed
  if (!rootBody.environments.includes(environment) || !satisfiesSemver(hostVersion, rootBody.hostRange)) {
    fail('UNSUPPORTED_ENV', `清单声明不支持当前宿主 ${environment}@${hostVersion}`)
  }
  const rootRevs = matchRevocation(rootLoaded.manifest, revocations)
  if (rootRevs.length > 0) fail('REVOKED', `目标包命中安全吊销规则：${rootRevs.map((r) => r.ruleId).join(', ')}`)

  const resolvedNodes = new Map<string, RegistryClosureNode>()
  const visiting = new Set<string>()
  const activeUnitOwners = new Map<string, string>(Object.entries(options.existingUnitOwners ?? {}))
  const existingPackageSpecs = options.existingPackageSpecs ?? {}
  const droppedOptional: Array<{ readonly id: string; readonly version: string; readonly reason: string; readonly ruleIds?: readonly string[] }> = []
  const loadOrder: RegistryClosureNode[] = []

  async function resolveNode(loaded: { manifest: RegistryPackageManifestDocument; manifestRef: RegistryJsonRef }, depth: number): Promise<RegistryClosureNode> {
    if (depth > MAX_CLOSURE_DEPTH) fail('DEPENDENCY_CONFLICT', `依赖闭包深度超过上限 ${MAX_CLOSURE_DEPTH}`)
    const body = loaded.manifest.signed
    const pkgId = body.id
    if (visiting.has(pkgId)) fail('DEPENDENCY_CONFLICT', `依赖闭包存在环：${pkgId}`)

    const existingSpec = existingPackageSpecs[pkgId]
    if (existingSpec && (existingSpec.version !== body.version || existingSpec.manifestSha256 !== loaded.manifestRef.sha256)) {
      fail('DEPENDENCY_CONFLICT', `扩展 ${pkgId} 与其他已启用根占用的版本或摘要冲突 (${existingSpec.version} vs ${body.version})`)
    }

    const existing = resolvedNodes.get(pkgId)
    if (existing) {
      if (existing.version !== body.version || existing.manifestRef.sha256 !== loaded.manifestRef.sha256) {
        fail('DEPENDENCY_CONFLICT', `扩展 ${pkgId} 在同一闭包中出现版本冲突 (${existing.version} vs ${body.version})`)
      }
      return existing
    }
    if (resolvedNodes.size >= MAX_CLOSURE_PACKAGES) fail('DEPENDENCY_CONFLICT', `依赖闭包总包数超过上限 ${MAX_CLOSURE_PACKAGES}`)

    for (const unit of body.units) {
      const prevOwner = activeUnitOwners.get(unit.id)
      if (prevOwner && prevOwner !== pkgId) fail('DEPENDENCY_CONFLICT', `活动单元 ID (${unit.id}) 在不同包 (${prevOwner}, ${pkgId}) 之间重复`)
      activeUnitOwners.set(unit.id, pkgId)
    }

    visiting.add(pkgId)
    const chosenDepIds: string[] = []
    for (const dep of body.dependencies) {
      if (!dep.environments.includes(environment)) continue
      const depRow = await lookupCatalogVersionRow(dep.id, dep.version)
      if (!depRow || depRow.state !== 'listed') {
        const reason = depRow?.state === 'yanked' ? 'YANKED' : 'UNLISTED'
        if (dep.optional) {
          droppedOptional.push({ id: dep.id, version: dep.version, reason })
          continue
        }
        fail(
          'HOST_REJECTED',
          depRow?.state === 'yanked'
            ? `必需依赖 ${dep.id}@${dep.version} 已被撤架（${depRow.reason ?? 'yanked'}）`
            : `目录中不存在必需依赖：${dep.id}@${dep.version}`,
        )
      }
      if (depRow.manifest.sha256 !== dep.manifest.sha256 || depRow.manifest.bytes !== dep.manifest.bytes) {
        fail('HASH_MISMATCH', `依赖 ${dep.id}@${dep.version} 声明的清单引用与目录当前签发不一致`)
      }
      const depLoaded = await loadAndVerifyManifest(dep.manifest, dep.id, dep.version)
      const depBody = depLoaded.manifest.signed
      if (!satisfiesSemver(depBody.version, dep.range)) fail('DEPENDENCY_CONFLICT', `依赖 ${dep.id}@${depBody.version} 不满足声明区间 ${dep.range}`)
      if (!depBody.environments.includes(environment) || !satisfiesSemver(hostVersion, depBody.hostRange)) {
        if (dep.optional) {
          droppedOptional.push({ id: dep.id, version: dep.version, reason: 'UNSUPPORTED_ENV' })
          continue
        }
        fail('UNSUPPORTED_ENV', `必需依赖 ${dep.id}@${depBody.version} 不兼容当前宿主 ${environment}@${hostVersion}`)
      }
      const depRevs = matchRevocation(depLoaded.manifest, revocations)
      if (depRevs.length > 0) {
        if (dep.optional) {
          droppedOptional.push({ id: dep.id, version: dep.version, reason: 'REVOKED', ruleIds: depRevs.map((r) => r.ruleId) })
          continue
        }
        fail('REVOKED', `必需依赖 ${dep.id}@${dep.version} 命中安全吊销规则：${depRevs.map((r) => r.ruleId).join(', ')}`)
      }
      if (!chosenDepIds.includes(dep.id)) chosenDepIds.push(dep.id)
      await resolveNode(depLoaded, depth + 1)
    }
    visiting.delete(pkgId)

    const node: RegistryClosureNode = {
      id: pkgId,
      version: body.version,
      manifestRef: loaded.manifestRef,
      manifest: loaded.manifest,
      executionTier: highestExecutionTier(loaded.manifest),
      zipSha256: body.artifact.sha256,
      zipBytes: body.artifact.bytes,
      dependencies: chosenDepIds,
    }
    resolvedNodes.set(pkgId, node)
    loadOrder.push(node)
    return node
  }

  await resolveNode(rootLoaded, 1)

  const graph: LockedRelease[] = loadOrder.map((item) => ({
    id: item.id,
    version: item.version,
    manifest: item.manifestRef,
    zipSha256: item.zipSha256,
    dependencies: item.dependencies,
  }))
  const manifestsById = Object.fromEntries(loadOrder.map((item) => [item.id, item.manifest]))
  const requiresTrustedRealm = loadOrder.some((item) => item.executionTier === 'trusted-realm')

  return Object.freeze({
    packageId: intent.id,
    version: intent.version,
    environment,
    hostVersion,
    rootVersion,
    catalogSequence,
    revocationSequence,
    requiresTrustedRealm,
    loadOrder: Object.freeze(loadOrder),
    unloadOrder: Object.freeze([...loadOrder].reverse()),
    graph: Object.freeze(graph),
    manifestsById: Object.freeze(manifestsById),
    droppedOptional: Object.freeze(droppedOptional),
  })
}

function sortStrings(arr: readonly string[]): string[] {
  return [...arr].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function summarizeUnit(unit: RegistryPackageManifestDocument['signed']['units'][number]): RegistrySummarizedUnitPermission {
  const perms = unit.permissions
  const writes = perms.writes
  return {
    id: unit.id,
    dir: unit.dir,
    kind: unit.kind,
    execution: unit.execution,
    archiveHash: unit.archiveHash,
    permissions: {
      caps: [...perms.caps].map((c) => ({ name: c.name, optional: Boolean(c.optional) })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      registers: [...perms.registers].map((r) => ({ slot: r.slot, name: r.name, ...(r.formats ? { formats: sortStrings(r.formats) as [string, ...string[]] } : {}) }))
        .sort((a, b) => (`${a.slot}\0${a.name}` < `${b.slot}\0${b.name}` ? -1 : 1)),
      writes: {
        hooks: [...writes.hooks].map((h) => ({ slot: h.slot, phase: h.phase })).sort((a, b) => (`${a.slot}\0${a.phase}` < `${b.slot}\0${b.phase}` ? -1 : 1)),
        intercepts: sortStrings(writes.intercepts),
        isolateProvides: sortStrings(writes.isolateProvides),
        invokes: sortStrings(writes.invokes),
      },
      flagNamespaces: sortStrings(perms.flagNamespaces),
      persistence: perms.persistence,
    },
  }
}

export function summarizeClosurePermissions(closure: Pick<RegistryClosurePlan, 'loadOrder'>): RegistryPermissionSummary {
  const packages: RegistrySummarizedPackagePermission[] = [...closure.loadOrder]
    .map((node) => {
      const signed = node.manifest.signed
      const units = [...signed.units].map(summarizeUnit).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      return {
        id: signed.id,
        version: signed.version,
        publisherName: signed.publisher.name,
        publisherKeyId: signed.publisher.key.keyId,
        executionTier: highestExecutionTier(node.manifest),
        units,
      }
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  return Object.freeze({
    schema: 1,
    requiresTrustedRealm: packages.some((p) => p.executionTier === 'trusted-realm'),
    packages: Object.freeze(packages),
  })
}

export function summarizeReceiptPermissions(
  receipt: InstallReceipt,
  manifests: Readonly<Record<RegistryDigest, RegistryPackageManifestDocument>>,
): RegistryPermissionSummary | null {
  const nodes: RegistryClosureNode[] = []
  for (const g of receipt.graph) {
    const manifest = manifests[g.manifest.sha256]
    if (!manifest) return null
    nodes.push({
      id: g.id,
      version: g.version,
      manifestRef: g.manifest,
      manifest,
      executionTier: highestExecutionTier(manifest),
      zipSha256: g.zipSha256,
      zipBytes: manifest.signed.artifact.bytes,
      dependencies: g.dependencies,
    })
  }
  return summarizeClosurePermissions({ loadOrder: nodes })
}

export async function computeGrantedPermissionsDigest(summary: RegistryPermissionSummary, options: CryptoVerifyOptions = {}): Promise<RegistryDigest> {
  return registrySha256(canonicalBytes(summary), options)
}

function diffLists<T>(prevArr: readonly T[], nextArr: readonly T[], keyFn: (item: T) => string) {
  const prevMap = new Map(prevArr.map((item) => [keyFn(item), item]))
  const nextMap = new Map(nextArr.map((item) => [keyFn(item), item]))
  const added: T[] = []
  const removed: T[] = []
  for (const [k, v] of nextMap.entries()) if (!prevMap.has(k)) added.push(v)
  for (const [k, v] of prevMap.entries()) if (!nextMap.has(k)) removed.push(v)
  return { added, removed }
}

export function diffClosurePermissions(previousSummary: RegistryPermissionSummary | null, nextSummary: RegistryPermissionSummary): RegistryPermissionDiff {
  const prevPkgs = new Map((previousSummary?.packages ?? []).map((p) => [p.id, p]))
  const nextPkgs = new Map(nextSummary.packages.map((p) => [p.id, p]))

  const addedPackages: Array<{ id: string; version: string; executionTier: RegistryExecutionTier; publisherKeyId: RegistryDigest }> = []
  const removedPackages: Array<{ id: string; version: string }> = []
  const tierEscalations: Array<{ id: string; from: RegistryExecutionTier; to: RegistryExecutionTier }> = []
  const publisherChanges: Array<{ id: string; fromKeyId: RegistryDigest; toKeyId: RegistryDigest }> = []
  const unitChanges: RegistryPermissionUnitChange[] = []

  for (const [id, nextPkg] of nextPkgs.entries()) {
    const prevPkg = prevPkgs.get(id)
    if (!prevPkg) {
      addedPackages.push({ id, version: nextPkg.version, executionTier: nextPkg.executionTier, publisherKeyId: nextPkg.publisherKeyId })
    } else {
      if (TIER_RANK[nextPkg.executionTier] > TIER_RANK[prevPkg.executionTier]) {
        tierEscalations.push({ id, from: prevPkg.executionTier, to: nextPkg.executionTier })
      }
      if (prevPkg.publisherKeyId !== nextPkg.publisherKeyId) {
        publisherChanges.push({ id, fromKeyId: prevPkg.publisherKeyId, toKeyId: nextPkg.publisherKeyId })
      }
    }
    const prevUnits = new Map((prevPkg?.units ?? []).map((u) => [u.id, u]))
    for (const nu of nextPkg.units) {
      const pu = prevUnits.get(nu.id)
      if (!pu) {
        unitChanges.push({ packageId: id, unitId: nu.id, change: 'added', permissions: nu.permissions })
        continue
      }
      const caps = diffLists(pu.permissions.caps, nu.permissions.caps, (c) => `${c.name}:${c.optional}`)
      const registers = diffLists(pu.permissions.registers, nu.permissions.registers, (r) => `${r.slot}\0${r.name}\0${(r.formats ?? []).join(',')}`)
      const hooks = diffLists(pu.permissions.writes.hooks, nu.permissions.writes.hooks, (h) => `${h.slot}\0${h.phase}`)
      const intercepts = diffLists(pu.permissions.writes.intercepts, nu.permissions.writes.intercepts, (x) => x)
      const isolateProvides = diffLists(pu.permissions.writes.isolateProvides, nu.permissions.writes.isolateProvides, (x) => x)
      const invokes = diffLists(pu.permissions.writes.invokes, nu.permissions.writes.invokes, (x) => x)
      const flagNamespaces = diffLists(pu.permissions.flagNamespaces, nu.permissions.flagNamespaces, (x) => x)
      const persistenceChanged = pu.permissions.persistence !== nu.permissions.persistence
        ? { from: pu.permissions.persistence, to: nu.permissions.persistence }
        : null
      if (caps.added.length || caps.removed.length || registers.added.length || registers.removed.length ||
          hooks.added.length || hooks.removed.length || intercepts.added.length || intercepts.removed.length ||
          isolateProvides.added.length || isolateProvides.removed.length || invokes.added.length || invokes.removed.length ||
          flagNamespaces.added.length || flagNamespaces.removed.length || persistenceChanged) {
        unitChanges.push({
          packageId: id, unitId: nu.id, change: 'modified', caps, registers, hooks, intercepts,
          isolateProvides, invokes, flagNamespaces, persistenceChanged,
        })
      }
    }
  }
  for (const [id, prevPkg] of prevPkgs.entries()) {
    if (!nextPkgs.has(id)) removedPackages.push({ id, version: prevPkg.version })
  }
  return Object.freeze({
    hasEscalation: addedPackages.length > 0 || tierEscalations.length > 0 || publisherChanges.length > 0 || unitChanges.length > 0,
    addedPackages: Object.freeze(addedPackages),
    removedPackages: Object.freeze(removedPackages),
    tierEscalations: Object.freeze(tierEscalations),
    publisherChanges: Object.freeze(publisherChanges),
    unitChanges: Object.freeze(unitChanges),
  })
}

export interface OperationApprovalTicket extends RegistryOperationApproval {
  isConsumed(): boolean
  consume(check: {
    readonly operation: 'install' | 'update' | 'rollback' | 're-enable'
    readonly packageId: string
    readonly version: string
    readonly graph: readonly LockedRelease[]
    readonly grantedPermissionsSha256: RegistryDigest
    readonly securityEpoch: number
    readonly now?: number
  }): true
}

export function createOperationApproval(params: {
  readonly approvalId: string
  readonly operation: 'install' | 'update' | 'rollback' | 're-enable'
  readonly packageId: string
  readonly version: string
  readonly graph: readonly LockedRelease[]
  readonly grantedPermissionsSha256: RegistryDigest
  readonly securityEpoch: number
  readonly trustedRealmApproved: boolean
  readonly ttlMs?: number
  readonly now?: number
}): OperationApprovalTicket {
  const ttlMs = params.ttlMs ?? 120_000
  const createdAt = params.now ?? Date.now()
  if (!Number.isSafeInteger(params.securityEpoch) || params.securityEpoch < 1) fail('INVALID_INPUT', '安全代次必须为正安全整数')
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > 15 * 60_000) fail('INVALID_INPUT', '操作批准有效期不合理')
  const boundGraphCanon = canonicalize(params.graph)
  const expiresAt = createdAt + ttlMs
  let consumed = false

  return Object.freeze({
    approvalId: params.approvalId,
    operation: params.operation,
    packageId: params.packageId,
    version: params.version,
    grantedPermissionsSha256: params.grantedPermissionsSha256,
    securityEpoch: params.securityEpoch,
    trustedRealmApproved: Boolean(params.trustedRealmApproved),
    expiresAt,
    isConsumed: () => consumed,
    consume(check: {
      readonly operation: 'install' | 'update' | 'rollback' | 're-enable'
      readonly packageId: string
      readonly version: string
      readonly graph: readonly LockedRelease[]
      readonly grantedPermissionsSha256: RegistryDigest
      readonly securityEpoch: number
      readonly now?: number
    }) {
      const checkNow = check.now ?? Date.now()
      if (consumed) fail('PERMISSION_DENIED', '本次安装/更新批准仅可消费一次，禁止重放')
      if (checkNow >= expiresAt) fail('PERMISSION_DENIED', '本次安装/更新批准已过期，请重新确认')
      if (check.operation !== params.operation ||
          check.packageId !== params.packageId ||
          check.version !== params.version ||
          check.grantedPermissionsSha256 !== params.grantedPermissionsSha256 ||
          check.securityEpoch !== params.securityEpoch ||
          canonicalize(check.graph) !== boundGraphCanon) {
        fail('PERMISSION_DENIED', '目标坐标、闭包、权限摘要或安全代次已改变，原批准已失效')
      }
      consumed = true
      return true
    },
  })
}

export function planUninstall(params: {
  readonly packageId: string
  readonly activeReceipts: readonly InstallReceipt[]
  readonly manifestsBySha256: Readonly<Record<RegistryDigest, RegistryPackageManifestDocument>>
  readonly cascadeApproved?: boolean
}): RegistryUninstallPlan {
  const { packageId, activeReceipts, manifestsBySha256, cascadeApproved = false } = params
  const directDependents: string[] = []
  for (const r of activeReceipts) {
    if (r.packageId === packageId) continue
    if (r.graph.some((node) => node.id === packageId)) directDependents.push(r.packageId)
  }
  if (directDependents.length > 0 && !cascadeApproved) {
    fail('REVERSE_DEPENDENCY_BLOCKED', `扩展 ${packageId} 仍被以下已启用扩展依赖：${directDependents.join(', ')}`)
  }
  const removedRoots = new Set<string>([packageId])
  if (cascadeApproved) {
    let changed = true
    while (changed) {
      changed = false
      for (const r of activeReceipts) {
        if (removedRoots.has(r.packageId)) continue
        if (r.graph.some((node) => removedRoots.has(node.id))) {
          removedRoots.add(r.packageId)
          changed = true
        }
      }
    }
  }
  const remainingReceipts = activeReceipts.filter((r) => !removedRoots.has(r.packageId))

  const remainingZipShas = new Set<string>()
  const remainingPkgVersions = new Set<string>()
  const remainingUnitIds = new Set<string>()
  for (const r of remainingReceipts) {
    for (const node of r.graph) {
      remainingZipShas.add(node.zipSha256)
      remainingPkgVersions.add(`${node.id}@${node.version}`)
      const manifest = manifestsBySha256[node.manifest.sha256]
      if (manifest) {
        for (const unit of manifest.signed.units) remainingUnitIds.add(unit.id)
      } else {
        remainingUnitIds.add(node.id)
      }
    }
  }

  const unloadTargets: LockedRelease[] = []
  const unloadUnitIds: string[] = []
  const seenUnload = new Set<string>()
  const reclaimableZipShas = new Set<RegistryDigest>()
  let requiresCleanRestart = false

  for (const r of activeReceipts) {
    if (!removedRoots.has(r.packageId)) continue
    for (const node of [...r.graph].reverse()) {
      const key = `${node.id}@${node.version}`
      if (!remainingPkgVersions.has(key) && !seenUnload.has(key)) {
        seenUnload.add(key)
        unloadTargets.push(node)
        const manifest = manifestsBySha256[node.manifest.sha256]
        if (manifest) {
          if (highestExecutionTier(manifest) === 'trusted-realm') requiresCleanRestart = true
          for (const unit of [...manifest.signed.units].reverse()) {
            if (!remainingUnitIds.has(unit.id) && !unloadUnitIds.includes(unit.id)) {
              unloadUnitIds.push(unit.id)
            }
          }
        } else {
          if (!remainingUnitIds.has(node.id) && !unloadUnitIds.includes(node.id)) {
            unloadUnitIds.push(node.id)
          }
        }
      }
      if (!remainingZipShas.has(node.zipSha256)) reclaimableZipShas.add(node.zipSha256)
    }
  }

  return Object.freeze({
    removedRootIds: Object.freeze([...removedRoots]),
    blockedByRootIds: Object.freeze(directDependents),
    unloadOrder: Object.freeze(unloadTargets),
    unloadUnitIds: Object.freeze(unloadUnitIds),
    requiresCleanRestart,
    reclaimableZipShas: Object.freeze([...reclaimableZipShas]),
  })
}

export function evaluateRuntimeRevocations(params: {
  readonly activeReceipts: readonly InstallReceipt[]
  readonly manifestsBySha256: Readonly<Record<RegistryDigest, RegistryPackageManifestDocument>>
  readonly revocations: readonly RegistryRevocation[]
  readonly securityEpoch: number
  readonly metadataExpired: boolean
}): RegistryRuntimeSweepResult {
  const affectedPackages: RegistryRevokedHit[] = []
  const unloadUnitIds: string[] = []
  let requiresCleanRestart = false

  for (const receipt of params.activeReceipts) {
    const matchedNodes: Array<{
      readonly id: string
      readonly version: string
      readonly executionTier: RegistryExecutionTier
      readonly rules: readonly RegistryRevocation[]
      readonly unitIds: readonly string[]
    }> = []
    let rootHasTrustedRealm = false

    for (const node of receipt.graph) {
      const manifest = params.manifestsBySha256[node.manifest.sha256]
      if (!manifest) continue
      const tier = highestExecutionTier(manifest)
      if (tier === 'trusted-realm') rootHasTrustedRealm = true
      const matched = matchRevocation(manifest, params.revocations)
      if (matched.length > 0) {
        const unitIds = manifest.signed.units.map((u) => u.id)
        matchedNodes.push({ id: node.id, version: node.version, executionTier: tier, rules: matched, unitIds })
        for (const uid of unitIds) if (!unloadUnitIds.includes(uid)) unloadUnitIds.push(uid)
      }
    }

    if (matchedNodes.length > 0) {
      const nodeHasTrusted = matchedNodes.some((n) => n.executionTier === 'trusted-realm') || rootHasTrustedRealm
      if (nodeHasTrusted) requiresCleanRestart = true
      affectedPackages.push({
        packageId: receipt.packageId,
        environment: receipt.environment,
        generation: receipt.generation,
        requiresCleanRestart: nodeHasTrusted,
        matchedNodes,
      })
    }
  }

  return Object.freeze({
    securityEpoch: params.securityEpoch,
    metadataExpired: params.metadataExpired,
    affectedPackages: Object.freeze(affectedPackages),
    unloadUnitIds: Object.freeze(unloadUnitIds),
    requiresCleanRestart,
  })
}
