// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 活动日程、公告与邮箱管理器（设计文稿 §18 Online、§20.6 BS2、§29 Phase 5 第 3 批、TBD 12，doc-v1.131.0）。
//
// 边界约束：
// - 公开活动与公告经 sendPublic 请求（不附令牌），邮箱经受限鉴权代理 sendAuthed 请求（宿主注入 Bearer + Idempotency-Key）；
// - 邮件领附件（claim / claimAll）仅返回服务端确认回执并广播 liveops:on-event，绝不直接改写单机 Save 存档；
// - 登出或切换账号时调用 clearAccountState 清空邮箱私有状态；
// - 不对提供给 ctx.provide 的服务对象调用 Object.freeze（维护 ES Proxy get 陷阱不变量）。

import { OnlineError } from '../../shared/online-errors'
import {
  ONLINE_ENDPOINTS,
  assertWireSuccess,
  buildQueryPath,
  createOnlineNonce,
  executeWithRetry,
  type OnlineEndpointId,
} from '../../shared/online-protocol'
import {
  computeLiveopsEventStatus,
  sanitizeLiveopsAnnouncement,
  sanitizeLiveopsEvent,
  sanitizeMailAttachment,
  sanitizeMailItem,
  type LiveopsAnnouncement,
  type LiveopsEventItem,
  type LiveopsEventPayload,
  type LiveopsEventStatus,
  type LiveopsMailItem,
  type LiveopsMailSnapshot,
  type LiveopsScheduleSnapshot,
  type MailAttachment,
  type MailClaimResult,
  type OnlineWireRequest,
  type OnlineWireResponse,
} from '../../shared/online-types'

export interface LiveopsScheduleService {
  events(options?: { readonly status?: LiveopsEventStatus }): Promise<readonly LiveopsEventItem[]>
  activeEvents(at?: number): Promise<readonly LiveopsEventItem[]>
  announcements(options?: { readonly unreadOnly?: boolean }): Promise<readonly LiveopsAnnouncement[]>
  status(): Promise<LiveopsScheduleSnapshot>
  refresh(options?: { readonly silentOffline?: boolean }): Promise<LiveopsScheduleSnapshot>
  markAnnouncementRead(announcementId: string): Promise<boolean>
}

export interface LiveopsMailService {
  list(options?: { readonly unreadOnly?: boolean; readonly unclaimedOnly?: boolean }): Promise<LiveopsMailSnapshot>
  unreadCount(): Promise<number>
  refresh(options?: {
    readonly cursor?: string
    readonly limit?: number
    readonly append?: boolean
    readonly silentOffline?: boolean
  }): Promise<LiveopsMailSnapshot>
  markRead(mailIds: readonly string[]): Promise<LiveopsMailSnapshot>
  claim(mailId: string): Promise<MailClaimResult>
  claimAll(): Promise<MailClaimResult>
  deleteRead(mailIds?: readonly string[]): Promise<LiveopsMailSnapshot>
}

export interface LiveopsManagerDeps {
  readonly allowLoopbackHttp: boolean
  readonly now: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly hasActiveRoute: () => boolean
  readonly resolveEndpoint: (
    endpointId: OnlineEndpointId,
    explicitBaseUrl?: string,
    explicitPath?: string,
  ) => {
    url: string
    origin: string
    headers: Record<string, string>
    timeoutMs: number
  }
  readonly sendPublic: (req: OnlineWireRequest) => Promise<OnlineWireResponse>
  readonly sendAuthed: (req: OnlineWireRequest) => Promise<OnlineWireResponse>
  readonly emitEvent: (payload: LiveopsEventPayload) => void
  readonly emitUiChange: () => void
}

function isQuietOfflineError(err: unknown): boolean {
  return (
    err instanceof OnlineError &&
    (err.code === 'ONLINE_OFFLINE' ||
      err.code === 'ONLINE_TIMEOUT' ||
      err.code === 'ONLINE_VAULT_UNSUPPORTED' ||
      err.code === 'AUTH_TOKEN_EXPIRED' ||
      err.code === 'AUTH_TOKEN_REVOKED')
  )
}

