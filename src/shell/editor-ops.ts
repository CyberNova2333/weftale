// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 运营后台面板（ops:console）：Online-v1 离线配置生成／校验／导入／导出与受控远端发布（doc-v1.142.0）。

import type { AuthorControl } from '../core/author/index'
import { OPS_PAYLOAD_KINDS, OpsError, type OpsPayloadKind } from '../shared/ops-protocol'
import { h } from '../shared/dom'
import { button } from './editor-fields'

const KIND_LABELS: Readonly<Record<OpsPayloadKind, string>> = {
  'hotfix-manifest': '热更新清单（/v1/hotfix/manifest）',
  'liveops-schedule': '活动日程（/v1/liveops/schedule）',
  'liveops-announcements': '运营公告（/v1/liveops/announcements）',
  'liveops-mail': '运营邮件（/v1/liveops/mail）',
  'gacha-pools': '扭蛋卡池（/v1/gacha/pools）',
  'payment-products': '商城商品目录（/v1/payment/products）',
}

export function createOpsPanel(control: AuthorControl) {
  const kindSelect = h('select', { 'aria-label': '运营配置类型' })
  for (const kind of OPS_PAYLOAD_KINDS) {
    kindSelect.append(h('option', { value: kind }, KIND_LABELS[kind]))
  }

  const drafts = new Map<OpsPayloadKind, string>()
  const currentKind = (): OpsPayloadKind => kindSelect.value as OpsPayloadKind
  const getDraftText = (kind: OpsPayloadKind): string => {
    const existing = drafts.get(kind)
    if (existing !== undefined) return existing
    const text = JSON.stringify(control.ops.defaultPayload(kind), null, 2)
    drafts.set(kind, text)
    return text
  }

  const editor = h('textarea', {
    class: 'editor-ops-json',
    'aria-label': '运营配置 JSON',
    spellcheck: 'false',
    wrap: 'off',
    rows: '12',
  })
  editor.value = getDraftText(currentKind())

  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true })
  const transportLine = h('p', { class: 'editor-ops-transport' })
  const statusOut = h('output', { 'aria-live': 'polite' })
  const issuesList = h('ul', { class: 'editor-ops-issues' })
  const download = h('a', { hidden: true })
  let downloadUrl: string | undefined
  let busy = false

  function releaseDownload(): void {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl)
    downloadUrl = undefined
    download.hidden = true
    download.removeAttribute('href')
  }

  function refreshStatus(): void {
    const st = control.ops.status()
    if (st.mode === 'remote-controlled' && st.transport) {
      transportLine.textContent = `当前模式：受控远端适配器 ${st.transport.label}（${st.transport.baseUrl}，隔离：${st.transport.isolation}；运营凭据仅留在受控适配器／宿主侧）`
    } else {
      transportLine.textContent = '当前模式：离线校验与 Online-v1 JSON 导出（未接入受控远端适配器；运营凭据绝不进入主页面）'
    }
  }

  function showIssues(issues: readonly string[]): void {
    issuesList.replaceChildren(...issues.map((item) => h('li', {}, item)))
  }

  function parseEditorJson(): unknown | undefined {
    try {
      return JSON.parse(editor.value)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      statusOut.textContent = `[OPS_PAYLOAD_INVALID] JSON 语法不完整：${msg}`
      showIssues([msg])
      return undefined
    }
  }

  function recordSafeTelemetry(action: string, ok: boolean, code?: string): void {
    void control.telemetry.record({ category: 'ops', action, ok, ...(code ? { code } : {}) }).catch(() => {})
  }

  function runValidate(): boolean {
    showIssues([])
    const parsed = parseEditorJson()
    if (parsed === undefined) return false
    const res = control.ops.validatePayload(currentKind(), parsed)
    if (!res.ok) {
      statusOut.textContent = `[${res.code}] 校验未通过（目标：${res.endpointPath}）`
      showIssues(res.issues)
      recordSafeTelemetry('validate_payload', false, res.code)
      return false
    }
    statusOut.textContent = `校验通过：${res.summary} → ${res.endpointPath}`
    recordSafeTelemetry('validate_payload', true)
    return true
  }

  function runExport(): void {
    showIssues([])
    const parsed = parseEditorJson()
    if (parsed === undefined) return
    const kind = currentKind()
    try {
      const json = control.ops.exportPayload(kind, parsed)
      const nextUrl = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
      releaseDownload()
      downloadUrl = nextUrl
      download.href = downloadUrl
      download.download = `online-${kind}.json`
      download.textContent = `下载 online-${kind}.json`
      download.hidden = false
      statusOut.textContent = `已生成标准 Online-v1 配置（online-${kind}.json）。`
      recordSafeTelemetry('export_payload', true)
    } catch (error) {
      const opsErr = error instanceof OpsError ? error : undefined
      statusOut.textContent = opsErr ? `[${opsErr.code}] ${opsErr.message}` : (error instanceof Error ? error.message : String(error))
      showIssues(opsErr?.issues ?? [])
      recordSafeTelemetry('export_payload', false, opsErr?.code)
    }
  }

  async function publishKind(kind: OpsPayloadKind, parsed: unknown) {
    switch (kind) {
      case 'hotfix-manifest': return control.ops.publishHotfix(parsed)
      case 'liveops-schedule': return control.ops.publishSchedule(parsed)
      case 'liveops-announcements': return control.ops.publishAnnouncements(parsed)
      case 'liveops-mail': return control.ops.publishMail(parsed)
      case 'gacha-pools': return control.ops.publishGachaPools(parsed)
      case 'payment-products': return control.ops.publishPaymentProducts(parsed)
    }
  }

  const validateBtn = button('校验配置', runValidate)
  const templateBtn = button('载入示例模板', () => {
    const kind = currentKind()
    const next = JSON.stringify(control.ops.defaultPayload(kind), null, 2)
    drafts.set(kind, next)
    editor.value = next
    runValidate()
  })
  const importBtn = button('导入 JSON 文件', () => fileInput.click())
  const exportBtn = button('导出 Online-v1 JSON', runExport)
  const remoteStatusBtn = button('查询远端状态', async () => {
    if (busy) return
    busy = true
    updateBusy()
    showIssues([])
    try {
      const remote = await control.ops.fetchStatus()
      statusOut.textContent = `远端运营状态：${JSON.stringify(remote)}`
      recordSafeTelemetry('fetch_status', true)
    } catch (error) {
      const opsErr = error instanceof OpsError ? error : undefined
      statusOut.textContent = opsErr ? `[${opsErr.code}] ${opsErr.message}` : (error instanceof Error ? error.message : String(error))
      recordSafeTelemetry('fetch_status', false, opsErr?.code)
    } finally {
      busy = false
      updateBusy()
      refreshStatus()
    }
  })
  const publishBtn = button('发布到受控后端', async () => {
    if (busy) return
    showIssues([])
    const parsed = parseEditorJson()
    if (parsed === undefined) return
    busy = true
    updateBusy()
    const kind = currentKind()
    try {
      const res = await publishKind(kind, parsed)
      statusOut.textContent = `已发布至 ${res.endpointId}${res.receiptId ? `（回执：${res.receiptId}）` : ''}。`
      recordSafeTelemetry('publish_payload', true)
    } catch (error) {
      const opsErr = error instanceof OpsError ? error : undefined
      statusOut.textContent = opsErr ? `[${opsErr.code}] ${opsErr.message}` : (error instanceof Error ? error.message : String(error))
      showIssues(opsErr?.issues ?? [])
      recordSafeTelemetry('publish_payload', false, opsErr?.code)
    } finally {
      busy = false
      updateBusy()
      refreshStatus()
    }
  })

  function updateBusy(): void {
    remoteStatusBtn.disabled = busy
    publishBtn.disabled = busy
  }

  kindSelect.addEventListener('change', () => {
    editor.value = getDraftText(currentKind())
    showIssues([])
    statusOut.textContent = ''
    releaseDownload()
  })

  editor.addEventListener('input', () => {
    drafts.set(currentKind(), editor.value)
  })

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (!file) return
    try {
      const text = await file.text()
      drafts.set(currentKind(), text)
      editor.value = text
      runValidate()
    } catch {
      statusOut.textContent = '读取 JSON 文件失败。'
    }
  })

  const overview = control.ops.protocol()
  const protocolList = h(
    'details',
    { class: 'editor-ops-protocol' },
    h('summary', {}, `开放 REST/JSON v${overview.protocolVersion} 运营端点（${Object.keys(overview.endpoints).length} 条）`),
    h(
      'ul',
      {},
      ...Object.values(overview.endpoints).map((ep) =>
        h(
          'li',
          {},
          `${ep.id} — ${ep.method} ${ep.path}（${ep.usesIdempotencyKey ? '附 Idempotency-Key、禁自动重试' : '幂等、按退避重试'}）`,
        ),
      ),
    ),
  )

  refreshStatus()
  const element = h(
    'details',
    { class: 'editor-ops' },
    h('summary', {}, '运营后台（Online-v1 配置与发布）'),
    transportLine,
    h('div', { class: 'editor-actions' }, h('label', { class: 'editor-field' }, '配置类型 ', kindSelect), templateBtn, importBtn, fileInput),
    editor,
    h('div', { class: 'editor-actions' }, validateBtn, exportBtn, remoteStatusBtn, publishBtn, download),
    statusOut,
    issuesList,
    protocolList,
  )

  return {
    element,
    refreshStatus,
    releaseDownload,
  }
}
