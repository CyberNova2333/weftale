// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Tauri 信任页内的 Online 凭据保险库代理：全部转发至 Rust 静态路由 host.online.*（Callers::TrustFrame）。
// 令牌持久化与 HTTPS 请求全在 Rust 侧完成，令牌原文永不进入任何 WebView JS。

import type { TrustOnlineVaultHandler } from '../../trust/online-vault'
import type {
  AccountSessionSummary,
  HostVaultEnvelope,
  OnlineDownloadPollReply,
  OnlineWireResponse,
  PaymentCallbackPollResult,
  PaymentCallbackStartResult,
  RealnameStatus,
  TransferIssueResult,
} from '../../shared/online-types'
import { invoke } from './ipc'

export function tauriTrustOnlineVault(): TrustOnlineVaultHandler {
  return {
    status: () => invoke<HostVaultEnvelope<AccountSessionSummary>>('host.online.status', {}),
    login: (req) => invoke<HostVaultEnvelope<AccountSessionSummary>>('host.online.login', req),
    session: (req) => invoke<HostVaultEnvelope<AccountSessionSummary>>('host.online.session', req),
    refresh: (req) => invoke<HostVaultEnvelope<AccountSessionSummary>>('host.online.refresh', req),
    logout: (req) => invoke<HostVaultEnvelope<AccountSessionSummary>>('host.online.logout', req),
    issueTransfer: (req) => invoke<HostVaultEnvelope<TransferIssueResult>>('host.online.transfer.issue', req),
    redeemTransfer: (req) => invoke<HostVaultEnvelope<AccountSessionSummary>>('host.online.transfer.redeem', req),
    realnameStatus: (req) => invoke<HostVaultEnvelope<RealnameStatus>>('host.online.realname.status', req),
    submitRealname: (req) => invoke<HostVaultEnvelope<RealnameStatus>>('host.online.realname.submit', req),
    publicRequest: (req) => invoke<HostVaultEnvelope<OnlineWireResponse>>('host.online.public', req),
    authedRequest: (req) => invoke<HostVaultEnvelope<OnlineWireResponse>>('host.online.authed', req),
    paymentRequest: (req) => invoke<HostVaultEnvelope<OnlineWireResponse>>('host.online.payment.request', req),
    paymentCallbackStart: (req) => invoke<HostVaultEnvelope<PaymentCallbackStartResult>>('host.online.payment.callback.start', req),
    paymentCallbackPoll: (req) => invoke<HostVaultEnvelope<PaymentCallbackPollResult>>('host.online.payment.callback.poll', req),
    downloadStart: (req) => invoke<HostVaultEnvelope<{ readonly downloadId: string }>>('host.online.download.start', req),
    downloadPoll: (req) => invoke<HostVaultEnvelope<OnlineDownloadPollReply>>('host.online.download.poll', req),
    downloadCancel: (req) => invoke<HostVaultEnvelope<{ readonly cancelled: boolean }>>('host.online.download.cancel', req),
  }
}
