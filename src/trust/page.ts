// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任页的通信与存取（设计文稿 §16.10、TBD 16，doc-v1.5.1；主题与撤销入口 doc-v1.18.0 Q32、Q41）。
//
// - 只接受来自外壳源的一次连接（MessageChannel），之后只经这条通道收发；
// - snapshot：返回与待判单元相关的记录（拿不到整库）；
// - decide：把裁决请求排队交给界面；只有用户在本页点击后才写入存储并回复（外壳伪造不了同意）；
// - theme：只接受 light／dark 枚举值，切换本页自带的内置样式；
// - manage：请本页打开撤销入口（TF5），用户关闭后回复；清除记录同样只在本页点击后写入。
import type { DecisionRequest, TrustQuery, TrustStorage } from '../shared/trust-types'
import type { TrustOnlineVaultHandler } from './online-vault'
import type { TrustRegistryVaultHandler } from './registry-vault'
import { applyApproval, querySnapshot, revokePublisher, type ApprovalEntry, type PublisherEntry, type TrustStoreData } from './logic'
import { signingListAccess } from './signing-list'
import { canonicalize } from '../shared/jcs'

export interface PendingDecision {
  request: DecisionRequest
  /** 本页存储中该稳定 ID 的上次未签名批准（重新批准时逐文件比对，UA2–UA4）；首次批准时缺省。 */
  previousApproval?: ApprovalEntry
  /** 排队请求真正切到前台展示前刷新比对快照，避免同源并发裁决被前序写入误判为陈旧快照（M-7）。 */
  refreshSnapshot?(): Promise<void>
  /** 仅供本页界面在用户点击后调用。 */
  approve(): Promise<void>
  decline(): void
}

export type TrustTheme = 'light' | 'dark'

/** 撤销入口（TF5）给本页界面的读写手段；清除只在用户于本页点击后调用。 */
export interface TrustManager {
  publishers(): Promise<PublisherEntry[]>
  /** 清除某发布者的已记录密钥；已装载单元不受影响（doc-v1.16.0 TF5）。 */
  revoke(normalizedName: string): Promise<void>
}

export interface TrustPageOptions {
  shellOrigin: string
  storage: TrustStorage
  /** 有新的裁决请求时通知本页界面。 */
  onDecision(pending: PendingDecision): void
  /** 外壳传来的主题枚举值（已校验）。 */
  onTheme?(theme: TrustTheme): void
  /** 外壳请求打开撤销入口；界面关闭后兑现。 */
  onManage?(manager: TrustManager): Promise<void>
  /** 外壳转来的返回键（Android 物理返回键，Q95）：效果同在本页按 Esc，只会拒绝或关闭、不会批准；返回是否有页接手。 */
  offlineVersion?(): Promise<string | undefined>
  onBack?(): boolean
  /** 宿主持有凭据保险库处理器（§18 Online、§32.2 #6，doc-v1.129.0）。 */
  onlineVault?: TrustOnlineVaultHandler
  /** 独立源扩展商店 Vault 处理器（§15.3 / §16.10 商店 P3）。 */
  registryVault?: TrustRegistryVaultHandler
  now?: () => number
  previousRootKey?: Uint8Array
  rootKey?: Uint8Array
  embeddedSigningList?: unknown
  /** Distribution Profile 历史 Ed25519 校验开关（M-2）；默认 true。 */
  allowLegacyEd25519?: boolean
}

