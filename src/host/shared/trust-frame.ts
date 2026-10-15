// 信任存储绑定：外壳侧（网页与 Tauri 通用）（设计文稿 §16.10、TBD 16 I1–I5，doc-v1.5.1）。
// 信任页在独立源的 iframe 里；boot 在装载任何扩展单元之前经 MessageChannel 建立专用通道。
// 外壳只能「查与待判单元相关的快照」与「请求裁决」；写入只发生在信任页内、由用户点击触发。
import type { DecisionRequest, TrustBinding, TrustQuery } from '../../shared/trust-types'
import type { TrustSnapshot } from '../../shared/guard-types'

interface Pending {
  resolve(value: unknown): void
  reject(reason: unknown): void
}

export interface TrustFrame {
  binding: TrustBinding
  /** 信任页 iframe；有裁决待用户处理时带 data-mr-trust-active 属性（呈现方式由设计稿定）。 */
  element: HTMLIFrameElement
}

export async function connectTrustFrame(trustPageUrl: string, trustOrigin: string): Promise<TrustFrame> {
  const frame = document.createElement('iframe')
  frame.src = trustPageUrl
  frame.title = '信任与权限确认'
  frame.dataset.mrTrustFrame = ''
  const loaded = new Promise<void>((resolve, reject) => {
    frame.addEventListener('load', () => resolve(), { once: true })
    frame.addEventListener('error', () => reject(new Error('信任页加载失败')), { once: true })
  })
  document.body.appendChild(frame)
  await loaded

  const channel = new MessageChannel()
  const port = channel.port1
  const waiting = new Map<number, Pending>()
  let seq = 0
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('信任页没有应答')), 10_000)
    port.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type?: string; id?: number; result?: unknown; error?: string }
      if (msg.type === 'ready') {
        clearTimeout(timer)
        resolve()
        return
      }
      const p = msg.id !== undefined ? waiting.get(msg.id) : undefined
      if (!p) return
      waiting.delete(msg.id!)
      if (msg.error !== undefined) p.reject(new Error(msg.error))
      else p.resolve(msg.result)
    }
  })
  frame.contentWindow!.postMessage({ type: 'mr-trust-connect' }, trustOrigin, [channel.port2])
  await ready

  const call = <T>(method: string, params: unknown): Promise<T> => new Promise<T>((resolve, reject) => {
    const id = ++seq
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject })
    port.postMessage({ id, method, params })
  })

  let activeDecisions = 0
  const binding: TrustBinding = {
    snapshot: (query: TrustQuery) => call<TrustSnapshot>('snapshot', query),
    async decide(request: DecisionRequest) {
      activeDecisions++
      frame.dataset.mrTrustActive = ''
      try {
        return await call<'approved' | 'declined'>('decide', request)
      } finally {
        if (--activeDecisions === 0) delete frame.dataset.mrTrustActive
      }
    },
  }
  return { binding, element: frame }
}
