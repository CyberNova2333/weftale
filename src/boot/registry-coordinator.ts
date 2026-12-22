// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// boot 内置的扩展商店协调器（§15.3 商店 P3）：独占执行互斥、一次性受管许可绑定、失败逆序回滚、
// 离线启动恢复与 5 分钟运行期吊销巡检；绝不进入 Cordis 服务、外壳或全局对象。

import type { KernelControl } from '../core/kernel/index'
import type { RejectCode } from '../shared/codes'
import type { ManagedLoadFacts, ManagedLoadLease } from '../shared/managed-load'
import type { RegistryHostContext } from '../host/shared/registry-context'
import {
  type InstallChallengeMessage,
  type InstallFailureCode,
  type InstallIntent,
  type LockedRelease,
  type RegistryActivationResult,
  type RegistryInstallPreview,
  type RegistryReceiptSnapshot,
  type RegistryRuntimeSweepResult,
  type TrustRegistryClient,
  REGISTRY_OFFICIAL_ORIGIN,
  RegistryRpcError,
} from '../shared/registry-types'
import { RegistryProtocolError, createChallengeBroker, parseInstallIntentUrl } from '../trust/registry/index'

const REVOCATION_POLL_MS = 5 * 60 * 1000
const GRAPH_LOCK_NAME = 'weftale-registry-graph'
const BROADCAST_CHANNEL_NAME = 'weftale-registry-sync'

export interface RegistryStatusEvent {
  readonly kind: 'revoked' | 'deferred' | 'quarantined' | 'installed' | 'uninstalled' | 'error'
  readonly message: string
  readonly requiresCleanRestart?: boolean
  readonly packageId?: string
}

export interface WebLockLike {
  request<T>(name: string, options: { readonly ifAvailable?: boolean }, callback: (lock: unknown | null) => Promise<T> | T): Promise<T>
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void
  close(): void
}

export interface RegistryCoordinatorOptions {
  readonly control: KernelControl
  readonly host: RegistryHostContext
  readonly issueManaged: (expectedFacts: ManagedLoadFacts, lease: ManagedLoadLease) => object
  readonly trustRegistry: TrustRegistryClient
  readonly allowedShopOrigin?: string
  readonly getLocationHref?: () => string
  readonly replaceUrl?: (url: string) => void
  readonly locks?: WebLockLike | undefined
  readonly createBroadcastChannel?: (name: string) => BroadcastChannelLike | undefined
  readonly addOnlineListener?: (listener: () => void) => () => void
  readonly setIntervalFn?: (fn: () => void, ms: number) => unknown
  readonly clearIntervalFn?: (handle: unknown) => void
  readonly onStatus?: (event: RegistryStatusEvent) => void
  readonly now?: () => number
}

export interface RegistryCoordinator {
  handleInstallUrl(rawUrl: string): Promise<RegistryActivationResult>
  installFromIntent(intent: InstallIntent): Promise<RegistryActivationResult>
  stageLocalZip(params: { readonly proposalId: string; readonly packageId: string; readonly bytes: Uint8Array }): Promise<{ readonly blobCached: boolean; readonly missingBlobPackageIds: readonly string[] }>
  attachShopBridge(
    win: { addEventListener(type: string, listener: (ev: MessageEvent) => void): void; removeEventListener(type: string, listener: (ev: MessageEvent) => void): void },
    targetWindow: { postMessage(data: unknown, targetOrigin: string): void },
  ): { readonly challenge: InstallChallengeMessage; readonly dispose: () => void }
  restoreInstalledGraph(): Promise<{ readonly restoredCount: number; readonly skippedQuarantined: readonly string[]; readonly requiresCleanRestart: boolean }>
  runRevocationSweep(options?: { readonly offline?: boolean }): Promise<RegistryRuntimeSweepResult>
  uninstallPackage(id: string, options?: { readonly cascade?: boolean }): Promise<{ readonly uninstalledIds: readonly string[]; readonly requiresCleanRestart: boolean }>
  startBackgroundMonitoring(): void
  listInstalled(): Promise<RegistryReceiptSnapshot>
  isDirtyRestartRequired(): boolean
  dispose(): void
}

