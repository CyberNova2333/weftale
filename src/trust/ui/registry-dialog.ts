// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 独立信任源内的扩展商店安装与权限确认对话框（遵循 SUI1–SUI3：默认焦点在拒绝、倒计时锁定、Esc 等同拒绝）。

import { h } from '../../shared/dom'
import { formatBytes } from '../../shared/format'
import type { RegistryPermissionDiff, RegistryPreviewPackage } from '../../shared/registry-types'
import type { PendingRegistryConfirm } from '../registry-vault'
import { type DialogHandle, originBar, type VisibilityGuard } from './dialog'
import { fingerprintView, kindLabel } from './parts'

const CONFIRM_LOCK_MS = 1500
const TIER_LABEL: Readonly<Record<string, string>> = {
  data: '纯数据 / 资产',
  'isolated-codec': '隔离解码器',
  'trusted-realm': '高权限脚本（trusted-realm）',
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message
  if (typeof err === 'string' && err.trim()) return err
  return fallback
}

function row(k: string, ...v: (Node | string | false | undefined)[]) {
  return h('div', { class: 'sui-row' }, h('span', { class: 'k' }, `${k}：`), h('span', { class: 'v' }, ...v))
}

function trapFocusInputs(root: HTMLElement, e: KeyboardEvent): void {
  const items = [...root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
  )].filter((el) => !el.closest('[hidden]'))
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

function permissionDiffCard(diff: RegistryPermissionDiff | null): HTMLElement | undefined {
  if (!diff) return undefined
  if (!diff.hasEscalation && diff.removedPackages.length === 0) {
    return h('section', { class: 'sui-card' },
      h('h3', { class: 'sui-card-title' }, '权限对比'),
      h('p', { class: 'cap-note' }, '与当前已安装版本相比，本次更新未新增权限或依赖包。'))
  }
  const lines: HTMLElement[] = []
  for (const p of diff.addedPackages) {
    lines.push(h('li', {}, h('span', { class: 'diff-badge added' }, '+ 新增包'), h('span', { class: 'mono' }, `${p.id}@${p.version}`), h('span', { class: 'cap-note' }, TIER_LABEL[p.executionTier] ?? p.executionTier)))
  }
  for (const esc of diff.tierEscalations) {
    lines.push(h('li', { class: 'exec' }, h('span', { class: 'diff-badge modified' }, '↑ 权限升级'), h('span', { class: 'mono' }, esc.id), h('span', {}, `${esc.from} → ${esc.to}`)))
  }
  for (const pub of diff.publisherChanges) {
    lines.push(h('li', { class: 'exec' }, h('span', { class: 'diff-badge modified' }, '! 发布者换钥'), h('span', { class: 'mono' }, pub.id)))
  }
  for (const u of diff.unitChanges) {
    lines.push(h('li', {}, h('span', { class: `diff-badge ${u.change}` }, u.change === 'added' ? '+ 新增单元' : 'M 权限变更'), h('span', { class: 'mono' }, `${u.packageId} / ${u.unitId}`)))
  }
  return h('section', { class: 'sui-card' },
    h('h3', { class: 'sui-card-title' }, '与已安装版本的权限差异'),
    h('ul', { class: 'diff-list' }, ...lines))
}

