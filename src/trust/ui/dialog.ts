// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 裁决对话框（设计文稿 §16.4–§16.12；agy 设计稿 03 §3–§5、05 ST-07～ST-19）。
// 默认焦点在「拒绝」，Esc 等于拒绝；同意按钮先锁定倒计时；可见性自检不通过时一切写操作锁定。
import { h, replace } from '../../shared/dom'
import type { PendingDecision } from '../page'
import { capabilityCard, conflictCard, fingerprintView, identityCard, trustedTargetCard, unsignedCard } from './parts'

/** 写操作前的自检（设计稿 03 §1.2 第 4 条可见性、SUI1 内置字体）：由本页统一判定，对话框只订阅结果。 */
export interface VisibilityGuard {
  ok(): boolean
  /** 不通过时给用户看的原因。 */
  reason(): string
  subscribe(listener: () => void): () => void
}

interface Variant {
  title: string
  tone: 'danger' | 'warning'
  tag: string
  banner: string
  approve: string
  reject: string
  lockMs: number
  /** 覆盖旧记录须再确认一次（ST-11）。 */
  confirm?: string
}

function variantOf(p: PendingDecision): Variant {
  const codes = p.request.codes
  if (codes.includes('GUARD_PUBLISHER_KEY_CONFLICT')) {
    return {
      title: '发布者签名密钥冲突（同名异钥）', tone: 'danger', tag: '⏸ 新单元已挂起',
      banner: `发现声称来自【${p.request.request.publisher.name}】的新单元，其公钥与本地已记录的不一致。在你裁决前，新单元不会执行任何代码。`,
      approve: '信任新密钥（覆盖旧记录并留痕）', reject: '拒绝新来者（保留原密钥）', lockMs: 1500,
      confirm: '确认覆盖：旧记录将被替换，覆盖会写入信任存储的留痕记录。',
    }
  }
  if (codes.includes('GUARD_UNSIGNED_UNAPPROVED')) {
    const again = p.previousApproval !== undefined
    return {
      title: again ? '未签名单元内容已变化，需要重新批准' : '未签名单元首次装载批准', tone: 'warning',
      tag: again ? '归档内容已修改' : '未签名',
      banner: again
        ? '该单元没有签名。上次批准后它的归档内容发生了变化，请逐项核对下面的变化后再决定。'
        : '该单元没有签名，无法确认是谁制作、是否被改动过。批准后将记录其归档哈希；内容一旦变化需要重新批准。',
      approve: '批准并记录归档哈希', reject: '拒绝装载', lockMs: 2000,
    }
  }
  if (codes.includes('GUARD_PUBLISHER_UNLISTED')) {
    return {
      title: '首次装载第三方扩展（TOFU）', tone: 'warning', tag: '官方清单外 · 需要你授权',
      banner: '该单元的签名有效，但发布者不在官方清单内。信任后，这把公钥会记录到本地信任存储，以后同一发布者用同一把密钥签名的单元不再询问。',
      approve: '信任此公钥并装载', reject: '拒绝装载', lockMs: 1500,
    }
  }
  if (p.request.request.consent?.runtime) {
    return {
      title: '扩展请求执行敏感异步操作（按需提权）', tone: 'warning', tag: '运行期提权确认',
      banner: '已装载的扩展在运行期调用需要你授权的异步操作。拒绝仅拦截本次调用；允许后同一归档版本下次直接放行。',
      approve: '允许并记住该操作', reject: '拒绝本次调用', lockMs: 1200,
    }
  }
  return {
    title: '扩展申请需要你同意的权限', tone: 'warning', tag: '需要你同意',
    banner: '该单元申请了敏感能力或要改写框架机制，同意后才会装载；归档内容或申请范围变化时会再次询问。',
    approve: '同意并装载', reject: '拒绝装载', lockMs: 1500,
  }
}

export interface DialogHandle {
  element: HTMLElement
  focus(): void
  /** 外壳转来的返回键（Android 物理返回键，附录 D Q95）：与在本页按 Esc 相同，裁决页即「拒绝」，永不批准。 */
  back(): void
  dispose(): void
}