function rejectCodeToFailure(code: RejectCode | string | undefined): InstallFailureCode {
  if (code === 'GUARD_SIGNATURE_INVALID') return 'SIGNATURE_INVALID'
  if (code === 'GUARD_PUBLISHER_REVOKED') return 'REVOKED'
  if (code === 'LOADER_MANIFEST_INVALID' || code === 'LOADER_MANAGED_DENIED') return 'HASH_MISMATCH'
  if (code === 'LOADER_MANAGED_UNSUPPORTED' || code === 'GUARD_CAP_UNAVAILABLE' || code === 'GUARD_CONTRACT_INCOMPATIBLE') {
    return 'UNSUPPORTED_ENV'
  }
  return 'HOST_REJECTED'
}

function errorToFailureCode(err: unknown): InstallFailureCode {
  const code = err instanceof RegistryRpcError || err instanceof RegistryProtocolError
    ? err.code
    : (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : undefined)
  switch (code) {
    case 'INVALID_INTENT':
    case 'INVALID_DOCUMENT':
    case 'INVALID_VERSION':
      return 'INVALID_INTENT'
    case 'UNSUPPORTED_ENV':
    case 'LOADER_MANAGED_UNSUPPORTED':
      return 'UNSUPPORTED_ENV'
    case 'CRYPTO_UNAVAILABLE':
      return 'CRYPTO_UNAVAILABLE'
    case 'METADATA_EXPIRED':
      return 'METADATA_EXPIRED'
    case 'METADATA_ROLLBACK':
      return 'METADATA_ROLLBACK'
    case 'HASH_MISMATCH':
    case 'LOADER_MANAGED_DENIED':
      return 'HASH_MISMATCH'
    case 'SIGNATURE_INVALID':
      return 'SIGNATURE_INVALID'
    case 'REVOKED':
      return 'REVOKED'
    case 'PERMISSION_DENIED':
      return 'PERMISSION_DENIED'
    case 'TRUSTED_REALM_REQUIRED':
      return 'TRUSTED_REALM_REQUIRED'
    case 'DEPENDENCY_CONFLICT':
    case 'REVERSE_DEPENDENCY_BLOCKED':
      return 'DEPENDENCY_CONFLICT'
    case 'ACTIVATION_DEFERRED':
      return 'ACTIVATION_DEFERRED'
    case 'NETWORK_ERROR':
      return 'NETWORK_ERROR'
    default:
      return 'HOST_REJECTED'
  }
}

