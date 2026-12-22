// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// §29 Phase 5 第 3 批：内置外壳「在线中心」三页签弹窗（活动与公告／邮箱／社交与名片，doc-v1.131.0）。
//
// 严格边界：
// - 全部调用经 OnlineControl（online.liveops / online.social），扩展单元无法直接触发管理操作；
// - 离线或未配置在线线路时平稳展示中性离线说明，绝不抛错或阻断单机体验；
// - 邮件领附件仅展示服务端确认回执并声明不直接改写单机 Save 存档。

import { h, replace } from '../shared/dom'
import { formatTime } from '../shared/format'
import type {
  LiveopsMailItem,
  LiveopsScheduleSnapshot,
  OnlineControl,
  SocialFriendsSnapshot,
  SocialProfile,
} from '../core/online/index'
import type { OpenModal } from './playback'

export type OnlineHubTab = 'liveops' | 'mail' | 'social'

export interface OnlineHubModalDeps {
  readonly online: OnlineControl
  readonly openModal: OpenModal
  addLog(text: string, error?: boolean): void
  onChanged?(): void
  readonly shouldOpen?: () => boolean
}

const EVENT_STATUS_LABEL: Readonly<Record<string, string>> = {
  upcoming: '即将开始',
  active: '进行中',
  ended: '已结束',
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export async function openOnlineHubModal(
  deps: OnlineHubModalDeps,
  initialTab: OnlineHubTab = 'liveops',
): Promise<void> {
  let activeTab: OnlineHubTab = initialTab
  let busy = false
  let feedbackText = ''
  let feedbackError = false
  let hasRoute = false
  let authenticated = false
  let scheduleSnap: LiveopsScheduleSnapshot = { events: [], announcements: [] }
  let mailItems: readonly LiveopsMailItem[] = []
  let mailUnread = 0
  let mailUnclaimed = 0
  let myProfile: SocialProfile | undefined
  let friendsSnap: SocialFriendsSnapshot = { friends: [], incoming: [], outgoing: [], blocked: [] }
  let searchResults: readonly SocialProfile[] = []
  let authInitialized = false
  let lastAuthenticated = false
  let lastAccountId: string | undefined
  let closed = false
  let snapshotGen = 0

  const frame = h('div', { class: 'online-hub-modal', 'data-skin': 'online-hub.frame' })
  const tabsRow = h('div', { class: 'online-hub-tabs', role: 'tablist', 'data-skin': 'online-hub.tabs' })
  const statusEl = h('p', { class: 'online-hub-status', 'data-skin': 'online-hub.status' })
  const feedbackEl = h('p', { class: 'online-hub-feedback', hidden: true, 'aria-live': 'polite', 'data-skin': 'online-hub.feedback' })
  const body = h('div', { class: 'online-hub-body', 'data-skin': 'online-hub.body' })
  frame.append(tabsRow, statusEl, feedbackEl, body)

  const nameInput = h('input', {
    class: 'online-hub-input',
    type: 'text',
    placeholder: '公开昵称',
    'aria-label': '公开昵称',
    'data-skin': 'online-hub.profile.name',
  }) as HTMLInputElement
  const bioInput = h('input', {
    class: 'online-hub-input',
    type: 'text',
    placeholder: '个人简介（最多 300 字符）',
    'aria-label': '个人简介',
    'data-skin': 'online-hub.profile.bio',
  }) as HTMLInputElement
  const supUnitInput = h('input', {
    class: 'online-hub-input',
    type: 'text',
    placeholder: '助战角色／单元标识（例如 demo.hero）',
    'aria-label': '助战角色标识',
    'data-skin': 'online-hub.profile.support-unit',
  }) as HTMLInputElement
  const supLabelInput = h('input', {
    class: 'online-hub-input',
    type: 'text',
    placeholder: '助战槽位名称（可选）',
    'aria-label': '助战槽位名称',
    'data-skin': 'online-hub.profile.support-label',
  }) as HTMLInputElement
  const searchInput = h('input', {
    class: 'online-hub-input',
    type: 'text',
    placeholder: '输入玩家昵称或关键词搜索…',
    'aria-label': '搜索玩家',
    'data-skin': 'online-hub.social.search-input',
  }) as HTMLInputElement

  const setFeedback = (text: string, isError = false) => {
    feedbackText = text
    feedbackError = isError
    feedbackEl.textContent = text
    feedbackEl.classList.toggle('error', isError)
    feedbackEl.hidden = !text
  }

  const syncProfileInputs = () => {
    if (!myProfile) return
    if (!nameInput.value) nameInput.value = myProfile.displayName
    if (!bioInput.value && myProfile.bio) bioInput.value = myProfile.bio
    const first = myProfile.supports[0]
    if (first) {
      if (!supUnitInput.value) supUnitInput.value = first.unitId
      if (!supLabelInput.value && first.label) supLabelInput.value = first.label
    }
  }

  const loadLocalSnapshots = async (): Promise<boolean> => {
    const gen = ++snapshotGen
    const [routeSnap, sess, sched, mail, prof, friends] = await Promise.all([
      deps.online.activeRoute().catch(() => undefined),
      deps.online.session().catch(() => undefined),
      deps.online.liveops.schedule.status().catch(() => ({ events: [], announcements: [] })),
      deps.online.liveops.mail.list().catch(() => ({ total: 0, unreadCount: 0, unclaimedCount: 0, items: [] })),
      deps.online.social.profile.mine().catch(() => undefined),
      deps.online.social.friends.list().catch(() => ({ friends: [], incoming: [], outgoing: [], blocked: [] })),
    ])
    if (closed || gen !== snapshotGen) return false
    hasRoute = Boolean(routeSnap?.activeBaseUrl)
    authenticated = sess?.authenticated === true
    const nextAccountId = authenticated ? (sess?.accountId ?? prof?.accountId) : undefined
    // 任意认证状态切换（登出→登录、登录→登出、切换账号）均清理输入框草稿、搜索结果与旧反馈（M-8）
    if (authInitialized && (authenticated !== lastAuthenticated || (authenticated && lastAccountId !== nextAccountId))) {
      nameInput.value = ''
      bioInput.value = ''
      supUnitInput.value = ''
      supLabelInput.value = ''
      searchInput.value = ''
      searchResults = []
      setFeedback('', false)
    }
    authInitialized = true
    lastAuthenticated = authenticated
    lastAccountId = nextAccountId
    scheduleSnap = sched
    mailItems = mail.items
    mailUnread = mail.unreadCount
    mailUnclaimed = mail.unclaimedCount
    myProfile = prof
    friendsSnap = friends
    if (authenticated && myProfile) syncProfileInputs()
    return true
  }

  const runAction = async (label: string, task: () => Promise<void>) => {
    if (busy || closed) return
    busy = true
    setFeedback(`${label}…`, false)
    draw()
    try {
      await task()
      await loadLocalSnapshots()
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

  const drawTabs = () => {
    const tabBtn = (tab: OnlineHubTab, label: string) =>
      h(
        'button',
        {
          class: `online-hub-tab${activeTab === tab ? ' active' : ''}`,
          type: 'button',
          role: 'tab',
          'aria-selected': activeTab === tab ? 'true' : 'false',
          'data-skin': `online-hub.tab.${tab}`,
          onclick: () => {
            if (activeTab === tab) return
            activeTab = tab
            setFeedback('', false)
            draw()
          },
        },
        label,
      )
    replace(
      tabsRow,
      tabBtn('liveops', `活动与公告（${scheduleSnap.events.length}/${scheduleSnap.announcements.length}）`),
      tabBtn('mail', mailUnread > 0 ? `邮箱（${mailUnread} 未读）` : '邮箱'),
      tabBtn('social', `社交与名片（${friendsSnap.friends.length}）`),
    )
  }

  const drawLiveopsTab = () => {
    const syncHint = scheduleSnap.syncedAt ? ` · 最近同步：${formatTime(scheduleSnap.syncedAt) ?? ''}` : ''
    statusEl.textContent = hasRoute
      ? `活动（进行中 ${scheduleSnap.events.filter((e) => e.status === 'active').length} / 共 ${scheduleSnap.events.length}）· 公告 ${scheduleSnap.announcements.length} 条${syncHint}`
      : '当前未配置在线服务线路：单机剧情、内置章节、本机包导入与存读档均不受影响。'

    const toolbar = h(
      'div',
      { class: 'online-hub-toolbar' },
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: busy || !hasRoute,
          'data-skin': 'online-hub.button.refresh',
          onclick: () =>
            void runAction('刷新活动日程与公告', async () => {
              const snap = await deps.online.liveops.schedule.refresh()
              setFeedback(`已同步 ${snap.events.length} 项活动、${snap.announcements.length} 条公告`)
            }),
        },
        '刷新活动与公告',
      ),
    )

    const eventList = h(
      'ul',
      { class: 'online-hub-list' },
      ...(scheduleSnap.events.length
        ? scheduleSnap.events.map((ev) =>
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'online-hub.event.item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h('span', { class: 'online-hub-card-title' }, `${ev.title} · ${EVENT_STATUS_LABEL[ev.status] ?? ev.status}`),
                h(
                  'span',
                  { class: 'online-hub-card-meta' },
                  `${formatTime(ev.startAt) ?? ev.startAt} ~ ${formatTime(ev.endAt) ?? ev.endAt}`,
                ),
              ),
              ev.summary && h('p', { class: 'online-hub-card-body' }, ev.summary),
            ),
          )
        : [h('li', { class: 'online-hub-card', 'data-skin': 'online-hub.event.item' }, h('p', { class: 'online-hub-card-body' }, '暂无活动日程。'))]),
    )

    const annList = h(
      'ul',
      { class: 'online-hub-list' },
      ...(scheduleSnap.announcements.length
        ? scheduleSnap.announcements.map((a) =>
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'online-hub.announcement.item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h('span', { class: 'online-hub-card-title' }, `${a.pinned ? '[置顶] ' : ''}${a.title}${a.read ? '（已读）' : '（未读）'}`),
                h(
                  'button',
                  {
                    class: 'btn',
                    type: 'button',
                    disabled: busy || a.read,
                    'data-skin': 'online-hub.announcement.read',
                    onclick: () =>
                      void runAction('标记公告已读', async () => {
                        await deps.online.liveops.schedule.markAnnouncementRead(a.id)
                        setFeedback(`已标记公告「${a.title}」为已读`)
                      }),
                  },
                  a.read ? '已读' : '标已读',
                ),
              ),
              a.body && h('p', { class: 'online-hub-card-body' }, a.body),
            ),
          )
        : [h('li', { class: 'online-hub-card', 'data-skin': 'online-hub.announcement.item' }, h('p', { class: 'online-hub-card-body' }, '暂无公告。'))]),
    )

    replace(
      body,
      toolbar,
      h('h3', { class: 'online-hub-section-title' }, '限时活动'),
      eventList,
      h('h3', { class: 'online-hub-section-title' }, '运营公告'),
      annList,
    )
  }

  const drawMailTab = () => {
    if (!hasRoute || !authenticated) {
      statusEl.textContent = !hasRoute
        ? '当前未配置在线服务线路，请先在独立设置「下载线路」中配置在线线路。'
        : '尚未登录账号：请前往独立设置「账号」登录后查看并领取邮箱附件。'
    } else {
      statusEl.textContent = `收件箱共 ${mailItems.length} 封 · 未读 ${mailUnread} 封 · 待领附件 ${mailUnclaimed} 封（领取仅记录服务端确认回执，不直接改写单机 Save 存档）`
    }

    const toolbar = h(
      'div',
      { class: 'online-hub-toolbar' },
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: busy || !hasRoute || !authenticated,
          'data-skin': 'online-hub.button.refresh',
          onclick: () =>
            void runAction('拉取收件箱', async () => {
              const snap = await deps.online.liveops.mail.refresh()
              setFeedback(`已刷新收件箱：${snap.items.length} 封，未读 ${snap.unreadCount} 封`)
            }),
        },
        '刷新邮箱',
      ),
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          disabled: busy || !hasRoute || !authenticated || mailUnclaimed === 0,
          'data-skin': 'online-hub.mail.claim-all',
          onclick: () =>
            void runAction('一键领取邮件附件', async () => {
              const res = await deps.online.liveops.mail.claimAll()
              const receipt = res.serverReceiptId ? `（回执 ${res.serverReceiptId}）` : ''
              setFeedback(`已领取 ${res.claimedIds.length} 封邮件、共 ${res.attachments.length} 项附件${receipt}`)
              deps.addLog(`一键领取 ${res.claimedIds.length} 封邮件附件${receipt}`)
            }),
        },
        '一键领取',
      ),
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          disabled: busy || !hasRoute || !authenticated || mailItems.length === 0,
          'data-skin': 'online-hub.mail.delete-read',
          onclick: () =>
            void runAction('清理已读邮件', async () => {
              const snap = await deps.online.liveops.mail.deleteRead()
              setFeedback(`已清理已读且无未领附件邮件，剩余 ${snap.items.length} 封`)
            }),
        },
        '清理已读',
      ),
    )

    const list = h(
      'ul',
      { class: 'online-hub-list' },
      ...(mailItems.length
        ? mailItems.map((m) => {
            const attText = m.attachments.length
              ? `附件：${m.attachments.map((a) => `${a.label ?? a.itemId}×${a.amount}`).join('、')}${m.claimed ? '（已领取）' : '（待领取）'}`
              : '无附件'
            return h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'online-hub.mail.item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h('span', { class: 'online-hub-card-title' }, `${m.title}${m.read ? '' : ' [未读]'}`),
                h(
                  'div',
                  { class: 'online-hub-toolbar' },
                  h(
                    'button',
                    {
                      class: 'btn',
                      type: 'button',
                      disabled: busy || m.read,
                      'data-skin': 'online-hub.mail.read',
                      onclick: () =>
                        void runAction(`标记已读（${m.title}）`, async () => {
                          await deps.online.liveops.mail.markRead([m.mailId])
                          setFeedback(`已标记邮件「${m.title}」为已读`)
                        }),
                    },
                    m.read ? '已读' : '标已读',
                  ),
                  h(
                    'button',
                    {
                      class: 'btn primary',
                      type: 'button',
                      disabled: busy || m.claimed || m.attachments.length === 0,
                      'data-skin': 'online-hub.mail.claim',
                      onclick: () =>
                        void runAction(`领取附件（${m.title}）`, async () => {
                          const res = await deps.online.liveops.mail.claim(m.mailId)
                          const receipt = res.serverReceiptId ? ` · 回执 ${res.serverReceiptId}` : ''
                          setFeedback(`已领取「${m.title}」${res.attachments.length} 项附件${receipt}`)
                        }),
                    },
                    m.claimed ? '已领取' : '领取附件',
                  ),
                ),
              ),
              h('p', { class: 'online-hub-card-body' }, m.body || attText),
              h('span', { class: 'online-hub-card-meta' }, `${m.sender ? `发件人：${m.sender} · ` : ''}${attText}`),
            )
          })
        : [h('li', { class: 'online-hub-card', 'data-skin': 'online-hub.mail.item' }, h('p', { class: 'online-hub-card-body' }, authenticated ? '收件箱为空或尚未刷新。' : '登录后可查看服务端邮件。'))]),
    )

    replace(body, toolbar, list)
  }

  const drawSocialTab = () => {
    if (!hasRoute || !authenticated) {
      statusEl.textContent = !hasRoute
        ? '当前未配置在线服务线路，社交与公开名片功能仅在在线时启用。'
        : '尚未登录账号：请先在独立设置「账号」登录，再同步名片、助战与好友列表。'
    } else {
      statusEl.textContent = `当前账号：${myProfile?.displayName ?? myProfile?.accountId ?? '未同步'} · 好友 ${friendsSnap.friends.length} · 待处理申请 ${friendsSnap.incoming.length + friendsSnap.outgoing.length} · 黑名单 ${friendsSnap.blocked.length}`
    }

    const toolbar = h(
      'div',
      { class: 'online-hub-toolbar' },
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: busy || !hasRoute || !authenticated,
          'data-skin': 'online-hub.button.refresh',
          onclick: () =>
            void runAction('同步名片与好友列表', async () => {
              await Promise.all([
                deps.online.social.profile.refresh(),
                deps.online.social.friends.refresh(),
              ])
              setFeedback('已同步公开名片、助战编成与好友列表')
            }),
        },
        '同步社交状态',
      ),
    )

    const profileCard = h(
      'div',
      { class: 'online-hub-card', 'data-skin': 'online-hub.profile.card' },
      h('div', { class: 'online-hub-card-head' }, h('span', { class: 'online-hub-card-title' }, '本人公开名片与助战槽位 #0')),
      h(
        'div',
        { class: 'online-hub-form' },
        h('label', { class: 'online-hub-field' }, '公开昵称', nameInput),
        h('label', { class: 'online-hub-field' }, '个人简介', bioInput),
        h('label', { class: 'online-hub-field' }, '助战角色／单元标识', supUnitInput),
        h('label', { class: 'online-hub-field' }, '助战槽位标签', supLabelInput),
      ),
      h(
        'div',
        { class: 'online-hub-toolbar' },
        h(
          'button',
          {
            class: 'btn primary',
            type: 'button',
            disabled: busy || !hasRoute || !authenticated,
            'data-skin': 'online-hub.profile.save',
            onclick: () =>
              void runAction('保存公开名片与助战', async () => {
                const displayName = nameInput.value.trim()
                const bio = bioInput.value.trim()
                const supUnit = supUnitInput.value.trim()
                const supLabel = supLabelInput.value.trim()
                const supports = supUnit
                  ? [{ slotIndex: 0, unitId: supUnit, ...(supLabel ? { label: supLabel } : {}) }]
                  : undefined
                const next = await deps.online.social.profile.updateProfile({
                  ...(displayName ? { displayName } : {}),
                  bio,
                  ...(supports ? { supports } : {}),
                })
                setFeedback(`已更新名片：${next.displayName}（助战 ${next.supports.length} 槽）`)
              }),
          },
          '保存名片与助战',
        ),
      ),
    )

    const searchBar = h(
      'div',
      { class: 'online-hub-toolbar' },
      searchInput,
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          disabled: busy || !hasRoute || !authenticated,
          'data-skin': 'online-hub.social.search-btn',
          onclick: () =>
            void runAction('搜索玩家', async () => {
              const q = searchInput.value.trim()
              if (!q) {
                setFeedback('请输入搜索关键词', true)
                return
              }
              searchResults = await deps.online.social.friends.search(q)
              setFeedback(`找到 ${searchResults.length} 位玩家`)
            }),
        },
        '搜索玩家',
      ),
    )

    const searchList = searchResults.length
      ? h(
          'ul',
          { class: 'online-hub-list' },
          ...searchResults.map((p) =>
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'online-hub.social.search-item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h('span', { class: 'online-hub-card-title' }, `${p.displayName}（${p.accountId}）`),
                h(
                  'button',
                  {
                    class: 'btn primary',
                    type: 'button',
                    disabled: busy,
                    'data-skin': 'online-hub.social.request-send',
                    onclick: () =>
                      void runAction(`发送好友申请（${p.displayName}）`, async () => {
                        await deps.online.social.friends.sendRequest({ targetAccountId: p.accountId })
                        setFeedback(`已向 ${p.displayName} 发送好友申请`)
                      }),
                  },
                  '申请好友',
                ),
              ),
              p.bio && h('p', { class: 'online-hub-card-body' }, p.bio),
            ),
          ),
        )
      : undefined

    const allRequests = [...friendsSnap.incoming, ...friendsSnap.outgoing]
    const requestList = h(
      'ul',
      { class: 'online-hub-list' },
      ...(allRequests.length
        ? allRequests.map((req) =>
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'online-hub.social.request-item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h(
                  'span',
                  { class: 'online-hub-card-title' },
                  `${req.direction === 'incoming' ? '[收到]' : '[已发出]'} ${req.displayName}（${req.accountId}）`,
                ),
                h(
                  'div',
                  { class: 'online-hub-toolbar' },
                  ...(req.direction === 'incoming'
                    ? [
                        h(
                          'button',
                          {
                            class: 'btn primary',
                            type: 'button',
                            disabled: busy,
                            'data-skin': 'online-hub.social.request-accept',
                            onclick: () =>
                              void runAction('接受好友申请', async () => {
                                await deps.online.social.friends.respondRequest({ requestId: req.requestId, action: 'accept' })
                                setFeedback(`已通过 ${req.displayName} 的好友申请`)
                              }),
                          },
                          '接受',
                        ),
                        h(
                          'button',
                          {
                            class: 'btn',
                            type: 'button',
                            disabled: busy,
                            'data-skin': 'online-hub.social.request-reject',
                            onclick: () =>
                              void runAction('拒绝好友申请', async () => {
                                await deps.online.social.friends.respondRequest({ requestId: req.requestId, action: 'reject' })
                                setFeedback(`已拒绝 ${req.displayName} 的好友申请`)
                              }),
                          },
                          '拒绝',
                        ),
                      ]
                    : [
                        h(
                          'button',
                          {
                            class: 'btn',
                            type: 'button',
                            disabled: busy,
                            'data-skin': 'online-hub.social.request-cancel',
                            onclick: () =>
                              void runAction('撤回好友申请', async () => {
                                await deps.online.social.friends.respondRequest({ requestId: req.requestId, action: 'cancel' })
                                setFeedback(`已撤回对 ${req.displayName} 的申请`)
                              }),
                          },
                          '撤回',
                        ),
                      ]),
                ),
              ),
              req.message && h('p', { class: 'online-hub-card-body' }, req.message),
            ),
          )
        : [h('li', { class: 'online-hub-card', 'data-skin': 'online-hub.social.request-item' }, h('p', { class: 'online-hub-card-body' }, '暂无待处理好友申请。'))]),
    )

    const friendList = h(
      'ul',
      { class: 'online-hub-list' },
      ...(friendsSnap.friends.length
        ? friendsSnap.friends.map((f) =>
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'online-hub.social.friend-item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h('span', { class: 'online-hub-card-title' }, `${f.displayName}（${f.accountId}）`),
                h(
                  'div',
                  { class: 'online-hub-toolbar' },
                  h(
                    'button',
                    {
                      class: 'btn',
                      type: 'button',
                      disabled: busy,
                      'data-skin': 'online-hub.social.friend-remove',
                      onclick: () =>
                        void runAction(`移除好友（${f.displayName}）`, async () => {
                          await deps.online.social.friends.removeFriend(f.accountId)
                          setFeedback(`已移除好友 ${f.displayName}`)
                        }),
                    },
                    '移除',
                  ),
                  h(
                    'button',
                    {
                      class: 'btn danger',
                      type: 'button',
                      disabled: busy,
                      'data-skin': 'online-hub.social.friend-block',
                      onclick: () =>
                        void runAction(`拉黑玩家（${f.displayName}）`, async () => {
                          await deps.online.social.friends.block({ targetAccountId: f.accountId })
                          setFeedback(`已拉黑 ${f.displayName}`)
                        }),
                    },
                    '拉黑',
                  ),
                ),
              ),
              h(
                'span',
                { class: 'online-hub-card-meta' },
                f.supports.length ? `助战：${f.supports.map((s) => s.label ?? s.unitId).join(' / ')}` : '暂无公开助战槽位',
              ),
            ),
          )
        : [h('li', { class: 'online-hub-card', 'data-skin': 'online-hub.social.friend-item' }, h('p', { class: 'online-hub-card-body' }, '暂无好友。'))]),
    )

    const blockedList = h(
      'ul',
      { class: 'online-hub-list' },
      ...(friendsSnap.blocked.length
        ? friendsSnap.blocked.map((b) =>
            h(
              'li',
              { class: 'online-hub-card', 'data-skin': 'online-hub.social.blocked-item' },
              h(
                'div',
                { class: 'online-hub-card-head' },
                h('span', { class: 'online-hub-card-title' }, `${b.displayName ?? b.accountId}（${b.accountId}）`),
                h(
                  'button',
                  {
                    class: 'btn',
                    type: 'button',
                    disabled: busy,
                    'data-skin': 'online-hub.social.unblock',
                    onclick: () =>
                      void runAction('解除拉黑', async () => {
                        await deps.online.social.friends.unblock(b.accountId)
                        setFeedback(`已解除对 ${b.displayName ?? b.accountId} 的拉黑`)
                      }),
                  },
                  '解除拉黑',
                ),
              ),
            ),
          )
        : [h('li', { class: 'online-hub-card', 'data-skin': 'online-hub.social.blocked-item' }, h('p', { class: 'online-hub-card-body' }, '黑名单为空。'))]),
    )

    replace(
      body,
      toolbar,
      profileCard,
      h('h3', { class: 'online-hub-section-title' }, '查找玩家'),
      searchBar,
      ...(searchList ? [searchList] : []),
      h('h3', { class: 'online-hub-section-title' }, '好友申请'),
      requestList,
      h('h3', { class: 'online-hub-section-title' }, '好友列表'),
      friendList,
      h('h3', { class: 'online-hub-section-title' }, '黑名单'),
      blockedList,
    )
  }

  const draw = () => {
    drawTabs()
    feedbackEl.textContent = feedbackText
    feedbackEl.classList.toggle('error', feedbackError)
    feedbackEl.hidden = !feedbackText
    if (activeTab === 'liveops') drawLiveopsTab()
    else if (activeTab === 'mail') drawMailTab()
    else drawSocialTab()
  }

  await loadLocalSnapshots()
  if (deps.shouldOpen && !deps.shouldOpen()) return
  draw()
  const unsub = deps.online.subscribe(() => {
    if (closed) return
    void loadLocalSnapshots().then((applied) => {
      if (applied && !closed) draw()
    })
  })

  deps.openModal(
    '在线中心（活动 · 邮箱 · 社交）',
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
      className: 'online-hub-dialog',
      onClose: () => {
        closed = true
        unsub()
      },
    },
  )
}
