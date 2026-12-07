// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任存储绑定：外壳侧（网页与 Tauri 通用）（设计文稿 §16.10、TBD 16 I1–I5，doc-v1.5.1）。
// 信任页在独立源的 iframe 里；boot 在装载任何扩展单元之前经 MessageChannel 建立专用通道。
// 个人信任仅能查询相关快照、请求用户裁决；官方清单另经根签名授权更新，不能改写个人批准。
import type { DecisionRequest, TrustBinding, TrustQuery } from '../../shared/trust-types'
import type { SigningListView, TrustSnapshot } from '../../shared/guard-types'
import { OnlineError, deserializeOnlineError } from '../../shared/online-errors'
import {
  RegistryRpcError,
  type RegistryBlobPayload,
  type RegistryConfirmResult,
  type RegistryInstallPreview,
  type RegistryReceiptSnapshot,
  type RegistryRuntimeSweepResult,
  type RegistryUninstallPlan,
  type RegistryVaultEnvelope,
  type TrustRegistryClient,
} from '../../shared/registry-types'
import type {
  AccountSessionSummary,
  HostVaultEnvelope,
  OnlineDownloadPollReply,
  OnlineDownloadProgress,
  OnlineDownloadRequest,
  OnlineDownloadResult,
  OnlineHostVault,
  OnlineVaultIsolation,
  OnlineWireResponse,
  PaymentCallbackPollResult,
  PaymentCallbackStartResult,
  RealnameStatus,
  TransferIssueResult,
} from '../../shared/online-types'

interface Pending {
  resolve(value: unknown): void
  reject(reason: unknown): void
}

/** 只交给内置外壳的信任页操作（doc-v1.18.0 Q32、Q41）；装载器拿不到。 */
export interface TrustFrameUi {
  /** 只传主题枚举值，信任页切换自己的内置样式。 */
  setTheme(theme: 'light' | 'dark'): Promise<void>
  /** 请信任页打开撤销入口（TF5），用户关闭后兑现。 */
  manage(): Promise<void>
  /** 把一次返回键转给信任页（Android 物理返回键，附录 D Q95）：效果同在信任页里按 Esc，只会拒绝或关闭；兑现为是否有页接手。 */
  back(): Promise<boolean>
  /** 信任页需要用户操作（裁决或撤销入口）时为 true；外壳据此显示信任页并冻结自身。 */
  onActive(listener: (active: boolean) => void): () => void
}

export interface TrustFrame {
  binding: TrustBinding
  /** 仅 boot 交予 Online 根插件的宿主持有凭据保险库通道（不进 ctx，扩展不可触达）。 */
  onlineVault: OnlineHostVault
  /** 仅 boot 注册中心协调器持有的商店 P3 独立通道（不进外壳与 ctx）。 */
  registry?: TrustRegistryClient
  offlineVersion(): Promise<string | undefined>
  /** 信任页 iframe；需要用户操作时带 data-adv-trust-active 属性。 */
  element: HTMLIFrameElement
  ui: TrustFrameUi
  /** 撤掉通道与 iframe，拒绝全部未完成的调用（启动失败时由 boot 调用）；重复调用无效果。 */
  dispose(): void
}

/** 信任页加载并应答的期限。 */
export const TRUST_READY_MS = 10_000
const ONLINE_VAULT_CALL_MS = 35_000
const REGISTRY_BLOB_CALL_MS = 180_000
const HANDSHAKE_RETRY_MS = 250
const MAX_HANDSHAKE_ATTEMPTS = 24