export function createRegistryCoordinator(options: RegistryCoordinatorOptions): RegistryCoordinator {
  const { control, host, issueManaged, trustRegistry } = options
  const allowedShopOrigin = options.allowedShopOrigin ?? REGISTRY_OFFICIAL_ORIGIN
  const onStatus = options.onStatus
  const nowFn = options.now ?? (() => Date.now())

  let disposed = false
  let dirtyRestartRequired = false
  let inProcessMutex = false
  let pollHandle: unknown
  let offOnline: (() => void) | undefined

  const channel: BroadcastChannelLike | undefined = (() => {
    try {
      if (options.createBroadcastChannel) return options.createBroadcastChannel(BROADCAST_CHANNEL_NAME)
      if (typeof BroadcastChannel === 'function') return new BroadcastChannel(BROADCAST_CHANNEL_NAME)
    } catch {}
    return undefined
  })()

  function emitStatus(ev: RegistryStatusEvent): void {
    try {
      onStatus?.(ev)
    } catch {}
  }

  function broadcastEvent(payload: Record<string, unknown>): void {
    try {
      channel?.postMessage({ source: 'weftale-registry-coordinator', ...payload })
    } catch {}
  }

  /**
   * 独占安装图互斥：Browser 侧严格依赖 Web Locks（`ifAvailable: true`），
   * 无 Web Locks 或被他页占用时立即返回 deferred，绝不以 IndexedDB CAS 伪造执行锁。
   */
  async function withExclusiveGraphLock<T>(
    task: () => Promise<T>,
  ): Promise<{ readonly acquired: true; readonly result: T } | { readonly acquired: false; readonly reason: string }> {
    if (inProcessMutex) {
      return { acquired: false, reason: '当前窗口已有扩展图操作正在执行' }
    }
    if (host.environment === 'web') {
      const locks = options.locks
      if (!locks || typeof locks.request !== 'function') {
        return { acquired: false, reason: '当前浏览器环境不支持 Web Locks 独占互斥，已延后至干净启动时激活' }
      }
      inProcessMutex = true
      try {
        return await locks.request(GRAPH_LOCK_NAME, { ifAvailable: true }, async (lock) => {
          if (!lock) {
            return { acquired: false as const, reason: '另一标签页正在变更扩展安装图，本次激活已延后' }
          }
          const result = await task()
          return { acquired: true as const, result }
        })
      } finally {
        inProcessMutex = false
      }
    }

    inProcessMutex = true
    try {
      const result = await task()
      return { acquired: true, result }
    } finally {
      inProcessMutex = false
    }
  }

  function createLiveLease(expectedEpoch: number, approvalId?: string) {
    let released = false
    let liveEpoch = expectedEpoch
    const assertCurrent = () => {
      if (disposed || released || dirtyRestartRequired || liveEpoch !== expectedEpoch) {
        throw new Error('安装安全代次或互斥锁已失效')
      }
    }
    const recheck = async () => {
      assertCurrent()
      const res = await trustRegistry.checkSecurityEpoch({
        expectedEpoch,
        ...(approvalId ? { approvalId } : {}),
      })
      liveEpoch = res.securityEpoch
      if (!res.current || disposed || released || dirtyRestartRequired) {
        throw new Error('安全代次或安装批准已发生变化')
      }
    }
    const lease: ManagedLoadLease = { assertCurrent, recheck }
    return {
      lease,
      release() {
        released = true
      },
    }
  }

  async function installFromIntent(intent: InstallIntent): Promise<RegistryActivationResult> {
    if (disposed) {
      return { status: 'failed', code: 'HOST_REJECTED', message: '注册中心协调器已释放', rolledBack: false }
    }
    if (dirtyRestartRequired) {
      return {
        status: 'failed',
        code: 'CLEAN_RESTART_REQUIRED',
        message: '本窗口曾运行过已吊销的高权限扩展（trusted-realm），须从干净外壳重启后再变更扩展',
        rolledBack: false,
      }
    }

    let preview: RegistryInstallPreview
    try {
      preview = await trustRegistry.inspectIntent(intent)
    } catch (err) {
      return {
        status: 'failed',
        code: errorToFailureCode(err),
        message: err instanceof Error ? err.message : '无法解析并校验扩展清单与闭包',
        rolledBack: false,
      }
    }

    let approvalId: string
    let expectedEpoch: number
    try {
      const confirm = await trustRegistry.confirmOperation({ proposalId: preview.proposalId })
      if (!confirm.approved) {
        return { status: 'declined', code: confirm.code, message: confirm.message }
      }
      approvalId = confirm.approvalId
      expectedEpoch = confirm.securityEpoch
    } catch (err) {
      return {
        status: 'failed',
        code: errorToFailureCode(err),
        message: err instanceof Error ? err.message : '独立信任页确认未通过',
        rolledBack: false,
      }
    }

    const lockedRun = await withExclusiveGraphLock<RegistryActivationResult>(async () => {
      broadcastEvent({ type: 'graph-changing', packageId: preview.packageId, securityEpoch: expectedEpoch })
      const snapshotBefore = await trustRegistry.listReceipts()
      const existingReceipt = snapshotBefore.receipts[preview.packageId] ?? null
      const liveLeaseCtrl = createLiveLease(expectedEpoch, approvalId)

      const loadedUnitIdsThisTx: string[] = []
      const unloadedOldReleases: LockedRelease[] = []
      const packageById = new Map(preview.packages.map((p) => [p.id, p]))
      const loadedUnitsBefore = new Set(control.units().map((u) => u.id))
      // 记录本包之外其它仍活动根回执占用的单元（优先使用真实展开单元清单），避免更新或误卸他包共享单元
      const ownedByOtherRoots = new Set<string>(preview.unitIdsOwnedByOtherRoots ?? [])
      for (const other of Object.values(snapshotBefore.receipts)) {
        if (other.packageId === preview.packageId) continue
        for (const node of other.graph) ownedByOtherRoots.add(node.id)
      }

      try {
        // 1. 提前预读并验证全部拓扑序安装包字节（全部校验通过再卸载旧单元）
        const stagedPayloads = new Map<string, { readonly bytes: Uint8Array; readonly facts: ManagedLoadFacts }>()
        for (const gNode of preview.graph) {
          const blob = await trustRegistry.readVerifiedBlob({ approvalId, sha256: gNode.zipSha256 })
          stagedPayloads.set(gNode.id, { bytes: blob.bytes, facts: blob.facts })
        }

        // 2. 若本次安装/更新替换旧图中的包或单元，按真实单元清单逆序卸载旧图独有单元
        if (existingReceipt) {
          const nextMap = new Map(preview.graph.map((n) => [n.id, n]))
          for (const oldNode of [...existingReceipt.graph].reverse()) {
            const nextMatch = nextMap.get(oldNode.id)
            if (nextMatch && nextMatch.version === oldNode.version && nextMatch.zipSha256 === oldNode.zipSha256) {
              continue
            }
            const oldUnitIds = preview.existingUnitIdsByManifest?.[oldNode.manifest.sha256] ?? [oldNode.id]
            let unloadedAny = false
            for (const oldUid of [...oldUnitIds].reverse()) {
              if (loadedUnitsBefore.has(oldUid) && !ownedByOtherRoots.has(oldUid)) {
                await control.unload(oldUid)
                unloadedAny = true
              }
            }
            if (unloadedAny) {
              unloadedOldReleases.push(oldNode)
            }
          }
        }

        // 3. 按拓扑序调用 issueManaged + KernelControl.loadManaged
        for (const gNode of preview.graph) {
          const pkgMeta = packageById.get(gNode.id)!
          const payload = stagedPayloads.get(gNode.id)!

          // 若包内全部单元已在运行中且属于他包保留的版本，核对安全代次后沿用
          const alreadyLoadedCount = pkgMeta.unitIds.filter((uid) => control.units().some((u) => u.id === uid && u.version === gNode.version)).length
          if (alreadyLoadedCount === pkgMeta.unitIds.length && (!existingReceipt || !unloadedOldReleases.some((o) => o.id === gNode.id))) {
            await liveLeaseCtrl.lease.recheck()
            continue
          }

          // 若同 ID 旧单元仍在加载中，先核对未侵占其他活动根再卸载并重载
          for (const uid of pkgMeta.unitIds) {
            if (ownedByOtherRoots.has(uid)) {
              throw new RegistryProtocolError('DEPENDENCY_CONFLICT', `单元 ID (${uid}) 已被其它已启用扩展根占用，拒绝覆盖装载`)
            }
            if (control.units().some((u) => u.id === uid)) {
              await control.unload(uid)
            }
          }

          await liveLeaseCtrl.lease.recheck()
          const permit = issueManaged(payload.facts, liveLeaseCtrl.lease)
          const outcomes = await control.loadManaged(new Uint8Array(payload.bytes), permit)
          for (const outcome of outcomes) {
            if (outcome.status === 'loaded' && !loadedUnitIdsThisTx.includes(outcome.id)) {
              loadedUnitIdsThisTx.push(outcome.id)
            }
          }
          const rejectedOutcome = outcomes.find((o) => o.status !== 'loaded')
          if (rejectedOutcome) {
            const errCode = rejectCodeToFailure(rejectedOutcome.code)
            throw new RegistryProtocolError(errCode, `受管单元 ${rejectedOutcome.id ?? gNode.id} 装载被拒：${rejectedOutcome.code}`)
          }
        }

        await liveLeaseCtrl.lease.recheck()
        liveLeaseCtrl.release()
        const committed = await trustRegistry.commitReceipt({ approvalId, expectedEpoch })
        broadcastEvent({ type: 'graph-committed', packageId: preview.packageId, securityEpoch: committed.securityEpoch })
        emitStatus({ kind: 'installed', packageId: preview.packageId, message: `已从官方商店安装并启用 ${preview.packageId}@${preview.version}` })
        return { status: 'installed', receipts: committed.receipts }
      } catch (err) {
        liveLeaseCtrl.release()
        for (const uid of [...loadedUnitIdsThisTx].reverse()) {
          try {
            await control.unload(uid)
          } catch {}
        }
        // 尽量安全恢复先前卸载的旧包版本（若安全水位未变化）
        if (unloadedOldReleases.length > 0) {
          const restoreLease = createLiveLease(expectedEpoch)
          try {
            for (const oldNode of [...unloadedOldReleases].reverse()) {
              const oldBlob = await trustRegistry.readVerifiedBlob({ approvalId, sha256: oldNode.zipSha256 })
              const restorePermit = issueManaged(oldBlob.facts, restoreLease.lease)
              await control.loadManaged(new Uint8Array(oldBlob.bytes), restorePermit)
            }
          } catch {} finally {
            restoreLease.release()
          }
        }
        await trustRegistry.abortApproval({ approvalId }).catch(() => {})
        return {
          status: 'failed',
          code: errorToFailureCode(err),
          message: err instanceof Error ? err.message : '受管扩展激活失败，已逆序回滚',
          rolledBack: true,
        }
      }
    })

    if (!lockedRun.acquired) {
      await trustRegistry.abortApproval({ approvalId }).catch(() => {})
      broadcastEvent({ type: 'activation-deferred', packageId: preview.packageId, reason: lockedRun.reason })
      emitStatus({ kind: 'deferred', packageId: preview.packageId, message: lockedRun.reason })
      return {
        status: 'deferred',
        code: 'ACTIVATION_DEFERRED',
        proposalId: preview.proposalId,
        message: lockedRun.reason,
      }
    }

    return lockedRun.result
  }

  async function handleInstallUrl(rawUrl: string): Promise<RegistryActivationResult> {
    const currentHref = options.getLocationHref?.()
    const cleanWebFragmentIfNeeded = () => {
      if (!options.replaceUrl) return
      try {
        const parsed = new URL(rawUrl)
        if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.pathname.endsWith('/install')) {
          if (!currentHref || currentHref === rawUrl) {
            options.replaceUrl(`${parsed.pathname}${parsed.search}`)
          }
        }
      } catch {}
    }

    let intent: InstallIntent
    try {
      intent = parseInstallIntentUrl(rawUrl)
    } catch (err) {
      cleanWebFragmentIfNeeded()
      return {
        status: 'failed',
        code: errorToFailureCode(err),
        message: err instanceof Error ? err.message : '安装链接格式无效',
        rolledBack: false,
      }
    }
    cleanWebFragmentIfNeeded()
    return installFromIntent(intent)
  }

  function attachShopBridge(
    win: { addEventListener(type: string, listener: (ev: MessageEvent) => void): void; removeEventListener(type: string, listener: (ev: MessageEvent) => void): void },
    targetWindow: { postMessage(data: unknown, targetOrigin: string): void },
  ) {
    const broker = createChallengeBroker({ allowedOrigin: allowedShopOrigin, now: nowFn })
    const challenge = broker.issueChallenge(nowFn())
    targetWindow.postMessage(challenge, broker.allowedOrigin)

    const onMessage = (ev: MessageEvent) => {
      if (disposed) return
      let verified: Readonly<{ requestId: string; intent: InstallIntent }>
      try {
        verified = broker.verifyReply(ev.data, {
          origin: ev.origin,
          sourceMatches: ev.source === (targetWindow as unknown),
          now: nowFn(),
        })
      } catch {
        return
      }
      targetWindow.postMessage(
        broker.buildResultMessage(verified.requestId, { status: 'awaiting-confirmation' }),
        broker.allowedOrigin,
      )
      void installFromIntent(verified.intent).then((res) => {
        if (disposed) return
        if (res.status === 'installed') {
          targetWindow.postMessage(broker.buildResultMessage(verified.requestId, { status: 'installed' }), broker.allowedOrigin)
        } else if (res.status === 'declined') {
          if (res.code === 'LOADER_USER_DECLINED') {
            targetWindow.postMessage(broker.buildResultMessage(verified.requestId, { status: 'cancelled' }), broker.allowedOrigin)
          } else {
            const declinedCode: InstallFailureCode = res.code
            targetWindow.postMessage(broker.buildResultMessage(verified.requestId, { status: 'failed', code: declinedCode }), broker.allowedOrigin)
          }
        } else if (res.status === 'deferred') {
          targetWindow.postMessage(broker.buildResultMessage(verified.requestId, { status: 'failed', code: 'ACTIVATION_DEFERRED' }), broker.allowedOrigin)
        } else {
          const publicCode: InstallFailureCode = res.code === 'CLEAN_RESTART_REQUIRED' ? 'HOST_REJECTED' : res.code
          targetWindow.postMessage(broker.buildResultMessage(verified.requestId, { status: 'failed', code: publicCode }), broker.allowedOrigin)
        }
      })
    }

    win.addEventListener('message', onMessage)
    return {
      challenge,
      dispose: () => win.removeEventListener('message', onMessage),
    }
  }

  async function restoreInstalledGraph() {
    const preSnapshot = await trustRegistry.listReceipts()
    const preQuarantined = new Set(Object.keys(preSnapshot.quarantined))
    for (const qId of preQuarantined) {
      emitStatus({ kind: 'quarantined', packageId: qId, message: `扩展 ${qId} 已处于吊销隔离状态，干净启动中已跳过加载` })
    }
    if (Object.keys(preSnapshot.receipts).length > 0) {
      try {
        const offlineSweep = await trustRegistry.checkRuntimeRevocations({ offline: true })
        for (const hit of offlineSweep.affectedPackages) {
          emitStatus({
            kind: 'quarantined',
            packageId: hit.packageId,
            message: `扩展 ${hit.packageId} 命中本地吊销清单，已在冷启动恢复前隔离拦截`,
          })
        }
      } catch (err) {
        emitStatus({
          kind: 'error',
          message: `冷启动离线吊销复核失败，已阻止加载已安装扩展：${err instanceof Error ? err.message : '核验异常'}`,
        })
        return { restoredCount: 0, skippedQuarantined: [...preQuarantined], requiresCleanRestart: false }
      }
    }
    const snapshot = await trustRegistry.listReceipts()
    const quarantinedIds = Object.keys(snapshot.quarantined)
    const receipts = Object.values(snapshot.receipts)
    if (receipts.length === 0) {
      return { restoredCount: 0, skippedQuarantined: quarantinedIds, requiresCleanRestart: false }
    }

    const activatedKeys = new Set<string>()
    let restoredCount = 0
    for (const receipt of receipts) {
      if (snapshot.quarantined[receipt.packageId]) continue
      for (const node of receipt.graph) {
        const key = `${node.id}@${node.zipSha256}`
        if (activatedKeys.has(key)) continue
        const leaseCtrl = createLiveLease(snapshot.securityEpoch)
        try {
          const blob = await trustRegistry.readVerifiedBlob({ receiptOnly: true, sha256: node.zipSha256 })
          if (blob.facts.units.every((u) => control.units().some((active) => active.id === u.id && active.version === u.version))) {
            activatedKeys.add(key)
            continue
          }
          const permit = issueManaged(blob.facts, leaseCtrl.lease)
          const outcomes = await control.loadManaged(new Uint8Array(blob.bytes), permit)
          if (outcomes.every((o) => o.status === 'loaded')) {
            activatedKeys.add(key)
            restoredCount++
          }
        } catch (err) {
          emitStatus({
            kind: 'error',
            packageId: receipt.packageId,
            message: `恢复已安装扩展 ${node.id} 失败：${err instanceof Error ? err.message : '校验未通过'}`,
          })
        } finally {
          leaseCtrl.release()
        }
      }
    }
    return { restoredCount, skippedQuarantined: quarantinedIds, requiresCleanRestart: false }
  }

  async function runRevocationSweep(sweepOpts?: { readonly offline?: boolean }): Promise<RegistryRuntimeSweepResult> {
    const res = await trustRegistry.checkRuntimeRevocations(sweepOpts)
    const activeIds = new Set(control.units().map((u) => u.id))
    let touchedRunningTrustedRealm = false

    for (const pkgHit of res.affectedPackages) {
      const hasLoadedUnit = pkgHit.matchedNodes.some((n) => n.unitIds.some((uid) => activeIds.has(uid)))
      if (pkgHit.requiresCleanRestart && hasLoadedUnit) {
        touchedRunningTrustedRealm = true
      }
      if (!pkgHit.requiresCleanRestart) {
        for (const uid of res.unloadUnitIds) {
          if (activeIds.has(uid)) {
            await control.unload(uid).catch(() => {})
            activeIds.delete(uid)
          }
        }
      }
    }

    if (res.requiresCleanRestart && (touchedRunningTrustedRealm || res.affectedPackages.length > 0)) {
      dirtyRestartRequired = true
      emitStatus({
        kind: 'quarantined',
        requiresCleanRestart: true,
        message: '检测到运行中高权限扩展命中安全吊销并已隔离，请从干净外壳重启应用',
      })
    } else if (res.affectedPackages.length > 0) {
      emitStatus({ kind: 'revoked', message: '检测到已安装扩展命中安全吊销并已停止启用' })
    } else if (res.metadataExpired) {
      emitStatus({ kind: 'revoked', message: '商店安全元数据已超过刷新窗口，已暂停商店安装直到联网更新' })
    }
    return res
  }

  async function uninstallPackage(id: string, opts?: { readonly cascade?: boolean }) {
    const locked = await withExclusiveGraphLock(async () => {
      const snapBefore = await trustRegistry.listReceipts()
      const plan = await trustRegistry.planUninstall({ id, cascade: opts?.cascade === true })
      const loadedSet = new Set(control.units().map((u) => u.id))
      const hadActiveTrustedRealm = plan.requiresCleanRestart && plan.unloadUnitIds.some((uid) => loadedSet.has(uid))
      for (const uid of plan.unloadUnitIds) {
        if (loadedSet.has(uid)) await control.unload(uid)
      }
      await trustRegistry.commitUninstall({
        ids: plan.removedRootIds,
        expectedEpoch: snapBefore.securityEpoch,
        hadActiveTrustedRealm,
      })
      if (hadActiveTrustedRealm) {
        dirtyRestartRequired = true
        emitStatus({
          kind: 'uninstalled',
          packageId: id,
          requiresCleanRestart: true,
          message: `已卸载 ${id}，其中包含已加载的 trusted-realm 单元，建议从干净外壳重启以确保宿主域洁净`,
        })
      } else {
        emitStatus({ kind: 'uninstalled', packageId: id, message: `已安全卸载 ${id}` })
      }
      broadcastEvent({ type: 'graph-uninstalled', packageId: id, removedRootIds: plan.removedRootIds })
      return { uninstalledIds: plan.removedRootIds, requiresCleanRestart: hadActiveTrustedRealm }
    })

    if (!locked.acquired) {
      throw new RegistryProtocolError('ACTIVATION_DEFERRED', locked.reason)
    }
    return locked.result
  }

  function startBackgroundMonitoring(): void {
    if (disposed || pollHandle !== undefined) return
    const triggerImmediateSweep = () => {
      void trustRegistry.listReceipts()
        .then((s) => (Object.keys(s.receipts).length > 0 ? runRevocationSweep() : undefined))
        .catch(() => {})
    }
    // 启动后台监控即刻安排首轮吊销巡检，避免已持久化但新发布的吊销等待 5 分钟才首次拉取
    triggerImmediateSweep()
    const setInt = options.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms))
    pollHandle = setInt(triggerImmediateSweep, REVOCATION_POLL_MS)

    if (options.addOnlineListener) {
      offOnline = options.addOnlineListener(() => {
        void trustRegistry.listReceipts()
          .then((s) => (Object.keys(s.receipts).length > 0 ? runRevocationSweep() : undefined))
          .catch(() => {})
      })
    } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onOnline = () => {
        void trustRegistry.listReceipts()
          .then((s) => (Object.keys(s.receipts).length > 0 ? runRevocationSweep() : undefined))
          .catch(() => {})
      }
      window.addEventListener('online', onOnline)
      offOnline = () => window.removeEventListener('online', onOnline)
    }
  }

  return Object.freeze({
    handleInstallUrl,
    installFromIntent,
    stageLocalZip: (params: { readonly proposalId: string; readonly packageId: string; readonly bytes: Uint8Array }) => trustRegistry.stageBlob(params),
    attachShopBridge,
    restoreInstalledGraph,
    runRevocationSweep,
    uninstallPackage,
    startBackgroundMonitoring,
    listInstalled: () => trustRegistry.listReceipts(),
    isDirtyRestartRequired: () => dirtyRestartRequired,
    dispose() {
      disposed = true
      if (pollHandle !== undefined) {
        const clearInt = options.clearIntervalFn ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>))
        clearInt(pollHandle)
        pollHandle = undefined
      }
      offOnline?.()
      offOnline = undefined
      try {
        channel?.close()
      } catch {}
    },
  })
}