export function registryConfirmDialog(pending: PendingRegistryConfirm, guard: VisibilityGuard, done: () => void): DialogHandle {
  const { preview } = pending
  const isDanger = preview.requiresTrustedRealm || Boolean(preview.permissionDiff?.hasEscalation)
  const titleId = 'sui-reg-title'
  const descId = 'sui-reg-desc'
  const missingSet = new Set(preview.missingBlobPackageIds)
  let trustedRealmChecked = false
  let submitting = false
  let finished = false
  let closed = false
  const unlockAt = Date.now() + CONFIRM_LOCK_MS

  const errorEl = h('p', { class: 'sui-error', role: 'alert' })
  const rejectBtn = h('button', { class: 'sui-btn secondary', type: 'button' }, '拒绝安装')
  const approveLabel = preview.operation === 'update' ? '确认更新并装载' : '同意并安装'
  const approveBtn = h('button', {
    class: `sui-btn ${isDanger ? 'danger' : 'primary'}`,
    type: 'button',
    disabled: true,
  }, approveLabel)
  const noteEl = h('span', { class: 'sui-foot-note' })
  const foot = h('div', { class: 'sui-foot' }, noteEl, rejectBtn, approveBtn)

  const closeOnce = () => {
    if (closed) return
    closed = true
    done()
  }

  const refresh = () => {
    if (finished || submitting) return
    const left = unlockAt - Date.now()
    if (!guard.ok()) {
      approveBtn.disabled = true
      approveBtn.textContent = approveLabel
      noteEl.textContent = guard.reason()
    } else if (preview.requiresTrustedRealm && !trustedRealmChecked) {
      approveBtn.disabled = true
      approveBtn.textContent = approveLabel
      noteEl.textContent = '请先勾选 trusted-realm 高权限独立确认框'
    } else if (!pending.isDesktopAutoDownload && missingSet.size > 0) {
      approveBtn.disabled = true
      approveBtn.textContent = approveLabel
      noteEl.textContent = `请先下载并选入缺失归档（剩余 ${missingSet.size} 个）`
    } else if (left > 0) {
      approveBtn.disabled = true
      approveBtn.textContent = `${approveLabel}（${(left / 1000).toFixed(1)}s）`
      noteEl.textContent = ''
    } else {
      approveBtn.disabled = false
      approveBtn.textContent = approveLabel
      noteEl.textContent = pending.isDesktopAutoDownload && missingSet.size > 0
        ? '点击同意后将经允许域名下载并核验 SHA-256'
        : ''
    }
  }

  const timer = setInterval(refresh, 100)
  const offGuard = guard.subscribe(refresh)

  const dispose = () => {
    if (finished) return
    finished = true
    clearInterval(timer)
    offGuard()
    approveBtn.disabled = true
    rejectBtn.disabled = true
  }

  rejectBtn.addEventListener('click', () => {
    if (finished || submitting) return
    dispose()
    pending.decline()
    closeOnce()
  })

  approveBtn.addEventListener('click', () => {
    if (approveBtn.disabled || finished || submitting || !guard.ok()) return
    submitting = true
    approveBtn.disabled = true
    rejectBtn.disabled = true
    noteEl.textContent = pending.isDesktopAutoDownload ? '正在下载并核验归档…' : '正在提交安全确认…'
    errorEl.textContent = ''
    pending.approve({ trustedRealmApproved: !preview.requiresTrustedRealm || trustedRealmChecked }).then(
      () => {
        dispose()
        closeOnce()
      },
      (err: unknown) => {
        submitting = false
        rejectBtn.disabled = false
        noteEl.textContent = ''
        errorEl.textContent = `确认失败：${errorText(err, '商店核验未通过')}`
        refresh()
      },
    )
  })

  const packageCard = (pkg: RegistryPreviewPackage): HTMLElement => {
    const zipStatus = h('span', { class: `sui-tag ${missingSet.has(pkg.id) ? 'pending' : 'inlist'}` },
      missingSet.has(pkg.id)
        ? (pending.isDesktopAutoDownload ? '待同意后自动下载' : '需本地导入 ZIP')
        : '本地已校验')

    let webPicker: HTMLElement | false = false
    if (!pending.isDesktopAutoDownload && missingSet.has(pkg.id)) {
      const fileStatus = h('span', { class: 'cap-note', role: 'status' }, '未选入')
      const input = h('input', {
        type: 'file',
        accept: '.zip,application/zip',
        'aria-label': `选择 ${pkg.id} 的扩展 ZIP 归档`,
      }) as HTMLInputElement
      input.addEventListener('change', () => {
        const file = input.files?.[0]
        if (!file) return
        fileStatus.textContent = '正在核验长度、SHA-256 与单元摘要…'
        void file.arrayBuffer()
          .then((buf) => pending.stageLocalBytes(pkg.id, new Uint8Array(buf)))
          .then((res) => {
            if (res.blobCached) {
              missingSet.delete(pkg.id)
              zipStatus.className = 'sui-tag inlist'
              zipStatus.textContent = '本地已校验'
              fileStatus.textContent = '✓ SHA-256 与归档结构已通过验证'
              errorEl.textContent = ''
              refresh()
            }
          })
          .catch((err: unknown) => {
            fileStatus.textContent = '✕ 归档校验失败'
            errorEl.textContent = errorText(err, '所选 ZIP 文件未通过签名/摘要核验')
            refresh()
          })
      })
      webPicker = h('div', { class: 'sui-card' },
        h('p', { class: 'cap-note' }, '浏览器模式需先从官方 Release 下载精确内容寻址包，再在下方选入交由本页复核 SHA-256：'),
        h('p', {},
          h('a', {
            href: pkg.downloadUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            class: 'sui-btn secondary small',
          }, `下载 ${pkg.id}@${pkg.version}.zip`),
        ),
        h('div', { class: 'sui-row' }, input, fileStatus),
      )
    }

    return h('section', { class: 'sui-card' },
      h('h3', { class: 'sui-card-title' }, `${pkg.name}（${pkg.id}@${pkg.version}）`),
      row('类别 / 等级', `${kindLabel(pkg.kind)} · ${TIER_LABEL[pkg.executionTier] ?? pkg.executionTier}`, ' ', zipStatus),
      row('发布者', pkg.publisherName),
      row('发布者签名公钥指纹', ''),
      fingerprintView(pkg.publisherKeyId, '复制公钥指纹'),
      row('归档大小 / SHA-256', `${formatBytes(pkg.zipBytes) ?? pkg.zipBytes} · `, h('span', { class: 'mono' }, pkg.zipSha256)),
      pkg.dependencies.length > 0 && row('直接依赖', pkg.dependencies.join('、')),
      webPicker,
    )
  }

  let trustedCheckboxBlock: HTMLElement | false = false
  if (preview.requiresTrustedRealm) {
    const checkbox = h('input', {
      type: 'checkbox',
      id: 'sui-trusted-realm-consent',
    }) as HTMLInputElement
    checkbox.addEventListener('change', () => {
      trustedRealmChecked = checkbox.checked
      refresh()
    })
    trustedCheckboxBlock = h('section', { class: 'sui-card' },
      h('h3', { class: 'sui-card-title' }, '高权限代码单元独立授权（TRUSTED_REALM）'),
      h('p', { class: 'sui-banner' }, '本次安装包含可直接在宿主外壳域运行的 trusted-realm 插件或 Mod，请仅在完全信任作者后单独勾选放行。'),
      h('label', { for: 'sui-trusted-realm-consent', class: 'sui-row' },
        checkbox,
        h('span', {}, '我已核对闭包内全部单元与公钥指纹，并单独批准运行 trusted-realm 代码单元'),
      ),
    )
  }

  const headTitle = preview.operation === 'update'
    ? `确认从官方扩展商店更新：${preview.packageId}`
    : `确认从官方扩展商店安装：${preview.packageId}`

  const body = h('div', { class: 'sui-body', id: descId },
    h('p', { class: `sui-banner ${isDanger ? '' : 'warning'}` },
      `以下扩展闭包已通过双签（开发者 + 官方商店 release 角色）及实时吊销列表核验（根代次 v${preview.rootVersion} · 目录 #${preview.catalogSequence} · 吊销 #${preview.revocationSequence}）。`),
    ...preview.packages.map(packageCard),
    permissionDiffCard(preview.permissionDiff),
    trustedCheckboxBlock,
    errorEl,
  )

  const frame = h('div', {
    class: 'sui-frame',
    role: 'alertdialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
    'aria-describedby': descId,
    onkeydown: (ev: Event) => {
      const e = ev as KeyboardEvent
      if (e.key === 'Escape') {
        e.preventDefault()
        if (!finished && !submitting) rejectBtn.click()
      } else if (e.key === 'Tab') {
        trapFocusInputs(frame, e)
      }
    },
  },
  originBar(),
  h('div', { class: `sui-head ${isDanger ? 'danger' : 'warning'}` },
    h('h2', { class: 'sui-title', id: titleId }, headTitle),
    h('span', { class: 'sui-tag pending' }, preview.requiresTrustedRealm ? '含高权限代码' : '已验证双签'),
  ),
  body,
  foot)

  refresh()
  return {
    element: h('div', { class: 'sui-mask' }, frame),
    focus: () => rejectBtn.focus(),
    back: () => {
      if (!finished && !submitting) rejectBtn.click()
    },
    dispose,
  }
}