export function serveTrustPage(options: TrustPageOptions): void {
  let connected = false
  // 一次批准的读改写不可与另一批准交错，否则后保存的旧快照会覆盖先前记录。
  let writes = Promise.resolve()
  const signing = signingListAccess(
    options.storage,
    options.rootKey,
    options.embeddedSigningList,
    undefined,
    options.previousRootKey,
    options.allowLegacyEd25519 === false ? { allowLegacyEd25519: false } : undefined,
  )
  /** 串行化的比较后保存：update 基于最新快照计算新数据，冲突即重读重算。 */
  const serialWrite = (update: (previous: TrustStoreData) => TrustStoreData): Promise<void> => {
    const write = writes.then(async () => {
      for (;;) {
        const previous = await options.storage.load()
        if (await options.storage.save(update(previous), previous)) return
      }
    })
    writes = write.catch(() => {})
    return write
  }
  const manager: TrustManager = {
    publishers: async () => {
      await writes
      return structuredClone((await options.storage.load()).publishers)
    },
    revoke: (name) => serialWrite((previous) => revokePublisher(previous, name, (options.now ?? Date.now)())),
  }
  window.addEventListener('message', (ev: MessageEvent) => {
    if (connected || ev.origin !== options.shellOrigin || ev.source !== window.parent) return
    if ((ev.data as { type?: string })?.type !== 'adv-trust-connect' || !ev.ports[0]) return
    connected = true
    const port = ev.ports[0]
    port.onmessage = (msg: MessageEvent) => void handle(port, msg.data as { id: number; method: string; params: unknown })
    port.postMessage({ type: 'ready' })
  })
  // 在注册完消息监听后主动通知外壳就绪，避免模块晚于 iframe load 时丢失握手包
  if (window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
    try {
      window.parent.postMessage({ type: 'adv-trust-loaded' }, options.shellOrigin)
    } catch {}
  }

  async function handle(port: MessagePort, msg: { id: number; method: string; params: unknown }): Promise<void> {
    const reply = (result: unknown) => port.postMessage({ id: msg.id, result })
    const fail = (error: string) => port.postMessage({ id: msg.id, error })
    try {
      if (msg.method === 'offlineVersion') {
        reply(await options.offlineVersion?.())
      } else if (msg.method === 'signingList') {
        reply(await signing.signingList())
      } else if (msg.method === 'updateSigningList') {
        reply(await signing.updateSigningList(msg.params))
      } else if (msg.method === 'theme') {
        if (msg.params !== 'light' && msg.params !== 'dark') return fail('主题只接受 light 或 dark')
        options.onTheme?.(msg.params)
        reply(true)
      } else if (msg.method === 'back') {
        reply(options.onBack?.() ?? false)
      } else if (msg.method === 'manage') {
        if (!options.onManage) return fail('本页未提供撤销入口')
        await options.onManage(manager)
        reply(true)
      } else if (msg.method.startsWith('registry.')) {
        const reg = options.registryVault
        if (!reg) {
          return reply({
            ok: false,
            error: {
              code: 'REGISTRY_UNSUPPORTED',
              message: '当前运行环境未启用扩展商店信任通道',
            },
          })
        }
        const action = msg.method.slice('registry.'.length)
        if (action === 'inspectIntent') reply(await reg.inspectIntent(msg.params))
        else if (action === 'stageBlob') reply(await reg.stageBlob(msg.params as never))
        else if (action === 'confirmOperation') reply(await reg.confirmOperation(msg.params as never))
        else if (action === 'readVerifiedBlob') reply(await reg.readVerifiedBlob(msg.params as never))
        else if (action === 'checkSecurityEpoch') reply(await reg.checkSecurityEpoch(msg.params as never))
        else if (action === 'commitReceipt') reply(await reg.commitReceipt(msg.params as never))
        else if (action === 'abortApproval') reply(await reg.abortApproval(msg.params as never))
        else if (action === 'listReceipts') reply(await reg.listReceipts())
        else if (action === 'checkRuntimeRevocations') reply(await reg.checkRuntimeRevocations(msg.params as never))
        else if (action === 'planUninstall') reply(await reg.planUninstall(msg.params as never))
        else if (action === 'commitUninstall') reply(await reg.commitUninstall(msg.params as never))
        else if (action === 'takeLaunchIntent') reply(await reg.takeLaunchIntent())
        else fail('未知扩展商店请求')
      } else if (msg.method.startsWith('online.')) {
        const vault = options.onlineVault
        if (!vault) {
          return reply({
            ok: false,
            error: {
              code: 'ONLINE_VAULT_UNSUPPORTED',
              message: '当前运行环境缺少受隔离的宿主凭据保险库',
              status: 0,
            },
          })
        }
        const action = msg.method.slice('online.'.length)
        if (action === 'status') reply(await vault.status())
        else if (action === 'login') reply(await vault.login(msg.params as never))
        else if (action === 'session') reply(await vault.session(msg.params as never))
        else if (action === 'refresh') reply(await vault.refresh(msg.params as never))
        else if (action === 'logout') reply(await vault.logout(msg.params as never))
        else if (action === 'transfer.issue') reply(await vault.issueTransfer(msg.params as never))
        else if (action === 'transfer.redeem') reply(await vault.redeemTransfer(msg.params as never))
        else if (action === 'realname.status') reply(await vault.realnameStatus(msg.params as never))
        else if (action === 'realname.submit') reply(await vault.submitRealname(msg.params as never))
        else if (action === 'public') reply(await vault.publicRequest(msg.params as never))
        else if (action === 'authed') reply(await vault.authedRequest(msg.params as never))
        else if (action === 'payment.request') reply(await vault.paymentRequest(msg.params as never))
        else if (action === 'payment.callback.start') reply(await vault.paymentCallbackStart(msg.params as never))
        else if (action === 'payment.callback.poll') reply(await vault.paymentCallbackPoll(msg.params as never))
        else if (action === 'download.start') reply(await vault.downloadStart(msg.params as never))
        else if (action === 'download.poll') reply(await vault.downloadPoll(msg.params as never))
        else if (action === 'download.cancel') reply(await vault.downloadCancel(msg.params as never))
        else fail('未知在线保险库请求')
      } else if (msg.method === 'snapshot') {
        await writes
        reply(querySnapshot(await options.storage.load(), msg.params as TrustQuery))
      } else if (msg.method === 'decide') {
        const request = msg.params as DecisionRequest
        const query: TrustQuery = {
          publisher: { normalized: request.request.publisher.normalized, skeleton: request.publisherSkeleton },
          stableId: request.unit.id,
        }
        await writes
        const current = await options.storage.load()
        let shown = canonicalize(querySnapshot(current, query))
        const previousApproval = current.approvals[request.unit.id]
        let settled = false
        const pending: PendingDecision = {
          request,
          ...(previousApproval ? { previousApproval: structuredClone(previousApproval) } : {}),
          async refreshSnapshot() {
            if (settled) return
            await writes
            const fresh = await options.storage.load()
            // 安全守卫：若前序裁决为同一发布者录入了不同密钥，严禁静默更新 TOFU 快照以防掩盖同名异钥冲突。
            if (
              request.codes.includes('GUARD_PUBLISHER_UNLISTED')
              && !request.codes.includes('GUARD_PUBLISHER_KEY_CONFLICT')
              && request.request.publisher.fingerprint
            ) {
              const existingPub = fresh.publishers.find((p) => p.name === request.request.publisher.normalized)
              if (existingPub && existingPub.fingerprint !== request.request.publisher.fingerprint) {
                return
              }
            }
            shown = canonicalize(querySnapshot(fresh, query))
            const nextPrev = fresh.approvals[request.unit.id]
            if (nextPrev) pending.previousApproval = structuredClone(nextPrev)
            else delete pending.previousApproval
          },
          async approve() {
            if (settled) return
            settled = true
            const now = (options.now ?? Date.now)()
            const write = writes.then(async () => {
              for (;;) {
                const previous = await options.storage.load()
                // 用户看到的相关记录已变化时，必须重新展示，不能把旧确认覆盖到新记录上。
                if (canonicalize(querySnapshot(previous, query)) !== shown) throw new Error('信任记录已变化，请重新发起裁决')
                if (await options.storage.save(applyApproval(previous, request, now), previous)) break
              }
            })
            // 单次失败不能阻断后续用户裁决；原错误仍交给本页界面处理。
            writes = write.catch(() => {})
            try {
              await write
              reply('approved')
            } catch (error) {
              fail('信任页处理失败')
              throw error
            }
          },
          decline() {
            if (settled) return
            settled = true
            reply('declined')
          },
        }
        options.onDecision(pending)
      } else {
        fail('未知请求')
      }
    } catch {
      fail('信任页处理失败')
    }
  }
}
