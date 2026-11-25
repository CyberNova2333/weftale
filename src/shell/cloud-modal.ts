// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// §28 Phase 4 云同步冲突裁决与跨端存档包导入／导出内置外壳模态层（Q123／TBD 22）：网页与 Tauri 共用。
import { h, replace } from '../shared/dom'
import { formatBytes, formatTime } from '../shared/format'
import type { CloudConflictRecord, SaveCloudControl } from '../core/save/index'
import type { OpenModal } from './playback'

export interface CloudUiDeps {
  cloud: SaveCloudControl
  openModal: OpenModal
  confirm(title: string, body: string, onConfirm: () => void, confirmLabel?: string): void
  addLog(text: string, error?: boolean): void
  onChanged?(): void
  readonly shouldOpen?: () => boolean
}

const shortDigest = (digest: string) => (digest ? digest.slice(0, 18) : '空')

const describeSide = (side: {
  revision: number
  digest: string
  updatedAt: number
  deleted: boolean
  record?: { savedAt: number; position: { chapter?: string; graph: string; node: string; pc: number } }
}) => {
  if (side.deleted) return `已删除 · rev ${side.revision} · ${formatTime(side.updatedAt) ?? '时间未知'}`
  const pos = side.record?.position
  const posText = pos ? `${pos.chapter ? `${pos.chapter} / ` : ''}${pos.graph} #${pos.node}:${pos.pc}` : '位置未知'
  return `rev ${side.revision} · ${formatTime(side.updatedAt) ?? '时间未知'} · ${posText} · ${shortDigest(side.digest)}`
}

/** 导出跨端可验证存档包 JSON（Web ↔ Tauri 无损互通）；不支持 Blob 下载的环境自动回落为可复制文本框。 */
export async function downloadSaveBundle(deps: CloudUiDeps, options?: { slots?: readonly string[] }): Promise<void> {
  const { json, bundle } = await deps.cloud.exportBundle(options)
  const fileName = `weftale-save-bundle-${new Date(bundle.exportedAt).toISOString().replace(/[:.]/g, '-')}.json`
  if (typeof URL?.createObjectURL === 'function') {
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    try {
      const link = h('a', { href: url, download: fileName, hidden: true }) as HTMLAnchorElement
      document.body.append(link)
      link.click()
      link.remove()
      deps.addLog(`已导出跨端存档包 ${fileName}（${bundle.records.length} 个槽位，摘要 ${shortDigest(bundle.digest)}…）`)
      return
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1500)
    }
  }
  const textarea = h('textarea', {
    class: 'cloud-textarea',
    readonly: true,
    rows: 10,
    'aria-label': '导出的跨端存档包 JSON',
    'data-skin': 'playback.export',
  }) as HTMLTextAreaElement
  textarea.value = json
  deps.openModal('导出跨端存档包 JSON', h('div', { class: 'cloud-modal', 'data-skin': 'cloud.import.frame' },
    h('p', { class: 'gc-intro' }, `包含 ${bundle.records.length} 个槽位与完整性摘要 ${shortDigest(bundle.digest)}…，请全选复制保存为 .json 文件：`),
    textarea), (close) => [
    h('button', { class: 'btn', type: 'button', 'data-skin': 'modal.button.close', onclick: close }, '关闭'),
  ])
  deps.addLog(`已生成跨端存档包（${bundle.records.length} 个槽位）`)
}

