// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任页入口（设计文稿 §16.10、TBD 16；界面见附录 D Q28／Q32／Q41）。信任页是独立源的另一个文档，有自己的入口；
// 它的运行环境判断也只放在 src/boot/ 下（R4）。样式与字体全部来自本页内置文件（SUI1）。
import '../trust/trust.css'
import { pagesScopeReady, preparedTrustVersion } from '../host/web/offline'
import { serveTrustPage } from '../trust/page'
import { createIsolatedOnlineVault } from '../trust/online-vault'
import { startTrustUi } from '../trust/ui/app'
import { indexedDbTrustStorage } from '../host/web/trust-store'
import { indexedDbOnlineVaultStore } from '../host/web/online-vault'
import { indexedDbRegistryStorage } from '../host/web/registry-store'
import { tauriTrustStorage } from '../host/tauri/trust-store'
import { tauriTrustOnlineVault } from '../host/tauri/online-vault'
import { tauriRegistryHost } from '../host/tauri/registry-store'
import { createRegistryHostContext } from '../host/shared/registry-context'
import { createRegistryVault } from '../trust/registry-vault'
import { hasTauri, invoke, tauriOrigin } from '../host/tauri/ipc'
import { EMBEDDED_REGISTRY_ROOT, EMBEDDED_SIGNING_LIST, PREVIOUS_SIGNING_ROOT_KEY, SIGNING_ROOT_KEY, frameworkVersion } from 'virtual:adv-build'
import { decodeRootPublicKey } from '../shared/signing-list'

declare const __ADV_SHELL_ORIGIN__: string
declare const __ADV_BUILD_CHANNEL__: string
declare const __ADV_WEB_PAGES__: boolean

// 信任页自己的运行环境判断（本文档唯一一处）
async function start() {
  const tauri = hasTauri()
  if (typeof __ADV_WEB_PAGES__ !== 'undefined' && __ADV_WEB_PAGES__ && (tauri || !await pagesScopeReady('trust'))) {
    document.body.textContent = '静态发布的信任页版本尚未受控'
    return
  }
  const ui = startTrustUi(document.body)
  const allowLoopbackHttp = typeof __ADV_BUILD_CHANNEL__ !== 'undefined' && __ADV_BUILD_CHANNEL__ === 'debug'
  const tauriRegistry = tauri ? tauriRegistryHost() : undefined
  let trustedRoot: unknown = EMBEDDED_REGISTRY_ROOT
  if (trustedRoot === undefined && tauri && typeof __ADV_BUILD_CHANNEL__ !== 'undefined' && __ADV_BUILD_CHANNEL__ === 'debug') {
    try {
      const debugRoot = await invoke<unknown>('host.debug.registry.root')
      if (debugRoot !== null && debugRoot !== undefined) trustedRoot = debugRoot
    } catch {}
  }
  const registryVault = createRegistryVault({
    host: createRegistryHostContext(frameworkVersion, tauri ? 'tauri' : 'web'),
    storage: tauriRegistry ? tauriRegistry.storage : indexedDbRegistryStorage(),
    ...(trustedRoot !== undefined ? { trustedRoot } : {}),
    ...(tauriRegistry ? {
      fetchMeta: tauriRegistry.fetchMeta,
      downloadBlob: tauriRegistry.downloadBlob,
      takeLaunchIntent: tauriRegistry.takeLaunchIntent,
    } : {}),
    onConfirm: (pending) => ui.registryConfirm(pending),
  })

  serveTrustPage({
    shellOrigin: tauri ? tauriOrigin('tauri') : __ADV_SHELL_ORIGIN__,
    storage: tauri ? tauriTrustStorage() : indexedDbTrustStorage(),
    onlineVault: tauri
      ? tauriTrustOnlineVault()
      : createIsolatedOnlineVault({ store: indexedDbOnlineVaultStore(), allowLoopbackHttp }),
    registryVault,
    rootKey: SIGNING_ROOT_KEY === undefined ? undefined : decodeRootPublicKey(SIGNING_ROOT_KEY),
    previousRootKey: PREVIOUS_SIGNING_ROOT_KEY === undefined ? undefined : decodeRootPublicKey(PREVIOUS_SIGNING_ROOT_KEY),
    embeddedSigningList: EMBEDDED_SIGNING_LIST,
    onDecision: (pending) => ui.decision(pending),
    onTheme: (theme) => ui.theme(theme),
    onManage: (manager) => ui.manage(manager),
    offlineVersion: tauri ? undefined : typeof __ADV_WEB_PAGES__ !== 'undefined' && __ADV_WEB_PAGES__
      ? async () => await pagesScopeReady('trust') ? /^\/offline-trust\/([a-f0-9]{64})\/trust\.html$/.exec(location.pathname)?.[1] : undefined
      : preparedTrustVersion,
    onBack: () => ui.back(),
  })
}
void start().catch(error => {
  document.body.textContent = '信任页启动失败'
  console.error(error)
})