export function createLiveopsManager(deps: LiveopsManagerDeps): {
  readonly scheduleService: LiveopsScheduleService
  readonly mailService: LiveopsMailService
  clearAccountState(silent?: boolean): void
  clearPublicState(silent?: boolean): void
  dispose(): void
} {
  let disposed = false
  let accountGen = 0
  let publicGen = 0
  let scheduleRefreshGen = 0
  let mailRefreshGen = 0
  let mailEpoch = 0

  let events: LiveopsEventItem[] = []
  let announcements: LiveopsAnnouncement[] = []
  let scheduleSyncedAt: number | undefined
  const locallyReadAnnouncements = new Set<string>()

  let mailItems: LiveopsMailItem[] = []
  let mailTotal = 0
  let mailNextCursor: string | undefined
  let mailSyncedAt: number | undefined
  const inflightClaims = new Map<string, Promise<MailClaimResult>>()
  let inflightClaimAll: Promise<MailClaimResult> | undefined

  const currentEvents = (at = deps.now()): readonly LiveopsEventItem[] =>
    Object.freeze(
      events.map((ev) =>
        Object.freeze({
          ...ev,
          status: computeLiveopsEventStatus(ev.startAt, ev.endAt, at),
        }),
      ),
    )

  const currentAnnouncements = (): readonly LiveopsAnnouncement[] =>
    Object.freeze(
      announcements.map((a) =>
        a.read || !locallyReadAnnouncements.has(a.id)
          ? a
          : Object.freeze({ ...a, read: true }),
      ),
    )

  const scheduleSnapshot = (): LiveopsScheduleSnapshot => {
    const evs = currentEvents()
    const anns = currentAnnouncements()
    return Object.freeze({
      ...(scheduleSyncedAt !== undefined ? { syncedAt: scheduleSyncedAt } : {}),
      events: evs,
      announcements: anns,
    })
  }

  const countMailStats = (items: readonly LiveopsMailItem[]) => {
    let unread = 0
    let unclaimed = 0
    for (const m of items) {
      if (!m.read) unread++
      if (!m.claimed && m.attachments.length > 0) unclaimed++
    }
    return { unreadCount: unread, unclaimedCount: unclaimed }
  }

  const mailSnapshot = (filter?: { readonly unreadOnly?: boolean; readonly unclaimedOnly?: boolean }): LiveopsMailSnapshot => {
    const allStats = countMailStats(mailItems)
    const filtered = mailItems.filter((item) => {
      if (filter?.unreadOnly && item.read) return false
      if (filter?.unclaimedOnly && (item.claimed || item.attachments.length === 0)) return false
      return true
    })
    return Object.freeze({
      total: Math.max(mailTotal, mailItems.length),
      unreadCount: allStats.unreadCount,
      unclaimedCount: allStats.unclaimedCount,
      ...(mailNextCursor ? { nextCursor: mailNextCursor } : {}),
      items: Object.freeze([...filtered]),
      ...(mailSyncedAt !== undefined ? { syncedAt: mailSyncedAt } : {}),
    })
  }

  const broadcast = (kind: LiveopsEventPayload['kind'], claim?: MailClaimResult) => {
    const at = deps.now()
    const stats = countMailStats(mailItems)
    const activeEventCount = events.filter(
      (ev) => computeLiveopsEventStatus(ev.startAt, ev.endAt, at) === 'active',
    ).length
    deps.emitEvent(
      Object.freeze({
        kind,
        at,
        unreadCount: stats.unreadCount,
        unclaimedCount: stats.unclaimedCount,
        activeEventCount,
        announcementCount: announcements.length,
        ...(claim ? { claim } : {}),
      }),
    )
    deps.emitUiChange()
  }

  const callPublic = async (endpointId: 'liveops.schedule' | 'liveops.announcements'): Promise<Record<string, unknown>> => {
    const spec = ONLINE_ENDPOINTS[endpointId]
    const data = await executeWithRetry(spec, async () => {
      const ep = deps.resolveEndpoint(spec.id)
      const res = await deps.sendPublic({
        endpointId: spec.id,
        method: spec.method,
        url: ep.url,
        headers: ep.headers,
        timeoutMs: ep.timeoutMs,
      })
      return assertWireSuccess(res, spec.id)
    }, { sleep: deps.sleep })
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  }

  const callAuthed = async (
    endpointId: 'liveops.mail.list' | 'liveops.mail.read' | 'liveops.mail.claim' | 'liveops.mail.delete',
    options: { query?: Record<string, string | number | undefined>; body?: unknown; idempotencyKey?: string } = {},
  ): Promise<Record<string, unknown>> => {
    const spec = ONLINE_ENDPOINTS[endpointId]
    const rawPath = options.query ? buildQueryPath(spec.path, options.query) : spec.path
    const data = await executeWithRetry(spec, async () => {
      const ep = deps.resolveEndpoint(spec.id, undefined, rawPath)
      const res = await deps.sendAuthed({
        endpointId: spec.id,
        method: spec.method,
        url: ep.url,
        headers: ep.headers,
        timeoutMs: ep.timeoutMs,
        ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        ...(spec.method === 'POST' ? { body: options.body ?? {} } : {}),
      })
      return assertWireSuccess(res, spec.id)
    }, { sleep: deps.sleep })
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
  }

  const scheduleService: LiveopsScheduleService = {
    async events(options) {
      const list = currentEvents()
      if (!options?.status) return list
      return Object.freeze(list.filter((e) => e.status === options.status))
    },

    async activeEvents(at) {
      const ts = at ?? deps.now()
      const list = currentEvents(ts)
      return Object.freeze(list.filter((e) => e.status === 'active'))
    },

    async announcements(options) {
      const list = currentAnnouncements()
      if (!options?.unreadOnly) return list
      return Object.freeze(list.filter((a) => !a.read))
    },

    async status() {
      return scheduleSnapshot()
    },

    async refresh(options) {
      if (disposed) return scheduleSnapshot()
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return scheduleSnapshot()
      }
      const myPublicGen = publicGen
      const myRefreshGen = ++scheduleRefreshGen
      try {
        const [schedBody, annBody] = await Promise.all([
          callPublic('liveops.schedule'),
          callPublic('liveops.announcements'),
        ])
        if (disposed || myPublicGen !== publicGen || myRefreshGen !== scheduleRefreshGen) {
          return scheduleSnapshot()
        }
        const nowMs = deps.now()
        const rawEvents = Array.isArray(schedBody.events)
          ? schedBody.events
          : Array.isArray(schedBody.items)
            ? schedBody.items
            : []
        const rawAnnouncements = Array.isArray(annBody.announcements)
          ? annBody.announcements
          : Array.isArray(annBody.items)
            ? annBody.items
            : Array.isArray(schedBody.announcements)
              ? schedBody.announcements
              : []
        events = rawEvents
          .map((e) => sanitizeLiveopsEvent(e, { allowLoopbackHttp: deps.allowLoopbackHttp, nowMs }))
          .filter((e): e is LiveopsEventItem => Boolean(e))
          .slice(0, 200)
        announcements = rawAnnouncements
          .map((a) => {
            const rawObj = a && typeof a === 'object' ? (a as Record<string, unknown>) : undefined
            const idGuess = typeof rawObj?.id === 'string'
              ? rawObj.id
              : typeof rawObj?.announcementId === 'string'
                ? rawObj.announcementId
                : ''
            return sanitizeLiveopsAnnouncement(a, {
              allowLoopbackHttp: deps.allowLoopbackHttp,
              locallyRead: locallyReadAnnouncements.has(idGuess),
            })
          })
          .filter((a): a is LiveopsAnnouncement => Boolean(a))
          .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.publishedAt - a.publishedAt)
          .slice(0, 200)
        scheduleSyncedAt = nowMs
        const snap = scheduleSnapshot()
        broadcast('schedule')
        return snap
      } catch (err) {
        if (options?.silentOffline && isQuietOfflineError(err)) {
          return scheduleSnapshot()
        }
        throw err
      }
    },

    async markAnnouncementRead(announcementId) {
      if (disposed) return false
      const id = announcementId?.trim()
      if (!id) throw new OnlineError('ONLINE_INVALID_REQUEST', '公告标识不能为空')
      const idx = announcements.findIndex((a) => a.id === id)
      if (idx < 0) return false
      const already = locallyReadAnnouncements.has(id) || announcements[idx]!.read
      if (locallyReadAnnouncements.has(id)) locallyReadAnnouncements.delete(id)
      locallyReadAnnouncements.add(id)
      if (locallyReadAnnouncements.size > 500) {
        const oldest = locallyReadAnnouncements.values().next().value
        if (oldest !== undefined) locallyReadAnnouncements.delete(oldest)
      }
      if (!announcements[idx]!.read) {
        announcements[idx] = Object.freeze({ ...announcements[idx]!, read: true })
      }
      if (!already) {
        broadcast('announcement-read')
      } else {
        deps.emitUiChange()
      }
      return !already
    },
  }

  const mailService: LiveopsMailService = {
    async list(options) {
      return mailSnapshot(options)
    },

    async unreadCount() {
      return countMailStats(mailItems).unreadCount
    },

    async refresh(options) {
      if (disposed) return mailSnapshot()
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return mailSnapshot()
      }
      const myAccountGen = accountGen
      const myMailEpoch = mailEpoch
      const myRefreshGen = ++mailRefreshGen
      try {
        const limit = options?.limit !== undefined && Number.isFinite(options.limit)
          ? Math.min(100, Math.max(1, Math.floor(options.limit)))
          : undefined
        const body = await callAuthed('liveops.mail.list', {
          query: {
            cursor: options?.cursor,
            limit,
          },
        })
        if (disposed || myAccountGen !== accountGen || myMailEpoch !== mailEpoch || myRefreshGen !== mailRefreshGen) {
          return mailSnapshot()
        }
        const rawList = Array.isArray(body.items) ? body.items : Array.isArray(body.mail) ? body.mail : []
        const sanitized = rawList
          .map((item) => sanitizeMailItem(item))
          .filter((item): item is LiveopsMailItem => Boolean(item))
        if (options?.append && options.cursor) {
          const merged = new Map<string, LiveopsMailItem>()
          for (const existing of mailItems) merged.set(existing.mailId, existing)
          for (const next of sanitized) merged.set(next.mailId, next)
          const list = [...merged.values()]
          mailItems = list.length > 500 ? list.slice(-500) : list
        } else {
          mailItems = sanitized.length > 500 ? sanitized.slice(0, 500) : sanitized
        }
        mailTotal = typeof body.total === 'number' && Number.isFinite(body.total)
          ? Math.max(mailItems.length, Math.floor(body.total))
          : mailItems.length
        mailNextCursor = typeof body.nextCursor === 'string' && body.nextCursor.trim()
          ? body.nextCursor.trim()
          : undefined
        mailSyncedAt = deps.now()
        const snap = mailSnapshot()
        broadcast('mail')
        return snap
      } catch (err) {
        if (options?.silentOffline && isQuietOfflineError(err)) {
          return mailSnapshot()
        }
        throw err
      }
    },

    async markRead(mailIds) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '运营模块已销毁')
      }
      const cleanIds = [...new Set((mailIds ?? []).map((id) => id?.trim()).filter((id): id is string => Boolean(id)))].slice(0, 100)
      if (cleanIds.length === 0) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '请指定至少一封要标记为已读的邮件')
      }
      const myAccountGen = accountGen
      const idempotencyKey = `mail-read-${createOnlineNonce()}`
      const body = await callAuthed('liveops.mail.read', {
        body: { mailIds: cleanIds },
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen) {
        return mailSnapshot()
      }
      mailEpoch++
      const confirmedIds = Array.isArray(body.readIds)
        ? new Set(body.readIds.filter((v): v is string => typeof v === 'string'))
        : new Set(cleanIds)
      mailItems = mailItems.map((m) =>
        confirmedIds.has(m.mailId) && !m.read ? Object.freeze({ ...m, read: true }) : m,
      )
      const snap = mailSnapshot()
      broadcast('mail')
      return snap
    },

    async claim(mailId) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '运营模块已销毁')
      }
      const id = mailId?.trim()
      if (!id) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '邮件标识不能为空')
      }
      const existing = inflightClaims.get(id)
      if (existing) return existing
      const myAccountGen = accountGen
      const idempotencyKey = `mail-claim-${id}-${createOnlineNonce()}`
      const task = (async (): Promise<MailClaimResult> => {
        const body = await callAuthed('liveops.mail.claim', {
          body: { mailId: id },
          idempotencyKey,
        })
        const claimedIds = Array.isArray(body.claimedIds)
          ? body.claimedIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          : [id]
        const alreadyClaimed = Array.isArray(body.alreadyClaimed)
          ? body.alreadyClaimed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          : undefined
        const attachments = Array.isArray(body.attachments)
          ? body.attachments.map(sanitizeMailAttachment).filter((a): a is MailAttachment => Boolean(a))
          : []
        const serverReceiptId = typeof body.serverReceiptId === 'string' && body.serverReceiptId.trim()
          ? body.serverReceiptId.trim()
          : undefined
        const result: MailClaimResult = Object.freeze({
          claimedIds: Object.freeze(claimedIds),
          attachments: Object.freeze(attachments),
          idempotencyKey,
          ...(alreadyClaimed && alreadyClaimed.length > 0 ? { alreadyClaimed: Object.freeze(alreadyClaimed) } : {}),
          ...(serverReceiptId ? { serverReceiptId } : {}),
        })
        if (disposed || myAccountGen !== accountGen) {
          return result
        }
        mailEpoch++
        const claimedSet = new Set([...claimedIds, ...(alreadyClaimed ?? [])])
        mailItems = mailItems.map((m) =>
          claimedSet.has(m.mailId)
            ? Object.freeze({ ...m, read: true, claimed: true })
            : m,
        )
        broadcast('mail-claim', result)
        return result
      })()
      inflightClaims.set(id, task)
      try {
        return await task
      } finally {
        if (inflightClaims.get(id) === task) inflightClaims.delete(id)
      }
    },

    async claimAll() {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '运营模块已销毁')
      }
      if (inflightClaimAll) return inflightClaimAll
      const myAccountGen = accountGen
      const idempotencyKey = `mail-claim-all-${createOnlineNonce()}`
      const task = (async (): Promise<MailClaimResult> => {
        const body = await callAuthed('liveops.mail.claim', {
          body: { claimAll: true },
          idempotencyKey,
        })
        const claimedIds = Array.isArray(body.claimedIds)
          ? body.claimedIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          : []
        const alreadyClaimed = Array.isArray(body.alreadyClaimed)
          ? body.alreadyClaimed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          : undefined
        const attachments = Array.isArray(body.attachments)
          ? body.attachments.map(sanitizeMailAttachment).filter((a): a is MailAttachment => Boolean(a))
          : []
        const serverReceiptId = typeof body.serverReceiptId === 'string' && body.serverReceiptId.trim()
          ? body.serverReceiptId.trim()
          : undefined
        const result: MailClaimResult = Object.freeze({
          claimedIds: Object.freeze(claimedIds),
          attachments: Object.freeze(attachments),
          idempotencyKey,
          ...(alreadyClaimed && alreadyClaimed.length > 0 ? { alreadyClaimed: Object.freeze(alreadyClaimed) } : {}),
          ...(serverReceiptId ? { serverReceiptId } : {}),
        })
        if (disposed || myAccountGen !== accountGen) {
          return result
        }
        mailEpoch++
        const claimedSet = new Set([...claimedIds, ...(alreadyClaimed ?? [])])
        mailItems = mailItems.map((m) =>
          claimedSet.has(m.mailId)
            ? Object.freeze({ ...m, read: true, claimed: true })
            : m,
        )
        broadcast('mail-claim', result)
        return result
      })()
      inflightClaimAll = task
      try {
        return await task
      } finally {
        if (inflightClaimAll === task) inflightClaimAll = undefined
      }
    },

    async deleteRead(mailIds) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '运营模块已销毁')
      }
      const cleanIds = mailIds
        ? [...new Set(mailIds.map((id) => id?.trim()).filter((id): id is string => Boolean(id)))].slice(0, 100)
        : undefined
      const myAccountGen = accountGen
      const idempotencyKey = `mail-delete-${createOnlineNonce()}`
      const body = await callAuthed('liveops.mail.delete', {
        body: cleanIds && cleanIds.length > 0 ? { mailIds: cleanIds, deleteRead: true } : { deleteRead: true },
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen) {
        return mailSnapshot()
      }
      mailEpoch++
      if (Array.isArray(body.deletedIds)) {
        const deletedSet = new Set(body.deletedIds.filter((v): v is string => typeof v === 'string'))
        mailItems = mailItems.filter((m) => !deletedSet.has(m.mailId))
      } else if (cleanIds && cleanIds.length > 0) {
        const targetSet = new Set(cleanIds)
        mailItems = mailItems.filter((m) => !(targetSet.has(m.mailId) && m.read && (m.claimed || m.attachments.length === 0)))
      } else {
        mailItems = mailItems.filter((m) => !(m.read && (m.claimed || m.attachments.length === 0)))
      }
      mailTotal = Math.max(
        mailItems.length,
        typeof body.total === 'number' && Number.isFinite(body.total) ? Math.floor(body.total) : mailItems.length,
      )
      const snap = mailSnapshot()
      broadcast('mail')
      return snap
    },
  }

  return {
    scheduleService,
    mailService,
    clearAccountState(silent = false) {
      accountGen++
      mailEpoch++
      mailItems = []
      mailTotal = 0
      mailNextCursor = undefined
      mailSyncedAt = undefined
      inflightClaims.clear()
      inflightClaimAll = undefined
      if (!silent) deps.emitUiChange()
    },
    clearPublicState(silent = false) {
      publicGen++
      events = []
      announcements = []
      scheduleSyncedAt = undefined
      locallyReadAnnouncements.clear()
      if (!silent) deps.emitUiChange()
    },
    dispose() {
      disposed = true
      accountGen++
      publicGen++
      mailEpoch++
      events = []
      announcements = []
      scheduleSyncedAt = undefined
      locallyReadAnnouncements.clear()
      mailItems = []
      mailTotal = 0
      mailNextCursor = undefined
      mailSyncedAt = undefined
      inflightClaims.clear()
      inflightClaimAll = undefined
    },
  }
}
