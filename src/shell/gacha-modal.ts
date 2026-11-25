// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Phase 5 第 4 批：内置外壳「扭蛋」弹窗（卡池公示、保底／天井兑换、服务端抽卡与离线模拟抽卡，doc-v1.132.0）。
//
// 严格边界：
// - 全部操作经 OnlineControl.gacha，扩展单元无法直接触发管理操作；
// - 服务端抽卡与天井兑换仅记录确认回执，绝不直接写入或修改单机 Save 存档；
// - 本地模拟抽卡经 gacha:rng@1 执行，无需登录、不消耗货币且零网络请求。

import { h, replace } from '../shared/dom'
import { formatTime } from '../shared/format'
import type {
  GachaDrawResult,
  GachaHistoryEntry,
  GachaPoolEntry,
  OnlineControl,
} from '../core/online/index'
import type { OpenModal } from './playback'

export interface GachaModalDeps {
  readonly online: OnlineControl
  readonly openModal: OpenModal
  addLog(text: string, error?: boolean): void
  onChanged?(): void
  readonly shouldOpen?: () => boolean
}

const POOL_KIND_LABEL: Readonly<Record<string, string>> = {
  limited: '限定卡池',
  standard: '常驻卡池',
  stepup: '阶梯卡池',
  starter: '新手卡池',
  support: '支援卡池',
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export async function openGachaModal(deps: GachaModalDeps): Promise<void> {
  let busy = false
  let feedbackText = ''
  let feedbackError = false
  let hasRoute = false
  let authenticated = false
  let activeRng = 'builtin'
  let pools: readonly GachaPoolEntry[] = []
  let selectedPoolId: string | undefined
  let latestResult: GachaDrawResult | undefined
  let historyItems: readonly GachaHistoryEntry[] = []
  let lastAuthenticated = false
  let lastAccountId: string | undefined
  let loadGen = 0
  let closed = false

  const frame = h('div', { class: 'online-hub-modal gacha-modal', 'data-skin': 'gacha.frame' })
  const statusEl = h('p', { class: 'online-hub-status', 'data-skin': 'gacha.status' })
  const feedbackEl = h('p', { class: 'online-hub-feedback', hidden: true, 'aria-live': 'polite', 'data-skin': 'gacha.feedback' })
  const body = h('div', { class: 'online-hub-body' })
  frame.append(statusEl, feedbackEl, body)

  const setFeedback = (msg: string, isError = false) => {
    feedbackText = msg
    feedbackError = isError
  }

  const loadLocal = async (): Promise<boolean> => {
    const gen = ++loadGen
    const [routeSnap, sess, poolsSnap, histSnap] = await Promise.all([
      deps.online.activeRoute().catch(() => undefined),
      deps.online.session().catch(() => undefined),
      deps.online.gacha.pools.list().catch(() => ({ pools: [] })),
      deps.online.gacha.draw.history().catch(() => ({ items: [] })),
    ])
    if (closed || gen !== loadGen) return false
    hasRoute = Boolean(routeSnap?.activeBaseUrl)
    authenticated = sess?.authenticated === true
    const nextAccountId = authenticated ? sess?.accountId : undefined
    if ((lastAuthenticated && !authenticated) || (lastAuthenticated && authenticated && lastAccountId !== nextAccountId)) {
      latestResult = undefined
      feedbackText = ''
      feedbackError = false
    }
    lastAuthenticated = authenticated
    lastAccountId = nextAccountId
    activeRng = deps.online.activeGachaRng()
    pools = poolsSnap.pools
    historyItems = histSnap.items
    if (!selectedPoolId || !pools.some((p) => p.poolId === selectedPoolId)) {
      selectedPoolId = pools[0]?.poolId
    }
    return true
  }

  const runAction = async (label: string, task: () => Promise<void>) => {
    if (busy || closed) return
    busy = true
    setFeedback(`${label}…`, false)
    draw()
    try {
      await task()
      await loadLocal()
      deps.onChanged?.()
    } catch (err) {
      const msg = errorMessage(err)
      setFeedback(msg, true)
      deps.addLog(`${label}失败：${msg}`, true)
    } finally {
      busy = false
      if (!closed) draw()
    }
  }

  const draw = () => {
    const selected = pools.find((p) => p.poolId === selectedPoolId)
    statusEl.textContent =
      `线路：${hasRoute ? '已配置' : '未配置（离线单机不受影响）'} · 账号：${authenticated ? '已登录' : '未登录'} · 模拟实现：${activeRng} · 卡池 ${pools.length} 个（抽卡结果仅作服务端回执，不自动改写本地 Save 存档）`

    feedbackEl.textContent = feedbackText
    feedbackEl.classList.toggle('error', feedbackError)
    feedbackEl.hidden = !feedbackText

    const toolbar = h(
      'div',
      { class: 'online-hub-toolbar' },
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: busy || !hasRoute,
          'data-skin': 'gacha.button.refresh',
          onclick: () =>
            void runAction('同步卡池目录', async () => {
              const snap = await deps.online.gacha.pools.refresh()
              if (authenticated) {
                await deps.online.gacha.draw.refreshHistory({ silentOffline: true }).catch(() => {})
              }
              setFeedback(`已同步 ${snap.pools.length} 个扭蛋卡池`)
            }),
        },
        '刷新卡池与记录',
      ),
    )

    const poolsListEl = h(
      'ul',
      { class: 'online-hub-list', 'data-skin': 'gacha.pools.list' },
      ...(pools.length
        ? pools.map((pool) => {
            const isSelected = pool.poolId === selected?.poolId
            return h(
              'li',
              {
                class: `online-hub-card${isSelected ? ' active' : ''}`,
                'data-skin': 'gacha.pool.item',
              },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h(
                  'span',
                  { class: 'online-hub-card-title' },
                  `${pool.title} · ${POOL_KIND_LABEL[pool.kind] ?? pool.kind}${pool.active ? '' : '（已结束）'}`,
                ),
                h(
                  'button',
                  {
                    class: `btn${isSelected ? ' primary' : ''}`,
                    type: 'button',
                    disabled: busy || isSelected,
                    'data-skin': 'gacha.pool.select',
                    onclick: () => {
                      selectedPoolId = pool.poolId
                      draw()
                    },
                  },
                  isSelected ? '当前选中' : '查看卡池',
                ),
              ),
              pool.summary && h('p', { class: 'online-hub-card-body' }, pool.summary),
              h(
                'span',
                { class: 'online-hub-card-meta' },
                `单抽 ${pool.singleCost} ${pool.currencyId} / 十连 ${pool.tenCost} ${pool.currencyId} · 有效期 ${formatTime(pool.startAt) ?? pool.startAt} ~ ${formatTime(pool.endAt) ?? pool.endAt}`,
              ),
            )
          })
        : [
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'gacha.pool.item' },
              h('p', { class: 'online-hub-card-body' }, '暂无已同步卡池（请先配置在线线路并点击刷新卡池）。'),
            ),
          ]),
    )

    const rateText = selected && selected.rates.length > 0
      ? selected.rates.map((r) => `${r.rarity}：${(r.rate * 100).toFixed(2)}%${r.label ? `（${r.label}）` : ''}`).join(' ｜ ')
      : '概率公示：选择卡池后显示各稀有度公示概率。'
    const ratesEl = h('p', { class: 'online-hub-card-body', 'data-skin': 'gacha.pool.rates' }, rateText)

    const pityText = selected
      ? `保底进度：${selected.pityCount} / ${selected.maxPity} · 天井点数：${selected.sparkPt} Pt${selected.stepInfo ? ` · 第 ${selected.stepInfo.step}/${selected.stepInfo.maxStep} 阶` : ''}`
      : '保底进度：0 / 100 · 天井点数：0 Pt'
    const pityEl = h('p', { class: 'online-hub-card-meta', 'data-skin': 'gacha.pool.pity' }, pityText)

    const canRealDraw = Boolean(selected && selected.active && hasRoute && authenticated && !busy)
    const canSimulate = Boolean(selected && !busy)

    const actionsEl = h(
      'div',
      { class: 'online-hub-toolbar', 'data-skin': 'gacha.actions' },
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: !canRealDraw,
          'data-skin': 'gacha.draw.one',
          onclick: () =>
            selected &&
            void runAction(`单抽（${selected.title}）`, async () => {
              const res = await deps.online.gacha.draw.draw({ poolId: selected.poolId, count: 1 })
              latestResult = res
              setFeedback(`单抽完成：获得 ${res.draws.map((d) => `${d.rarity} ${d.label}`).join('、')}${res.serverReceiptId ? `（回执 ${res.serverReceiptId}）` : ''}`)
              deps.addLog(`扭蛋单抽（${selected.poolId}）：${res.draws.length} 项`)
            }),
        },
        selected ? `单抽（${selected.singleCost} ${selected.currencyId}）` : '单抽',
      ),
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: !canRealDraw,
          'data-skin': 'gacha.draw.ten',
          onclick: () =>
            selected &&
            void runAction(`十连抽（${selected.title}）`, async () => {
              const res = await deps.online.gacha.draw.draw({ poolId: selected.poolId, count: 10 })
              latestResult = res
              setFeedback(`十连完成（共 ${res.draws.length} 项${res.serverReceiptId ? `，回执 ${res.serverReceiptId}` : ''}）`)
              deps.addLog(`扭蛋十连（${selected.poolId}）：${res.draws.length} 项`)
            }),
        },
        selected ? `十连（${selected.tenCost} ${selected.currencyId}）` : '十连',
      ),
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          disabled: !canSimulate,
          'data-skin': 'gacha.draw.simulate',
          onclick: () =>
            selected &&
            void runAction(`本地模拟十连（${selected.title}）`, async () => {
              const res = await deps.online.gacha.draw.simulate({ poolId: selected.poolId, count: 10 })
              latestResult = res
              setFeedback(`本地模拟抽卡完成（实现 ${res.rngName ?? activeRng} · 不触网不消耗货币）`)
            }),
        },
        '本地模拟十连（不耗币）',
      ),
    )

    const exchangeItems = selected?.exchangeItems ?? []
    const exchangeListEl = h(
      'ul',
      { class: 'online-hub-list', 'data-skin': 'gacha.exchange.list' },
      ...(exchangeItems.length > 0
        ? exchangeItems.map((item) => {
            const enough = (selected?.sparkPt ?? 0) >= item.costPt
            return h(
              'li',
              { class: 'online-hub-toolbar' },
              h('span', { class: 'online-hub-card-title' }, `${item.label}（${item.costPt} Pt）`),
              h(
                'button',
                {
                  class: 'btn',
                  type: 'button',
                  disabled: busy || !hasRoute || !authenticated || !selected || !enough,
                  'data-skin': 'gacha.exchange.btn',
                  onclick: () =>
                    selected &&
                    void runAction(`天井兑换 ${item.label}`, async () => {
                      const ex = await deps.online.gacha.draw.exchange({
                        poolId: selected.poolId,
                        itemId: item.itemId,
                        quantity: 1,
                      })
                      setFeedback(`天井兑换成功：剩余 ${ex.remainingSparkPt} Pt${ex.serverReceiptId ? `（回执 ${ex.serverReceiptId}）` : ''}`)
                    }),
                },
                enough ? '兑换 1 次' : '点数不足',
              ),
            )
          })
        : [
            h(
              'li',
              { class: 'online-hub-toolbar' },
              h('p', { class: 'online-hub-card-body' }, '当前卡池暂无天井兑换项。'),
            ),
          ]),
    )

    const resultsListEl = h(
      'ul',
      { class: 'online-hub-list', 'data-skin': 'gacha.results' },
      ...(latestResult && latestResult.draws.length > 0
        ? latestResult.draws.map((d) =>
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'gacha.result.item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h('span', { class: 'online-hub-card-title' }, `[${d.rarity}] ${d.label}${d.featured ? ' · UP' : ''}${d.isNew ? ' · NEW' : ''}`),
                h(
                  'span',
                  { class: 'online-hub-card-meta' },
                  latestResult!.simulated
                    ? `模拟（${latestResult!.rngName ?? 'builtin'}）`
                    : latestResult!.serverReceiptId
                      ? `服务端回执：${latestResult!.serverReceiptId}`
                      : '服务端确认',
                ),
              ),
            ),
          )
        : [
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'gacha.result.item' },
              h('p', { class: 'online-hub-card-body' }, '尚未执行抽卡或模拟。'),
            ),
          ]),
    )

    const historyListEl = h(
      'ul',
      { class: 'online-hub-list', 'data-skin': 'gacha.history.list' },
      ...(historyItems.length > 0
        ? historyItems.slice(0, 20).map((entry) =>
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'gacha.history.item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h(
                  'span',
                  { class: 'online-hub-card-title' },
                  entry.kind === 'exchange'
                    ? `天井兑换：${entry.exchangedItemId ?? '未知'}（${entry.poolId}）`
                    : `抽卡记录：${entry.draws.length} 项（${entry.poolId}）`,
                ),
                h('span', { class: 'online-hub-card-meta' }, formatTime(entry.drawnAt) ?? String(entry.drawnAt)),
              ),
              entry.draws.length > 0 &&
                h('p', { class: 'online-hub-card-body' }, entry.draws.map((d) => `[${d.rarity}] ${d.label}`).join('、')),
            ),
          )
        : [
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'gacha.history.item' },
              h('p', { class: 'online-hub-card-body' }, '暂无服务端抽卡历史。'),
            ),
          ]),
    )

    replace(
      body,
      toolbar,
      h('h3', { class: 'online-hub-section-title' }, '卡池列表'),
      poolsListEl,
      h('h3', { class: 'online-hub-section-title' }, '概率公示与保底'),
      ratesEl,
      pityEl,
      actionsEl,
      h('h3', { class: 'online-hub-section-title' }, '天井兑换'),
      exchangeListEl,
      h('h3', { class: 'online-hub-section-title' }, '本次抽卡结果'),
      resultsListEl,
      h('h3', { class: 'online-hub-section-title' }, '抽卡历史'),
      historyListEl,
    )
  }

  await loadLocal()
  if (deps.shouldOpen && !deps.shouldOpen()) return
  draw()
  const unsub = deps.online.subscribe(() => {
    if (closed) return
    void loadLocal().then((applied) => {
      if (applied && !closed) draw()
    })
  })

  deps.openModal(
    '扭蛋卡池 · 模拟与兑换',
    frame,
    (close) => [
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          'data-skin': 'modal.button.close',
          onclick: close,
        },
        '关闭',
      ),
    ],
    {
      className: 'online-hub-dialog gacha-dialog',
      onClose: () => {
        closed = true
        unsub()
      },
    },
  )
}
