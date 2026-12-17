// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Registry v1 共享协议类型与 TrustFrame 专用 RPC 契约（§15.3 商店 P3，§16.10 独立信任源）。
// 本文件保持纯数据结构定义，不依赖宿主环境、DOM、Cordis 或核心层。

import type { TaggedHash } from './hash'
import type { ManagedLoadFacts } from './managed-load'

export const REGISTRY_ID = 'weftale.official' as const
export const REGISTRY_OFFICIAL_ORIGIN = 'https://shop.weftale.cbnv.me' as const
export const REGISTRY_OFFICIAL_RELEASE_BASE = 'https://github.com/CyberNova2333/weftale-extension-shop/releases/download' as const

export type RegistryDigest = TaggedHash
export type RegistryEnvironment = 'browser' | 'desktop'
export type RegistryUnitKind = 'datapack' | 'resourcepack' | 'plugin' | 'mod'
export type RegistryPackageKind = RegistryUnitKind | 'bundle'
export type RegistryExecutionTier = 'data' | 'isolated-codec' | 'trusted-realm'
export type RegistryDailyAlgorithm = 'ml-dsa-65'
export type RegistryRootAlgorithm = 'slh-dsa-sha2-192s'
export type RegistryAlgorithm = RegistryDailyAlgorithm | RegistryRootAlgorithm
export type RegistryRole = 'root' | 'publisher' | 'release' | 'catalog' | 'revocation'

export interface RegistryHeader<K extends string> {
  readonly schema: 1
  readonly registry: typeof REGISTRY_ID
  readonly type: K
}

export interface RegistryJsonRef {
  readonly sha256: RegistryDigest
  readonly bytes: number
}

export interface RegistryZipRef extends RegistryJsonRef {
  readonly url: `/v1/blobs/sha256/${string}.zip`
  readonly mediaType: 'application/zip'
}

export interface RegistryPublicKey<A extends RegistryAlgorithm = RegistryAlgorithm> {
  readonly keyId: RegistryDigest
  readonly alg: A
  readonly publicKey: string
}

export interface RegistrySignature<R extends RegistryRole = RegistryRole> {
  readonly role: R
  readonly keyId: RegistryDigest
  readonly alg: R extends 'root' ? RegistryRootAlgorithm : RegistryDailyAlgorithm
  readonly value: string
}

export interface RegistryOnlineRolePolicy {
  readonly threshold: 1
  readonly keyIds: readonly [RegistryDigest, ...RegistryDigest[]]
}

export interface RegistryRootRolePolicy {
  readonly threshold: number
  readonly keyIds: readonly [RegistryDigest, ...RegistryDigest[]]
}

export interface RegistryRootBody extends RegistryHeader<'root'> {
  readonly version: number
  readonly issuedAt: string
  readonly expiresAt: string
  readonly keys: readonly [RegistryPublicKey, ...RegistryPublicKey[]]
  readonly roles: {
    readonly root: RegistryRootRolePolicy
    readonly release: RegistryOnlineRolePolicy
    readonly catalog: RegistryOnlineRolePolicy
    readonly revocation: RegistryOnlineRolePolicy
  }
  readonly retiredReleaseKeys: readonly {
    readonly key: RegistryPublicKey<RegistryDailyAlgorithm>
    readonly accepted: RegistryJsonRef
  }[]
  readonly minCatalogSequence: number
  readonly minRevocationSequence: number
  readonly recoveryRevocations?: RegistryJsonRef
}

export interface RegistryRootDocument {
  readonly signed: RegistryRootBody
  readonly signatures: readonly [RegistrySignature<'root'>, ...RegistrySignature<'root'>[]]
}

export interface RegistryRetiredApprovals extends RegistryHeader<'retired-approvals'> {
  readonly keyId: RegistryDigest
  readonly manifestDigests: readonly RegistryDigest[]
}

