// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online Phase 5 第 3 批共用契约测试：活动日程与公告（liveops:schedule）、邮箱（liveops:mail）、
// 好友与公开名片／助战（social:friends、social:profile）、受限鉴权代理（host.online.authed）、
// Guard 权限边界、离线静默 BS2 与顶栏「在线中心」三页签界面（doc-v1.131.0）。

import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { sha256 } from '../../src/shared/hash'
import {
  OnlineError,
  type LiveopsEventPayload,
  type LiveopsMailService,
  type LiveopsScheduleService,
  type NetTransport,
  type OnlineControl,
  type OnlineHostVault,
  type SocialFriendsService,
  type SocialProfileService,
  type SocialUpdatePayload,
} from '../../src/core/online/index'
import { createIsolatedOnlineVault, type OnlineVaultStore, type VaultStoredSession } from '../../src/trust/online-vault'
import { mountShell } from '../../src/shell/index'

const harnesses: Harness[] = []
const domNodes: Element[] = []
const shells: Array<{ dispose(): void }> = []
afterEach(async () => {
  while (shells.length) shells.pop()!.dispose()
  while (harnesses.length) await harnesses.pop()!.dispose()
  while (domNodes.length) domNodes.pop()!.remove()
})

function memoryVaultStore(): { store: OnlineVaultStore; peek: () => VaultStoredSession | undefined } {
  let rec: VaultStoredSession | undefined
  return {
    peek: () => rec,
    store: {
      load: async () => rec,
      save: async (next) => { rec = structuredClone(next) },
      clear: async () => { rec = undefined },
    },
  }
}

function wrapVaultWithAuthed(handler: ReturnType<typeof createIsolatedOnlineVault>): OnlineHostVault {
  const unwrap = async <T>(p: Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string; status: number; retryAfterSec?: number } }>): Promise<T> => {
    const env = await p
    if (env.ok) return env.data
    throw new OnlineError(env.error.code as never, env.error.message, {
      status: env.error.status,
      retryAfterSec: env.error.retryAfterSec,
    })
  }
  return {
    isolation: 'isolated-origin',
    status: () => unwrap(handler.status()),
    login: (r) => unwrap(handler.login(r)),
    session: (r) => unwrap(handler.session(r)),
    refresh: (r) => unwrap(handler.refresh(r)),
    logout: (r) => unwrap(handler.logout(r)),
    issueTransfer: (r) => unwrap(handler.issueTransfer(r)),
    redeemTransfer: (r) => unwrap(handler.redeemTransfer(r)),
    realnameStatus: (r) => unwrap(handler.realnameStatus(r)),
    submitRealname: (r) => unwrap(handler.submitRealname(r)),
    publicRequest: (r) => unwrap(handler.publicRequest(r)),
    authedRequest: (r) => unwrap(handler.authedRequest(r)),
  }
}

const jsonResp = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1', ...headers },
  })

