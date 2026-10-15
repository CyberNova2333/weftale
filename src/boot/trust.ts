// 信任页入口（设计文稿 §16.10、TBD 16）。信任页是独立源的另一个文档，有自己的入口；
// 它的运行环境判断也只放在 src/boot/ 下（R4）。界面待设计稿审定后实现，在此之前裁决请求只排队。
import { serveTrustPage, type PendingDecision } from '../trust/page'
import { indexedDbTrustStorage } from '../host/web/trust-store'
import { tauriTrustStorage } from '../host/tauri/trust-store'
import { hasTauri, tauriOrigin } from '../host/tauri/ipc'
import { EMBEDDED_SIGNING_LIST, SIGNING_ROOT_KEY } from 'virtual:mr-build'
import { decodeRootPublicKey } from '../shared/signing-list'

declare const __MR_SHELL_ORIGIN__: string

const queue: PendingDecision[] = []

// 信任页自己的运行环境判断（本文档唯一一处）
const tauri = hasTauri()

serveTrustPage({
  shellOrigin: tauri ? tauriOrigin('tauri') : __MR_SHELL_ORIGIN__,
  storage: tauri ? tauriTrustStorage() : indexedDbTrustStorage(),
  rootKey: SIGNING_ROOT_KEY === undefined ? undefined : decodeRootPublicKey(SIGNING_ROOT_KEY),
  embeddedSigningList: EMBEDDED_SIGNING_LIST,
  onDecision(pending) {
    queue.push(pending)
    document.documentElement.dataset.mrTrustPending = String(queue.length)
  },
})