export interface RegistryUnitPermissions {
  readonly caps: readonly { readonly name: string; readonly optional: boolean }[]
  readonly registers: readonly { readonly slot: string; readonly name: string; readonly formats?: readonly [string, ...string[]] }[]
  readonly writes: {
    readonly hooks: readonly { readonly slot: string; readonly phase: 'before' | 'after' | 'replace' }[]
    readonly intercepts: readonly string[]
    readonly isolateProvides: readonly string[]
    readonly invokes: readonly string[]
  }
  readonly flagNamespaces: readonly string[]
  readonly persistence: 'none' | 'closed' | 'public' | null
}

interface RegistryUnitBase {
  readonly dir: string
  readonly id: string
  readonly version: string
  readonly targets: readonly string[]
  readonly archiveHash: RegistryDigest
  readonly permissions: RegistryUnitPermissions
}

export type RegistryManifestUnit = RegistryUnitBase & (
  | { readonly kind: 'datapack' | 'resourcepack'; readonly execution: 'data'; readonly ir: string }
  | { readonly kind: 'plugin'; readonly execution: 'isolated-codec'; readonly entry: string }
  | { readonly kind: 'plugin' | 'mod'; readonly execution: 'trusted-realm'; readonly entry: string }
)

export interface RegistryDependencySpec {
  readonly id: string
  readonly range: string
  readonly version: string
  readonly manifest: RegistryJsonRef
  readonly environments: readonly [RegistryEnvironment, ...RegistryEnvironment[]]
  readonly optional: boolean
}

export type RegistryCandidateSource = {
  readonly repository: string
  readonly commit: string
} & (
  | { readonly mode: 'prebuilt'; readonly url: string }
  | { readonly mode: 'build'; readonly recipeId: string; readonly lockfileSha256: RegistryDigest }
)

export interface RegistryManifestBody extends RegistryHeader<'manifest'> {
  readonly id: string
  readonly version: string
  readonly kind: RegistryPackageKind
  readonly name: string
  readonly summary: string
  readonly category: string
  readonly tags: readonly string[]
  readonly license: string
  readonly publisher: { readonly name: string; readonly key: RegistryPublicKey<RegistryDailyAlgorithm> }
  readonly hostRange: string
  readonly environments: readonly [RegistryEnvironment, ...RegistryEnvironment[]]
  readonly units: readonly [RegistryManifestUnit, ...RegistryManifestUnit[]]
  readonly dependencies: readonly RegistryDependencySpec[]
  readonly artifact: RegistryZipRef
  readonly source: RegistryCandidateSource
}

export interface RegistryReleaseProposal {
  readonly signed: RegistryManifestBody
  readonly signatures: readonly [RegistrySignature<'publisher'>]
}

export interface RegistryPackageManifestDocument {
  readonly signed: RegistryManifestBody
  readonly signatures: readonly [RegistrySignature<'publisher'>, RegistrySignature<'release'>]
}

export interface RegistryYankRequest {
  readonly signed: RegistryHeader<'yank'> & {
    readonly id: string
    readonly versions: readonly [string, ...string[]]
    readonly reason: string
  }
  readonly signatures: readonly [RegistrySignature<'publisher'>]
}

export type RegistrySubmission =
  | { readonly action: 'publish'; readonly proposal: RegistryReleaseProposal }
  | { readonly action: 'yank'; readonly request: RegistryYankRequest }

export interface RegistryCatalogHeadBody extends RegistryHeader<'catalog-head'> {
  readonly sequence: number
  readonly rootVersion: number
  readonly issuedAt: string
  readonly expiresAt: string
  readonly minRevocationSequence: number
  readonly index: RegistryJsonRef
}

export interface RegistryHeadDocument {
  readonly signed: RegistryCatalogHeadBody
  readonly signatures: readonly [RegistrySignature<'catalog'>]
}

export interface RegistryCatalogCard {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly kind: RegistryPackageKind
  readonly category: string
  readonly tags: readonly string[]
  readonly environments: readonly RegistryEnvironment[]
  readonly latestStable: string | null
  readonly listed: boolean
  readonly detail: RegistryJsonRef
}

