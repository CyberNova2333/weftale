// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 社交（好友／申请／拉黑）与公开名片／助战配置管理器（设计文稿 §18 Online、§29 Phase 5 第 3 批、TBD 12，doc-v1.131.0）。
//
// 边界约束：
// - 所有端到端请求均经受限鉴权代理 sendAuthed（仅放行 /v1/social/* 前缀，自动注入宿主 Bearer + Idempotency-Key）；
// - 全部响应经白名单清洗函数裁剪，绝不暴露对方或本人的令牌、实名隐私或未登记字段；
// - 登出或切换账号时调用 clearAccountState 立即清空全部私有社交与本人名片缓存；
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
  sanitizeSocialBlocked,
  sanitizeSocialFriend,
  sanitizeSocialFriendRequest,
  sanitizeSocialProfile,
  sanitizeSocialSupportsList,
  type OnlineWireRequest,
  type OnlineWireResponse,
  type SocialBlockedEntry,
  type SocialFriendEntry,
  type SocialFriendRequest,
  type SocialFriendsSnapshot,
  type SocialProfile,
  type SocialProfileUpdateInput,
  type SocialSupportSlot,
  type SocialUpdatePayload,
} from '../../shared/online-types'

export interface SocialFriendsService {
  list(): Promise<SocialFriendsSnapshot>
  requests(): Promise<{
    readonly incoming: readonly SocialFriendRequest[]
    readonly outgoing: readonly SocialFriendRequest[]
  }>
  blocked(): Promise<readonly SocialBlockedEntry[]>
  refresh(options?: {
    readonly cursor?: string
    readonly limit?: number
    readonly append?: boolean
    readonly silentOffline?: boolean
  }): Promise<SocialFriendsSnapshot>
  search(query: string, limit?: number): Promise<readonly SocialProfile[]>
  sendRequest(input: { readonly targetAccountId: string; readonly message?: string }): Promise<SocialFriendRequest | undefined>
  respondRequest(input: {
    readonly requestId: string
    readonly action: 'accept' | 'reject' | 'cancel'
  }): Promise<SocialFriendsSnapshot>
  removeFriend(accountId: string): Promise<SocialFriendsSnapshot>
  block(input: { readonly targetAccountId: string }): Promise<SocialFriendsSnapshot>
  unblock(targetAccountId: string): Promise<SocialFriendsSnapshot>
}

export interface SocialProfileService {
  mine(): Promise<SocialProfile | undefined>
  get(accountId: string, options?: { readonly remote?: boolean }): Promise<SocialProfile | undefined>
  supports(accountId?: string): Promise<readonly SocialSupportSlot[]>
  refresh(options?: { readonly silentOffline?: boolean }): Promise<SocialProfile | undefined>
  updateProfile(input: SocialProfileUpdateInput): Promise<SocialProfile>
  setSupports(supports: readonly SocialSupportSlot[]): Promise<readonly SocialSupportSlot[]>
}