export async function connectTrustFrame(
  trustPageUrl: string,
  trustOrigin: string,
  readyMs = TRUST_READY_MS,
  vaultIsolation: OnlineVaultIsolation = 'isolated-origin',
): Promise<TrustFrame & { readonly registry: TrustRegistryClient }> {
  const frame = document.createElement('iframe')
  frame.src = trustPageUrl
  frame.title = '信任与权限确认'
  frame.dataset.advTrustFrame = ''
  const setActive = (active: boolean) => {
    frame.toggleAttribute('data-adv-trust-active', active)
    frame.tabIndex = active ? 0 : -1
    frame.setAttribute('aria-hidden', String(!active))
  }
  setActive(false)
  // 「复制指纹」需要跨源 iframe 的剪贴板写入权限
  frame.allow = 'clipboard-write'
  const waiting = new Map<number, Pending>()
  let seq = 0

  // 统一的关闭路径（漏洞审计报告 P2-04）：超时、消息无法读取、启动失败都走这里——撤掉 iframe、关掉端口、
  // 拒绝全部未完成的调用。用户裁决本身不设期限：等的是人。
  let activePort: MessagePort | undefined
  const pendingPorts = new Set<MessagePort>()
  let settled = false
  let retryTimer: ReturnType<typeof setInterval> | undefined
  let attempts = 0
  let closed: Error | undefined
  let failStartup: (error: Error) => void = () => {}
  let resolveReady!: () => void
  const ready = new Promise<void>((resolve) => { resolveReady = resolve })

  const clearPendingPorts = () => {
    for (const port of pendingPorts) {
      port.onmessage = null
      port.onmessageerror = null
      port.close()
    }
    pendingPorts.clear()
  }

  let onWindowMessage = (_ev: MessageEvent) => {}
  let onFrameLoad = () => {}
  let onFrameError = () => {}
  const cleanupHandshake = () => {
    if (retryTimer !== undefined) {
      clearInterval(retryTimer)
      retryTimer = undefined
    }
    window.removeEventListener('message', onWindowMessage)
    frame.removeEventListener('load', onFrameLoad)
    frame.removeEventListener('error', onFrameError)
  }

  const close = (reason: Error) => {
    if (closed) return
    closed = reason
    cleanupHandshake()
    clearPendingPorts()
    if (activePort) {
      activePort.onmessage = null
      activePort.onmessageerror = null
      activePort.close()
      activePort = undefined
    }
    failStartup(reason)
    for (const p of waiting.values()) p.reject(reason)
    waiting.clear()
    frame.remove()
  }
  const startup = new Promise<never>((_, reject) => { failStartup = reject })
  const deadline = setTimeout(() => close(new Error('信任页没有应答')), readyMs)

  const attemptConnect = () => {
    if (settled || closed || attempts >= MAX_HANDSHAKE_ATTEMPTS) return
    const targetWindow = frame.contentWindow
    if (!targetWindow) return
    attempts += 1
    const channel = new MessageChannel()
    const port = channel.port1
    pendingPorts.add(port)
    port.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type?: string }
      if (msg?.type !== 'ready') return
      if (settled || closed) {
        pendingPorts.delete(port)
        port.onmessage = null
        port.close()
        return
      }
      settled = true
      pendingPorts.delete(port)
      activePort = port
      clearPendingPorts()
      cleanupHandshake()
      port.onmessage = (rpcEv: MessageEvent) => {
        const rpc = rpcEv.data as { id?: number; result?: unknown; error?: string }
        const p = rpc.id !== undefined ? waiting.get(rpc.id) : undefined
        if (!p) return
        waiting.delete(rpc.id!)
        if (rpc.error !== undefined) p.reject(new Error(rpc.error))
        else p.resolve(rpc.result)
      }
      port.onmessageerror = () => close(new Error('信任页消息无法读取'))
      resolveReady()
    }
    try {
      targetWindow.postMessage({ type: 'adv-trust-connect' }, trustOrigin, [channel.port2])
    } catch {
      pendingPorts.delete(port)
      port.onmessage = null
      port.close()
      channel.port2.close()
    }
  }

  const startRetryLoop = () => {
    if (settled || closed || retryTimer !== undefined) return
    retryTimer = setInterval(() => {
      if (settled || closed || attempts >= MAX_HANDSHAKE_ATTEMPTS) {
        if (retryTimer !== undefined) {
          clearInterval(retryTimer)
          retryTimer = undefined
        }
        return
      }
      attemptConnect()
    }, HANDSHAKE_RETRY_MS)
  }

  onWindowMessage = (ev: MessageEvent) => {
    if (settled || closed) return
    if (ev.origin !== trustOrigin || ev.source !== frame.contentWindow) return
    if ((ev.data as { type?: string })?.type !== 'adv-trust-loaded') return
    attemptConnect()
    startRetryLoop()
  }
  onFrameLoad = () => {
    if (settled || closed) return
    attemptConnect()
    startRetryLoop()
  }
  onFrameError = () => {
    failStartup(new Error('信任页加载失败'))
  }

  try {
    window.addEventListener('message', onWindowMessage)
    frame.addEventListener('load', onFrameLoad)
    frame.addEventListener('error', onFrameError)
    document.body.appendChild(frame)
    await Promise.race([ready, startup])
  } catch (error) {
    close(error instanceof Error ? error : new Error(String(error)))
    throw error
  } finally {
    clearTimeout(deadline)
    cleanupHandshake()
  }

  /**
   * 调用信任页。timeoutMs 给出时到期即拒绝这一次调用、丢弃迟到的应答：非交互调用每次 readyMs（10 秒，
   * 与就绪期限相同）；等用户点选的 decide／manage 不设期限（设计文稿附录 D Q81）。
   */
  const call = <T>(method: string, params: unknown, timeoutMs?: number): Promise<T> => new Promise<T>((resolve, reject) => {
    if (closed || !activePort) return reject(closed ?? new Error('信任页通道未就绪'))
    const id = ++seq
    let timer: ReturnType<typeof setTimeout> | undefined
    waiting.set(id, {
      resolve: (value: unknown) => { clearTimeout(timer); resolve(value as T) },
      reject: (error: unknown) => { clearTimeout(timer); reject(error) },
    })
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        if (waiting.delete(id)) reject(new Error(`信任页调用超时：${method}`))
      }, timeoutMs)
    }
    activePort.postMessage({ id, method, params })
  })

  let active = 0
  const listeners = new Set<(active: boolean) => void>()
  const whileActive = async <T>(task: () => Promise<T>): Promise<T> => {
    if (active++ === 0) {
      setActive(true)
      for (const l of listeners) l(true)
    }
    try {
      return await task()
    } finally {
      if (--active === 0) {
        setActive(false)
        for (const l of listeners) l(false)
      }
    }
  }
  const binding: TrustBinding = {
    signingList: () => call<SigningListView>('signingList', undefined, readyMs),
    updateSigningList: (input: unknown) => call<boolean>('updateSigningList', input, readyMs),
    snapshot: (query: TrustQuery) => call<TrustSnapshot>('snapshot', query, readyMs),
    decide: (request: DecisionRequest) => whileActive(() => call<'approved' | 'declined'>('decide', request)),
  }
  const unwrapVault = async <T>(method: string, params: unknown, endpointId?: string): Promise<T> => {
    const env = await call<HostVaultEnvelope<T>>(method, params, ONLINE_VAULT_CALL_MS)
    if (env && typeof env === 'object' && env.ok === true) return env.data
    const err = env && typeof env === 'object' && 'error' in env ? env.error : undefined
    throw deserializeOnlineError(err, endpointId)
  }
  const onlineVault: OnlineHostVault = {
    isolation: vaultIsolation,
    status: () => unwrapVault<AccountSessionSummary>('online.status', {}),
    login: (req) => unwrapVault<AccountSessionSummary>('online.login', req, req.endpointId),
    session: (req) => unwrapVault<AccountSessionSummary>('online.session', req, req.endpointId),
    refresh: (req) => unwrapVault<AccountSessionSummary>('online.refresh', req, req.endpointId),
    logout: (req) => unwrapVault<AccountSessionSummary>('online.logout', req, req.endpointId),
    issueTransfer: (req) => unwrapVault<TransferIssueResult>('online.transfer.issue', req, req.endpointId),
    redeemTransfer: (req) => unwrapVault<AccountSessionSummary>('online.transfer.redeem', req, req.endpointId),
    realnameStatus: (req) => unwrapVault<RealnameStatus>('online.realname.status', req, req.endpointId),
    submitRealname: (req) => unwrapVault<RealnameStatus>('online.realname.submit', req, req.endpointId),
    publicRequest: (req) => unwrapVault<OnlineWireResponse>('online.public', req, req.endpointId),
    authedRequest: (req) => unwrapVault<OnlineWireResponse>('online.authed', req, req.endpointId),
    paymentRequest: (req) => unwrapVault<OnlineWireResponse>('online.payment.request', req, req.endpointId),
    paymentCallbackStart: (req) => unwrapVault<PaymentCallbackStartResult>('online.payment.callback.start', req),
    paymentCallbackPoll: (req) => unwrapVault<PaymentCallbackPollResult>('online.payment.callback.poll', req),
    async downloadArtifact(
      req: OnlineDownloadRequest,
      onProgress?: (progress: OnlineDownloadProgress) => void,
      signal?: AbortSignal,
    ): Promise<OnlineDownloadResult> {
      if (signal?.aborted) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新下载已取消', { endpointId: req.endpointId })
      }
      const { downloadId } = await unwrapVault<{ readonly downloadId: string }>('online.download.start', req, req.endpointId)
      const cancelRemote = () => {
        void call('online.download.cancel', { downloadId }, readyMs).catch(() => {})
      }
      const onAbort = () => cancelRemote()
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) cancelRemote()
      try {
        for (;;) {
          if (signal?.aborted) {
            cancelRemote()
            throw new OnlineError('HOTFIX_CANCELLED', '热更新下载已取消', { endpointId: req.endpointId })
          }
          const poll = await unwrapVault<OnlineDownloadPollReply>('online.download.poll', { downloadId }, req.endpointId)
          onProgress?.({
            receivedBytes: poll.receivedBytes,
            ...(poll.totalBytes !== undefined ? { totalBytes: poll.totalBytes } : {}),
          })
          if (poll.status === 'complete' && poll.result) {
            return poll.result
          }
          if (poll.status === 'cancelled') {
            throw new OnlineError('HOTFIX_CANCELLED', '热更新下载已取消', { endpointId: req.endpointId })
          }
          if (poll.status === 'error') {
            throw deserializeOnlineError(poll.error, req.endpointId)
          }
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              signal?.removeEventListener('abort', wake)
              resolve()
            }, 120)
            const wake = () => {
              clearTimeout(timer)
              resolve()
            }
            signal?.addEventListener('abort', wake, { once: true })
          })
        }
      } finally {
        signal?.removeEventListener('abort', onAbort)
      }
    },
  }
  const unwrapRegistry = async <T>(method: string, params: unknown, timeoutMs?: number): Promise<T> => {
    const env = await call<RegistryVaultEnvelope<T>>(method, params, timeoutMs)
    if (env && typeof env === 'object' && env.ok === true) return env.data
    const err = env && typeof env === 'object' && 'error' in env ? env.error : undefined
    throw new RegistryRpcError(err?.code ?? 'HOST_REJECTED', err?.message ?? '扩展商店信任通道请求失败')
  }
  const registry: TrustRegistryClient = {
    inspectIntent: (intent) => unwrapRegistry<RegistryInstallPreview>('registry.inspectIntent', intent, ONLINE_VAULT_CALL_MS),
    stageBlob: (params) => unwrapRegistry('registry.stageBlob', params, REGISTRY_BLOB_CALL_MS),
    confirmOperation: (params) => whileActive(() => unwrapRegistry<RegistryConfirmResult>('registry.confirmOperation', params, undefined)),
    readVerifiedBlob: (params) => unwrapRegistry<RegistryBlobPayload>('registry.readVerifiedBlob', params, REGISTRY_BLOB_CALL_MS),
    checkSecurityEpoch: (params) => unwrapRegistry('registry.checkSecurityEpoch', params, readyMs),
    commitReceipt: (params) => unwrapRegistry<RegistryReceiptSnapshot>('registry.commitReceipt', params, ONLINE_VAULT_CALL_MS),
    abortApproval: async (params) => { await unwrapRegistry<true>('registry.abortApproval', params, readyMs) },
    listReceipts: () => unwrapRegistry<RegistryReceiptSnapshot>('registry.listReceipts', {}, readyMs),
    checkRuntimeRevocations: (params) => unwrapRegistry<RegistryRuntimeSweepResult>('registry.checkRuntimeRevocations', params ?? {}, ONLINE_VAULT_CALL_MS),
    planUninstall: (params) => unwrapRegistry<RegistryUninstallPlan>('registry.planUninstall', params, readyMs),
    commitUninstall: (params) => unwrapRegistry<RegistryReceiptSnapshot>('registry.commitUninstall', params, ONLINE_VAULT_CALL_MS),
    takeLaunchIntent: () => unwrapRegistry<string | null>('registry.takeLaunchIntent', {}, readyMs),
  }
  const ui: TrustFrameUi = {
    setTheme: async (theme) => {
      await call<boolean>('theme', theme, readyMs)
    },
    manage: () => whileActive(async () => {
      await call<boolean>('manage', undefined)
    }),
    back: () => call<boolean>('back', undefined, readyMs),
    onActive(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  return { binding, onlineVault, registry, offlineVersion: () => call<string | undefined>('offlineVersion', undefined, 120_000), element: frame, ui, dispose: () => close(new Error('信任页通道已关闭')) }
}
