// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任页入口（设计文稿 §16.10、TBD 16；界面见附录 D Q28／Q32／Q41）。信任页是独立源的另一个文档，有自己的入口；
// 它的运行环境判断也只放在 src/boot/ 下（R4）。样式与字体全部来自本页内置文件（SUI1）。
import '../trust/trust.css'
import { preparedTrustVersion } from '../host/web/offline'
import { serveTrustPage } from '../trust/page'
import { createIsolatedOnlineVault } from '../trust/online-vault'
import { startTrustUi } from '../trust/ui/app'
import { indexedDbTrustStorage } from '../host/web/trust-store'
import { indexedDbOnlineVaultStore } from '../host/web/online-vault'
import { tauriTrustStorage } from '../host/tauri/trust-store'
import { tauriTrustOnlineVault } from '../host/tauri/online-vault'
import { hasTauri, tauriOrigin } from '../host/tauri/ipc'
import { EMBEDDED_SIGNING_LIST, SIGNING_ROOT_KEY } from 'virtual:adv-build'
import { decodeRootPublicKey } from '../shared/signing-list'

declare const __ADV_SHELL_ORIGIN__: string
declare const __ADV_BUILD_CHANNEL__: string

// 信任页自己的运行环境判断（本文档唯一一处）
const tauri = hasTauri()
const ui = startTrustUi(document.body)
const allowLoopbackHttp = typeof __ADV_BUILD_CHANNEL__ !== 'undefined' && __ADV_BUILD_CHANNEL__ === 'debug'

serveTrustPage({
  shellOrigin: tauri ? tauriOrigin('tauri') : __ADV_SHELL_ORIGIN__,
  storage: tauri ? tauriTrustStorage() : indexedDbTrustStorage(),
  onlineVault: tauri
    ? tauriTrustOnlineVault()
    : createIsolatedOnlineVault({ store: indexedDbOnlineVaultStore(), allowLoopbackHttp }),
  rootKey: SIGNING_ROOT_KEY === undefined ? undefined : decodeRootPublicKey(SIGNING_ROOT_KEY),
  embeddedSigningList: EMBEDDED_SIGNING_LIST,
  onDecision: (pending) => ui.decision(pending),
  onTheme: (theme) => ui.theme(theme),
  onManage: (manager) => ui.manage(manager),
  offlineVersion: tauri ? undefined : preparedTrustVersion,
  onBack: () => ui.back(),
})
