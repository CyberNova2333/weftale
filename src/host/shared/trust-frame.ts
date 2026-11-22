// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任存储绑定：外壳侧（网页与 Tauri 通用）（设计文稿 §16.10、TBD 16 I1–I5，doc-v1.5.1）。
// 信任页在独立源的 iframe 里；boot 在装载任何扩展单元之前经 MessageChannel 建立专用通道。
// 个人信任仅能查询相关快照、请求用户裁决；官方清单另经根签名授权更新，不能改写个人批准。
import type { DecisionRequest, TrustBinding, TrustQuery } from '../../shared/trust-types'
import type { SigningListView, TrustSnapshot } from '../../shared/guard-types'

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
  offlineVersion(): Promise<string | undefined>
  /** 信任页 iframe；需要用户操作时带 data-adv-trust-active 属性。 */
  element: HTMLIFrameElement
  ui: TrustFrameUi
  /** 撤掉通道与 iframe，拒绝全部未完成的调用（启动失败时由 boot 调用）；重复调用无效果。 */
  dispose(): void
}

/** 信任页加载并应答的期限。 */
export const TRUST_READY_MS = 10_000

export async function connectTrustFrame(trustPageUrl: string, trustOrigin: string, readyMs = TRUST_READY_MS): Promise<TrustFrame> {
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
  const channel = new MessageChannel()
  const port = channel.port1
  const waiting = new Map<number, Pending>()
  let seq = 0

  // 统一的关闭路径（漏洞审计报告 P2-04）：超时、消息无法读取、启动失败都走这里——撤掉 iframe、关掉端口、
  // 拒绝全部未完成的调用。用户裁决本身不设期限：等的是人。
  let closed: Error | undefined
  let failStartup: (error: Error) => void = () => {}
  const close = (reason: Error) => {
    if (closed) return
    closed = reason
    failStartup(reason)
    for (const p of waiting.values()) p.reject(reason)
    waiting.clear()
    port.onmessage = null
    port.close()
    frame.remove()
  }
  const startup = new Promise<never>((_, reject) => { failStartup = reject })
  const deadline = setTimeout(() => close(new Error('信任页没有应答')), readyMs)
  try {
    const loaded = new Promise<void>((resolve, reject) => {
      frame.addEventListener('load', () => resolve(), { once: true })
      frame.addEventListener('error', () => reject(new Error('信任页加载失败')), { once: true })
    })
    document.body.appendChild(frame)
    await Promise.race([loaded, startup])

    const ready = new Promise<void>((resolve) => {
      port.onmessage = (ev: MessageEvent) => {
        const msg = ev.data as { type?: string; id?: number; result?: unknown; error?: string }
        if (msg.type === 'ready') return resolve()
        const p = msg.id !== undefined ? waiting.get(msg.id) : undefined
        if (!p) return
        waiting.delete(msg.id!)
        if (msg.error !== undefined) p.reject(new Error(msg.error))
        else p.resolve(msg.result)
      }
    })
    port.onmessageerror = () => close(new Error('信任页消息无法读取'))
    frame.contentWindow!.postMessage({ type: 'adv-trust-connect' }, trustOrigin, [channel.port2])
    await Promise.race([ready, startup])
  } catch (error) {
    close(error instanceof Error ? error : new Error(String(error)))
    throw error
  } finally {
    clearTimeout(deadline)
  }

  /**
   * 调用信任页。timeoutMs 给出时到期即拒绝这一次调用、丢弃迟到的应答：非交互调用每次 readyMs（10 秒，
   * 与就绪期限相同）；等用户点选的 decide／manage 不设期限（设计文稿附录 D Q81）。
   */
  const call = <T>(method: string, params: unknown, timeoutMs?: number): Promise<T> => new Promise<T>((resolve, reject) => {
    if (closed) return reject(closed)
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
    port.postMessage({ id, method, params })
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
  return { binding, offlineVersion: () => call<string | undefined>('offlineVersion', undefined, 120_000), element: frame, ui, dispose: () => close(new Error('信任页通道已关闭')) }
}
