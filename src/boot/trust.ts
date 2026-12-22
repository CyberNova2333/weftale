// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任页入口（设计文稿 §16.10、TBD 16；界面见附录 D Q28／Q32／Q41）。信任页是独立源的另一个文档，有自己的入口；
// 它的运行环境判断也只放在 src/boot/ 下（R4）。样式与字体全部来自本页内置文件（SUI1）。
import '../trust/trust.css'
import { pagesScopeReady, preparedTrustVersion } from '../host/web/offline'
import { serveTrustPage } from '../trust/page'
import { startTrustUi } from '../trust/ui/app'
import { indexedDbTrustStorage } from '../host/web/trust-store'
import { tauriTrustStorage } from '../host/tauri/trust-store'
import { hasTauri, invoke, tauriOrigin } from '../host/tauri/ipc'
import { EMBEDDED_REGISTRY_ROOT, EMBEDDED_SIGNING_LIST, PREVIOUS_SIGNING_ROOT_KEY, SIGNING_ROOT_KEY, frameworkVersion } from 'virtual:adv-build'
import { decodeRootPublicKey } from '../shared/signing-list'

declare const __ADV_SHELL_ORIGIN__: string
declare const __ADV_BUILD_CHANNEL__: string
declare const __ADV_WEB_PAGES__: boolean
declare const __ADV_PROFILE_SHOP_MODE__: string
declare const __ADV_PROFILE_ONLINE__: boolean
declare const __ADV_PROFILE_ALLOW_LEGACY_ED25519__: boolean

const SHOP_ENABLED = typeof __ADV_PROFILE_SHOP_MODE__ !== 'undefined' ? __ADV_PROFILE_SHOP_MODE__ !== 'disabled' : true
const ONLINE_ENABLED = typeof __ADV_PROFILE_ONLINE__ !== 'undefined' ? __ADV_PROFILE_ONLINE__ : true
const ALLOW_LEGACY_ED25519 = typeof __ADV_PROFILE_ALLOW_LEGACY_ED25519__ !== 'undefined' ? __ADV_PROFILE_ALLOW_LEGACY_ED25519__ : true

// 信任页自己的运行环境判断（本文档唯一一处）
async function start() {
  const tauri = hasTauri()
  if (typeof __ADV_WEB_PAGES__ !== 'undefined' && __ADV_WEB_PAGES__ && (tauri || !await pagesScopeReady('trust'))) {
    document.body.textContent = '静态发布的信任页版本尚未受控'
    return
  }
  const ui = startTrustUi(document.body)
  const allowLoopbackHttp = typeof __ADV_BUILD_CHANNEL__ !== 'undefined' && __ADV_BUILD_CHANNEL__ === 'debug'

  let registryVault: import('../trust/registry-vault').TrustRegistryVaultHandler | undefined
  if (SHOP_ENABLED) {
    const [
      { indexedDbRegistryStorage },
      { tauriRegistryHost },
      { createRegistryHostContext },
      { createRegistryVault },
    ] = await Promise.all([
      import('../host/web/registry-store'),
      import('../host/tauri/registry-store'),
      import('../host/shared/registry-context'),
      import('../trust/registry-vault'),
    ])
    const tauriRegistry = tauri ? tauriRegistryHost() : undefined
    let trustedRoot: unknown = EMBEDDED_REGISTRY_ROOT
    if (trustedRoot === undefined && tauri && typeof __ADV_BUILD_CHANNEL__ !== 'undefined' && __ADV_BUILD_CHANNEL__ === 'debug') {
      try {
        const debugRoot = await invoke<unknown>('host.debug.registry.root')
        if (debugRoot !== null && debugRoot !== undefined) trustedRoot = debugRoot
      } catch {}
    }
    registryVault = createRegistryVault({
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
  }

  let onlineVault: import('../trust/online-vault').TrustOnlineVaultHandler | undefined
  if (ONLINE_ENABLED) {
    if (tauri) {
      const { tauriTrustOnlineVault } = await import('../host/tauri/online-vault')
      onlineVault = tauriTrustOnlineVault()
    } else {
      const [{ createIsolatedOnlineVault }, { indexedDbOnlineVaultStore }] = await Promise.all([
        import('../trust/online-vault'),
        import('../host/web/online-vault'),
      ])
      onlineVault = createIsolatedOnlineVault({ store: indexedDbOnlineVaultStore(), allowLoopbackHttp })
    }
  }

  serveTrustPage({
    shellOrigin: tauri ? tauriOrigin('tauri') : __ADV_SHELL_ORIGIN__,
    storage: tauri ? tauriTrustStorage() : indexedDbTrustStorage(),
    ...(onlineVault ? { onlineVault } : {}),
    ...(registryVault ? { registryVault } : {}),
    rootKey: SIGNING_ROOT_KEY === undefined ? undefined : decodeRootPublicKey(SIGNING_ROOT_KEY),
    previousRootKey: PREVIOUS_SIGNING_ROOT_KEY === undefined ? undefined : decodeRootPublicKey(PREVIOUS_SIGNING_ROOT_KEY),
    embeddedSigningList: EMBEDDED_SIGNING_LIST,
    allowLegacyEd25519: ALLOW_LEGACY_ED25519,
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
