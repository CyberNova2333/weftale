// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 独立信任源内的扩展商店 Vault：元数据取证、依赖闭包、权限 Diff、ZIP 核验、真点击批准与持久化状态管理。

import type { RegistryHostContext } from '../host/shared/registry-context'
import type { TrustRegistryStorage } from '../host/web/registry-store'
import {
  type InstallIntent,
  type InstallReceipt,
  type RegistryBlobPayload,
  type RegistryClosurePlan,
  type RegistryConfirmResult,
  type RegistryDigest,
  type RegistryEnvironment,
  type RegistryInstallPreview,
  type RegistryJsonRef,
  type RegistryPackageManifestDocument,
  type RegistryPermissionSummary,
  type RegistryPreviewPackage,
  type RegistryQuarantinedEntry,
  type RegistryReceiptSnapshot,
  type RegistryRootDocument,
  type RegistryRuntimeSweepResult,
  type RegistryUninstallPlan,
  type RegistryVaultEnvelope,
  REGISTRY_OFFICIAL_ORIGIN,
  REGISTRY_OFFICIAL_RELEASE_BASE,
} from '../shared/registry-types'
import {
  computeGrantedPermissionsDigest,
  createOperationApproval,
  createRegistryTrust,
  diffClosurePermissions,
  encodeBase64Url,
  evaluateRuntimeRevocations,
  extractAndVerifyZipFacts,
  highestExecutionTier,
  type OperationApprovalTicket,
  parseStrictJSON,
  planUninstall as computeUninstallPlan,
  RegistryProtocolError,
  resolveInstallClosure,
  summarizeClosurePermissions,
  summarizeReceiptPermissions,
  validateDocument,
} from './registry/index'

export interface PendingRegistryConfirm {
  readonly preview: RegistryInstallPreview
  readonly isDesktopAutoDownload: boolean
  stageLocalBytes(packageId: string, bytes: Uint8Array): Promise<Readonly<{ readonly blobCached: boolean; readonly missingBlobPackageIds: readonly string[] }>>
  approve(options: { readonly trustedRealmApproved: boolean }): Promise<void>
  decline(): void
}

export interface CreateRegistryVaultOptions {
  readonly host: RegistryHostContext
  readonly storage: TrustRegistryStorage
  readonly trustedRoot?: RegistryRootDocument | unknown
  readonly retiredApprovals?: readonly unknown[]
  readonly fetchMeta?: (path: string) => Promise<{ readonly status: number; readonly text: string }>
  readonly downloadBlob?: (params: { readonly id: string; readonly sha256: RegistryDigest; readonly expectedBytes: number }) => Promise<unknown>
  readonly takeLaunchIntent?: () => Promise<string | null>
  readonly registryOrigin?: string
  readonly releaseBaseUrl?: string
  readonly onConfirm?: (pending: PendingRegistryConfirm) => void
  readonly now?: () => number
}

export interface TrustRegistryVaultHandler {
  inspectIntent(intent: unknown): Promise<RegistryVaultEnvelope<RegistryInstallPreview>>
  stageBlob(params: { readonly proposalId: string; readonly packageId: string; readonly bytes: Uint8Array }): Promise<RegistryVaultEnvelope<{ readonly blobCached: boolean; readonly missingBlobPackageIds: readonly string[] }>>
  confirmOperation(params: { readonly proposalId: string }): Promise<RegistryVaultEnvelope<RegistryConfirmResult>>
  readVerifiedBlob(params: { readonly sha256: RegistryDigest; readonly approvalId?: string; readonly receiptOnly?: boolean }): Promise<RegistryVaultEnvelope<RegistryBlobPayload>>
  checkSecurityEpoch(params: { readonly expectedEpoch: number; readonly approvalId?: string }): Promise<RegistryVaultEnvelope<{ readonly current: boolean; readonly securityEpoch: number }>>
  commitReceipt(params: { readonly approvalId: string; readonly expectedEpoch: number }): Promise<RegistryVaultEnvelope<RegistryReceiptSnapshot>>
  abortApproval(params: { readonly approvalId: string }): Promise<RegistryVaultEnvelope<true>>
  listReceipts(): Promise<RegistryVaultEnvelope<RegistryReceiptSnapshot>>
  checkRuntimeRevocations(params?: { readonly offline?: boolean }): Promise<RegistryVaultEnvelope<RegistryRuntimeSweepResult>>
  planUninstall(params: { readonly id: string; readonly cascade?: boolean }): Promise<RegistryVaultEnvelope<RegistryUninstallPlan>>
  commitUninstall(params: { readonly ids: readonly string[]; readonly expectedEpoch: number; readonly hadActiveTrustedRealm?: boolean }): Promise<RegistryVaultEnvelope<RegistryReceiptSnapshot>>
  takeLaunchIntent(): Promise<RegistryVaultEnvelope<string | null>>
}