/** 打开跨端存档包导入弹窗：支持文件选取与粘贴 JSON，默认遇同槽位冲突另存为副本槽，绝不静默覆盖。 */
export function openImportBundleModal(deps: CloudUiDeps, onDone?: () => void): void {
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true }) as HTMLInputElement
  const textarea = h('textarea', {
    class: 'cloud-textarea',
    rows: 8,
    placeholder: '请选择 .json 存档包文件，或直接在此粘贴跨端存档包 JSON…',
    'aria-label': '跨端存档包 JSON 内容',
    'data-skin': 'cloud.import.textarea',
  }) as HTMLTextAreaElement
  const statusEl = h('p', { class: 'gc-intro', 'aria-live': 'polite' },
    '说明：导入时逐字段校验 format 与 SHA-256 摘要；若与本端同槽位存在不同内容，将自动另存为副本槽（例如 01-sync-1），绝不静默覆盖本端存档。')
  const errorEl = h('p', { class: 'gc-warning', hidden: true, 'data-skin': 'cloud.warning' })
  let busy = false
  let modalClosed = false
  let modalWasConnected = false
  const alive = () => !modalClosed && (!modalWasConnected || textarea.isConnected)

  fileInput.onchange = () => {
    const file = fileInput.files?.[0]
    if (!file || !alive()) return
    void file.text().then((text) => {
      if (!alive()) return
      textarea.value = text
      errorEl.hidden = true
      statusEl.textContent = `已读取文件「${file.name}」（${formatBytes(file.size) ?? `${file.size} B`}），点击「开始校验并导入」即可写入本地槽位。`
    }).catch((err: unknown) => {
      if (!alive()) return
      errorEl.textContent = `读取文件失败：${err instanceof Error ? err.message : String(err)}`
      errorEl.hidden = false
    })
  }

  const body = h('div', { class: 'cloud-modal', 'data-skin': 'cloud.import.frame' },
    fileInput,
    statusEl,
    h('div', { class: 'cloud-actions-row' },
      h('button', {
        class: 'btn',
        type: 'button',
        'data-skin': 'cloud.import.file',
        onclick: () => fileInput.click(),
      }, '选择 .json 存档包文件…')),
    textarea,
    errorEl)

  deps.openModal('导入跨端存档包（Web ↔ Tauri）', body, (close) => [
    h('button', { class: 'btn', type: 'button', 'data-skin': 'modal.button.cancel', onclick: () => { modalClosed = true; close() } }, '取消'),
    h('button', {
      class: 'btn primary',
      type: 'button',
      'data-skin': 'cloud.import.apply',
      onclick: () => {
        if (busy || !alive()) return
        const content = textarea.value.trim()
        if (!content) {
          errorEl.textContent = '请先选择存档包文件或粘贴 JSON 内容'
          errorEl.hidden = false
          return
        }
        busy = true
        errorEl.hidden = true
        void deps.cloud.importBundle(content).then((result) => {
          deps.addLog(`存档包导入完成：新增 ${result.importedSlots.length}、另存副本 ${result.copySlots.length}、一致跳过 ${result.skippedSlots.length}`)
          deps.onChanged?.()
          onDone?.()
          if (!alive()) return
          modalClosed = true
          close()
          if (result.conflicts.length > 0) void openConflictModal(deps, { manual: true, onDone })
        }).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err)
          deps.addLog(`导入跨端存档包失败：${msg}`, true)
          if (!alive()) return
          errorEl.textContent = `导入已安全中止：${msg}`
          errorEl.hidden = false
        }).finally(() => {
          busy = false
        })
      },
    }, '开始校验并导入'),
  ], { className: 'gc-dialog', onClose: () => { modalClosed = true } })
  modalWasConnected = textarea.isConnected
}