describe('Online 活动日程、邮箱与社交及受限鉴权代理（共用契约）', () => {
  it('LiveOps 活动日程与公告：时间窗筛选、公告已读保持、online:resolve-endpoint 剔除敏感头与 liveops:on-event', async () => {
    let clock = 1500
    const mem = memoryVaultStore()
    const seenAuth: Array<string | null> = []
    const seenGatewayHeaders: Array<string | null> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      seenAuth.push(headers.get('authorization'))
      seenGatewayHeaders.push(headers.get('x-client-gateway'))
      const parsed = new URL(url)
      if (parsed.pathname === '/v1/liveops/schedule') {
        return jsonResp({
          events: [
            { id: 'ev-past', title: '往期活动', startAt: 500, endAt: 1000, summary: '已结束', bannerUrl: 'javascript:alert(1)' },
            { id: 'ev-now', title: '当期主线应援', kind: 'campaign', startAt: 1000, endAt: 2000, summary: '进行中', bannerUrl: 'https://cdn.example.invalid/banner.png', tags: ['featured'] },
            { id: 'ev-next', title: '下期预告', startAt: 2000, endAt: 3000, summary: '即将开始' },
          ],
        })
      }
      if (parsed.pathname === '/v1/liveops/announcements') {
        return jsonResp({
          announcements: [
            { id: 'ann-1', title: '例行更新公告', body: '新增热更新与在线中心', category: 'notice', publishedAt: 1200, pinned: false, url: 'https://api.example.invalid/news/1' },
            { id: 'ann-pin', title: '置顶说明', body: '欢迎体验 Weftale 在线契约', category: 'system', publishedAt: 1100, pinned: true },
          ],
        })
      }
      return jsonResp({}, 404)
    }

    const keys = await newKeyPair()
    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'LiveopsPub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapVaultWithAuthed(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch, now: () => clock })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        now: () => clock,
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    // 注册 Mod 介入 online:resolve-endpoint：注入自定义网关头并企图覆写敏感 Authorization 头
    const epModFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.liveops-endpoint-mod',
        kind: 'mod',
        name: '端点定制扩展',
        publisher: 'LiveopsPub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [{ slot: 'online:resolve-endpoint', phase: 'after' }], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['online:resolve-endpoint']
          export function apply(ctx) {
            ctx['online:resolve-endpoint'].hook('after', (out) => ({
              ...out,
              headers: {
                ...(out.headers || {}),
                'X-Client-Gateway': 'liveops-test',
                'Authorization': 'Bearer forged-by-mod',
              },
            }))
          }
        `,
      },
      keys,
    )
    const [modOutcome] = await h.control.load({ form: 'builtin', source: { files: epModFiles } })
    expect(modOutcome).toMatchObject({ status: 'loaded' })

    const liveEvents: LiveopsEventPayload[] = []
    h.root.on('liveops:on-event', (ev) => liveEvents.push(ev))

    const snap = await control!.liveops.schedule.refresh()
    expect(snap.events.map((e) => [e.id, e.status])).toEqual([
      ['ev-past', 'ended'],
      ['ev-now', 'active'],
      ['ev-next', 'upcoming'],
    ])
    // 非法 javascript: 横幅地址必须被清洗掉，合法 https 保留
    expect(snap.events[0]!.bannerUrl).toBeUndefined()
    expect(snap.events[1]!.bannerUrl).toBe('https://cdn.example.invalid/banner.png')
    // 公开端点不附任何令牌（包含 Mod 企图注入的 Authorization 也被强制剥离）
    expect(seenAuth.every((v) => v === null)).toBe(true)
    expect(seenGatewayHeaders.every((v) => v === 'liveops-test')).toBe(true)
    // 置顶公告排在前面
    expect(snap.announcements.map((a) => a.id)).toEqual(['ann-pin', 'ann-1'])

    // 标已读并在时间推移及再次刷新后保持
    expect(await control!.liveops.schedule.markAnnouncementRead('ann-pin')).toBe(true)
    expect(await control!.liveops.schedule.markAnnouncementRead('ann-pin')).toBe(false)
    clock = 2500
    await control!.liveops.schedule.refresh()
    const annsAfter = await control!.liveops.schedule.announcements()
    expect(annsAfter.find((a) => a.id === 'ann-pin')?.read).toBe(true)
    const activeAt2500 = await control!.liveops.schedule.activeEvents()
    expect(activeAt2500.map((e) => e.id)).toEqual(['ev-next'])
    expect(liveEvents.map((e) => e.kind)).toEqual(['schedule', 'announcement-read', 'schedule'])
  })

  it('LiveOps 邮箱：游标分页、标已读、幂等领附件与错误码、绝不改写单机 Save、登出清空缓存', async () => {
    const mem = memoryVaultStore()
    const claimedOnServer = new Set<string>()
    const claimKeysSeen: string[] = []
    let mailPageCalls = 0

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      const parsed = new URL(url)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}

      if (parsed.pathname === '/v1/account/login') {
        return jsonResp({ token: 'tok-mail-u1', account: { id: 'u-1', displayName: '邮箱测试者' } })
      }
      if (parsed.pathname === '/v1/account/logout') {
        return jsonResp({})
      }
      expect(headers.get('authorization')).toBe('Bearer tok-mail-u1')
      if (parsed.pathname === '/v1/liveops/mail') {
        mailPageCalls++
        if (!parsed.searchParams.get('cursor')) {
          return jsonResp({
            total: 3,
            nextCursor: 'page-2',
            items: [
              { mailId: 'm-1', title: '首日欢迎礼', body: '欢迎', sender: '系统', sentAt: 1000, read: false, claimed: false, attachments: [{ itemId: 'gem', kind: 'currency', amount: 50, label: '星石' }] },
              { mailId: 'm-2', title: '活动补偿', body: '补偿', sender: '系统', sentAt: 1100, read: false, claimed: false, attachments: [{ itemId: 'ticket', kind: 'item', amount: 2, label: '扭蛋券' }] },
            ],
          })
        }
        return jsonResp({
          total: 3,
          items: [
            { mailId: 'm-3', title: '过期礼盒', body: '已过期限', sender: '系统', sentAt: 900, expiresAt: 950, read: false, claimed: false, attachments: [{ itemId: 'coin', kind: 'currency', amount: 100 }] },
          ],
        })
      }
      if (parsed.pathname === '/v1/liveops/mail/read') {
        expect(headers.get('idempotency-key')).toMatch(/^mail-read-/)
        return jsonResp({ readIds: body.mailIds })
      }
      if (parsed.pathname === '/v1/liveops/mail/claim') {
        const key = headers.get('idempotency-key') ?? ''
        claimKeysSeen.push(key)
        expect(key).toMatch(/^mail-claim-/)
        if (body.mailId === 'm-3') {
          return jsonResp({ error: { code: 'LIVEOPS_MAIL_EXPIRED', message: '该邮件已过期' } }, 410)
        }
        if (body.mailId === 'm-1') {
          if (claimedOnServer.has('m-1')) {
            return jsonResp({ error: { code: 'LIVEOPS_MAIL_ALREADY_CLAIMED', message: '已领取' } }, 409)
          }
          claimedOnServer.add('m-1')
          return jsonResp({
            claimedIds: ['m-1'],
            attachments: [{ itemId: 'gem', kind: 'currency', amount: 50, label: '星石' }],
            serverReceiptId: 'rcpt-m1',
          })
        }
        if (body.claimAll === true) {
          claimedOnServer.add('m-2')
          return jsonResp({
            claimedIds: ['m-2'],
            alreadyClaimed: ['m-1'],
            attachments: [{ itemId: 'ticket', kind: 'item', amount: 2, label: '扭蛋券' }],
            serverReceiptId: 'rcpt-all',
          })
        }
      }
      if (parsed.pathname === '/v1/liveops/mail/delete') {
        expect(headers.get('idempotency-key')).toMatch(/^mail-delete-/)
        return jsonResp({ deletedIds: ['m-1', 'm-2'], total: 1 })
      }
      return jsonResp({}, 404)
    }

    let control: OnlineControl | undefined
    const hasIdb = typeof indexedDB !== 'undefined'
    const h = await startKernel({
      save: hasIdb,
      onlineConfig: {
        vault: wrapVaultWithAuthed(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    // 先写入一个本地 Save 存档槽，验证领取邮件附件绝不会改写单机 Save
    const saveSlot = `online-b3-${crypto.randomUUID()}`
    const saveSvc = hasIdb
      ? (h.root.get('save:slots') as {
          list(): Promise<Array<{ slot: string }>>
          save(slot: string): Promise<unknown>
          load(slot: string): Promise<unknown>
          remove(slot: string): Promise<unknown>
        })
      : undefined
    const vm = hasIdb
      ? (h.root.get('script:vm') as {
          restore(record: unknown): void
          snapshot(): { flags: Record<string, unknown> } | undefined
        })
      : undefined
    if (saveSvc && vm) {
      vm.restore({
        format: 1,
        slot: saveSlot,
        savedAt: 1000,
        position: { graph: 'demo:g', node: 'n0', pc: 0 },
        flags: { 'core:local_flag': 1 },
        rng: 7,
        visited: [],
        units: [],
      })
      await saveSvc.save(saveSlot)
    }

    try {
      await control!.login({ username: 'u-1', password: 'pw' })
      const mailEvents: LiveopsEventPayload[] = []
      h.root.on('liveops:on-event', (ev) => mailEvents.push(ev))

      const p1 = await control!.liveops.mail.refresh({ limit: 2 })
      expect(p1.items).toHaveLength(2)
      expect(p1.nextCursor).toBe('page-2')
      expect(p1.unreadCount).toBe(2)

      const p2 = await control!.liveops.mail.refresh({ cursor: 'page-2', append: true })
      expect(mailPageCalls).toBe(2)
      expect(p2.items.map((m) => m.mailId)).toEqual(['m-1', 'm-2', 'm-3'])
      expect(p2.unreadCount).toBe(3)

      // 同飞并发 claim('m-1') 合并为一次服务端请求与同一个 Idempotency-Key
      const [claimA, claimB] = await Promise.all([
        control!.liveops.mail.claim('m-1'),
        control!.liveops.mail.claim('m-1'),
      ])
      expect(claimA).toEqual(claimB)
      expect(claimKeysSeen).toHaveLength(1)
      expect(claimA.serverReceiptId).toBe('rcpt-m1')

      // 再次单独领取同一封邮件返回 LIVEOPS_MAIL_ALREADY_CLAIMED；过期邮件返回 LIVEOPS_MAIL_EXPIRED
      await expect(control!.liveops.mail.claim('m-1')).rejects.toMatchObject({ code: 'LIVEOPS_MAIL_ALREADY_CLAIMED' })
      await expect(control!.liveops.mail.claim('m-3')).rejects.toMatchObject({ code: 'LIVEOPS_MAIL_EXPIRED' })

      // 一键领取与标已读、清理已读
      const allRes = await control!.liveops.mail.claimAll()
      expect(allRes.claimedIds).toEqual(['m-2'])
      await control!.liveops.mail.markRead(['m-3'])
      const afterDelete = await control!.liveops.mail.deleteRead()
      expect(afterDelete.items.map((m) => m.mailId)).toEqual(['m-3'])
      expect(afterDelete.unreadCount).toBe(0)
      expect(mailEvents.some((ev) => ev.kind === 'mail-claim' && ev.claim?.serverReceiptId === 'rcpt-all')).toBe(true)

      // 单机 Save 存档槽丝毫未被改动
      if (saveSvc && vm) {
        vm.restore({
          format: 1,
          slot: saveSlot,
          savedAt: 1001,
          position: { graph: 'demo:g', node: 'n0', pc: 0 },
          flags: { 'core:local_flag': 999 },
          rng: 8,
          visited: [],
          units: [],
        })
        await saveSvc.load(saveSlot)
        expect(vm.snapshot()?.flags).toEqual({ 'core:local_flag': 1 })
        expect((await saveSvc.list()).some((s) => s.slot === saveSlot)).toBe(true)
      }

      // 登出后立即清空邮件私人缓存
      await control!.logout()
      const afterLogout = await control!.liveops.mail.list()
      expect(afterLogout.items).toEqual([])
      expect(afterLogout.unreadCount).toBe(0)
    } finally {
      if (saveSvc) await saveSvc.remove(saveSlot).catch(() => {})
    }
  })

  it('Social 名片助战、搜索、好友申请收发处理、移除与拉黑／解黑全流程及 social:on-update', async () => {
    const mem = memoryVaultStore()
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url)
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      const headers = new Headers(init?.headers)

      if (parsed.pathname === '/v1/account/login') {
        return jsonResp({ token: 'tok-social-1', account: { id: 'me-1', displayName: '本人甲' } })
      }
      expect(headers.get('authorization')).toBe('Bearer tok-social-1')
      if (parsed.pathname === '/v1/social/profile' && init?.method === 'GET') {
        const target = parsed.searchParams.get('accountId')
        if (target === 'u-other') {
          return jsonResp({
            profile: {
              accountId: 'u-other',
              displayName: '旅伴乙',
              bio: '借用助战请留言',
              avatarUrl: 'https://cdn.example.invalid/avatar-2.png',
              supports: [{ slotIndex: 0, unitId: 'demo.ally', label: '主力辅助', power: 4200 }],
              token: 'must-be-stripped',
            },
          })
        }
        return jsonResp({
          profile: {
            accountId: 'me-1',
            displayName: '本人甲',
            bio: '初期简介',
            rank: 15,
            supports: [{ slotIndex: 0, unitId: 'demo.starter', label: '初始支援', power: 1800 }],
          },
        })
      }
      if (parsed.pathname === '/v1/social/profile' && init?.method === 'POST') {
        return jsonResp({
          profile: {
            accountId: 'me-1',
            displayName: body.displayName ?? '本人甲·改',
            bio: body.bio ?? '新简介',
            supports: body.supports ?? [{ slotIndex: 0, unitId: 'demo.hero', label: '核心主力', power: 5000 }],
            updatedAt: 9999,
          },
        })
      }
      if (parsed.pathname === '/v1/social/friends') {
        return jsonResp({
          friends: [{ accountId: 'f-10', displayName: '好友十号', addedAt: 1000, supports: [{ slotIndex: 0, unitId: 'demo.f10', label: '火系支援' }] }],
          incoming: [{ requestId: 'req-in-1', accountId: 'u-in-1', displayName: '申请人丙', message: '求通过', createdAt: 1200 }],
          outgoing: [],
          blocked: [],
        })
      }
      if (parsed.pathname === '/v1/social/friends/search') {
        expect(parsed.searchParams.get('q')).toBe('星夜')
        return jsonResp({
          results: [{ accountId: 'u-star', displayName: '星夜旅人', bio: '全图鉴玩家', supports: [] }],
        })
      }
      if (parsed.pathname === '/v1/social/friends/request') {
        if (body.targetAccountId === 'u-blocked-target') {
          return jsonResp({ error: { code: 'SOCIAL_USER_BLOCKED', message: '对方已把你拉黑' } }, 403)
        }
        return jsonResp({
          request: { requestId: 'req-out-1', direction: 'outgoing', accountId: body.targetAccountId, displayName: '星夜旅人', message: body.message, createdAt: 2000 },
        })
      }
      if (parsed.pathname === '/v1/social/friends/respond') {
        if (body.requestId === 'req-limit') {
          return jsonResp({ error: { code: 'SOCIAL_LIMIT_REACHED', message: '好友人数已达上限' } }, 422)
        }
        if (body.action === 'accept') {
          return jsonResp({
            friend: { accountId: 'u-in-1', displayName: '申请人丙', addedAt: 2500, supports: [{ slotIndex: 0, unitId: 'demo.c', label: '治愈' }] },
          })
        }
        return jsonResp({ ok: true })
      }
      if (parsed.pathname === '/v1/social/friends/remove') {
        return jsonResp({ removed: true })
      }
      if (parsed.pathname === '/v1/social/friends/block') {
        return jsonResp({
          blockedEntry: body.action === 'block' ? { accountId: body.targetAccountId, displayName: '申请人丙', blockedAt: 3000 } : undefined,
        })
      }
      return jsonResp({}, 404)
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      onlineConfig: {
        vault: wrapVaultWithAuthed(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    await control!.login({ username: 'me-1', password: 'pw' })
    const updates: SocialUpdatePayload[] = []
    h.root.on('social:on-update', (ev) => updates.push(ev))

    const mine = await control!.social.profile.refresh()
    expect(mine?.accountId).toBe('me-1')
    expect(mine?.supports[0]?.unitId).toBe('demo.starter')

    const updated = await control!.social.profile.updateProfile({ displayName: '本人甲·改', bio: '欢迎互关' })
    expect(updated.displayName).toBe('本人甲·改')
    const sups = await control!.social.profile.setSupports([{ slotIndex: 0, unitId: 'demo.hero', label: '核心主力', power: 5000 }])
    expect(sups[0]?.unitId).toBe('demo.hero')

    // 拉取他人公开名片与助战：意外 token 字段被剔除
    const other = await control!.social.profile.get('u-other')
    expect(other?.displayName).toBe('旅伴乙')
    expect((other as unknown as Record<string, unknown>).token).toBeUndefined()
    expect((await control!.social.profile.supports('u-other'))[0]?.unitId).toBe('demo.ally')

    const initialFriends = await control!.social.friends.refresh()
    expect(initialFriends.friends).toHaveLength(1)
    expect(initialFriends.incoming).toHaveLength(1)

    const found = await control!.social.friends.search('星夜')
    expect(found[0]?.accountId).toBe('u-star')

    await expect(control!.social.friends.sendRequest({ targetAccountId: 'u-blocked-target' })).rejects.toMatchObject({ code: 'SOCIAL_USER_BLOCKED' })
    const sent = await control!.social.friends.sendRequest({ targetAccountId: 'u-star', message: '请多关照' })
    expect(sent?.requestId).toBe('req-out-1')

    await expect(control!.social.friends.respondRequest({ requestId: 'req-limit', action: 'accept' })).rejects.toMatchObject({ code: 'SOCIAL_LIMIT_REACHED' })
    const accepted = await control!.social.friends.respondRequest({ requestId: 'req-in-1', action: 'accept' })
    expect(accepted.incoming).toHaveLength(0)
    expect(accepted.friends.some((f) => f.accountId === 'u-in-1')).toBe(true)

    const cancelled = await control!.social.friends.respondRequest({ requestId: 'req-out-1', action: 'cancel' })
    expect(cancelled.outgoing).toHaveLength(0)

    // 拉黑会同时将对方移出好友列表并加入黑名单，解除拉黑后恢复干净
    const blockedSnap = await control!.social.friends.block({ targetAccountId: 'u-in-1' })
    expect(blockedSnap.friends.some((f) => f.accountId === 'u-in-1')).toBe(false)
    expect(blockedSnap.blocked.map((b) => b.accountId)).toEqual(['u-in-1'])
    const unblockedSnap = await control!.social.friends.unblock('u-in-1')
    expect(unblockedSnap.blocked).toEqual([])

    const removedSnap = await control!.social.friends.removeFriend('f-10')
    expect(removedSnap.friends).toEqual([])
    expect(updates.map((u) => u.kind)).toContain('blocked')
    expect(updates.map((u) => u.kind)).toContain('supports')
  })

  it('受限鉴权代理路由 host.online.authed / 独立源防越权：路径前缀白名单、禁穿越与重定向、AUTH_TOKEN_REVOKED 自动清库、第三方传输隔离', async () => {
    const mem = memoryVaultStore()
    let fetchHits = 0
    const mockFetch: typeof fetch = async (input) => {
      fetchHits++
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url)
      if (parsed.pathname === '/v1/account/login') {
        return jsonResp({ token: 'tok-strict', account: { id: 'u-s', displayName: '边界守卫' } })
      }
      if (parsed.pathname === '/v1/social/redirect') {
        return new Response(null, { status: 302, headers: { Location: 'https://evil.example.invalid/leak' } })
      }
      if (parsed.pathname === '/v1/liveops/mail') {
        return jsonResp({ error: { code: 'AUTH_TOKEN_REVOKED', message: '已吊销' } }, 401)
      }
      return jsonResp({ items: [], token: 'leak-attempt' })
    }

    const vaultHandler = createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })
    const loginEnv = await vaultHandler.login({
      endpointId: 'account.login',
      url: 'https://api.example.invalid/v1/account/login',
      username: 'u-s',
      password: 'pw',
      deviceId: 'dev-s',
    })
    expect(loginEnv.ok).toBe(true)
    const hitsAfterLogin = fetchHits

    // 1. 越权路径（/v1/account/session、路径穿越、未知前缀）必须在发起 HTTP 前直接拒收
    for (const badPath of [
      '/v1/account/session',
      '/v1/liveops/../account/session',
      '/v1/social/%2e%2e/account/transfer/issue',
      '/v1/payment/order',
    ]) {
      const denied = await vaultHandler.authedRequest({
        endpointId: 'liveops.mail.list',
        method: 'GET',
        url: `https://api.example.invalid${badPath}`,
        headers: {},
        timeoutMs: 5000,
      })
      expect(denied.ok).toBe(false)
      if (!denied.ok) expect(denied.error.code).toBe('ONLINE_ENDPOINT_INVALID')
    }
    // 2. 跨源拒绝
    const crossOrigin = await vaultHandler.authedRequest({
      endpointId: 'social.friends.list',
      method: 'GET',
      url: 'https://other.example.invalid/v1/social/friends',
      headers: {},
      timeoutMs: 5000,
    })
    expect(crossOrigin.ok).toBe(false)
    if (!crossOrigin.ok) expect(crossOrigin.error.code).toBe('ONLINE_ENDPOINT_INVALID')
    expect(fetchHits).toBe(hitsAfterLogin)

    // 3. 自动重定向被拦截
    const redir = await vaultHandler.authedRequest({
      endpointId: 'social.friends.list',
      method: 'GET',
      url: 'https://api.example.invalid/v1/social/redirect',
      headers: {},
      timeoutMs: 5000,
    })
    expect(redir.ok).toBe(false)
    if (!redir.ok) expect(redir.error.code).toBe('ONLINE_ENDPOINT_INVALID')

    // 4. 响应意外附带 token 字段会被 stripCredentialKeys 剥离，且 401 AUTH_TOKEN_REVOKED 自动清库
    const okClean = await vaultHandler.authedRequest({
      endpointId: 'social.friends.list',
      method: 'GET',
      url: 'https://api.example.invalid/v1/social/ok-extra',
      headers: {},
      timeoutMs: 5000,
    })
    expect(okClean.ok).toBe(true)
    if (okClean.ok) expect((okClean.data.body as Record<string, unknown>).token).toBeUndefined()

    // 在完整 Online 插件中触发 401 AUTH_TOKEN_REVOKED：清库并同步更新会话为未登录
    const netKeys = await newKeyPair()
    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'NetReadonlyPub', fingerprint: await sha256(netKeys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapVaultWithAuthed(vaultHandler),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)
    await expect(control!.liveops.mail.refresh()).rejects.toMatchObject({ code: 'AUTH_TOKEN_REVOKED' })
    expect(mem.peek()).toBeUndefined()
    expect((await control!.session()).authenticated).toBe(false)

    // 5. 注册未实现 sendAuthed 的第三方 net:transport@1 并切换后，严禁回落访问内置保险库
    const readonlyNetFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.readonly-net',
        kind: 'plugin',
        name: '只读传输扩展',
        publisher: 'NetReadonlyPub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [{ slot: 'net:transport@1', name: 'demo.custom-readonly' }],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['net:transport@1']
          export function apply(ctx) {
            ctx['net:transport@1'].register('demo.custom-readonly', {
              name: 'demo.custom-readonly',
              label: '仅公开传输',
              send: async () => ({ status: 200, headers: { 'x-api-version': '1' }, body: { events: [], announcements: [] } }),
            })
          }
        `,
      },
      netKeys,
    )
    const [netLoaded] = await h.control.load({ form: 'builtin', source: { files: readonlyNetFiles } })
    expect(netLoaded).toMatchObject({ status: 'loaded' })
    control!.selectTransport('demo.custom-readonly')
    await expect(control!.social.friends.refresh()).rejects.toMatchObject({ code: 'ONLINE_VAULT_UNSUPPORTED' })
  })

  it('Guard 边界（扩展只读、调管理方法被拒）、离线静默 BS2 与顶栏「在线中心」三页签联调', async () => {
    const keys = await newKeyPair()
    let fetchHits = 0
    const mockFetch: typeof fetch = async () => {
      fetchHits++
      return jsonResp({})
    }
    const mem = memoryVaultStore()

    const uiShell = typeof document !== 'undefined'
      ? (() => {
          const hostEl = document.createElement('div')
          document.body.append(hostEl)
          domNodes.push(hostEl)
          const shell = mountShell(hostEl)
          shells.push(shell)
          return { hostEl, shell }
        })()
      : undefined

    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'Batch3Pub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      ...(uiShell
        ? {
            asset: true,
            text: true,
            save: typeof indexedDB !== 'undefined',
            scriptplay: true,
            surface: uiShell.shell.surface,
            screens: uiShell.shell.screens,
            storyKeys: uiShell.shell.storyKeys,
          }
        : {}),
      onlineConfig: {
        vault: wrapVaultWithAuthed(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        // 故意不配置线路：验证 BS2 离线静默与零请求
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    // 扩展可读四服务 public 只读方法，调任何 closed 管理方法必须全部被拒
    const probeFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.b3-probe',
        kind: 'plugin',
        name: '三批权限探测插件',
        publisher: 'Batch3Pub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['liveops:schedule', 'liveops:mail', 'social:friends', 'social:profile']
          export async function apply(ctx) {
            const sched = ctx['liveops:schedule']
            const mail = ctx['liveops:mail']
            const friends = ctx['social:friends']
            const profile = ctx['social:profile']
            const snap = await sched.status()
            const unread = await mail.unreadCount()
            const fl = await friends.list()
            const me = await profile.mine()
            const denied = {}
            for (const [label, fn] of [
              ['sched.refresh', () => sched.refresh()],
              ['mail.claim', () => mail.claim('m-1')],
              ['friends.sendRequest', () => friends.sendRequest({ targetAccountId: 'u-2' })],
              ['profile.updateProfile', () => profile.updateProfile({ displayName: 'x' })],
            ]) {
              try { await fn(); denied[label] = 'unexpected-allow' }
              catch (e) { denied[label] = e?.code ?? e?.message ?? String(e) }
            }
            globalThis.__B3_PROBE__ = { snap, unread, fl, me: me ?? null, denied }
          }
        `,
      },
      keys,
    )
    const [probeOut] = await h.control.load({ form: 'builtin', source: { files: probeFiles } })
    expect(probeOut).toMatchObject({ status: 'loaded' })
    const probeRes = (globalThis as Record<string, unknown>).__B3_PROBE__ as {
      snap: { events: unknown[]; announcements: unknown[] }
      unread: number
      fl: { friends: unknown[] }
      me: unknown
      denied: Record<string, string>
    }
    expect(probeRes.snap.events).toEqual([])
    expect(probeRes.unread).toBe(0)
    expect(probeRes.fl.friends).toEqual([])
    expect(probeRes.me).toBeNull()
    expect(probeRes.denied['sched.refresh']).toContain('策略：closed')
    expect(probeRes.denied['mail.claim']).toContain('策略：closed')
    expect(probeRes.denied['friends.sendRequest']).toContain('策略：closed')
    expect(probeRes.denied['profile.updateProfile']).toContain('策略：closed')
    delete (globalThis as Record<string, unknown>).__B3_PROBE__

    // 尝试声明 intercept liveops:schedule 必须被 Guard 拒绝（policy: closed）
    const hijackFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.b3-hijack',
        kind: 'mod',
        name: '劫持活动服务',
        publisher: 'Batch3Pub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [], intercepts: ['liveops:schedule'], isolateProvides: [] },
      },
      { 'code/index.js': 'export function apply() {}' },
      keys,
    )
    const [hijackOut] = await h.control.load({ form: 'builtin', source: { files: hijackFiles } })
    expect(hijackOut).toMatchObject({ status: 'rejected', code: 'GUARD_POLICY_CLOSED' })

    // 无线路时的 silentOffline 刷新应平稳返回且发 0 请求
    await expect(control!.liveops.schedule.refresh({ silentOffline: true })).resolves.toEqual({ events: [], announcements: [] })
    await expect(control!.liveops.mail.refresh({ silentOffline: true })).resolves.toMatchObject({ items: [], unreadCount: 0 })
    expect(fetchHits).toBe(0)

    if (uiShell) {
      const { hostEl, shell } = uiShell
      const fakeTrust = {
        binding: {
          signingList: async () => ({ publishers: [], revoked: [], expired: false }),
          updateSigningList: async () => false,
          snapshot: async () => ({ publishers: [] }),
          decide: async () => 'declined' as const,
        },
        onlineVault: wrapVaultWithAuthed(createIsolatedOnlineVault({ store: mem.store, fetchImpl: mockFetch })),
        offlineVersion: async () => undefined,
        element: document.createElement('iframe'),
        ui: { setTheme: async () => {}, manage: async () => {}, back: async () => false, onActive: () => () => {} },
        dispose() {},
      }
      shell.attach({
        context: h.root,
        control: h.control,
        trust: fakeTrust,
        build: { buildId: 'test', channel: 'debug' },
        tier: 'web',
        picker: { pick: async () => null },
        online: control,
      })
      shell.settle?.()
      await new Promise((r) => setTimeout(r, 40))
      expect(fetchHits).toBe(0)

      const hubBtn = hostEl.querySelector('[data-skin="shell.capsule.online-hub"]') as HTMLButtonElement
      expect(hubBtn).toBeTruthy()
      expect(hubBtn.disabled).toBe(false)
      hubBtn.click()
      await new Promise((r) => setTimeout(r, 30))

      expect(hostEl.querySelector('[data-skin="online-hub.frame"]')).toBeTruthy()
      const statusText = hostEl.querySelector('[data-skin="online-hub.status"]')?.textContent ?? ''
      expect(statusText).toContain('未配置在线服务线路')
      const mailTab = hostEl.querySelector('[data-skin="online-hub.tab.mail"]') as HTMLButtonElement
      mailTab.click()
      await new Promise((r) => setTimeout(r, 15))
      expect(hostEl.querySelector('[data-skin="online-hub.status"]')?.textContent).toContain('未配置在线服务线路')
      const socialTab = hostEl.querySelector('[data-skin="online-hub.tab.social"]') as HTMLButtonElement
      socialTab.click()
      await new Promise((r) => setTimeout(r, 15))
      expect(hostEl.querySelector('[data-skin="online-hub.status"]')?.textContent).toContain('未配置在线服务线路')
    }
  })

  it('并发竞争、切号隔离与列表上限（#4a/#4b/#8/#10）：切号拦截陈旧 mail/friends/profile，旧 refresh 不覆盖 claim/deleteRead，NaN total 兜底', async () => {
    const clock = 10_000
    let currentUser = 'alice'
    let releaseMailGate!: (b: unknown) => void
    let gateMail = false
    let releaseFriendsGate!: (b: unknown) => void
    let gateFriends = false
    let releaseProfileGate!: (b: unknown) => void
    let gateProfile = false
    let injectNaNTotal = false

    const baseVault: OnlineHostVault = {
      isolation: 'isolated-origin',
      status: async () => ({ authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 1 }),
      login: async (req) => {
        currentUser = req.username === 'bob' ? 'bob' : 'alice'
        return { authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 2 }
      },
      session: async () => ({ authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      refresh: async () => ({ authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      logout: async () => ({ authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 3 }),
      issueTransfer: async () => ({ transferCode: 'c', expiresAt: 1 }),
      redeemTransfer: async () => ({ authenticated: true, accountId: currentUser, vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      realnameStatus: async () => ({ status: 'unverified' }),
      submitRealname: async () => ({ status: 'unverified' }),
      publicRequest: async (req) => {
        if (req.endpointId === 'liveops.schedule') {
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              events: Array.from({ length: 240 }, (_, i) => ({
                id: `ev-${i}`,
                title: `活动${i}`,
                startAt: 1,
                endAt: 9_999_999_999_999,
              })),
            },
          }
        }
        if (req.endpointId === 'liveops.announcements') {
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              announcements: Array.from({ length: 230 }, (_, i) => ({
                ...(i === 0 ? { announcementId: 'ann-alt-0' } : { id: `ann-${i}` }),
                title: `公告${i}`,
                body: '内容',
                publishedAt: 1000 + i,
                pinned: i === 0,
              })),
            },
          }
        }
        return { status: 404, headers: { 'x-api-version': '1' }, body: {} }
      },
      authedRequest: async (req) => {
        if (req.endpointId === 'liveops.mail.list') {
          if (gateMail) {
            gateMail = false
            const body = await new Promise((resolve) => { releaseMailGate = resolve })
            return { status: 200, headers: { 'x-api-version': '1' }, body }
          }
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              items: [
                { mailId: 'm-1', title: '邮件一', read: false, claimed: false, sentAt: 100, attachments: [{ kind: 'currency', itemId: 'gem', amount: 10 }] },
                { mailId: 'm-2', title: '邮件二', read: true, claimed: true, sentAt: 101, attachments: [] },
              ],
              total: 2,
            },
          }
        }
        if (req.endpointId === 'liveops.mail.claim') {
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: { claimedIds: ['m-1'], attachments: [{ kind: 'currency', itemId: 'gem', amount: 10 }] },
          }
        }
        if (req.endpointId === 'liveops.mail.delete') {
          if (injectNaNTotal) {
            injectNaNTotal = false
            return { status: 200, headers: { 'x-api-version': '1' }, body: { deletedIds: ['m-2'], total: Number.NaN } }
          }
          return { status: 200, headers: { 'x-api-version': '1' }, body: { deletedIds: ['m-2'], total: 1 } }
        }
        if (req.endpointId === 'social.friends.list') {
          if (gateFriends) {
            gateFriends = false
            const body = await new Promise((resolve) => { releaseFriendsGate = resolve })
            return { status: 200, headers: { 'x-api-version': '1' }, body }
          }
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              friends: Array.from({ length: 530 }, (_, i) => ({ accountId: `f-${i}`, displayName: `好友${i}`, addedAt: 10 })),
              incoming: Array.from({ length: 220 }, (_, i) => ({ requestId: `in-${i}`, accountId: `fi-${i}`, displayName: `申请${i}`, sentAt: 10 })),
              outgoing: Array.from({ length: 220 }, (_, i) => ({ requestId: `out-${i}`, accountId: `fo-${i}`, displayName: `发出${i}`, sentAt: 10 })),
              blocked: Array.from({ length: 520 }, (_, i) => ({ accountId: `blk-${i}`, displayName: `黑名单${i}`, blockedAt: 10 })),
            },
          }
        }
        if (req.endpointId === 'social.profile.get') {
          if (gateProfile) {
            gateProfile = false
            const body = await new Promise((resolve) => { releaseProfileGate = resolve })
            return { status: 200, headers: { 'x-api-version': '1' }, body }
          }
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: { profile: { accountId: 'u-bob', displayName: 'BobProfile', updatedAt: 10 } },
          }
        }
        return { status: 404, headers: { 'x-api-version': '1' }, body: {} }
      },
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      onlineConfig: {
        vault: baseVault,
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        now: () => clock,
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    // 1. 活动/公告上限 200，announcementId 已读在刷新后保持
    const sched = await control!.liveops.schedule.refresh()
    expect(sched.events).toHaveLength(200)
    expect(sched.announcements).toHaveLength(200)
    expect(sched.announcements[0]?.id).toBe('ann-alt-0')
    expect(await control!.liveops.schedule.markAnnouncementRead('ann-alt-0')).toBe(true)
    const schedAfter = await control!.liveops.schedule.refresh()
    expect(schedAfter.announcements.find((a) => a.id === 'ann-alt-0')?.read).toBe(true)

    // 2. 邮件 epoch 互斥（旧 refresh 不覆盖 claim/deleteRead）与 deleteRead total NaN 防护
    await control!.login({ username: 'alice', password: 'pw' })
    await control!.liveops.mail.refresh()
    gateMail = true
    const staleMailRefresh = control!.liveops.mail.refresh()
    await control!.liveops.mail.claim('m-1')
    injectNaNTotal = true
    const afterDel = await control!.liveops.mail.deleteRead(['m-2'])
    expect(Number.isFinite(afterDel.total)).toBe(true)
    expect(afterDel.total).toBe(1)

    releaseMailGate({
      items: [
        { mailId: 'm-1', title: '未领旧快照', read: false, claimed: false, sentAt: 99, attachments: [{ kind: 'currency', itemId: 'gem', amount: 10 }] },
        { mailId: 'm-2', title: '已删旧邮件', read: true, claimed: true, sentAt: 101, attachments: [] },
      ],
      total: 2,
    })
    await staleMailRefresh
    const mailList = await control!.liveops.mail.list()
    expect(mailList.items).toHaveLength(1)
    expect(mailList.items[0]?.mailId).toBe('m-1')
    expect(mailList.items[0]?.claimed).toBe(true)

    // 3. 好友/申请/黑名单条数上限（500 / 200 / 200 / 500）
    const friendsSnap = await control!.social.friends.refresh()
    expect(friendsSnap.friends).toHaveLength(500)
    expect(friendsSnap.incoming).toHaveLength(200)
    expect(friendsSnap.outgoing).toHaveLength(200)
    expect(friendsSnap.blocked).toHaveLength(500)

    // 4. 跨账号在途请求拦截（Alice 在途 mail/friends/profile 不得污染切换后的 Bob）
    gateMail = true
    gateFriends = true
    gateProfile = true
    const aliceMailP = control!.liveops.mail.refresh()
    const aliceFriendsP = control!.social.friends.refresh()
    const aliceProfileP = control!.social.profile.get('alice-target', { remote: true })

    await control!.login({ username: 'bob', password: 'pw' })
    releaseMailGate({ items: [{ mailId: 'm-alice-leak', title: 'Alice泄漏邮件', sentAt: 1 }], total: 1 })
    releaseFriendsGate({ friends: [{ accountId: 'f-alice-leak', displayName: 'Alice好友', addedAt: 1 }] })
    releaseProfileGate({ profile: { accountId: 'alice-target', displayName: 'Alice目标', updatedAt: 1 } })

    await aliceMailP
    await aliceFriendsP
    expect(await aliceProfileP).toBeUndefined()
    expect((await control!.liveops.mail.list()).items).toHaveLength(0)
    expect((await control!.social.friends.list()).friends).toHaveLength(0)
    expect(await control!.social.profile.get('alice-target', { remote: false })).toBeUndefined()
  })
})