export interface RegistryCatalogIndex extends RegistryHeader<'catalog-index'> {
  readonly listedCount: number
  readonly featured: readonly RegistryCatalogCard[]
  readonly directory: RegistryJsonRef
}

export interface RegistryCatalogDirectory extends RegistryHeader<'catalog-directory'> {
  readonly pages: readonly { readonly firstId: string; readonly lastId: string; readonly page: RegistryJsonRef }[]
}

export interface RegistryCatalogPage extends RegistryHeader<'catalog-page'> {
  readonly items: readonly [RegistryCatalogCard, ...RegistryCatalogCard[]]
}

export type RegistryCatalogListingState =
  | { readonly state: 'listed' }
  | { readonly state: 'yanked'; readonly reason: string }

export type RegistryCatalogDetailVersion = RegistryCatalogListingState & {
  readonly version: string
  readonly environments: readonly [RegistryEnvironment, ...RegistryEnvironment[]]
  readonly hostRange: string
  readonly manifest: RegistryJsonRef
}

export interface RegistryCatalogDetail extends RegistryHeader<'catalog-detail'> {
  readonly id: string
  readonly versions: readonly [RegistryCatalogDetailVersion, ...RegistryCatalogDetailVersion[]]
}

export type RegistryRevocationSelector =
  | { readonly kind: 'id'; readonly id: string }
  | { readonly kind: 'versions'; readonly id: string; readonly range: string }
  | { readonly kind: 'zip'; readonly sha256: RegistryDigest }
  | { readonly kind: 'unit-hash'; readonly archiveHash: RegistryDigest }
  | { readonly kind: 'key'; readonly role: 'publisher' | 'release'; readonly keyId: RegistryDigest }

export interface RegistryRevocation {
  readonly ruleId: string
  readonly selector: RegistryRevocationSelector
  readonly reason: 'malware' | 'vulnerability' | 'key-compromise' | 'integrity'
  readonly notice: string
  readonly issuedAt: string
}

export interface RegistryRevocationListBody extends RegistryHeader<'revocation-list'> {
  readonly sequence: number
  readonly rootVersion: number
  readonly issuedAt: string
  readonly expiresAt: string
  readonly entries: readonly RegistryRevocation[]
}

export interface RegistryRevocationsDocument {
  readonly signed: RegistryRevocationListBody
  readonly signatures: readonly [RegistrySignature<'revocation'>]
}

export interface InstallIntent extends RegistryHeader<'install-intent'> {
  readonly id: string
  readonly version: string
  readonly manifestSha256?: RegistryDigest
}

export interface InstallChallengeMessage extends RegistryHeader<'install-challenge'> {
  readonly requestId: string
  readonly challenge: string
}

export interface InstallIntentMessage extends RegistryHeader<'install-request'> {
  readonly requestId: string
  readonly challenge: string
  readonly intent: InstallIntent
}

export type InstallFailureCode =
  | 'INVALID_INTENT' | 'UNSUPPORTED_ENV' | 'CRYPTO_UNAVAILABLE'
  | 'METADATA_EXPIRED' | 'METADATA_ROLLBACK' | 'HASH_MISMATCH'
  | 'SIGNATURE_INVALID' | 'REVOKED' | 'PERMISSION_DENIED'
  | 'TRUSTED_REALM_REQUIRED' | 'DEPENDENCY_CONFLICT' | 'STORAGE_FULL'
  | 'NETWORK_ERROR' | 'HOST_REJECTED' | 'HOST_INTEGRATION_REQUIRED'
  | 'ACTIVATION_DEFERRED'

export type InstallResultMessage = RegistryHeader<'install-result'> & {
  readonly requestId: string
} & (
  | { readonly status: 'awaiting-confirmation' | 'installed' | 'cancelled' }
  | { readonly status: 'failed'; readonly code: InstallFailureCode }
)

export interface LockedRelease {
  readonly id: string
  readonly version: string
  readonly manifest: RegistryJsonRef
  readonly zipSha256: RegistryDigest
  readonly dependencies: readonly string[]
}