/** 打开确定性云存档冲突裁决窗：展示两侧差异，仅在用户显式择定后解除冲突，绝不静默丢弃任一侧。 */
export async function openConflictModal(
  deps: CloudUiDeps,
  options: { manual?: boolean; onDone?: () => void } = {},
): Promise<void> {
  const listEl = h('ul', { class: 'gc-list', 'data-skin': 'cloud.conflict.list' })
  const introEl = h('p', { class: 'gc-intro' },
    '以下槽位在离线或跨端编辑期间产生分叉。框架已冻结双方完整数据（无静默覆盖）；请为每个槽位明确选择保留策略：')
  const errorEl = h('p', { class: 'gc-warning', hidden: true, 'data-skin': 'cloud.warning' })
  let closeModalRef: (() => void) | undefined
  let busy = false
  let modalClosed = false
  let listWasConnected = false
  const alive = () => !modalClosed && (!listWasConnected || listEl.isConnected)

  const render = async (): Promise<number> => {
    const conflicts: CloudConflictRecord[] = await deps.cloud.conflicts()
    if (!alive()) return conflicts.length
    if (conflicts.length === 0) {
      replace(listEl)
      return 0
    }
    const resolve = (slot: string, resolution: 'keep-local' | 'use-remote' | 'keep-both') => {
      if (busy || !alive()) return
      const execute = () => {
        if (busy || !alive()) return
        busy = true
        errorEl.hidden = true
        void deps.cloud.resolveConflict(slot, resolution).then(async (res) => {
          const note = res.copySlot ? `（云端版本已另存至副本槽 ${res.copySlot}）` : ''
          deps.addLog(`已裁决槽位 ${slot} 冲突：${resolution}${note}`)
          deps.onChanged?.()
          options.onDone?.()
          if (!alive()) return
          const left = await render()
          if (left === 0 && alive()) {
            modalClosed = true
            closeModalRef?.()
          }
        }).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err)
          deps.addLog(`槽位 ${slot} 冲突裁决失败：${msg}`, true)
          if (!alive()) return
          errorEl.textContent = `冲突裁决失败：${msg}`
          errorEl.hidden = false
        }).finally(() => {
          busy = false
        })
      }
      if (resolution === 'use-remote') {
        deps.confirm(
          `确认采用云端版本覆盖本地槽位 ${slot}`,
          '该操作将使用云端存档覆盖当前本地同名槽位的分叉修改（建议如不确定请改为「两份都保留」）。确定覆盖吗？',
          execute,
          '确认覆盖本地',
        )
        return
      }
      execute()
    }

    replace(listEl, ...conflicts.map((item) => h('li', { class: 'gc-item', 'data-skin': 'cloud.conflict.item' },
      h('div', { class: 'gc-item-body' },
        h('div', { class: 'gc-item-head' },
          h('strong', { class: 'gc-item-name' }, `槽位 ${item.slot}`),
          h('code', { class: 'gc-item-id' }, `共同基准 rev ${item.baseRevision}`),
          h('span', { class: 'gc-tag reason', 'data-skin': 'gc.tag.reason' }, item.orderKey === 'local-newer' ? '时间排序：本地较新' : '时间排序：云端较新或并列')),
        h('p', { class: 'gc-item-summary' }, `本地侧：${describeSide(item.local)}`),
        h('p', { class: 'gc-item-summary' }, `云端侧：${describeSide(item.remote)}${item.remote.deviceId ? ` · 设备 ${item.remote.deviceId}` : ''}`),
        h('div', { class: 'cloud-actions-row' },
          h('button', {
            class: 'btn',
            type: 'button',
            'data-skin': 'cloud.conflict.keep-local',
            onclick: () => resolve(item.slot, 'keep-local'),
          }, '保留本地'),
          h('button', {
            class: 'btn',
            type: 'button',
            'data-skin': 'cloud.conflict.use-remote',
            onclick: () => resolve(item.slot, 'use-remote'),
          }, '采用云端…'),
          h('button', {
            class: 'btn primary',
            type: 'button',
            'data-skin': 'cloud.conflict.keep-both',
            onclick: () => resolve(item.slot, 'keep-both'),
          }, '两份都保留（存副本槽）'))))))
    return conflicts.length
  }

  const initialCount = await render()
  if (deps.shouldOpen && !deps.shouldOpen()) return
  if (initialCount === 0) {
    if (!options.manual) return
    deps.openModal('云存档冲突管理', h('div', { class: 'cloud-modal', 'data-skin': 'cloud.conflict.frame' },
      h('p', { class: 'gc-intro' }, '当前没有待裁决的云存档分叉冲突。')), (close) => [
      h('button', { class: 'btn', type: 'button', 'data-skin': 'modal.button.close', onclick: () => { modalClosed = true; close() } }, '关闭'),
    ], { onClose: () => { modalClosed = true } })
    return
  }

  closeModalRef = deps.openModal('裁决云存档分叉冲突', h('div', { class: 'cloud-modal', 'data-skin': 'cloud.conflict.frame' },
    introEl,
    listEl,
    errorEl), (close) => [
    h('button', { class: 'btn', type: 'button', 'data-skin': 'modal.button.close', onclick: () => { modalClosed = true; close() } }, '稍后处理'),
  ], { className: 'gc-dialog', onClose: () => { modalClosed = true } })
  listWasConnected = listEl.isConnected
}

/** 触发一次显式云同步：汇报结果；如存在分叉冲突自动打开裁决弹窗。 */
export async function triggerCloudSync(deps: CloudUiDeps, onDone?: () => void): Promise<void> {
  const outcome = await deps.cloud.syncNow()
  if (outcome.status === 'offline') {
    deps.addLog('当前未连接云同步后端实现：所有本地修改已持久化保存在离线队列中')
  } else if (outcome.status === 'synced') {
    deps.addLog(`云同步完成：推送 ${outcome.pushed}、拉取 ${outcome.pulled}、新增跨端建议 ${outcome.remoteTombstonesPending}、已保底忽略已认领删除 ${outcome.ignoredClaimedTombstones}`)
  } else if (outcome.status === 'conflict') {
    deps.addLog(`云同步检测到 ${outcome.conflicts} 个槽位冲突，等待人工裁决`, true)
  } else {
    deps.addLog(`云同步出错：${outcome.error ?? '未知错误'}`, true)
  }
  deps.onChanged?.()
  onDone?.()
  if (outcome.conflicts > 0) await openConflictModal(deps, { manual: true, onDone })
}
