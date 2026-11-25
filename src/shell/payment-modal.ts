// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Phase 5 第 4 批：内置外壳「商城与支付」弹窗（目录、在线余额、实名提示与隔离支付核验，doc-v1.132.0）。
//
// 严格边界：
// - 全部操作经 OnlineControl.payment，宿主持有凭据与回调秘钥永不透传至主壳 DOM 或存储；
// - 下单、查单、核验与发奖仅记录服务端订单回执与在线余额，绝不自动写入或修改单机 Save 存档。

import { h, replace } from '../shared/dom'
import { formatTime } from '../shared/format'
import {
  OnlineError,
  type OnlineControl,
  type PaymentBalanceEntry,
  type PaymentOrderSummary,
  type PaymentProduct,
  type RealnameStatus,
} from '../core/online/index'
import type { OpenModal } from './playback'

export interface PaymentModalDeps {
  readonly online: OnlineControl
  readonly openModal: OpenModal
  addLog(text: string, error?: boolean): void
  onChanged?(): void
  onOpenAccountSettings?(): void
  openCheckoutUrl?(url: string): Promise<void> | void
  readonly shouldOpen?: () => boolean
}

const CHANNEL_LABEL: Readonly<Record<string, string>> = {
  'host-loopback': 'Tauri Rust 本地回环监听 + HMAC-SHA256 隔离通道（秘钥不入 WebView）',
  'trust-origin-redirect': '网页独立信任源重定向 + HMAC-SHA256 隔离通道（秘钥不入主壳）',
  'external-adapter': '第三方支付提供方（不接触内置凭据保险库与宿主秘钥）',
  unsupported: '当前环境无受隔离宿主支付通道（诚实报 ONLINE_VAULT_UNSUPPORTED）',
}