export interface InstallReceipt {
  readonly registry: typeof REGISTRY_ID
  readonly packageId: string
  readonly generation: number
  readonly environment: RegistryEnvironment
  readonly graph: readonly [LockedRelease, ...LockedRelease[]]
  readonly grantedPermissionsSha256: RegistryDigest
  readonly rootVersion: number
  readonly catalogSequence: number
  readonly revocationSequence: number
}

export interface RegistryWatermark {
  readonly rootVersion: number
  readonly sequence: number
  readonly sha256: RegistryDigest
}

export interface RegistryStoredRecord<T> {
  readonly document: T
  readonly sha256: RegistryDigest
  readonly bytes: number
  readonly watermark?: RegistryWatermark
  readonly recoveryOnly?: boolean
}

export interface RegistryRecoveryMarker {
  readonly rootVersion: number
  readonly rootSha256: RegistryDigest
  readonly baselineSha256: RegistryDigest
}

export interface RegistryQuarantinedEntry {
  readonly packageId: string
  readonly environment: RegistryEnvironment
  readonly generation: number
  readonly ruleIds: readonly string[]
  readonly reason: string
  readonly notice: string
  readonly quarantinedAt: number
  readonly requiresCleanRestart: boolean
}

export interface RegistryTrustState {
  readonly format: 1
  readonly registry: typeof REGISTRY_ID
  readonly revision: number
  readonly securityEpoch: number
  readonly clockHighWater: number
  readonly root: RegistryStoredRecord<RegistryRootDocument>
  readonly catalog: RegistryStoredRecord<RegistryHeadDocument> | null
  readonly revocations: RegistryStoredRecord<RegistryRevocationsDocument> | null
  readonly lastRecovery: RegistryRecoveryMarker | null
  readonly manifests: Readonly<Record<RegistryDigest, RegistryPackageManifestDocument>>
  readonly receipts: Readonly<Record<string, InstallReceipt>>
  readonly previousReceipts: Readonly<Record<string, InstallReceipt>>
  readonly quarantined: Readonly<Record<string, RegistryQuarantinedEntry>>
}

export interface RegistrySummarizedUnitPermission {
  readonly id: string
  readonly dir: string
  readonly kind: RegistryUnitKind
  readonly execution: RegistryExecutionTier
  readonly archiveHash: RegistryDigest
  readonly permissions: RegistryUnitPermissions
}

export interface RegistrySummarizedPackagePermission {
  readonly id: string
  readonly version: string
  readonly publisherName: string
  readonly publisherKeyId: RegistryDigest
  readonly executionTier: RegistryExecutionTier
  readonly units: readonly RegistrySummarizedUnitPermission[]
}

export interface RegistryPermissionSummary {
  readonly schema: 1
  readonly requiresTrustedRealm: boolean
  readonly packages: readonly RegistrySummarizedPackagePermission[]
}

export interface RegistryPermissionUnitChange {
  readonly packageId: string
  readonly unitId: string
  readonly change: 'added' | 'modified'
  readonly permissions?: RegistryUnitPermissions
  readonly caps?: { readonly added: readonly { readonly name: string; readonly optional: boolean }[]; readonly removed: readonly { readonly name: string; readonly optional: boolean }[] }
  readonly registers?: { readonly added: readonly RegistryUnitPermissions['registers'][number][]; readonly removed: readonly RegistryUnitPermissions['registers'][number][] }
  readonly hooks?: { readonly added: readonly { readonly slot: string; readonly phase: string }[]; readonly removed: readonly { readonly slot: string; readonly phase: string }[] }
  readonly intercepts?: { readonly added: readonly string[]; readonly removed: readonly string[] }
  readonly isolateProvides?: { readonly added: readonly string[]; readonly removed: readonly string[] }
  readonly invokes?: { readonly added: readonly string[]; readonly removed: readonly string[] }
  readonly flagNamespaces?: { readonly added: readonly string[]; readonly removed: readonly string[] }
  readonly persistenceChanged?: { readonly from: string | null; readonly to: string | null } | null
}