export interface SocialManagerDeps {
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
  readonly sendAuthed: (req: OnlineWireRequest) => Promise<OnlineWireResponse>
  readonly emitUpdate: (payload: SocialUpdatePayload) => void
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

export function createSocialManager(deps: SocialManagerDeps): {
  readonly friendsService: SocialFriendsService
  readonly profileService: SocialProfileService
  clearAccountState(silent?: boolean): void
  dispose(): void
} {
  const MAX_FRIENDS = 500
  const MAX_REQUESTS = 200
  const MAX_BLOCKED = 500

  let disposed = false
  let accountGen = 0
  let friendsRefreshGen = 0
  let friendsEpoch = 0
  let profileRefreshGen = 0
  let profileEpoch = 0

  let mineProfile: SocialProfile | undefined
  const profileCache = new Map<string, SocialProfile>()
  let friends: SocialFriendEntry[] = []
  let incoming: SocialFriendRequest[] = []
  let outgoing: SocialFriendRequest[] = []
  let blocked: SocialBlockedEntry[] = []
  let nextCursor: string | undefined
  let friendsSyncedAt: number | undefined

  const friendsSnapshot = (): SocialFriendsSnapshot =>
    Object.freeze({
      friends: Object.freeze([...friends]),
      incoming: Object.freeze([...incoming]),
      outgoing: Object.freeze([...outgoing]),
      blocked: Object.freeze([...blocked]),
      ...(nextCursor ? { nextCursor } : {}),
      ...(friendsSyncedAt !== undefined ? { syncedAt: friendsSyncedAt } : {}),
    })

  const broadcast = (kind: SocialUpdatePayload['kind'], profile?: SocialProfile) => {
    deps.emitUpdate(
      Object.freeze({
        kind,
        at: deps.now(),
        friendCount: friends.length,
        incomingCount: incoming.length,
        blockedCount: blocked.length,
        ...(profile ? { profile } : {}),
      }),
    )
    deps.emitUiChange()
  }

  const callAuthed = async (
    endpointId:
      | 'social.profile.get'
      | 'social.profile.update'
      | 'social.friends.list'
      | 'social.friends.search'
      | 'social.friends.request'
      | 'social.friends.respond'
      | 'social.friends.remove'
      | 'social.friends.block',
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

  const sanitizeOpts = () => ({ allowLoopbackHttp: deps.allowLoopbackHttp, nowMs: deps.now() })

  const cacheProfile = (p: SocialProfile) => {
    profileCache.set(p.accountId, p)
    while (profileCache.size > 128) {
      let evicted = false
      for (const key of profileCache.keys()) {
        if (key !== mineProfile?.accountId) {
          profileCache.delete(key)
          evicted = true
          break
        }
      }
      if (!evicted) break
    }
  }

  const friendsService: SocialFriendsService = {
    async list() {
      return friendsSnapshot()
    },

    async requests() {
      return Object.freeze({
        incoming: Object.freeze([...incoming]),
        outgoing: Object.freeze([...outgoing]),
      })
    },

    async blocked() {
      return Object.freeze([...blocked])
    },

    async refresh(options) {
      if (disposed) return friendsSnapshot()
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return friendsSnapshot()
      }
      const myAccountGen = accountGen
      const myFriendsEpoch = friendsEpoch
      const myRefreshGen = ++friendsRefreshGen
      try {
        const limit = options?.limit !== undefined && Number.isFinite(options.limit)
          ? Math.min(100, Math.max(1, Math.floor(options.limit)))
          : undefined
        const body = await callAuthed('social.friends.list', {
          query: { cursor: options?.cursor, limit },
        })
        if (disposed || myAccountGen !== accountGen || myFriendsEpoch !== friendsEpoch || myRefreshGen !== friendsRefreshGen) {
          return friendsSnapshot()
        }
        const opts = sanitizeOpts()
        const rawFriends = Array.isArray(body.friends) ? body.friends : Array.isArray(body.items) ? body.items : []
        const sanitizedFriends = rawFriends
          .map((item) => sanitizeSocialFriend(item, opts))
          .filter((item): item is SocialFriendEntry => Boolean(item))
        if (options?.append && options.cursor) {
          const merged = new Map<string, SocialFriendEntry>()
          for (const f of friends) merged.set(f.accountId, f)
          for (const f of sanitizedFriends) merged.set(f.accountId, f)
          const list = [...merged.values()]
          friends = list.length > MAX_FRIENDS ? list.slice(-MAX_FRIENDS) : list
        } else {
          friends = sanitizedFriends.slice(0, MAX_FRIENDS)
        }
        for (const f of friends) {
          cacheProfile(
            Object.freeze({
              accountId: f.accountId,
              displayName: f.displayName,
              ...(f.bio ? { bio: f.bio } : {}),
              ...(f.avatarUrl ? { avatarUrl: f.avatarUrl } : {}),
              ...(f.rank !== undefined ? { rank: f.rank } : {}),
              updatedAt: f.lastActiveAt ?? f.addedAt,
              supports: f.supports,
            }),
          )
        }
        if (Array.isArray(body.incoming)) {
          incoming = body.incoming
            .map((r) => sanitizeSocialFriendRequest(r && typeof r === 'object' ? { ...(r as object), direction: 'incoming' } : r))
            .filter((r): r is SocialFriendRequest => Boolean(r))
            .slice(0, MAX_REQUESTS)
        }
        if (Array.isArray(body.outgoing)) {
          outgoing = body.outgoing
            .map((r) => sanitizeSocialFriendRequest(r && typeof r === 'object' ? { ...(r as object), direction: 'outgoing' } : r))
            .filter((r): r is SocialFriendRequest => Boolean(r))
            .slice(0, MAX_REQUESTS)
        }
        if (Array.isArray(body.requests)) {
          const mixed = body.requests
            .map((r) => sanitizeSocialFriendRequest(r))
            .filter((r): r is SocialFriendRequest => Boolean(r))
          incoming = mixed.filter((r) => r.direction === 'incoming').slice(0, MAX_REQUESTS)
          outgoing = mixed.filter((r) => r.direction === 'outgoing').slice(0, MAX_REQUESTS)
        }
        if (Array.isArray(body.blocked)) {
          blocked = body.blocked
            .map((b) => sanitizeSocialBlocked(b))
            .filter((b): b is SocialBlockedEntry => Boolean(b))
            .slice(0, MAX_BLOCKED)
        }
        nextCursor = typeof body.nextCursor === 'string' && body.nextCursor.trim() ? body.nextCursor.trim() : undefined
        friendsSyncedAt = deps.now()
        const snap = friendsSnapshot()
        broadcast('friends')
        return snap
      } catch (err) {
        if (options?.silentOffline && isQuietOfflineError(err)) {
          return friendsSnapshot()
        }
        throw err
      }
    },

    async search(query, limit) {
      if (disposed) return Object.freeze([])
      const q = query?.trim()
      if (!q || q.length > 64) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '搜索关键词须为 1–64 个字符')
      }
      const myAccountGen = accountGen
      const cleanLimit = limit !== undefined && Number.isFinite(limit)
        ? Math.min(50, Math.max(1, Math.floor(limit)))
        : 20
      const body = await callAuthed('social.friends.search', {
        query: { q, limit: cleanLimit },
      })
      const rawList = Array.isArray(body.results) ? body.results : Array.isArray(body.items) ? body.items : []
      const opts = sanitizeOpts()
      const out = rawList
        .map((item) => sanitizeSocialProfile(item, opts))
        .filter((item): item is SocialProfile => Boolean(item))
      if (!disposed && myAccountGen === accountGen) {
        for (const p of out) cacheProfile(p)
      }
      return Object.freeze(out)
    },