interface ProposalRecord {
  readonly proposalId: string
  readonly operation: 'install' | 'update' | 're-enable'
  readonly closure: RegistryClosurePlan
  readonly permissionSummary: RegistryPermissionSummary
  readonly grantedPermissionsSha256: RegistryDigest
  readonly securityEpoch: number
  readonly existingReceipt: InstallReceipt | null
  readonly preview: RegistryInstallPreview
  readonly stagedBlobs: Set<RegistryDigest>
  readonly missingBlobPackageIds: Set<string>
  consumed: boolean
}

interface ApprovalRecord {
  readonly ticket: OperationApprovalTicket
  readonly proposal: ProposalRecord
  readonly allowedZipToManifest: Map<RegistryDigest, RegistryPackageManifestDocument>
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return encodeBase64Url(bytes)
}

function toEnvelopeError(err: unknown): RegistryVaultEnvelope<never> {
  if (err instanceof RegistryProtocolError) {
    return { ok: false, error: { code: err.code, message: err.message } }
  }
  const msg = err instanceof Error ? err.message : String(err ?? 'Registry Vault 未知错误')
  const code = err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : 'HOST_REJECTED'
  return { ok: false, error: { code, message: msg } }
}

async function wrapEnvelope<T>(fn: () => Promise<T>): Promise<RegistryVaultEnvelope<T>> {
  try {
    return { ok: true, data: await fn() }
  } catch (err) {
    return toEnvelopeError(err)
  }
}

function hostEnvironmentToRegistry(env: RegistryHostContext['environment']): RegistryEnvironment {
  return env === 'tauri' ? 'desktop' : 'browser'
}

