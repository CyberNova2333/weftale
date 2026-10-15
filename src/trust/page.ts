// 信任页的通信与存取（设计文稿 §16.10、TBD 16，doc-v1.5.1）。界面由设计稿审定后另行实现。
//
// - 只接受来自外壳源的一次连接（MessageChannel），之后只经这条通道收发；
// - snapshot：返回与待判单元相关的记录（拿不到整库）；
// - decide：把裁决请求排队交给界面；只有用户在本页点击后才写入存储并回复（外壳伪造不了同意）。
import type { DecisionRequest, TrustQuery, TrustStorage } from '../shared/trust-types'
import { applyApproval, querySnapshot } from './logic'
import { signingListAccess } from './signing-list'
import { canonicalize } from '../shared/jcs'

export interface PendingDecision {
  request: DecisionRequest
  /** 仅供本页界面在用户点击后调用。 */
  approve(): Promise<void>
  decline(): void
}

export interface TrustPageOptions {
  shellOrigin: string
  storage: TrustStorage
  /** 有新的裁决请求时通知本页界面。 */
  onDecision(pending: PendingDecision): void
  now?: () => number
  rootKey?: Uint8Array
  embeddedSigningList?: unknown
}

export function serveTrustPage(options: TrustPageOptions): void {
  let connected = false
  // 一次批准的读改写不可与另一批准交错，否则后保存的旧快照会覆盖先前记录。
  let writes = Promise.resolve()
  const signing = signingListAccess(options.storage, options.rootKey, options.embeddedSigningList)
  window.addEventListener('message', (ev: MessageEvent) => {
    if (connected || ev.origin !== options.shellOrigin || ev.source !== window.parent) return
    if ((ev.data as { type?: string })?.type !== 'mr-trust-connect' || !ev.ports[0]) return
    connected = true
    const port = ev.ports[0]
    port.onmessage = (msg: MessageEvent) => void handle(port, msg.data as { id: number; method: string; params: unknown })
    port.postMessage({ type: 'ready' })
  })

  async function handle(port: MessagePort, msg: { id: number; method: string; params: unknown }): Promise<void> {
    const reply = (result: unknown) => port.postMessage({ id: msg.id, result })
    const fail = (error: string) => port.postMessage({ id: msg.id, error })
    try {
      if (msg.method === 'signingList') {
        reply(await signing.signingList())
      } else if (msg.method === 'updateSigningList') {
        reply(await signing.updateSigningList(msg.params))
      } else if (msg.method === 'snapshot') {
        await writes
        reply(querySnapshot(await options.storage.load(), msg.params as TrustQuery))
      } else if (msg.method === 'decide') {
        const request = msg.params as DecisionRequest
        const query: TrustQuery = {
          publisher: { normalized: request.request.publisher.normalized, skeleton: request.publisherSkeleton },
          stableId: request.unit.id,
        }
        const shown = canonicalize(querySnapshot(await options.storage.load(), query))
        let settled = false
        options.onDecision({
          request,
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
        })
      } else {
        fail('未知请求')
      }
    } catch {
      fail('信任页处理失败')
    }
  }
}