    async sendRequest(input) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '社交模块已销毁')
      }
      const targetAccountId = input?.targetAccountId?.trim()
      if (!targetAccountId) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '目标账号标识不能为空')
      }
      const message = typeof input.message === 'string' && input.message.trim()
        ? input.message.trim().slice(0, 200)
        : undefined
      const myAccountGen = accountGen
      const idempotencyKey = `friend-req-${targetAccountId}-${createOnlineNonce()}`
      const body = await callAuthed('social.friends.request', {
        body: { targetAccountId, ...(message ? { message } : {}) },
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen) {
        return undefined
      }
      friendsEpoch++
      const rawReq = body.request ?? (typeof body.requestId === 'string' ? { ...body, direction: 'outgoing', accountId: targetAccountId } : undefined)
      const created = rawReq
        ? sanitizeSocialFriendRequest(
          typeof rawReq === 'object' && rawReq !== null
            ? { ...(rawReq as object), direction: 'outgoing' }
            : rawReq,
        )
        : undefined
      if (created) {
        outgoing = [created, ...outgoing.filter((r) => r.requestId !== created.requestId)].slice(0, MAX_REQUESTS)
      }
      broadcast('requests')
      return created
    },

    async respondRequest(input) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '社交模块已销毁')
      }
      const requestId = input?.requestId?.trim()
      const action = input?.action
      if (!requestId || (action !== 'accept' && action !== 'reject' && action !== 'cancel')) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '好友申请处理参数无效')
      }
      const myAccountGen = accountGen
      const idempotencyKey = `friend-resp-${requestId}-${action}-${createOnlineNonce()}`
      const body = await callAuthed('social.friends.respond', {
        body: { requestId, action },
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen) {
        return friendsSnapshot()
      }
      friendsEpoch++
      const matchReq = incoming.find((r) => r.requestId === requestId) ?? outgoing.find((r) => r.requestId === requestId)
      incoming = incoming.filter((r) => r.requestId !== requestId)
      outgoing = outgoing.filter((r) => r.requestId !== requestId)
      if (action === 'accept') {
        const added = sanitizeSocialFriend(
          body.friend ?? (matchReq
            ? {
                accountId: matchReq.accountId,
                displayName: matchReq.displayName,
                addedAt: deps.now(),
                supports: [],
              }
            : undefined),
          sanitizeOpts(),
        )
        if (added) {
          friends = [added, ...friends.filter((f) => f.accountId !== added.accountId)].slice(0, MAX_FRIENDS)
        }
      }
      const snap = friendsSnapshot()
      broadcast('requests')
      return snap
    },

    async removeFriend(accountId) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '社交模块已销毁')
      }
      const targetAccountId = accountId?.trim()
      if (!targetAccountId) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '目标好友标识不能为空')
      }
      const myAccountGen = accountGen
      const idempotencyKey = `friend-del-${targetAccountId}-${createOnlineNonce()}`
      await callAuthed('social.friends.remove', {
        body: { targetAccountId },
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen) {
        return friendsSnapshot()
      }
      friendsEpoch++
      friends = friends.filter((f) => f.accountId !== targetAccountId)
      const snap = friendsSnapshot()
      broadcast('friends')
      return snap
    },

    async block(input) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '社交模块已销毁')
      }
      const targetAccountId = input?.targetAccountId?.trim()
      if (!targetAccountId) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '拉黑目标账号标识不能为空')
      }
      const myAccountGen = accountGen
      const idempotencyKey = `friend-block-${targetAccountId}-${createOnlineNonce()}`
      const body = await callAuthed('social.friends.block', {
        body: { action: 'block', targetAccountId },
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen) {
        return friendsSnapshot()
      }
      friendsEpoch++
      const existingFriend = friends.find((f) => f.accountId === targetAccountId)
      const entry = sanitizeSocialBlocked(
        body.blockedEntry ?? {
          accountId: targetAccountId,
          ...(existingFriend?.displayName ? { displayName: existingFriend.displayName } : {}),
          blockedAt: deps.now(),
        },
      )
      friends = friends.filter((f) => f.accountId !== targetAccountId)
      incoming = incoming.filter((r) => r.accountId !== targetAccountId)
      outgoing = outgoing.filter((r) => r.accountId !== targetAccountId)
      if (entry) {
        blocked = [entry, ...blocked.filter((b) => b.accountId !== entry.accountId)].slice(0, MAX_BLOCKED)
      }
      const snap = friendsSnapshot()
      broadcast('blocked')
      return snap
    },

    async unblock(targetAccountId) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '社交模块已销毁')
      }
      const targetId = targetAccountId?.trim()
      if (!targetId) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '解除拉黑目标账号标识不能为空')
      }
      const myAccountGen = accountGen
      const idempotencyKey = `friend-unblock-${targetId}-${createOnlineNonce()}`
      await callAuthed('social.friends.block', {
        body: { action: 'unblock', targetAccountId: targetId },
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen) {
        return friendsSnapshot()
      }
      friendsEpoch++
      blocked = blocked.filter((b) => b.accountId !== targetId)
      const snap = friendsSnapshot()
      broadcast('blocked')
      return snap
    },
  }

  const profileService: SocialProfileService = {
    async mine() {
      return mineProfile
    },

    async get(accountId, options) {
      if (disposed) return undefined
      const id = accountId?.trim()
      if (!id) throw new OnlineError('ONLINE_INVALID_REQUEST', '账号标识不能为空')
      if (mineProfile?.accountId === id && !options?.remote) return mineProfile
      const cached = profileCache.get(id)
      if (cached && !options?.remote) return cached
      if (!deps.hasActiveRoute() || options?.remote === false) {
        return cached
      }
      const myAccountGen = accountGen
      const body = await callAuthed('social.profile.get', {
        query: { accountId: id },
      })
      if (disposed || myAccountGen !== accountGen) return undefined
      const profile = sanitizeSocialProfile(body.profile ?? body, sanitizeOpts())
      if (profile) {
        cacheProfile(profile)
        if (mineProfile && profile.accountId === mineProfile.accountId) {
          mineProfile = profile
        }
      }
      return profile
    },

    async supports(accountId) {
      if (!accountId) return mineProfile?.supports ?? Object.freeze([])
      const profile = await profileService.get(accountId)
      return profile?.supports ?? Object.freeze([])
    },

    async refresh(options) {
      if (disposed) return mineProfile
      if (options?.silentOffline && !deps.hasActiveRoute()) {
        return mineProfile
      }
      const myAccountGen = accountGen
      const myProfileEpoch = profileEpoch
      const myRefreshGen = ++profileRefreshGen
      try {
        const body = await callAuthed('social.profile.get')
        if (disposed || myAccountGen !== accountGen || myProfileEpoch !== profileEpoch || myRefreshGen !== profileRefreshGen) {
          return mineProfile
        }
        const profile = sanitizeSocialProfile(body.profile ?? body, sanitizeOpts())
        if (profile) {
          mineProfile = profile
          cacheProfile(profile)
          broadcast('profile', profile)
        }
        return mineProfile
      } catch (err) {
        if (options?.silentOffline && isQuietOfflineError(err)) {
          return mineProfile
        }
        throw err
      }
    },

    async updateProfile(input) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '社交模块已销毁')
      }
      const cleanName = typeof input.displayName === 'string' && input.displayName.trim()
        ? input.displayName.trim().slice(0, 128)
        : undefined
      const cleanBio = typeof input.bio === 'string' ? input.bio.trim().slice(0, 300) : undefined
      const cleanSupports = input.supports !== undefined ? sanitizeSocialSupportsList(input.supports) : undefined
      if (cleanName === undefined && cleanBio === undefined && input.avatarUrl === undefined && cleanSupports === undefined) {
        throw new OnlineError('ONLINE_INVALID_REQUEST', '请提供要更新的名片字段')
      }
      const myAccountGen = accountGen
      const idempotencyKey = `profile-upd-${createOnlineNonce()}`
      const payload: Record<string, unknown> = {}
      if (cleanName !== undefined) payload.displayName = cleanName
      if (cleanBio !== undefined) payload.bio = cleanBio
      if (input.avatarUrl !== undefined) payload.avatarUrl = input.avatarUrl
      if (cleanSupports !== undefined) payload.supports = cleanSupports
      const body = await callAuthed('social.profile.update', {
        body: payload,
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '会话状态已变更，名片更新已取消')
      }
      const next = sanitizeSocialProfile(
        body.profile ?? (body.accountId ? body : mineProfile ? { ...mineProfile, ...payload } : undefined),
        sanitizeOpts(),
      )
      if (!next) {
        throw new OnlineError('ONLINE_SERVER_ERROR', '服务端未返回有效的更新后名片')
      }
      profileEpoch++
      mineProfile = next
      cacheProfile(next)
      broadcast('profile', next)
      return next
    },

    async setSupports(supports) {
      if (disposed) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '社交模块已销毁')
      }
      const myAccountGen = accountGen
      const cleanSupports = sanitizeSocialSupportsList(supports)
      const idempotencyKey = `profile-sup-${createOnlineNonce()}`
      const body = await callAuthed('social.profile.update', {
        body: { supports: cleanSupports },
        idempotencyKey,
      })
      if (disposed || myAccountGen !== accountGen) {
        throw new OnlineError('AUTH_TOKEN_REVOKED', '会话状态已变更，助战设置已取消')
      }
      profileEpoch++
      const nextProfile = sanitizeSocialProfile(
        body.profile ?? (mineProfile ? { ...mineProfile, supports: cleanSupports } : undefined),
        sanitizeOpts(),
      )
      const resultSupports = nextProfile?.supports
        ?? sanitizeSocialSupportsList((body as Record<string, unknown>).supports ?? cleanSupports)
      if (nextProfile) {
        mineProfile = nextProfile
        cacheProfile(nextProfile)
      } else if (mineProfile) {
        mineProfile = Object.freeze({ ...mineProfile, supports: resultSupports, updatedAt: deps.now() })
        cacheProfile(mineProfile)
      }
      broadcast('supports', mineProfile)
      return resultSupports
    },
  }

  return {
    friendsService,
    profileService,
    clearAccountState(silent = false) {
      accountGen++
      friendsEpoch++
      profileEpoch++
      mineProfile = undefined
      profileCache.clear()
      friends = []
      incoming = []
      outgoing = []
      blocked = []
      nextCursor = undefined
      friendsSyncedAt = undefined
      if (!silent) deps.emitUiChange()
    },
    dispose() {
      disposed = true
      accountGen++
      friendsEpoch++
      profileEpoch++
      mineProfile = undefined
      profileCache.clear()
      friends = []
      incoming = []
      outgoing = []
      blocked = []
      nextCursor = undefined
      friendsSyncedAt = undefined
    },
  }
}
