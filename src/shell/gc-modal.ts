// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// §20.7／§20.8／§20.9／§20.11 孤儿垃圾清理应用内模态层（Q121）：网页与 Tauri 共用。
import { h, replace } from '../shared/dom'
import { formatBytes, formatTime } from '../shared/format'
import type { GcCandidate, GcReason, GcScanResult, SaveGcControl } from '../core/save/index'

export interface GcModalDeps {
  gc: SaveGcControl
  dismissRemote?(tombstoneId: string): Promise<void>
  openModal: (
    title: string,
    body: Node,
    actions?: (close: () => void) => Node[],
    options?: { className?: string; onClose?: () => void },
  ) => () => void
  confirm(title: string, body: string, onConfirm: () => void, confirmLabel?: string): void
  addLog(text: string, error?: boolean): void
  onChanged?(): void
  readonly shouldOpen?: () => boolean
}

const REASON_LABELS: Readonly<Record<GcReason, string>> = {
  age: '超时候选',
  size: '空间超限候选',
}

const textBytes = (bytes: number) => formatBytes(bytes) ?? `${bytes} B`

/** 打开 §20 孤儿垃圾清理清单窗口；关闭时记录批次跳过或完成清理。 */
export async function openGcModal(
  deps: GcModalDeps,
  options: { manual?: boolean; initialScan?: GcScanResult } = {},
): Promise<void> {
  let scan: GcScanResult
  try {
    scan = options.initialScan ?? await deps.gc.scan()
  } catch (error) {
    if (deps.shouldOpen && !deps.shouldOpen()) return
    const message = error instanceof Error ? error.message : String(error)
    deps.addLog(`孤儿数据检查失败（已按安全规则中止清理）：${message}`, true)
    deps.openModal('孤儿数据清理（已安全停用）', h('div', { class: 'gc-modal', 'data-skin': 'gc.frame' },
      h('p', { class: 'gc-warning', 'data-skin': 'gc.warning' }, `无法完整读取归属登记，按 fail-closed 安全原则禁止执行任何清理：${message}`)))
    return
  }
  if (deps.shouldOpen && !deps.shouldOpen()) return

  const items: readonly GcCandidate[] = options.manual ? scan.all : scan.triggered
  if (items.length === 0) {
    if (!options.manual) return
    deps.openModal('孤儿数据管理', h('div', { class: 'gc-modal', 'data-skin': 'gc.frame' },
      h('p', { class: 'note', 'data-skin': 'gc.summary' }, '当前没有检测到已卸载扩展的孤儿数据块。')))
    return
  }

  // 默认保护（§20.9／Q121）：只预先勾选可清理且达标的 public 数据块，closed 进度块始终默认未勾选
  const selected = new Set<string>(items.filter((item) => item.defaultChecked).map((item) => item.blockId))
  const listEl = h('ul', { class: 'gc-list', 'data-skin': 'gc.list' })
  const summaryEl = h('p', { class: 'gc-summary', 'aria-live': 'polite', 'data-skin': 'gc.summary' })
  let purgeBtn: HTMLButtonElement | undefined
  let handled = false
  let closeModalRef: (() => void) | undefined

  const syncSummary = () => {
    const picked = items.filter((item) => selected.has(item.blockId))
    const total = picked.reduce((acc, item) => acc + item.bytes, 0)
    const closedCount = picked.filter((item) => item.cleanable === 'closed').length
    summaryEl.textContent = picked.length === 0
      ? `共 ${items.length} 项孤儿数据（默认不对受保护进度块勾选）；请勾选要清理的条目`
      : `已选 ${picked.length} 项，预计释放 ${textBytes(total)}${closedCount > 0 ? `（含 ${closedCount} 项受保护进度块，清除不可恢复）` : ''}`
    if (purgeBtn) purgeBtn.disabled = picked.length === 0
  }

  const renderList = () => {
    replace(listEl, ...items.map((item) => {
      const checked = selected.has(item.blockId)
      const isClosed = item.cleanable === 'closed'
      const checkbox = h('input', {
        type: 'checkbox',
        class: 'gc-checkbox',
        checked,
        'aria-label': `选择清理 ${item.unitName}（${item.unitId}）：${item.summary}`,
        'data-skin': 'gc.item.checkbox',
        onchange: () => {
          if (checkbox.checked) selected.add(item.blockId)
          else selected.delete(item.blockId)
          row.classList.toggle('checked', checkbox.checked)
          syncSummary()
        },
      })
      const reasonTags = item.reasons.length > 0
        ? item.reasons.map((r) => h('span', { class: 'gc-tag reason', 'data-skin': 'gc.tag.reason' }, REASON_LABELS[r]))
        : item.remoteSuggested
          ? []
          : [h('span', { class: 'gc-tag', 'data-skin': 'gc.tag.info' }, '未达自动阈值')]
      const remoteTag = item.remoteSuggested
        ? h('span', { class: 'gc-tag remote', 'data-skin': 'gc.tag.remote' }, '另一设备清理建议 · 仅提示')
        : undefined
      const protectionTag = isClosed
        ? h('span', { class: 'gc-tag protected', 'data-skin': 'gc.tag.protected' }, '受保护进度块 · 默认未勾选')
        : h('span', { class: 'gc-tag cleanable', 'data-skin': 'gc.tag.cleanable' }, '可清理数据块')
      const dismissBtn = item.remoteSuggested && item.remoteTombstoneId && deps.dismissRemote
        ? h('button', {
            type: 'button',
            class: 'btn',
            'data-skin': 'gc.button.dismiss-remote',
            onclick: () => {
              dismissBtn!.disabled = true
              void deps.dismissRemote!(item.remoteTombstoneId!).then(() => {
                dismissBtn!.textContent = '已忽略此跨端建议'
                deps.addLog(`已忽略另一设备对 ${item.unitName} 的清理建议`)
                deps.onChanged?.()
              }).catch((err: unknown) => {
                dismissBtn!.disabled = false
                deps.addLog(`忽略跨端建议失败：${err instanceof Error ? err.message : String(err)}`, true)
              })
            },
          }, '忽略跨端建议') as HTMLButtonElement
        : undefined

      const row = h('li', { class: `gc-item${checked ? ' checked' : ''}${isClosed ? ' is-closed' : ''}`, 'data-skin': 'gc.item' },
        checkbox,
        h('div', { class: 'gc-item-body' },
          h('div', { class: 'gc-item-head' },
            h('strong', { class: 'gc-item-name' }, item.unitName),
            h('code', { class: 'gc-item-id' }, `${item.unitId}@${item.version}`),
            ...reasonTags,
            remoteTag,
            protectionTag),
          h('p', { class: 'gc-item-summary' }, item.summary),
          h('div', { class: 'gc-item-meta' },
            h('span', {}, `最后认领：${formatTime(item.lastClaimedAt) ?? '未知'}`),
            h('span', {}, `本块占用：${textBytes(item.bytes)}`),
            h('span', {}, `该单元孤儿累计：${textBytes(item.unitTotalBytes)}`)),
          isClosed && h('p', { class: 'gc-item-warn' }, '清除此受保护进度块将不可逆地移除对应存档槽内该已卸载扩展的旗标与依赖记录（存档槽本身及其他扩展进度保留）。'),
          dismissBtn && h('div', { class: 'cloud-actions-row' }, dismissBtn)))
      return row
    }))
    syncSummary()
  }

  renderList()

  const body = h('div', { class: 'gc-modal', 'data-skin': 'gc.frame' },
    h('p', { class: 'gc-intro' }, options.manual
      ? '以下为已卸载扩展留下的归属数据块，删除操作不可撤销。框架核心数据、已装载扩展及信任存储绝不会被列出或删除。'
      : '检测到以下已卸载扩展的残留数据已达清理阈值，您可以勾选并清理，或暂不处理：'),
    !scan.config.enabled && h('p', { class: 'gc-warning', 'data-skin': 'gc.warning' }, '孤儿自动提醒已关闭：孤儿标记仍在持续记录，若长期不清理，孤儿数据将无限累积。'),
    listEl,
    summaryEl)

  const recordSkipIfNeeded = () => {
    if (handled || options.manual || !scan.batchDigest) return
    handled = true
    void deps.gc.skipBatch(scan.batchDigest).then(() => {
      deps.addLog('已暂不处理本批孤儿数据提醒')
      deps.onChanged?.()
    }).catch((error: unknown) => {
      deps.addLog(`记录跳过提醒失败：${error instanceof Error ? error.message : String(error)}`, true)
    })
  }

  closeModalRef = deps.openModal(options.manual ? '孤儿数据扫描与清理' : '检测到可清理的孤儿数据', body, (close) => {
    const actions: Node[] = []
    if (!options.manual) {
      const skipLabel = scan.config.cooldownDays === 0
        ? '暂不处理（本批不再提醒）'
        : `暂不处理（${scan.config.cooldownDays} 天内不提醒）`
      actions.push(h('button', {
        class: 'btn',
        type: 'button',
        'data-skin': 'gc.button.skip',
        onclick: () => {
          recordSkipIfNeeded()
          close()
        },
      }, skipLabel))
    } else {
      actions.push(h('button', {
        class: 'btn',
        type: 'button',
        'data-skin': 'modal.button.close',
        onclick: close,
      }, '关闭'))
    }

    purgeBtn = h('button', {
      class: 'btn danger',
      type: 'button',
      disabled: selected.size === 0,
      'data-skin': 'gc.button.purge',
      onclick: () => {
        const picked = items.filter((item) => selected.has(item.blockId))
        if (picked.length === 0) return
        const total = picked.reduce((acc, item) => acc + item.bytes, 0)
        const closedCount = picked.filter((item) => item.cleanable === 'closed').length
        const warnText = closedCount > 0
          ? `其中包含 ${closedCount} 项受保护进度块（closed），清除后将永久移除对应存档槽内这些卸载扩展的旗标与依赖记录（存档槽与其余进度保留）。`
          : '这些可清理（public）数据块被删除后无法恢复，对应扩展再次装载将按首次运行处理。'
        deps.confirm(
          '二次确认：永久清理所选孤儿数据',
          `确定清理选中的 ${picked.length} 项孤儿数据（预计释放 ${textBytes(total)}）吗？${warnText}`,
          () => {
            void deps.gc.purge(picked.map((p) => p.blockId), { confirmed: true }).then((result) => {
              handled = true
              deps.addLog(`已完成孤儿清理：移除 ${result.purgedBlocks} 项，释放 ${textBytes(result.freedBytes)}`)
              deps.onChanged?.()
              closeModalRef?.()
            }).catch((error: unknown) => {
              deps.addLog(`孤儿清理失败：${error instanceof Error ? error.message : String(error)}`, true)
            })
          },
          '确认永久清理',
        )
      },
    }, '清理所选项…') as HTMLButtonElement
    actions.push(purgeBtn)
    return actions
  }, {
    className: 'gc-dialog',
    onClose: recordSkipIfNeeded,
  })
}