export function createRegistryVault(options: CreateRegistryVaultOptions): TrustRegistryVaultHandler {
  const nowFn = options.now ?? (() => Date.now())
  const registryOrigin = (options.registryOrigin ?? REGISTRY_OFFICIAL_ORIGIN).replace(/\/+$/, '')
  const releaseBaseUrl = (options.releaseBaseUrl ?? REGISTRY_OFFICIAL_RELEASE_BASE).replace(/\/+$/, '')
  const registryEnv = hostEnvironmentToRegistry(options.host.environment)
  const hostVersion = options.host.frameworkVersion

  const fetchMeta = options.fetchMeta ?? (async (path: string) => {
    let res: Response
    try {
      res = await fetch(`${registryOrigin}/${path}`, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
      })
    } catch {
      throw new RegistryProtocolError('NETWORK_ERROR', `无法获取商店元数据：${path}`)
    }
    return { status: res.status, text: await res.text() }
  })

  const trust = options.trustedRoot !== undefined
    ? createRegistryTrust({
        anchor: options.trustedRoot,
        storage: options.storage,
        now: nowFn,
        crypto: { fallback: options.host.verifyFallback },
        ...(options.retiredApprovals ? { retiredApprovals: options.retiredApprovals } : {}),
      })
    : undefined

  const proposals = new Map<string, ProposalRecord>()
  const approvals = new Map<string, ApprovalRecord>()

  function requireTrust() {
    if (!trust) {
      throw new RegistryProtocolError('CRYPTO_UNAVAILABLE', '商店离线根信任锚尚未配置，无法执行在线校验')
    }
    return trust
  }

  async function fetchJsonText(path: string): Promise<string> {
    const reply = await fetchMeta(path)
    if (reply.status < 200 || reply.status >= 300) {
      throw new RegistryProtocolError('NETWORK_ERROR', `获取 ${path} 失败：HTTP ${reply.status}`)
    }
    return reply.text
  }

  async function fetchObjectByRef(ref: RegistryJsonRef, _kind: string): Promise<string> {
    const hex = ref.sha256.slice('sha256:'.length)
    return fetchJsonText(`v1/objects/sha256/${hex}.json`)
  }

  async function syncRemoteMetadata(syncRevocationsOnly = false) {
    const t = requireTrust()
    const current = await t.snapshot()
    const headRaw = syncRevocationsOnly ? undefined : parseStrictJSON(await fetchJsonText('v1/head.json'))
    const revRaw = parseStrictJSON(await fetchJsonText('v1/revocations.json'))

    const headVer = (headRaw as { signed?: { rootVersion?: number } } | undefined)?.signed?.rootVersion ?? 0
    const revVer = (revRaw as { signed?: { rootVersion?: number } } | undefined)?.signed?.rootVersion ?? 0
    const targetRootVer = Math.max(current.root.document.signed.version, headVer, revVer)

    if (targetRootVer > current.root.document.signed.version) {
      const chain = []
      for (let v = current.root.document.signed.version + 1; v <= targetRootVer; v++) {
        const rootDoc = parseStrictJSON(await fetchJsonText(`v1/roots/${v}.json`)) as { signed?: { recoveryRevocations?: RegistryJsonRef } }
        let baseline: unknown
        if (rootDoc.signed?.recoveryRevocations) {
          baseline = parseStrictJSON(await fetchObjectByRef(rootDoc.signed.recoveryRevocations, 'revocation-list'))
        }
        chain.push({ root: rootDoc, ...(baseline ? { recoveryBaseline: baseline } : {}) })
      }
      await t.acceptRoots(chain)
    }

    // 注意先更新吊销列表或按目录最小序号同步：若目录提升了 minRevocationSequence，必须先接受新吊销表再升目录
    const afterRoot = await t.snapshot()
    const prevRevSeq = afterRoot.revocations?.document.signed.sequence ?? 0
    const nextRevSeq = (revRaw as { signed?: { sequence?: number } })?.signed?.sequence ?? 0
    if (!afterRoot.revocations || nextRevSeq > prevRevSeq) {
      await t.acceptRevocations(revRaw)
    }

    if (headRaw !== undefined) {
      const afterRev = await t.snapshot()
      const prevCatSeq = afterRev.catalog?.document.signed.sequence ?? 0
      const nextCatSeq = (headRaw as { signed?: { sequence?: number } })?.signed?.sequence ?? 0
      if (!afterRev.catalog || nextCatSeq > prevCatSeq) {
        await t.acceptCatalog(headRaw)
      }
    }
    return t.snapshot()
  }

  async function stageLocalZipForProposal(proposal: ProposalRecord, packageId: string, bytes: Uint8Array) {
    const node = proposal.closure.loadOrder.find((n) => n.id === packageId)
    if (!node) {
      throw new RegistryProtocolError('INVALID_INPUT', `候选闭包中不存在包：${packageId}`)
    }
    const verified = await extractAndVerifyZipFacts(bytes, node.manifest, { environment: registryEnv })
    await options.storage.putBlob(verified.facts.zipHash, verified.bytes)
    proposal.stagedBlobs.add(verified.facts.zipHash)
    proposal.missingBlobPackageIds.delete(packageId)
    return {
      blobCached: true,
      missingBlobPackageIds: [...proposal.missingBlobPackageIds],
    }
  }

  return {
    inspectIntent: (rawIntent) => wrapEnvelope(async () => {
      const intent = validateDocument<InstallIntent>(rawIntent, { kind: 'install-intent' })
      const state = await syncRemoteMetadata(false)
      if (!state.catalog || !state.revocations) {
        throw new RegistryProtocolError('METADATA_EXPIRED', '尚未同步完整的商店目录与吊销列表')
      }
      const existingUnitOwners: Record<string, string> = {}
      const existingPackageSpecs: Record<string, { readonly version: string; readonly manifestSha256: RegistryDigest }> = {}
      const unitIdsOwnedByOtherRoots = new Set<string>()
      const existingUnitIdsByManifest: Record<RegistryDigest, readonly string[]> = {}
      for (const receipt of Object.values(state.receipts)) {
        if (receipt.packageId === intent.id || state.quarantined[receipt.packageId]) continue
        for (const node of receipt.graph) {
          existingPackageSpecs[node.id] = { version: node.version, manifestSha256: node.manifest.sha256 }
          const manifest = state.manifests[node.manifest.sha256]
          if (manifest) {
            for (const unit of manifest.signed.units) {
              existingUnitOwners[unit.id] = node.id
              unitIdsOwnedByOtherRoots.add(unit.id)
            }
          } else {
            existingUnitOwners[node.id] = node.id
            unitIdsOwnedByOtherRoots.add(node.id)
          }
        }
      }
      const selfReceipt = state.receipts[intent.id] ?? null
      if (selfReceipt) {
        for (const node of selfReceipt.graph) {
          const manifest = state.manifests[node.manifest.sha256]
          if (manifest) {
            existingUnitIdsByManifest[node.manifest.sha256] = Object.freeze(manifest.signed.units.map((u) => u.id))
          }
        }
      }

      const closure = await resolveInstallClosure({
        target: intent,
        environment: registryEnv,
        hostVersion,
        trustedRoot: state.root.document,
        ...(options.retiredApprovals ? { retiredApprovals: options.retiredApprovals } : {}),
        signedHead: state.catalog.document,
        signedRevocationList: state.revocations.document,
        fetchObject: fetchObjectByRef,
        previousHead: state.catalog.document,
        previousRevocations: state.revocations.document,
        existingUnitOwners,
        existingPackageSpecs,
        now: nowFn(),
        fallback: options.host.verifyFallback,
      })

      const permissionSummary = summarizeClosurePermissions(closure)
      const grantedPermissionsSha256 = await computeGrantedPermissionsDigest(permissionSummary)
      const existingReceipt = state.receipts[closure.packageId] ?? null
      const prevSummary = existingReceipt ? summarizeReceiptPermissions(existingReceipt, state.manifests) : null
      const permissionDiff = prevSummary ? diffClosurePermissions(prevSummary, permissionSummary) : null
      const operation: 'install' | 'update' | 're-enable' = state.quarantined[closure.packageId]
        ? 're-enable'
        : existingReceipt
          ? 'update'
          : 'install'

      const stagedBlobs = new Set<RegistryDigest>()
      const missingBlobPackageIds = new Set<string>()
      const packages: RegistryPreviewPackage[] = []

      for (const node of closure.loadOrder) {
        const hex = node.zipSha256.slice('sha256:'.length)
        const cached = await options.storage.hasBlob(node.zipSha256)
        let blobReady = false
        if (cached) {
          const existingBytes = await options.storage.readBlob(node.zipSha256)
          if (existingBytes) {
            try {
              await extractAndVerifyZipFacts(existingBytes, node.manifest, { environment: registryEnv })
              blobReady = true
            } catch {
              blobReady = false
            }
          }
        }
        if (blobReady) stagedBlobs.add(node.zipSha256)
        else missingBlobPackageIds.add(node.id)

        packages.push({
          id: node.id,
          version: node.version,
          name: node.manifest.signed.name,
          kind: node.manifest.signed.kind,
          publisherName: node.manifest.signed.publisher.name,
          publisherKeyId: node.manifest.signed.publisher.key.keyId,
          executionTier: node.executionTier,
          zipSha256: node.zipSha256,
          zipBytes: node.zipBytes,
          downloadUrl: `${releaseBaseUrl}/ext-${node.id}-release/${hex}.zip`,
          blobCached: blobReady,
          dependencies: node.dependencies,
          unitIds: node.manifest.signed.units.map((u) => u.id),
        })
      }

      const proposalId = randomId()
      const preview: RegistryInstallPreview = {
        proposalId,
        packageId: closure.packageId,
        version: closure.version,
        operation,
        environment: closure.environment,
        hostVersion: closure.hostVersion,
        securityEpoch: state.securityEpoch,
        rootVersion: closure.rootVersion,
        catalogSequence: closure.catalogSequence,
        revocationSequence: closure.revocationSequence,
        requiresTrustedRealm: closure.requiresTrustedRealm,
        grantedPermissionsSha256,
        packages,
        graph: closure.graph,
        permissionSummary,
        permissionDiff,
        existingGeneration: existingReceipt?.generation ?? 0,
        missingBlobPackageIds: [...missingBlobPackageIds],
        existingUnitIdsByManifest,
        unitIdsOwnedByOtherRoots: [...unitIdsOwnedByOtherRoots],
      }

      proposals.set(proposalId, {
        proposalId,
        operation,
        closure,
        permissionSummary,
        grantedPermissionsSha256,
        securityEpoch: state.securityEpoch,
        existingReceipt,
        preview,
        stagedBlobs,
        missingBlobPackageIds,
        consumed: false,
      })
      return preview
    }),

    stageBlob: ({ proposalId, packageId, bytes }) => wrapEnvelope(async () => {
      const proposal = proposals.get(proposalId)
      if (!proposal || proposal.consumed) {
        throw new RegistryProtocolError('INVALID_INTENT', '安装提案不存在或已结束')
      }
      return stageLocalZipForProposal(proposal, packageId, bytes)
    }),

    confirmOperation: ({ proposalId }) => wrapEnvelope(async () => {
      const t = requireTrust()
      const proposal = proposals.get(proposalId)
      if (!proposal || proposal.consumed) {
        throw new RegistryProtocolError('INVALID_INTENT', '安装提案不存在或已结束')
      }
      const snapshot = await t.snapshot()
      if (snapshot.securityEpoch !== proposal.securityEpoch) {
        throw new RegistryProtocolError('PERMISSION_DENIED', '等待确认期间安全代次已变化，请重新检查扩展')
      }
      if (!options.onConfirm) {
        throw new RegistryProtocolError('HOST_REJECTED', '独立信任页未提供用户确认交互入口')
      }

      return await new Promise<RegistryConfirmResult>((resolve, reject) => {
        let settled = false
        options.onConfirm!({
          preview: proposal.preview,
          isDesktopAutoDownload: Boolean(options.downloadBlob),
          stageLocalBytes: (pkgId, rawBytes) => stageLocalZipForProposal(proposal, pkgId, rawBytes),
          async approve({ trustedRealmApproved }) {
            if (settled) return
            if (proposal.closure.requiresTrustedRealm && trustedRealmApproved !== true) {
              settled = true
              resolve({
                approved: false,
                code: 'TRUSTED_REALM_REQUIRED',
                message: '此扩展包含 trusted-realm 代码单元，必须勾选独立高权限批准项',
              })
              return
            }

            // 在 Tauri 端用户点击批准后方执行白名单自动下载并复核 SHA-256 与单元归档哈希
            for (const node of proposal.closure.loadOrder) {
              let existing = await options.storage.readBlob(node.zipSha256)
              if (!existing) {
                if (!options.downloadBlob) {
                  throw new RegistryProtocolError('HASH_MISMATCH', `网页端尚未导入并通过校验归档：${node.id}`)
                }
                await options.downloadBlob({ id: node.id, sha256: node.zipSha256, expectedBytes: node.zipBytes })
                existing = await options.storage.readBlob(node.zipSha256)
              }
              if (!existing) throw new RegistryProtocolError('HASH_MISMATCH', `未能读取已校验归档：${node.id}`)
              await extractAndVerifyZipFacts(existing, node.manifest, { environment: registryEnv })
              proposal.stagedBlobs.add(node.zipSha256)
              proposal.missingBlobPackageIds.delete(node.id)
            }

            const latest = await t.snapshot()
            if (latest.securityEpoch !== proposal.securityEpoch) {
              throw new RegistryProtocolError('PERMISSION_DENIED', '确认期间安全代次已变更，原批准自动作废')
            }

            const approvalId = randomId()
            const ticket = createOperationApproval({
              approvalId,
              operation: proposal.operation,
              packageId: proposal.closure.packageId,
              version: proposal.closure.version,
              graph: proposal.closure.graph,
              grantedPermissionsSha256: proposal.grantedPermissionsSha256,
              securityEpoch: proposal.securityEpoch,
              trustedRealmApproved,
              now: nowFn(),
            })
            const allowedZipToManifest = new Map<RegistryDigest, RegistryPackageManifestDocument>()
            for (const node of proposal.closure.loadOrder) {
              allowedZipToManifest.set(node.zipSha256, node.manifest)
            }
            if (proposal.existingReceipt) {
              for (const oldNode of proposal.existingReceipt.graph) {
                const oldManifest = latest.manifests[oldNode.manifest.sha256]
                if (oldManifest) allowedZipToManifest.set(oldNode.zipSha256, oldManifest)
              }
            }
            proposal.consumed = true
            approvals.set(approvalId, { ticket, proposal, allowedZipToManifest })
            settled = true
            resolve({
              approved: true,
              approvalId,
              securityEpoch: proposal.securityEpoch,
              trustedRealmApproved,
              expiresAt: ticket.expiresAt,
            })
          },
          decline() {
            if (settled) return
            settled = true
            proposal.consumed = true
            resolve({
              approved: false,
              code: 'LOADER_USER_DECLINED',
              message: '用户拒绝了此次商店扩展操作',
            })
          },
        })
      }).catch((err) => {
        if (err instanceof RegistryProtocolError) throw err
        throw err
      })
    }),

    readVerifiedBlob: ({ sha256, approvalId, receiptOnly }) => wrapEnvelope(async () => {
      const t = requireTrust()
      const state = await t.snapshot()
      let manifest: RegistryPackageManifestDocument | undefined

      if (approvalId) {
        const rec = approvals.get(approvalId)
        if (!rec || rec.ticket.isConsumed() || nowFn() >= rec.ticket.expiresAt || state.securityEpoch !== rec.ticket.securityEpoch) {
          throw new RegistryProtocolError('PERMISSION_DENIED', '安装批准票据无效、已使用、已过期或安全代次变化')
        }
        manifest = rec.allowedZipToManifest.get(sha256)
      } else if (receiptOnly === true) {
        for (const receipt of Object.values(state.receipts)) {
          if (state.quarantined[receipt.packageId]) continue
          const hit = receipt.graph.find((g) => g.zipSha256 === sha256)
          if (hit) {
            manifest = state.manifests[hit.manifest.sha256]
            if (manifest) break
          }
        }
      }
      if (!manifest) {
        throw new RegistryProtocolError('PERMISSION_DENIED', '未获授权读取此扩展归档')
      }
      const raw = await options.storage.readBlob(sha256)
      if (!raw) throw new RegistryProtocolError('HASH_MISMATCH', '本地归档缓存缺失')
      const verified = await extractAndVerifyZipFacts(raw, manifest, { environment: registryEnv })
      return { sha256: verified.facts.zipHash, bytes: verified.bytes, facts: verified.facts }
    }),

    checkSecurityEpoch: ({ expectedEpoch, approvalId }) => wrapEnvelope(async () => {
      const t = requireTrust()
      const state = await t.snapshot()
      let current = state.securityEpoch === expectedEpoch
      if (current && approvalId) {
        const rec = approvals.get(approvalId)
        current = Boolean(rec && !rec.ticket.isConsumed() && nowFn() < rec.ticket.expiresAt && rec.ticket.securityEpoch === state.securityEpoch)
      }
      return { current, securityEpoch: state.securityEpoch }
    }),

    commitReceipt: ({ approvalId, expectedEpoch }) => wrapEnvelope(async () => {
      const t = requireTrust()
      const rec = approvals.get(approvalId)
      if (!rec) throw new RegistryProtocolError('PERMISSION_DENIED', '找不到对应的操作批准票据')
      const { ticket, proposal } = rec
      const closure = proposal.closure
      ticket.consume({
        operation: proposal.operation,
        packageId: closure.packageId,
        version: closure.version,
        graph: closure.graph,
        grantedPermissionsSha256: proposal.grantedPermissionsSha256,
        securityEpoch: expectedEpoch,
        now: nowFn(),
      })

      const prevGen = proposal.existingReceipt?.generation ?? 0
      const receipt = validateDocument<InstallReceipt>({
        registry: 'weftale.official',
        packageId: closure.packageId,
        generation: prevGen + 1,
        environment: closure.environment,
        graph: closure.graph.map((g) => ({
          id: g.id,
          version: g.version,
          manifest: g.manifest,
          zipSha256: g.zipSha256,
          dependencies: [...g.dependencies],
        })),
        grantedPermissionsSha256: proposal.grantedPermissionsSha256,
        rootVersion: closure.rootVersion,
        catalogSequence: closure.catalogSequence,
        revocationSequence: closure.revocationSequence,
      }, { kind: 'install-receipt' })

      const manifestsToPersist: Record<RegistryDigest, RegistryPackageManifestDocument> = {}
      for (const node of closure.loadOrder) {
        manifestsToPersist[node.manifestRef.sha256] = node.manifest
      }

      const nextState = await t.commitInstall({
        expectedEpoch,
        receipt,
        previousReceipt: proposal.existingReceipt,
        manifests: manifestsToPersist,
        ...(options.retiredApprovals ? { retiredApprovals: options.retiredApprovals } : {}),
        clearedQuarantineIds: [closure.packageId],
      })
      approvals.delete(approvalId)

      const keepShas = new Set<RegistryDigest>()
      for (const group of [nextState.receipts, nextState.previousReceipts]) {
        for (const r of Object.values(group)) {
          for (const node of r.graph) keepShas.add(node.zipSha256)
        }
      }
      await options.storage.gcBlobs([...keepShas])

      return {
        receipts: nextState.receipts,
        quarantined: nextState.quarantined,
        securityEpoch: nextState.securityEpoch,
        rootVersion: nextState.root.document.signed.version,
        catalogSequence: nextState.catalog?.document.signed.sequence ?? 0,
        revocationSequence: nextState.revocations?.document.signed.sequence ?? 0,
      }
    }),

    abortApproval: ({ approvalId }) => wrapEnvelope(async () => {
      approvals.delete(approvalId)
      return true as const
    }),

    listReceipts: () => wrapEnvelope(async () => {
      if (!trust) {
        return {
          receipts: {},
          quarantined: {},
          securityEpoch: 0,
          rootVersion: 0,
          catalogSequence: 0,
          revocationSequence: 0,
        }
      }
      const raw = await options.storage.load()
      if (!raw) {
        return {
          receipts: {},
          quarantined: {},
          securityEpoch: 0,
          rootVersion: options.trustedRoot ? (options.trustedRoot as RegistryRootDocument).signed.version : 0,
          catalogSequence: 0,
          revocationSequence: 0,
        }
      }
      const state = await trust.snapshot()
      return {
        receipts: state.receipts,
        quarantined: state.quarantined,
        securityEpoch: state.securityEpoch,
        rootVersion: state.root.document.signed.version,
        catalogSequence: state.catalog?.document.signed.sequence ?? 0,
        revocationSequence: state.revocations?.document.signed.sequence ?? 0,
      }
    }),

    checkRuntimeRevocations: (params) => wrapEnvelope(async () => {
      if (!trust) {
        return {
          securityEpoch: 0,
          metadataExpired: false,
          affectedPackages: [],
          unloadUnitIds: [],
          requiresCleanRestart: false,
        }
      }
      let state = await trust.snapshot()
      const activeList = Object.values(state.receipts)
      if (!params?.offline && activeList.length > 0) {
        try {
          state = await syncRemoteMetadata(true)
        } catch (err) {
          // 离线或暂时不可达时容错继续执行本地已持久化规则与过期检查；若遇到明确的回滚/伪造攻击仍抛出拒绝
          if (err instanceof RegistryProtocolError && (err.code === 'METADATA_ROLLBACK' || err.code === 'SIGNATURE_INVALID')) {
            throw err
          }
        }
      }

      const status = await trust.status()
      const metadataExpired = activeList.length > 0 && status.reasons.some((r) => r.endsWith('_EXPIRED'))
      const revEntries = state.revocations?.document.signed.entries ?? []
      const evalResult = evaluateRuntimeRevocations({
        activeReceipts: activeList,
        manifestsBySha256: state.manifests,
        revocations: revEntries,
        securityEpoch: state.securityEpoch,
        metadataExpired,
      })

      const quarantineEntries: RegistryQuarantinedEntry[] = []
      const nowMs = nowFn()
      for (const hit of evalResult.affectedPackages) {
        if (hit.requiresCleanRestart) {
          const rules = hit.matchedNodes.flatMap((n) => n.rules)
          quarantineEntries.push({
            packageId: hit.packageId,
            environment: hit.environment,
            generation: hit.generation,
            ruleIds: [...new Set(rules.map((r) => r.ruleId))],
            reason: rules[0]?.reason ?? 'integrity',
            notice: rules[0]?.notice ?? '已命中安全吊销规则，须从干净外壳重启',
            quarantinedAt: nowMs,
            requiresCleanRestart: true,
          })
        }
      }
      if (quarantineEntries.length > 0) {
        state = await trust.quarantinePackages(quarantineEntries)
      }
      // 非 trusted-realm 命中吊销也撤下回执并推进安全代次
      const unloadRootIds = evalResult.affectedPackages.filter((p) => !p.requiresCleanRestart).map((p) => p.packageId)
      if (unloadRootIds.length > 0) {
        state = await trust.commitUninstall({ ids: unloadRootIds, expectedEpoch: state.securityEpoch })
      }

      return {
        securityEpoch: state.securityEpoch,
        metadataExpired: evalResult.metadataExpired,
        affectedPackages: evalResult.affectedPackages,
        unloadUnitIds: evalResult.unloadUnitIds,
        requiresCleanRestart: evalResult.requiresCleanRestart,
      }
    }),

    planUninstall: ({ id, cascade }) => wrapEnvelope(async () => {
      const t = requireTrust()
      const state = await t.snapshot()
      if (!state.receipts[id] && !state.quarantined[id]) {
        throw new RegistryProtocolError('HOST_REJECTED', `未安装指定扩展：${id}`)
      }
      return computeUninstallPlan({
        packageId: id,
        activeReceipts: Object.values(state.receipts),
        manifestsBySha256: state.manifests,
        cascadeApproved: cascade === true,
      })
    }),

    commitUninstall: ({ ids, expectedEpoch }) => wrapEnvelope(async () => {
      const t = requireTrust()
      const nextState = await t.commitUninstall({ ids, expectedEpoch })
      const keepShas = new Set<RegistryDigest>()
      for (const group of [nextState.receipts, nextState.previousReceipts]) {
        for (const r of Object.values(group)) {
          for (const node of r.graph) keepShas.add(node.zipSha256)
        }
      }
      await options.storage.gcBlobs([...keepShas])
      return {
        receipts: nextState.receipts,
        quarantined: nextState.quarantined,
        securityEpoch: nextState.securityEpoch,
        rootVersion: nextState.root.document.signed.version,
        catalogSequence: nextState.catalog?.document.signed.sequence ?? 0,
        revocationSequence: nextState.revocations?.document.signed.sequence ?? 0,
      }
    }),

    takeLaunchIntent: () => wrapEnvelope(async () => {
      if (!options.takeLaunchIntent) return null
      return options.takeLaunchIntent()
    }),
  }
}