export interface RegistryPermissionDiff {
  readonly hasEscalation: boolean
  readonly addedPackages: readonly { readonly id: string; readonly version: string; readonly executionTier: RegistryExecutionTier; readonly publisherKeyId: RegistryDigest }[]
  readonly removedPackages: readonly { readonly id: string; readonly version: string }[]
  readonly tierEscalations: readonly { readonly id: string; readonly from: RegistryExecutionTier; readonly to: RegistryExecutionTier }[]
  readonly publisherChanges: readonly { readonly id: string; readonly fromKeyId: RegistryDigest; readonly toKeyId: RegistryDigest }[]
  readonly unitChanges: readonly RegistryPermissionUnitChange[]
}

export interface RegistryClosureNode {
  readonly id: string
  readonly version: string
  readonly manifestRef: RegistryJsonRef
  readonly manifest: RegistryPackageManifestDocument
  readonly executionTier: RegistryExecutionTier
  readonly zipSha256: RegistryDigest
  readonly zipBytes: number
  readonly dependencies: readonly string[]
}

export interface RegistryClosurePlan {
  readonly packageId: string
  readonly version: string
  readonly environment: RegistryEnvironment
  readonly hostVersion: string
  readonly rootVersion: number
  readonly catalogSequence: number
  readonly revocationSequence: number
  readonly requiresTrustedRealm: boolean
  readonly loadOrder: readonly RegistryClosureNode[]
  readonly unloadOrder: readonly RegistryClosureNode[]
  readonly graph: readonly LockedRelease[]
  readonly manifestsById: Readonly<Record<string, RegistryPackageManifestDocument>>
  readonly droppedOptional: readonly { readonly id: string; readonly version: string; readonly reason: string; readonly ruleIds?: readonly string[] }[]
}

export interface RegistryOperationApproval {
  readonly approvalId: string
  readonly operation: 'install' | 'update' | 'rollback' | 're-enable'
  readonly packageId: string
  readonly version: string
  readonly grantedPermissionsSha256: RegistryDigest
  readonly securityEpoch: number
  readonly trustedRealmApproved: boolean
  readonly expiresAt: number
}

export interface RegistryPreviewPackage {
  readonly id: string
  readonly version: string
  readonly name: string
  readonly kind: RegistryPackageKind
  readonly publisherName: string
  readonly publisherKeyId: RegistryDigest
  readonly executionTier: RegistryExecutionTier
  readonly zipSha256: RegistryDigest
  readonly zipBytes: number
  readonly downloadUrl: string
  readonly blobCached: boolean
  readonly dependencies: readonly string[]
  readonly unitIds: readonly string[]
}

export interface RegistryInstallPreview {
  readonly proposalId: string
  readonly packageId: string
  readonly version: string
  readonly operation: 'install' | 'update' | 're-enable'
  readonly environment: RegistryEnvironment
  readonly hostVersion: string
  readonly securityEpoch: number
  readonly rootVersion: number
  readonly catalogSequence: number
  readonly revocationSequence: number
  readonly requiresTrustedRealm: boolean
  readonly grantedPermissionsSha256: RegistryDigest
  readonly packages: readonly RegistryPreviewPackage[]
  readonly graph: readonly LockedRelease[]
  readonly permissionSummary: RegistryPermissionSummary
  readonly permissionDiff: RegistryPermissionDiff | null
  readonly existingGeneration: number
  readonly missingBlobPackageIds: readonly string[]
  readonly existingUnitIdsByManifest?: Readonly<Record<RegistryDigest, readonly string[]>>
  readonly unitIdsOwnedByOtherRoots?: readonly string[]
}

export type RegistryConfirmResult =
  | {
      readonly approved: true
      readonly approvalId: string
      readonly securityEpoch: number
      readonly trustedRealmApproved: boolean
      readonly expiresAt: number
    }
  | {
      readonly approved: false
      readonly code: 'LOADER_USER_DECLINED' | 'TRUSTED_REALM_REQUIRED' | 'PERMISSION_DENIED'
      readonly message: string
    }