const ORDER_STATUS_LABEL: Readonly<Record<string, string>> = {
  created: '已创建',
  pending: '待支付回调',
  verifying: '核验入账中',
  paid: '已完成（已发奖）',
  failed: '核验失败',
  cancelled: '已取消',
  expired: '已超时',
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export async function openPaymentModal(deps: PaymentModalDeps): Promise<void> {
  let busy = false
  let feedbackText = ''
  let feedbackError = false
  let realnameNeeded = false
  let hasRoute = false
  let authenticated = false
  let realname: RealnameStatus | undefined
  let activeProviderName = 'builtin'
  let isolationKind = 'unsupported'
  let balances: readonly PaymentBalanceEntry[] = []
  let products: readonly PaymentProduct[] = []
  let orders: readonly PaymentOrderSummary[] = []
  const orderCallbackIds = new Map<string, string>()
  let lastAuthenticated = false
  let lastAccountId: string | undefined
  let lastProviderName: string | undefined
  let loadGen = 0
  let closed = false
  let closeDialogRef: (() => void) | undefined

  const frame = h('div', { class: 'online-hub-modal payment-modal', 'data-skin': 'payment.frame' })
  const isolationEl = h('p', { class: 'online-hub-status', 'data-skin': 'payment.isolation' })
  const statusEl = h('p', { class: 'online-hub-status', 'data-skin': 'payment.status' })
  const saveBoundaryEl = h(
    'p',
    { class: 'online-hub-card-meta', 'data-skin': 'payment.save-boundary' },
    '边界声明：商城充值仅经宿主持有凭据核验并记录服务端回执与在线余额，绝不自动写入或改写本地 Save 存档。',
  )
  const feedbackEl = h('p', { class: 'online-hub-feedback', hidden: true, 'aria-live': 'polite', 'data-skin': 'payment.feedback' })
  const body = h('div', { class: 'online-hub-body' })
  frame.append(isolationEl, statusEl, saveBoundaryEl, feedbackEl, body)

  const setFeedback = (msg: string, isError = false) => {
    feedbackText = msg
    feedbackError = isError
  }

  const loadLocal = async (): Promise<boolean> => {
    const gen = ++loadGen
    const [routeSnap, sess, prodSnap, balSnap, ordSnap] = await Promise.all([
      deps.online.activeRoute().catch(() => undefined),
      deps.online.session().catch(() => undefined),
      deps.online.payment.catalog.products().catch(() => ({ products: [] })),
      deps.online.payment.catalog.balances().catch(() => ({ balances: [] })),
      deps.online.payment.orders.list().catch(() => ({ items: [] })),
    ])
    if (closed || gen !== loadGen) return false
    hasRoute = Boolean(routeSnap?.activeBaseUrl)
    authenticated = sess?.authenticated === true
    const nextAccountId = authenticated ? sess?.accountId : undefined
    const nextProviderName = deps.online.activePaymentProvider()
    const accountChanged = (lastAuthenticated && !authenticated) || (lastAuthenticated && authenticated && lastAccountId !== nextAccountId)
    const providerChanged = lastProviderName !== undefined && nextProviderName !== lastProviderName
    if (accountChanged || providerChanged) {
      realnameNeeded = false
      orderCallbackIds.clear()
      feedbackText = ''
      feedbackError = false
    }
    lastAuthenticated = authenticated
    lastAccountId = nextAccountId
    lastProviderName = nextProviderName
    realname = sess?.realname
    activeProviderName = nextProviderName
    const candidate = deps.online.paymentProviders().find((p) => p.name === activeProviderName)
    isolationKind = candidate?.channelKind
      ?? (routeSnap?.vaultIsolation === 'host-native'
        ? 'host-loopback'
        : routeSnap?.vaultIsolation === 'isolated-origin'
          ? 'trust-origin-redirect'
          : routeSnap?.vaultIsolation === 'external-adapter'
            ? 'external-adapter'
            : 'unsupported')
    products = prodSnap.products
    balances = balSnap.balances
    orders = ordSnap.items
    for (const ord of orders) {
      if (ord.status === 'paid' || ord.status === 'cancelled' || ord.status === 'expired') {
        orderCallbackIds.delete(ord.orderId)
      }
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
      if (err instanceof OnlineError && err.code === 'AUTH_REALNAME_REQUIRED') {
        realnameNeeded = true
      }
      const msg = errorMessage(err)
      setFeedback(msg, true)
      deps.addLog(`${label}失败：${msg}`, true)
    } finally {
      busy = false
      if (!closed) draw()
    }
  }

  const draw = () => {
    isolationEl.textContent = `当前支付隔离通道（${activeProviderName}）：${CHANNEL_LABEL[isolationKind] ?? isolationKind}`
    statusEl.textContent =
      `线路：${hasRoute ? '已配置' : '未配置（离线单机照常可用）'} · 账号：${authenticated ? '已登录' : '未登录'} · 商品 ${products.length} 项 · 订单 ${orders.length} 笔`

    feedbackEl.textContent = feedbackText
    feedbackEl.classList.toggle('error', feedbackError)
    feedbackEl.hidden = !feedbackText

    const rnVerified = realname?.status === 'verified' && realname.ageBracket !== 'minor'
    const realnameLabel = realnameNeeded
      ? '服务端要求先完成实名核验 · 点此前往独立设置「账号」'
      : rnVerified
        ? '实名核验已通过（点此管理账号）'
        : '充值需符合实名合规要求 · 点此前往独立设置「账号」核验'

    const toolbar = h(
      'div',
      { class: 'online-hub-toolbar' },
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: busy || !hasRoute,
          'data-skin': 'payment.button.refresh',
          onclick: () =>
            void runAction('刷新商城目录与余额', async () => {
              const cat = await deps.online.payment.catalog.refresh()
              if (authenticated) {
                await deps.online.payment.catalog.refreshBalances({ silentOffline: true }).catch(() => {})
              }
              setFeedback(`已刷新 ${cat.products.length} 项商品`)
            }),
        },
        '刷新商品与余额',
      ),
      h(
        'button',
        {
          class: `btn${realnameNeeded ? ' primary' : ''}`,
          type: 'button',
          'data-skin': 'payment.realname-hint',
          onclick: () => {
            closeDialogRef?.()
            deps.onOpenAccountSettings?.()
          },
        },
        realnameLabel,
      ),
    )

    const balanceListEl = h(
      'ul',
      { class: 'online-hub-list', 'data-skin': 'payment.balance.list' },
      ...(balances.length > 0
        ? balances.map((b) =>
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'payment.balance.item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h('span', { class: 'online-hub-card-title' }, `${b.label ?? b.currencyId}`),
                h('span', { class: 'online-hub-card-meta' }, `${b.amount}`),
              ),
            ),
          )
        : [
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'payment.balance.item' },
              h('p', { class: 'online-hub-card-body' }, authenticated ? '暂无在线货币余额记录。' : '登录后同步在线货币余额。'),
            ),
          ]),
    )

    const productsListEl = h(
      'ul',
      { class: 'online-hub-list', 'data-skin': 'payment.products.list' },
      ...(products.length > 0
        ? products.map((p) => {
            const atLimit = p.limitPerAccount !== undefined && p.purchasedCount !== undefined && p.purchasedCount >= p.limitPerAccount
            return h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'payment.product.item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h('span', { class: 'online-hub-card-title' }, `${p.title} · ${p.displayPrice}`),
                h(
                  'button',
                  {
                    class: 'btn primary',
                    type: 'button',
                    disabled: busy || !hasRoute || !authenticated || atLimit,
                    'data-skin': 'payment.product.buy',
                    onclick: () =>
                      void runAction(`发起购买 ${p.title}`, async () => {
                        const res = await deps.online.payment.orders.checkout({
                          productId: p.productId,
                          quantity: 1,
                          ...(deps.openCheckoutUrl ? { openExternal: deps.openCheckoutUrl } : {}),
                        })
                        orderCallbackIds.set(res.order.orderId, res.callback.callbackId)
                        realnameNeeded = false
                        setFeedback(`订单 ${res.order.orderId} 已发起（${res.callback.channelKind}），请在完成支付后点击轮询状态`)
                        deps.addLog(`创建支付订单 ${res.order.orderId}（${p.productId}）`)
                      }),
                  },
                  atLimit ? '已达限购' : `购买（${p.displayPrice}）`,
                ),
              ),
              p.description && h('p', { class: 'online-hub-card-body' }, p.description),
              h(
                'span',
                { class: 'online-hub-card-meta' },
                `发放：${p.grantAmount} ${p.grantItemId}${p.bonusAmount ? `（另赠 ${p.bonusAmount}）` : ''}${p.limitPerAccount !== undefined ? ` · 限购 ${p.purchasedCount ?? 0}/${p.limitPerAccount}` : ''}`,
              ),
            )
          })
        : [
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'payment.product.item' },
              h('p', { class: 'online-hub-card-body' }, '暂无在售商品（请先配置线路并刷新目录）。'),
            ),
          ]),
    )

    const ordersListEl = h(
      'ul',
      { class: 'online-hub-list', 'data-skin': 'payment.orders.list' },
      ...(orders.length > 0
        ? orders.map((ord) => {
            const cbId = orderCallbackIds.get(ord.orderId)
            const terminal = ord.status === 'paid' || ord.status === 'cancelled' || ord.status === 'expired'
            return h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'payment.order.item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h(
                  'span',
                  { class: 'online-hub-card-title' },
                  `订单 ${ord.orderId} · ${ORDER_STATUS_LABEL[ord.status] ?? ord.status}`,
                ),
                h(
                  'div',
                  { class: 'online-hub-toolbar' },
                  h(
                    'button',
                    {
                      class: 'btn',
                      type: 'button',
                      disabled: busy || !hasRoute || !authenticated,
                      'data-skin': 'payment.order.poll',
                      onclick: () =>
                        void runAction(`查询订单 ${ord.orderId}`, async () => {
                          if (cbId && (ord.status === 'pending' || ord.status === 'created' || ord.status === 'verifying')) {
                            const poll = await deps.online.payment.orders.pollCheckout(cbId)
                            setFeedback(`回调状态：${ORDER_STATUS_LABEL[poll.status] ?? poll.status}${poll.order?.serverReceiptId ? `（回执 ${poll.order.serverReceiptId}）` : ''}`)
                          } else {
                            const latest = await deps.online.payment.orders.status(ord.orderId)
                            setFeedback(`订单状态：${ORDER_STATUS_LABEL[latest.status] ?? latest.status}`)
                          }
                        }),
                    },
                    '轮询 / 同步状态',
                  ),
                  h(
                    'button',
                    {
                      class: 'btn',
                      type: 'button',
                      disabled: busy || !hasRoute || !authenticated || terminal,
                      'data-skin': 'payment.order.cancel',
                      onclick: () =>
                        void runAction(`取消订单 ${ord.orderId}`, async () => {
                          await deps.online.payment.orders.cancel(ord.orderId, cbId)
                          orderCallbackIds.delete(ord.orderId)
                          setFeedback(`已取消订单 ${ord.orderId}`)
                        }),
                    },
                    '取消订单',
                  ),
                ),
              ),
              h(
                'span',
                { class: 'online-hub-card-meta' },
                `商品 ${ord.productId} · ${(ord.priceMinor / 100).toFixed(2)} ${ord.currency}${ord.serverReceiptId ? ` · 回执 ${ord.serverReceiptId}` : ''} · ${formatTime(ord.updatedAt) ?? String(ord.updatedAt)}`,
              ),
              ord.failureReason && h('p', { class: 'online-hub-card-body' }, `失败原因：${ord.failureReason}`),
            )
          })
        : [
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'payment.order.item' },
              h('p', { class: 'online-hub-card-body' }, '暂无订单记录。'),
            ),
          ]),
    )

    replace(
      body,
      toolbar,
      h('h3', { class: 'online-hub-section-title' }, '在线货币余额'),
      balanceListEl,
      h('h3', { class: 'online-hub-section-title' }, '在售商品'),
      productsListEl,
      h('h3', { class: 'online-hub-section-title' }, '最近订单'),
      ordersListEl,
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
    '商城与支付 · 宿主持有凭据',
    frame,
    (close) => {
      closeDialogRef = close
      return [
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
      ]
    },
    {
      className: 'online-hub-dialog payment-dialog',
      onClose: () => {
        closed = true
        unsub()
      },
    },
  )
}