export function decisionDialog(p: PendingDecision, guard: VisibilityGuard, done: () => void): DialogHandle {
  const v = variantOf(p)
  const titleId = 'sui-title'
  const descId = 'sui-desc'
  const error = h('p', { class: 'sui-error', role: 'alert' })
  const reject = h('button', { class: 'sui-btn secondary', type: 'button' }, v.reject)
  const approve = h('button', { class: `sui-btn ${v.tone === 'danger' ? 'danger' : 'primary'}`, type: 'button', disabled: true }, v.approve)
  const note = h('span', { class: 'sui-foot-note' })
  const foot = h('div', { class: 'sui-foot' }, note, reject, approve)

  let finished = false
  let failed = false
  let closed = false
  let unlockAt = Date.now() + v.lockMs
  let confirming = false
  const closeOnce = () => {
    if (closed) return
    closed = true
    done()
  }
  const setDisabled = (next: boolean) => { if (approve.disabled !== next) approve.disabled = next }
  const setLabel = (next: string) => { if (approve.textContent !== next) approve.textContent = next }
  const setNote = (next: string) => { if (note.textContent !== next) note.textContent = next }
  const refresh = () => {
    if (finished) return
    const left = unlockAt - Date.now()
    const label = confirming ? '确认覆盖' : v.approve
    if (!guard.ok()) {
      setDisabled(true)
      setLabel(label)
      setNote(guard.reason())
    } else if (left > 0) {
      setDisabled(true)
      setLabel(`${label}（${(left / 1000).toFixed(1)}s）`)
      setNote('')
    } else {
      setDisabled(false)
      setLabel(label)
      setNote(confirming ? v.confirm ?? '' : '')
    }
  }
  const timer = setInterval(refresh, 100)
  const offGuard = guard.subscribe(refresh)
  refresh()

  const finish = () => {
    if (finished) return
    finished = true
    clearInterval(timer)
    offGuard()
    approve.disabled = true
    reject.disabled = true
  }
  reject.addEventListener('click', () => {
    if (confirming) {
      // 二次确认中的「返回」：回到原选择，重新计时
      confirming = false
      reject.textContent = v.reject
      unlockAt = Date.now() + v.lockMs
      refresh()
      return
    }
    finish()
    p.decline()
    closeOnce()
  })
  approve.addEventListener('click', () => {
    if (approve.disabled || finished || !guard.ok()) return
    if (v.confirm && !confirming) {
      confirming = true
      reject.textContent = '返回'
      unlockAt = Date.now() + v.lockMs
      refresh()
      reject.focus()
      return
    }
    finish()
    note.textContent = '正在写入信任存储…'
    p.approve().then(closeOnce, (e: unknown) => {
      // 写盘失败时外层 RPC 已拒绝并收起信任页 iframe，此处须立即关闭当前对话框以释放队列，避免阻塞后续请求。
      failed = true
      note.textContent = ''
      error.textContent = `保存失败：${e instanceof Error ? e.message : '信任页处理失败'}。本次装载已被拒绝，可重新导入后再裁决。`
      replace(foot, h('button', { class: 'sui-btn secondary', type: 'button', onclick: closeOnce }, '关闭'))
      closeOnce()
    })
  })

  const req = p.request
  const body = h('div', { class: 'sui-body', id: descId },
    h('p', { class: `sui-banner ${v.tone === 'warning' ? 'warning' : ''}` }, v.banner),
    identityCard(req),
    conflictCard(req),
    !req.request.conflict && req.request.publisher.fingerprint && h('section', { class: 'sui-card' },
      h('h3', { class: 'sui-card-title' }, '发布者完整公钥指纹（SHA-256）'),
      fingerprintView(req.request.publisher.fingerprint)),
    unsignedCard(req, p.previousApproval),
    capabilityCard(req),
    trustedTargetCard(req),
    error)

  const frame = h('div', {
    class: 'sui-frame', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': titleId, 'aria-describedby': descId,
    onkeydown: (ev: Event) => {
      const e = ev as KeyboardEvent
      if (e.key === 'Escape') {
        e.preventDefault()
        if (!finished) reject.click()
        else if (failed) closeOnce()
      } else if (e.key === 'Tab') {
        trapFocus(frame, e)
      }
    },
  },
  originBar(),
  h('div', { class: `sui-head ${v.tone}` }, h('h2', { class: 'sui-title', id: titleId }, v.title), h('span', { class: 'sui-tag pending' }, v.tag)),
  body,
  foot)

  return {
    element: h('div', { class: 'sui-mask' }, frame),
    focus: () => reject.focus(),
    back: () => {
      if (!finished) reject.click()
      else if (failed) closeOnce()
    },
    dispose: finish,
  }
}

/** 顶部固定的独立源标牌：显示本页真实的源，而非示例地址。 */
export function originBar(): HTMLElement {
  return h('div', { class: 'sui-origin' },
    h('span', { class: 'sui-origin-badge' }, `🛡 独立安全源：${location.origin}`),
    h('span', {}, '外壳与扩展代码无法读取本页内容；信任记录只能在本页点击写入'))
}

/** Tab 只在对话框内循环（设计稿 01 §7）。 */
export function trapFocus(root: HTMLElement, e: KeyboardEvent): void {
  const items = [...root.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
  if (items.length === 0) return
  const first = items[0]!
  const last = items[items.length - 1]!
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}
