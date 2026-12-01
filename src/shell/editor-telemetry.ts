// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 匿名埋点与分析面板（telemetry:sink 与 telemetry:sink-impl@1，doc-v1.142.0）：默认关闭＋审阅留痕＋零 PII 导出。

import type { AuthorControl } from '../core/author/index'
import type { TelemetryAuditAction, TelemetryStatus } from '../core/author/telemetry'
import { h } from '../shared/dom'
import { button } from './editor-fields'

const AUDIT_LABELS: Readonly<Record<TelemetryAuditAction, string>> = {
  enable: '开启埋点',
  disable: '关闭埋点',
  clear: '清空数据',
  'select-sink': '切换接收实现',
  export: '导出脱敏记录',
}

export function createTelemetryPanel(control: AuthorControl) {
  const toggle = h('input', { type: 'checkbox', 'aria-label': '启用编辑器匿名埋点' })
  const sinkSelect = h('select', { 'aria-label': '埋点接收实现' })
  const applySinkBtn = button('应用接收实现', () => void runTask(async () => {
    await control.telemetry.selectSink(sinkSelect.value || undefined)
    await syncUi()
  }))
  const refreshBtn = button('刷新状态', () => void runTask(syncUi))
  const exportBtn = button('导出脱敏 JSON', () => void runTask(async () => {
    const bundle = await control.telemetry.exportSanitized()
    const json = `${JSON.stringify(bundle, null, 2)}\n`
    const nextUrl = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    releaseDownload()
    downloadUrl = nextUrl
    download.href = downloadUrl
    download.download = 'weftale-editor-telemetry.json'
    download.textContent = '下载 weftale-editor-telemetry.json'
    download.hidden = false
    await syncUi()
  }))
  const clearBtn = button('清空埋点数据', () => void runTask(async () => {
    releaseDownload()
    await control.telemetry.clear()
    await syncUi()
  }))
  const download = h('a', { hidden: true })
  const statusOut = h('output', { 'aria-live': 'polite' })
  const auditList = h('ul', { class: 'editor-telemetry-audit' })

  let downloadUrl: string | undefined
  let queue: Promise<void> = Promise.resolve()

  function releaseDownload(): void {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl)
    downloadUrl = undefined
    download.hidden = true
    download.removeAttribute('href')
  }

  function renderStatus(st: TelemetryStatus): void {
    toggle.checked = st.enabled
    const options: HTMLOptionElement[] = [
      h('option', { value: '' }, '仅本机脱敏保留（不外发）') as HTMLOptionElement,
    ]
    for (const name of st.availableSinks) {
      options.push(h('option', { value: name }, name) as HTMLOptionElement)
    }
    if (st.selectedSink && st.selectedSinkUnloaded) {
      options.push(h('option', { value: st.selectedSink }, `${st.selectedSink}（已卸载，重载恢复）`) as HTMLOptionElement)
    }
    sinkSelect.replaceChildren(...options)
    sinkSelect.value = st.selectedSink ?? ''

    const sinkState = st.activeSink
      ? `当前接收实现：${st.activeSink}`
      : st.selectedSink
        ? `已选实现 ${st.selectedSink}（当前空缺／已卸载）`
        : '当前接收实现：未选（仅本机脱敏保留）'
    statusOut.textContent = `${st.enabled ? '状态：已启用' : '状态：已关闭（默认）'}；已存事件 ${st.eventCount} 条（保留 ${st.retentionDays} 天）；审阅日志 ${st.auditCount} 条；${sinkState}。`
  }

  async function syncUi(): Promise<void> {
    const [st, log] = await Promise.all([control.telemetry.status(), control.telemetry.auditLog()])
    renderStatus(st)
    auditList.replaceChildren(
      ...log.slice(-20).reverse().map((entry) => {
        const at = new Date(entry.at).toISOString()
        const sinkPart = entry.sink ? ` [${entry.sink}]` : ''
        return h('li', {}, `${at} · ${AUDIT_LABELS[entry.action]}${sinkPart} — ${entry.detail}`)
      }),
    )
  }

  function runTask(fn: () => Promise<void>): Promise<void> {
    const next = queue.then(fn).catch((error) => {
      statusOut.textContent = error instanceof Error ? error.message : String(error)
    })
    queue = next
    return next
  }

  toggle.addEventListener('change', () => {
    const nextEnabled = toggle.checked
    void runTask(async () => {
      await control.telemetry.setEnabled(nextEnabled)
      await syncUi()
    })
  })

  const refresh = () => runTask(syncUi)
  void refresh()

  const element = h(
    'details',
    { class: 'editor-telemetry' },
    h('summary', {}, '匿名埋点与分析（默认关闭）'),
    h(
      'label',
      { class: 'editor-field' },
      toggle,
      '启用编辑器匿名埋点（默认关闭；仅记录脱敏操作分类与计数，7 天自动过期清除，绝不采集剧本正文、路径或凭据）',
    ),
    h('div', { class: 'editor-actions' }, h('label', { class: 'editor-field' }, '接收实现 ', sinkSelect), applySinkBtn),
    h('div', { class: 'editor-actions' }, refreshBtn, exportBtn, clearBtn, download),
    statusOut,
    h('details', {}, h('summary', {}, '审阅留痕日志'), auditList),
  )

  return {
    element,
    refresh,
    releaseDownload,
  }
}
