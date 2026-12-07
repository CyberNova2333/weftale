// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任页界面调度（设计文稿 §16.8、§16.10；附录 D Q32、Q41；agy 设计稿 03、05）。
// 裁决请求逐个显示（先到先显示）；撤销入口与裁决互斥排队；主题只认 light／dark 枚举值。
import type { PendingDecision, TrustManager, TrustTheme } from '../page'
import type { PendingRegistryConfirm } from '../registry-vault'
import { decisionDialog, type DialogHandle, type VisibilityGuard } from './dialog'
import { manageDialog } from './manage'
import { registryConfirmDialog } from './registry-dialog'

type Job =
  | { kind: 'decision'; pending: PendingDecision }
  | { kind: 'registry'; pending: PendingRegistryConfirm }
  | { kind: 'manage'; manager: TrustManager; closed: () => void }

const MIN_WIDTH = 300
const MIN_HEIGHT = 200
const FONTS = ['400 16px "ADV SUI Sans"', '700 16px "ADV SUI Sans"', '400 12px "ADV SUI Mono"', '500 12px "ADV SUI Mono"']

export interface TrustUi {
  decision(pending: PendingDecision): void
  registryConfirm(pending: PendingRegistryConfirm): void
  manage(manager: TrustManager): Promise<void>
  theme(theme: TrustTheme): void
  /** 外壳转来的返回键：交给当前显示的那一页，效果同 Esc（Q95）；没有显示中的页时返回 false。 */
  back(): boolean
}

export function startTrustUi(root: HTMLElement): TrustUi {
  const queue: Job[] = []
  let current: { job: Job; handle: DialogHandle } | undefined

  // —— 自检：可见区域、页面可见性、内置字体 ——
  let fontsReady = false
  let fontsFailed = false
  const listeners = new Set<() => void>()
  const notify = () => { for (const l of listeners) l() }
  const visible = () => window.innerWidth >= MIN_WIDTH && window.innerHeight >= MIN_HEIGHT && document.visibilityState === 'visible'
  const guard: VisibilityGuard = {
    ok: () => fontsReady && visible(),
    reason: () => fontsFailed ? '内置字体加载失败，已锁定写操作（安全关键界面不得使用其他字体）。'
      : !fontsReady ? '正在加载内置字体，写操作暂时锁定。'
        : '信任页可见区域不足或当前不可见，已锁定写操作。',
    subscribe(l) {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
  }
  window.addEventListener('resize', notify)
  document.addEventListener('visibilitychange', notify)
  const loadFonts = () => {
    Promise.all(FONTS.map((f) => document.fonts.load(f)))
      .then(() => {
        fontsReady = FONTS.every((f) => document.fonts.check(f))
        fontsFailed = !fontsReady
      }, () => { fontsFailed = true })
      .finally(notify)
  }
  // 字体请求会延迟 iframe 的 load，外壳却要在 load 后才建立信任通道。
  // 页面完成加载后再取内置字体，让握手不依赖字体下载；字体就绪前仍锁定全部写操作。
  if (document.readyState === 'complete') loadFonts()
  else window.addEventListener('load', loadFonts, { once: true })

  const show = () => {
    if (current || queue.length === 0) return
    const job = queue.shift()!
    const finish = () => {
      if (!current || current.job !== job) return
      current.handle.dispose()
      current.handle.element.remove()
      current = undefined
      if (job.kind === 'manage') job.closed()
      document.documentElement.dataset.advTrustPending = String(queue.length)
      show()
    }
    const handle = job.kind === 'decision'
      ? decisionDialog(job.pending, guard, finish)
      : job.kind === 'registry'
        ? registryConfirmDialog(job.pending, guard, finish)
        : manageDialog(job.manager, guard, finish)
    current = { job, handle }
    root.appendChild(handle.element)
    handle.focus()
  }

  return {
    decision(pending) {
      queue.push({ kind: 'decision', pending })
      document.documentElement.dataset.advTrustPending = String(queue.length + (current ? 1 : 0))
      show()
    },
    registryConfirm(pending) {
      queue.push({ kind: 'registry', pending })
      document.documentElement.dataset.advTrustPending = String(queue.length + (current ? 1 : 0))
      show()
    },
    manage(manager) {
      return new Promise<void>((resolve) => {
        queue.push({ kind: 'manage', manager, closed: resolve })
        show()
      })
    },
    theme(theme) {
      document.documentElement.classList.toggle('theme-dark', theme === 'dark')
    },
    back() {
      if (!current) return false
      current.handle.back()
      return true
    },
  }
}