export interface RegistryBlobPayload {
  readonly sha256: RegistryDigest
  readonly bytes: Uint8Array
  readonly facts: ManagedLoadFacts
}

export interface RegistryReceiptSnapshot {
  readonly receipts: Readonly<Record<string, InstallReceipt>>
  readonly quarantined: Readonly<Record<string, RegistryQuarantinedEntry>>
  readonly securityEpoch: number
  readonly rootVersion: number
  readonly catalogSequence: number
  readonly revocationSequence: number
}

export interface RegistryRevokedHit {
  readonly packageId: string
  readonly environment: RegistryEnvironment
  readonly generation: number
  readonly requiresCleanRestart: boolean
  readonly matchedNodes: readonly {
    readonly id: string
    readonly version: string
    readonly executionTier: RegistryExecutionTier
    readonly rules: readonly RegistryRevocation[]
    readonly unitIds: readonly string[]
  }[]
}

export interface RegistryRuntimeSweepResult {
  readonly securityEpoch: number
  readonly metadataExpired: boolean
  readonly affectedPackages: readonly RegistryRevokedHit[]
  readonly unloadUnitIds: readonly string[]
  readonly requiresCleanRestart: boolean
}

export interface RegistryUninstallPlan {
  readonly removedRootIds: readonly string[]
  readonly blockedByRootIds: readonly string[]
  readonly unloadOrder: readonly LockedRelease[]
  readonly unloadUnitIds: readonly string[]
  readonly requiresCleanRestart: boolean
  readonly reclaimableZipShas: readonly RegistryDigest[]
}

export interface RegistryVaultErrorBody {
  readonly code: string
  readonly message: string
}

export class RegistryRpcError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RegistryRpcError'
    this.code = code
  }
}

export type RegistryVaultEnvelope<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: RegistryVaultErrorBody }

export type RegistryActivationResult =
  | { readonly status: 'installed'; readonly receipts: Readonly<Record<string, InstallReceipt>> }
  | { readonly status: 'deferred'; readonly code: 'ACTIVATION_DEFERRED'; readonly proposalId: string; readonly message: string }
  | { readonly status: 'declined'; readonly code: 'LOADER_USER_DECLINED' | 'TRUSTED_REALM_REQUIRED' | 'PERMISSION_DENIED'; readonly message: string }
  | { readonly status: 'failed'; readonly code: InstallFailureCode | 'CLEAN_RESTART_REQUIRED' | 'HOST_REJECTED'; readonly message: string; readonly rolledBack: boolean }

export interface TrustRegistryClient {
  inspectIntent(intent: InstallIntent): Promise<RegistryInstallPreview>
  stageBlob(params: { readonly proposalId: string; readonly packageId: string; readonly bytes: Uint8Array }): Promise<{ readonly blobCached: boolean; readonly missingBlobPackageIds: readonly string[] }>
  confirmOperation(params: { readonly proposalId: string }): Promise<RegistryConfirmResult>
  readVerifiedBlob(params: { readonly sha256: RegistryDigest; readonly approvalId?: string; readonly receiptOnly?: boolean }): Promise<RegistryBlobPayload>
  checkSecurityEpoch(params: { readonly expectedEpoch: number; readonly approvalId?: string }): Promise<{ readonly current: boolean; readonly securityEpoch: number }>
  commitReceipt(params: { readonly approvalId: string; readonly expectedEpoch: number }): Promise<RegistryReceiptSnapshot>
  abortApproval(params: { readonly approvalId: string }): Promise<void>
  listReceipts(): Promise<RegistryReceiptSnapshot>
  checkRuntimeRevocations(params?: { readonly offline?: boolean }): Promise<RegistryRuntimeSweepResult>
  planUninstall(params: { readonly id: string; readonly cascade?: boolean }): Promise<RegistryUninstallPlan>
  commitUninstall(params: { readonly ids: readonly string[]; readonly expectedEpoch: number; readonly hadActiveTrustedRealm?: boolean }): Promise<RegistryReceiptSnapshot>
  takeLaunchIntent(): Promise<string | null>
}
