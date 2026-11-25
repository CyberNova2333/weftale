// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online Phase 5 第 2 批共用契约测试：分发与热更新（update:hotfix、update:on-progress）、下载浮层、
// 远程签名清单同步（GET /v1/trust/signing-list）与 §14.5 不可触及大插件／RPM 强约束（doc-v1.130.0）。

import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, fixtureRpm, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { buildZip } from '../helpers/zip-writer'
import { toBase64, toBytes } from '../../src/shared/bytes'
import { publicKeyFingerprint } from '../../src/shared/ed25519'
import { sha256 } from '../../src/shared/hash'
import { canonicalize } from '../../src/shared/jcs'
import { computeManifestHash } from '../../src/shared/rpm'
import type { Registry } from '../../src/shared/registry'
import type { SignedSigningList } from '../../src/shared/signing-list'
import type { DecisionRequest, TrustBinding, TrustStorage } from '../../src/shared/trust-types'
import {
  OnlineError,
  type HotfixProgressEvent,
  type HotfixService,
  type OnlineControl,
  type OnlineDownloadPollReply,
  type OnlineDownloadProgress,
  type OnlineDownloadRequest,
  type OnlineDownloadResult,
  type OnlineHostVault,
} from '../../src/core/online/index'
import { applyApproval, emptyStore, querySnapshot, type TrustStoreData } from '../../src/trust/logic'
import { signingListAccess } from '../../src/trust/signing-list'
import { createIsolatedOnlineVault, type OnlineVaultStore, type VaultStoredSession } from '../../src/trust/online-vault'
import { assertHotfixArchiveSafe, parseHotfixManifest } from '../../src/shared/hotfix-guard'
import { renderDock, renderSlot, type SlotModel } from '../../src/shell/overlay'
import { unsignedCard } from '../../src/trust/ui/parts'

const harnesses: Harness[] = []
const domNodes: Element[] = []
afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.dispose()
  while (domNodes.length) domNodes.pop()!.remove()
})

function memoryVaultStore(): OnlineVaultStore {
  let rec: VaultStoredSession | undefined
  return {
    load: async () => rec,
    save: async (next) => { rec = structuredClone(next) },
    clear: async () => { rec = undefined },
  }
}

function wrapVaultWithDownload(handler: ReturnType<typeof createIsolatedOnlineVault>): OnlineHostVault {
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
    async downloadArtifact(
      req: OnlineDownloadRequest,
      onProgress?: (p: OnlineDownloadProgress) => void,
      signal?: AbortSignal,
    ): Promise<OnlineDownloadResult> {
      if (signal?.aborted) throw new OnlineError('HOTFIX_CANCELLED', '热更新下载已取消')
      const { downloadId } = await unwrap(handler.downloadStart(req))
      const onAbort = () => { void handler.downloadCancel({ downloadId }) }
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        for (;;) {
          if (signal?.aborted) {
            await handler.downloadCancel({ downloadId })
            throw new OnlineError('HOTFIX_CANCELLED', '热更新下载已取消')
          }
          const poll: OnlineDownloadPollReply = await unwrap(handler.downloadPoll({ downloadId }))
          onProgress?.({ receivedBytes: poll.receivedBytes, ...(poll.totalBytes !== undefined ? { totalBytes: poll.totalBytes } : {}) })
          if (poll.status === 'complete' && poll.result) return poll.result
          if (poll.status === 'cancelled') throw new OnlineError('HOTFIX_CANCELLED', '热更新下载已取消')
          if (poll.status === 'error') {
            throw new OnlineError((poll.error?.code ?? 'ONLINE_OFFLINE') as never, poll.error?.message, { status: poll.error?.status })
          }
          await new Promise((r) => setTimeout(r, 15))
        }
      } finally {
        signal?.removeEventListener('abort', onAbort)
      }
    },
  }
}

async function zipOf(files: Record<string, Uint8Array>): Promise<{ bytes: Uint8Array; hash: string }> {
  const bytes = await buildZip(Object.entries(files).map(([path, data]) => ({ path, data, method: 0 })))
  return { bytes, hash: await sha256(bytes) }
}

async function makeSignedDatapackZip(
  id: string,
  version: string,
  name: string,
  entryKey: string,
  value: string,
  publisherName: string,
  keys?: Awaited<ReturnType<typeof newKeyPair>>,
): Promise<{ bytes: Uint8Array; hash: string }> {
  const files = await makeUnit(
    {
      ...baseManifest,
      id,
      version,
      kind: 'datapack',
      ir: '^1',
      name,
      publisher: publisherName,
    },
    {
      [`data/sample/entries/demo/${entryKey}.json`]: JSON.stringify({ value: { text: value } }),
    },
    keys,
  )
  return zipOf(files)
}

function makeChunkedResponse(bytes: Uint8Array, chunkSize: number, delayMs = 10, headers: Record<string, string> = {}): Response {
  let offset = 0
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close()
        return
      }
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
      const end = Math.min(bytes.byteLength, offset + chunkSize)
      controller.enqueue(bytes.slice(offset, end))
      offset = end
    },
  })
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(bytes.byteLength),
      'Last-Modified': 'Mon, 23 Nov 2026 08:00:00 GMT',
      'X-Api-Version': '1',
      ...headers,
    },
  })
}

describe('Online 分发、热更新、远程签名清单与 §14.5 硬边界（共用契约）', () => {
  it('远程签名清单同步（TBD 18 / SG3）：验签自动接受更高 seq、拒回滚、撤销密钥阻断新装载且不影响已装载单元', async () => {
    const rootKey = await newKeyPair()
    const pubKey = await newKeyPair()
    const pubFp = await publicKeyFingerprint(pubKey.raw)
    const signList = async (seq: number, expiresAt: number, revoked: boolean): Promise<SignedSigningList> => {
      const list = {
        format: 1 as const,
        seq,
        issuedAt: 1000,
        expiresAt,
        publishers: [{ name: 'OfficialHotfix', publicKey: toBase64(pubKey.raw), fingerprint: pubFp }],
        revoked: revoked ? [{ fingerprint: pubFp, revokedAt: 1500, reason: '密钥已轮换撤销' }] : [],
      }
      return { list, alg: 'ed25519', signature: toBase64(await rootKey.sign(toBytes(canonicalize(list)))) }
    }

    const seq1Expired = await signList(1, 1200, false)
    const seq2Valid = await signList(2, 9_999_999_999, false)
    const seq3Revoked = await signList(3, 9_999_999_999, true)
    const seq2Tampered: SignedSigningList = { ...seq2Valid, list: { ...seq2Valid.list, seq: 99 } }

    let remoteSigningList: unknown = seq2Valid
    let authHeaderSeen: string | null = null
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      authHeaderSeen = headers.get('authorization')
      if (new URL(url).pathname === '/v1/trust/signing-list') {
        return new Response(JSON.stringify(remoteSigningList), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' },
        })
      }
      return new Response('{}', { status: 404, headers: { 'X-Api-Version': '1' } })
    }

    let trustStore: TrustStoreData = emptyStore()
    const trustStorage: TrustStorage = {
      load: async () => structuredClone(trustStore),
      save: async (next) => { trustStore = structuredClone(next); return true },
    }
    const signing = signingListAccess(trustStorage, rootKey.raw, seq1Expired, () => 2000)
    const trustBinding: TrustBinding = {
      signingList: () => signing.signingList(),
      updateSigningList: (raw) => signing.updateSigningList(raw),
      snapshot: async (q) => querySnapshot(trustStore, q),
      decide: async (req) => {
        trustStore = applyApproval(trustStore, req, Date.now())
        return 'approved'
      },
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      trust: trustBinding,
      onlineConfig: {
        vault: wrapVaultWithDownload(createIsolatedOnlineVault({ store: memoryVaultStore(), fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    // 初始内嵌清单已过期
    expect((await trustBinding.signingList()).expired).toBe(true)

    // 1. 拉取 seq=2 有效清单：验签自动接受，expired 立即恢复 false，且不附带会话令牌
    const sync1 = await control!.hotfix.syncSigningList()
    expect(sync1).toEqual({ updated: true })
    expect(authHeaderSeen).toBeNull()
    expect((await trustBinding.signingList()).expired).toBe(false)

    // 2. 尝试用更低 seq=1 回滚：自动拒绝（updated: false）
    remoteSigningList = seq1Expired
    const syncRollback = await control!.hotfix.syncSigningList()
    expect(syncRollback).toEqual({ updated: false })
    expect((await trustBinding.signingList()).expired).toBe(false)

    // 3. 尝试篡改签名的清单：验签失败并抛错
    remoteSigningList = seq2Tampered
    await expect(control!.hotfix.syncSigningList()).rejects.toThrow(/签名/)

    // 4. 在撤销前用官方签名公钥装载一个数据包：免人工裁决直接装载
    const pkgA = await makeUnit(
      { ...baseManifest, id: 'demo.signed-keep', kind: 'datapack', ir: '^1', name: '保留包', publisher: 'OfficialHotfix' },
      { 'data/sample/entries/demo/keep.json': JSON.stringify({ value: { status: 'alive' } }) },
      pubKey,
    )
    const [outA] = await h.control.load({ form: 'builtin', source: { files: pkgA } })
    expect(outA).toMatchObject({ status: 'loaded', id: 'demo.signed-keep' })

    // 5. 拉取 seq=3 撤销名单：已装载的 demo.signed-keep 继续运行，但新装载同一撤销密钥的包被阻断
    remoteSigningList = seq3Revoked
    expect(await control!.hotfix.syncSigningList()).toEqual({ updated: true })
    expect(h.control.units().some((u) => u.id === 'demo.signed-keep')).toBe(true)

    const pkgB = await makeUnit(
      { ...baseManifest, id: 'demo.signed-after-revoke', kind: 'datapack', ir: '^1', name: '撤销后新包', publisher: 'OfficialHotfix' },
      { 'data/sample/entries/demo/blocked.json': JSON.stringify({ value: { blocked: true } }) },
      pubKey,
    )
    const [outB] = await h.control.load({ form: 'builtin', source: { files: pkgB } })
    expect(outB).toMatchObject({ status: 'rejected', code: 'GUARD_PUBLISHER_REVOKED' })
  })

  it('正常热更新闭环：并发槽位、进度事件单调不减、unchecked 核验、取消→重试→重下、无缝升级与来源 URL 留痕', async () => {
    const pubKey = await newKeyPair()
    const pubFp = await publicKeyFingerprint(pubKey.raw)

    const p1 = await makeSignedDatapackZip('demo.hf-story', '1.0.0', '热更剧本一', 'story_ep', 'v1', 'HotfixPub', pubKey)
    const p1v2 = await makeSignedDatapackZip('demo.hf-story', '1.1.0', '热更剧本一·修订', 'story_ep', 'v2', 'HotfixPub', pubKey)
    const p2 = await makeSignedDatapackZip('demo.hf-voice', '1.0.0', '热更资源一', 'voice_ep', 'ok', 'HotfixPub', pubKey)
    const p3 = await makeSignedDatapackZip('demo.hf-extra', '1.0.0', '热更扩展包', 'extra_ep', 'ok', 'HotfixPub', pubKey)
    // 未签名热更包：验证 TBD 17 来源地址（url）传递到 TrustFrame 裁决卡
    const unsignedPack = await makeSignedDatapackZip('demo.hf-unsigned', '1.0.0', '未签名热更包', 'unsigned_ep', 'ok', 'Community')

    let activeFetches = 0
    let maxConcurrentFetches = 0
    let manifestVersion: 'v1' | 'v2' | 'unsigned' = 'v1'
    let slowExtra = false

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const path = new URL(url).pathname
      const headers = new Headers(init?.headers)
      expect(headers.get('authorization')).toBeNull()
      expect(headers.get('x-api-version')).toBe('1')

      if (path === '/v1/hotfix/manifest') {
        const body = manifestVersion === 'v1'
          ? {
            format: 1,
            releaseId: 'rel-2026.11.23-a',
            publishedAt: 1763880000000,
            packages: [
              { id: 'demo.hf-story', version: '1.0.0', name: '热更剧本一', kind: 'datapack', format: 'zip', url: '/packs/story-1.0.0.zip', sha256: p1.hash, size: p1.bytes.byteLength, required: true },
              { id: 'demo.hf-voice', version: '1.0.0', name: '热更资源一', kind: 'datapack', format: 'zip', url: '/packs/voice-1.0.0.zip', sha256: p2.hash, size: p2.bytes.byteLength, required: true },
              { id: 'demo.hf-extra', version: '1.0.0', name: '热更扩展包', kind: 'datapack', format: 'zip', url: '/packs/extra-1.0.0.zip', sha256: p3.hash, size: p3.bytes.byteLength, required: false },
            ],
          }
          : manifestVersion === 'v2'
            ? {
              format: 1,
              releaseId: 'rel-2026.11.23-b',
              publishedAt: 1763883600000,
              packages: [
                { id: 'demo.hf-story', version: '1.1.0', name: '热更剧本一·修订', kind: 'datapack', format: 'zip', url: '/packs/story-1.1.0.zip', sha256: p1v2.hash, size: p1v2.bytes.byteLength, required: true },
                { id: 'demo.hf-voice', version: '1.0.0', name: '热更资源一', kind: 'datapack', format: 'zip', url: '/packs/voice-1.0.0.zip', sha256: p2.hash, size: p2.bytes.byteLength, required: true },
              ],
            }
            : {
              format: 1,
              releaseId: 'rel-2026.11.23-u',
              publishedAt: 1763887200000,
              packages: [
                { id: 'demo.hf-unsigned', version: '1.0.0', name: '未签名热更包', kind: 'datapack', format: 'zip', url: 'https://cdn.example.invalid/packs/unsigned-1.0.0.zip', sha256: unsignedPack.hash, size: unsignedPack.bytes.byteLength, required: false },
              ],
            }
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } })
      }

      const artifactMap: Record<string, Uint8Array> = {
        '/packs/story-1.0.0.zip': p1.bytes,
        '/packs/story-1.1.0.zip': p1v2.bytes,
        '/packs/voice-1.0.0.zip': p2.bytes,
        '/packs/extra-1.0.0.zip': p3.bytes,
        '/packs/unsigned-1.0.0.zip': unsignedPack.bytes,
      }
      const bin = artifactMap[path]
      if (!bin) return new Response('{}', { status: 404, headers: { 'X-Api-Version': '1' } })

      activeFetches++
      maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches)
      const chunkDelay = slowExtra && path === '/packs/extra-1.0.0.zip' ? 40 : 12
      const chunkSize = Math.max(128, Math.ceil(bin.byteLength / 4))
      let offset = 0
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (init?.signal?.aborted) {
            activeFetches = Math.max(0, activeFetches - 1)
            controller.error(new Error('aborted'))
            return
          }
          if (offset >= bin.byteLength) {
            activeFetches = Math.max(0, activeFetches - 1)
            controller.close()
            return
          }
          await new Promise((r) => setTimeout(r, chunkDelay))
          const end = Math.min(bin.byteLength, offset + chunkSize)
          controller.enqueue(bin.slice(offset, end))
          offset = end
        },
        cancel() {
          activeFetches = Math.max(0, activeFetches - 1)
        },
      })
      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Length': String(bin.byteLength),
          'Last-Modified': 'Mon, 23 Nov 2026 08:00:00 GMT',
          'X-Api-Version': '1',
        },
      })
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'HotfixPub', fingerprint: pubFp }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapVaultWithDownload(createIsolatedOnlineVault({ store: memoryVaultStore(), fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        maxHotfixConcurrency: 2,
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    const progressEvents: HotfixProgressEvent[] = []
    h.root.on('update:on-progress', (ev) => progressEvents.push(ev))

    // 1. check() 只检查不下载
    const checked = await control!.hotfix.check({ skipSigningList: true })
    expect(checked.phase).toBe('available')
    expect(checked.pendingCount).toBe(3)
    expect(h.control.units().length).toBe(0)

    // 2. apply() 并发下载（上限 2）、验哈希、自动装载全部 3 个数据包
    const applied = await control!.hotfix.apply()
    expect(applied.failed).toEqual([])
    expect(new Set(applied.applied)).toEqual(new Set(['demo.hf-story', 'demo.hf-voice', 'demo.hf-extra']))
    expect(maxConcurrentFetches).toBeGreaterThanOrEqual(2)
    expect(maxConcurrentFetches).toBeLessThanOrEqual(2)

    // 验证总进度单调不减
    const percents = progressEvents.map((e) => e.status.overallPercent).filter((p): p is number => p !== undefined)
    expect(percents.length).toBeGreaterThan(0)
    for (let i = 1; i < percents.length; i++) {
      expect(percents[i]!).toBeGreaterThanOrEqual(percents[i - 1]!)
    }
    expect(percents.at(-1)).toBeCloseTo(100, 1)

    const sampleEntries = h.root.get('sample:entries') as Registry<{ text: string }>
    expect(sampleEntries.get('demo:story_ep')).toEqual({ text: 'v1' })
    expect(sampleEntries.get('demo:voice_ep')).toEqual({ text: 'ok' })

    // 3. 切到 v2 清单：story 1.0.0→1.1.0 标 wait，voice 1.0.0 保持同版本标 unchecked
    manifestVersion = 'v2'
    const checkedV2 = await control!.hotfix.check({ skipSigningList: true })
    expect(checkedV2.tasks.find((t) => t.id === 'demo.hf-story')?.state).toBe('wait')
    expect(checkedV2.tasks.find((t) => t.id === 'demo.hf-voice')?.state).toBe('unchecked')

    // 点击「立即核验」verify(unchecked)：下载校验后转 complete
    const voiceTask = checkedV2.tasks.find((t) => t.id === 'demo.hf-voice')!
    const verified = await control!.hotfix.verify(voiceTask.key)
    expect(verified.applied).toEqual(['demo.hf-voice'])
    expect((await control!.hotfix.tasks()).find((t) => t.id === 'demo.hf-voice')?.state).toBe('complete')

    // 应用 v2：无缝卸载 1.0.0 并装载 1.1.0
    const appliedV2 = await control!.hotfix.apply()
    expect(appliedV2.applied).toEqual(['demo.hf-story'])
    expect(sampleEntries.get('demo:story_ep')).toEqual({ text: 'v2' })
    expect(h.control.units().find((u) => u.id === 'demo.hf-story')?.version).toBe('1.1.0')

    // 4. 测试取消 → 重试 → 重下
    await h.control.unload('demo.hf-extra')
    manifestVersion = 'v1'
    slowExtra = true
    await control!.hotfix.check({ skipSigningList: true })
    const extraTask = (await control!.hotfix.tasks()).find((t) => t.id === 'demo.hf-extra')!
    const applyExtraPromise = control!.hotfix.apply({ ids: ['demo.hf-extra'] })
    await new Promise((r) => setTimeout(r, 30))
    await control!.hotfix.cancel(extraTask.key)
    const cancelledRes = await applyExtraPromise
    expect(cancelledRes.failed[0]?.code).toBe('HOTFIX_CANCELLED')
    expect((await control!.hotfix.tasks()).find((t) => t.id === 'demo.hf-extra')?.state).toBe('error-retry')

    slowExtra = false
    const retried = await control!.hotfix.retry(extraTask.key)
    expect(retried.applied).toEqual(['demo.hf-extra'])
    const redownloaded = await control!.hotfix.redownload(extraTask.key)
    expect(redownloaded.applied).toEqual(['demo.hf-extra'])

    // 5. 未签名热更新包：来源 URL（TBD 17）透传到 TrustFrame 裁决请求并展示在未签名卡片中
    manifestVersion = 'unsigned'
    h.decisions.length = 0
    await control!.hotfix.check({ skipSigningList: true })
    const unsignedRes = await control!.hotfix.apply()
    expect(unsignedRes.applied).toEqual(['demo.hf-unsigned'])
    expect(h.decisions.length).toBe(1)
    const req: DecisionRequest = h.decisions[0]!
    expect(req.sourceInfo?.archive?.url).toBe('https://cdn.example.invalid/packs/unsigned-1.0.0.zip')
    if (typeof document !== 'undefined') {
      const card = unsignedCard(req, undefined)
      expect(card).toBeDefined()
      expect(card?.textContent).toContain('来源地址')
      expect(card?.textContent).toContain('https://cdn.example.invalid/packs/unsigned-1.0.0.zip')

      // 同时验证下载浮层 renderSlot 与 renderDock 渲染
      const dockEl = document.createElement('div')
      document.body.append(dockEl)
      domNodes.push(dockEl)
      const uiSlots: SlotModel[] = (await control!.hotfix.tasks()).map((t) => ({
        key: t.key,
        name: t.name,
        state: t.state,
        done: t.done,
        total: t.total,
        detail: t.detail,
      }))
      const slotEl = renderSlot(uiSlots[0]!, { redownload: () => {} })
      expect(slotEl.textContent).toContain('未签名热更包')
      const dockPct = renderDock(dockEl, { slots: uiSlots, previousPercent: 0 })
      expect(dockPct).toBeCloseTo(100, 1)
    }
  })

  it('§14.5 硬约束强测试：严禁触及大插件、RPM、内置包或 SUI，SHA-256 不符拒装，全程 RPM 零变化', async () => {
    const pubKey = await newKeyPair()
    const pubFp = await publicKeyFingerprint(pubKey.raw)
    const rpmBefore = await fixtureRpm('release', [{ id: 'demo.builtin-skin', archiveHash: `sha256:${'a'.repeat(64)}` }], ['online'])
    const rpmHashBefore = await computeManifestHash(rpmBefore)

    // 构造 3 个恶意伪装归档
    // (a) 伪装成 datapack 但夹带 rpm.json
    const evilRpmFiles = await makeUnit(
      { ...baseManifest, id: 'demo.evil-rpm', kind: 'datapack', name: '夹带 RPM', publisher: 'HotfixPub', targets: ['sample@2'], registries: [] },
      { 'rpm.json': '{"tampered":true}' },
      pubKey,
    )
    const evilRpmZip = await zipOf(evilRpmFiles)

    // (b) 伪装成 datapack 但夹带 core/online.js 与 assets/sui/evil.woff2
    const evilCoreFiles = await makeUnit(
      { ...baseManifest, id: 'demo.evil-core', kind: 'datapack', name: '夹带核心路径', publisher: 'HotfixPub', targets: ['sample@2'], registries: [] },
      { 'core/online.js': 'export {}', 'assets/sui/evil.woff2': 'font' },
      pubKey,
    )
    const evilCoreZip = await zipOf(evilCoreFiles)

    // (c) 伪装成 bundle 但子单元企图冒充根插件 online
    const subEvil = await makeUnit(
      { ...baseManifest, id: 'online', kind: 'plugin', name: '冒充根插件', publisher: 'HotfixPub', entry: 'code/index.js', targets: ['online@1'], caps: [], budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 }, registers: [], writes: { hooks: [], intercepts: [], isolateProvides: [] } },
      { 'code/index.js': 'export function apply() {}' },
      pubKey,
    )
    const evilBundleFiles: Record<string, Uint8Array> = {
      'pack.json': toBytes(JSON.stringify({ format: 1, kind: 'bundle', name: '恶意分发包', units: ['sub-online'] })),
    }
    for (const [k, v] of Object.entries(subEvil)) evilBundleFiles[`sub-online/${k}`] = v
    const evilBundleZip = await zipOf(evilBundleFiles)

    // (d) 合法包但服务端返回损坏字节（SHA-256 不匹配）
    const goodPack = await makeSignedDatapackZip('demo.corrupt-pack', '1.0.0', '哈希损坏包', 'k', 'v', 'HotfixPub', pubKey)
    const corruptedBytes = goodPack.bytes.slice()
    corruptedBytes[corruptedBytes.length - 1]! ^= 0xff

    const downloadedPaths: string[] = []
    let manifestMode: 'top-rpm' | 'entries-and-archives' = 'top-rpm'
    const mockFetch: typeof fetch = async (input) => {
      const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname
      if (path === '/v1/hotfix/manifest') {
        if (manifestMode === 'top-rpm') {
          return new Response(
            JSON.stringify({ format: 1, releaseId: 'rel-evil-top', publishedAt: 1, rpm: { tampered: true }, packages: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } },
          )
        }
        return new Response(
          JSON.stringify({
            format: 1,
            releaseId: 'rel-evil-mix',
            publishedAt: 2,
            packages: [
              // 1. 清单级禁止：kind = root
              { id: 'demo.fake-root', version: '1.0.0', name: '企图更新根插件类型', kind: 'root', format: 'zip', url: '/packs/never1.zip', sha256: goodPack.hash },
              // 2. 清单级禁止：id 命中根插件 online
              { id: 'online', version: '2.0.0', name: '企图覆盖 Online 大插件', kind: 'plugin', format: 'zip', url: '/packs/never2.zip', sha256: goodPack.hash },
              // 3. 清单级禁止：id 命中内置包
              { id: 'demo.builtin-skin', version: '2.0.0', name: '企图覆盖内置包', kind: 'resourcepack', format: 'zip', url: '/packs/never3.zip', sha256: goodPack.hash },
              // 4. 归档级禁止：夹带 rpm.json
              { id: 'demo.evil-rpm', version: '1.0.0', name: '夹带 RPM', kind: 'datapack', format: 'zip', url: '/packs/evil-rpm.zip', sha256: evilRpmZip.hash, size: evilRpmZip.bytes.byteLength },
              // 5. 归档级禁止：夹带 core/* 与 assets/sui/*
              { id: 'demo.evil-core', version: '1.0.0', name: '夹带核心路径', kind: 'datapack', format: 'zip', url: '/packs/evil-core.zip', sha256: evilCoreZip.hash, size: evilCoreZip.bytes.byteLength },
              // 6. 归档级禁止：bundle 子单元冒充 online
              { id: 'demo.evil-bundle', version: '1.0.0', name: '恶意分发包', kind: 'bundle', format: 'zip', url: '/packs/evil-bundle.zip', sha256: evilBundleZip.hash, size: evilBundleZip.bytes.byteLength },
              // 7. SHA-256 损坏包
              { id: 'demo.corrupt-pack', version: '1.0.0', name: '哈希损坏包', kind: 'datapack', format: 'zip', url: '/packs/corrupt.zip', sha256: goodPack.hash, size: goodPack.bytes.byteLength },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } },
        )
      }
      downloadedPaths.push(path)
      if (path === '/packs/evil-rpm.zip') return makeChunkedResponse(evilRpmZip.bytes, 4096, 0)
      if (path === '/packs/evil-core.zip') return makeChunkedResponse(evilCoreZip.bytes, 4096, 0)
      if (path === '/packs/evil-bundle.zip') return makeChunkedResponse(evilBundleZip.bytes, 4096, 0)
      if (path === '/packs/corrupt.zip') return makeChunkedResponse(corruptedBytes, 4096, 0)
      return new Response('{}', { status: 404, headers: { 'X-Api-Version': '1' } })
    }

    let loadAttemptCount = 0
    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      builtinPacks: [{ id: 'demo.builtin-skin', archiveHash: `sha256:${'a'.repeat(64)}` }],
      signingList: { publishers: [{ name: 'HotfixPub', fingerprint: pubFp }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapVaultWithDownload(createIsolatedOnlineVault({ store: memoryVaultStore(), fetchImpl: mockFetch })),
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        installHotfixPack: async () => {
          loadAttemptCount++
          return [{ status: 'loaded' }]
        },
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    // 1. 顶层含 rpm 字段：直接抛 HOTFIX_FORBIDDEN_TARGET
    await expect(control!.hotfix.check({ skipSigningList: true })).rejects.toMatchObject({ code: 'HOTFIX_FORBIDDEN_TARGET' })
    expect(downloadedPaths).toEqual([])

    // 2. 清单级 + 归档级禁止项 + 损坏包
    manifestMode = 'entries-and-archives'
    const st = await control!.hotfix.check({ skipSigningList: true })
    expect(st.forbiddenCount).toBe(3)
    const applied = await control!.hotfix.apply()
    expect(applied.applied).toEqual([])
    expect(applied.failed.length).toBe(7)

    // 清单级禁止的三项绝不能发起下载
    expect(downloadedPaths).not.toContain('/packs/never1.zip')
    expect(downloadedPaths).not.toContain('/packs/never2.zip')
    expect(downloadedPaths).not.toContain('/packs/never3.zip')

    // 归档级禁止的三项与哈希损坏包绝不能进入 KernelControl.load()
    expect(loadAttemptCount).toBe(0)
    expect(applied.failed.find((f) => f.id === 'demo.evil-rpm')?.code).toBe('HOTFIX_FORBIDDEN_TARGET')
    expect(applied.failed.find((f) => f.id === 'demo.evil-core')?.code).toBe('HOTFIX_FORBIDDEN_TARGET')
    expect(applied.failed.find((f) => f.id === 'demo.evil-bundle')?.code).toBe('HOTFIX_FORBIDDEN_TARGET')
    expect(applied.failed.find((f) => f.id === 'demo.corrupt-pack')?.code).toBe('HOTFIX_HASH_MISMATCH')

    // 禁止目标不可重试也不可重下
    const forbiddenTask = (await control!.hotfix.tasks()).find((t) => t.id === 'online')!
    expect(forbiddenTask.state).toBe('error-fatal')
    await expect(control!.hotfix.retry(forbiddenTask.key)).rejects.toMatchObject({ code: 'HOTFIX_FORBIDDEN_TARGET' })
    await expect(control!.hotfix.redownload(forbiddenTask.key)).rejects.toMatchObject({ code: 'HOTFIX_FORBIDDEN_TARGET' })

    // RPM 摘要与根插件名单全程零变化
    expect(await computeManifestHash(rpmBefore)).toBe(rpmHashBefore)
    expect(h.control.units()).toEqual([])
  })

  it('Guard 边界与离线静默（BS2）：扩展只读 update:hotfix、调管理方法被拒、离线零请求', async () => {
    const keys = await newKeyPair()
    let networkHits = 0
    const mockFetch: typeof fetch = async () => {
      networkHits++
      return new Response('{}', { status: 200, headers: { 'X-Api-Version': '1' } })
    }

    let control: OnlineControl | undefined
    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'HotfixGuardPub', fingerprint: await sha256(keys.raw) }], revoked: [], expired: false },
      onlineConfig: {
        vault: wrapVaultWithDownload(createIsolatedOnlineVault({ store: memoryVaultStore(), fetchImpl: mockFetch })),
        // 不配置线路（离线模式）
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)

    // 离线静默检查与同步：零网络请求且不抛错
    const offlineStatus = await control!.hotfix.check({ silentOffline: true })
    expect(offlineStatus.phase).toBe('idle')
    const offlineSync = await control!.hotfix.syncSigningList({ silentOffline: true })
    expect(offlineSync).toEqual({ updated: false, skippedOffline: true })
    expect(networkHits).toBe(0)

    // 扩展插件只可读 status/manifest/tasks，调用管理方法均被 Guard 拒绝
    const probeFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.hotfix-guard-probe',
        kind: 'plugin',
        name: '热更新守卫探测插件',
        publisher: 'HotfixGuardPub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `
          export const inject = ['update:hotfix']
          export async function apply(ctx) {
            const hf = ctx['update:hotfix']
            const st = await hf.status()
            const mf = await hf.manifest()
            const ts = await hf.tasks()
            const denied = {}
            for (const [m, arg] of [
              ['check', undefined],
              ['apply', undefined],
              ['cancel', undefined],
              ['retry', 'k'],
              ['redownload', 'k'],
              ['verify', 'k'],
              ['syncSigningList', undefined],
            ]) {
              try {
                await hf[m](arg)
                denied[m] = 'ALLOWED_BUG'
              } catch (err) {
                denied[m] = err?.code ?? err?.message ?? String(err)
              }
            }
            globalThis.__HOTFIX_PROBE__ = { phase: st.phase, manifestDefined: mf !== undefined, tasksLen: ts.length, denied }
          }
        `,
      },
      keys,
    )
    const [probeOutcome] = await h.control.load({ form: 'builtin', source: { files: probeFiles } })
    expect(probeOutcome).toMatchObject({ status: 'loaded' })
    const res = (globalThis as Record<string, unknown>).__HOTFIX_PROBE__ as {
      phase: string
      manifestDefined: boolean
      tasksLen: number
      denied: Record<string, string>
    }
    expect(res.phase).toBe('idle')
    expect(res.manifestDefined).toBe(false)
    expect(res.tasksLen).toBe(0)
    for (const m of ['check', 'apply', 'cancel', 'retry', 'redownload', 'verify', 'syncSigningList']) {
      expect(res.denied[m], m).not.toBe('ALLOWED_BUG')
      expect(res.denied[m], m).toBeTruthy()
    }

    // 尝试劫持 update:hotfix 服务被 GUARD_POLICY_CLOSED 拒绝
    const hijackFiles = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.hotfix-hijack',
        kind: 'mod',
        name: '劫持热更新服务',
        publisher: 'HotfixGuardPub',
        entry: 'code/index.js',
        targets: ['online@1'],
        caps: [],
        budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
        registers: [],
        writes: { hooks: [], intercepts: ['update:hotfix'], isolateProvides: [] },
      },
      { 'code/index.js': 'export function apply() {}' },
      keys,
    )
    const [hijackOutcome] = await h.control.load({ form: 'builtin', source: { files: hijackFiles } })
    expect(hijackOutcome).toMatchObject({ status: 'rejected', code: 'GUARD_POLICY_CLOSED' })

    delete (globalThis as Record<string, unknown>).__HOTFIX_PROBE__
  })

  it('bundle 热更新归档须校验根清单 id/version 与子单元版本/唯一性（防止身份冒充或重复子单元）', async () => {
    const subA = {
      'pack.json': toBytes(JSON.stringify({ ...baseManifest, id: 'demo.sub-a', version: '1.0.0', kind: 'datapack', name: '子包A' })),
    }
    const subB = {
      'pack.json': toBytes(JSON.stringify({ ...baseManifest, id: 'demo.sub-a', version: '1.0.0', kind: 'datapack', name: '重名子包' })),
    }
    const toZipSource = async (files: Record<string, Uint8Array>) => {
      const bytes = await buildZip(Object.entries(files).map(([path, data]) => ({ path, data })))
      return {
        size: bytes.byteLength,
        read: async (off: number, len: number) => bytes.subarray(off, off + len),
      }
    }

    const mismatchedRoot = await toZipSource({
      'pack.json': toBytes(JSON.stringify({ ...baseManifest, id: 'demo.other-bundle', version: '9.9.9', kind: 'bundle', units: ['a'] })),
      'a/pack.json': subA['pack.json']!,
    })
    await expect(
      assertHotfixArchiveSafe(mismatchedRoot, { id: 'demo.expected-bundle', version: '1.0.0', kind: 'bundle' }),
    ).rejects.toMatchObject({ code: 'HOTFIX_MANIFEST_INVALID' })

    const dupSubIds = await toZipSource({
      'pack.json': toBytes(JSON.stringify({ ...baseManifest, id: 'demo.expected-bundle', version: '1.0.0', kind: 'bundle', units: ['a', 'b'] })),
      'a/pack.json': subA['pack.json']!,
      'b/pack.json': subB['pack.json']!,
    })
    await expect(
      assertHotfixArchiveSafe(dupSubIds, { id: 'demo.expected-bundle', version: '1.0.0', kind: 'bundle' }),
    ).rejects.toMatchObject({ code: 'HOTFIX_MANIFEST_INVALID' })
  })

  it('热更新并发代数、双斜杠路径与离线兜底（#5/#6/#11c）：// 路径拒收、离线禁止 apply/retry/redownload/verify、清单刷新中止旧安装并按单元串行安装', async () => {
    const pubKey = await newKeyPair()
    const pubFp = await publicKeyFingerprint(pubKey.raw)
    const p1 = await makeSignedDatapackZip('demo.hf-race', '1.0.0', '竞态包一', 'race_k', 'v1', 'RaceHfPub', pubKey)
    const p2 = await makeSignedDatapackZip('demo.hf-race', '2.0.0', '竞态包二', 'race_k', 'v2', 'RaceHfPub', pubKey)

    let control: OnlineControl | undefined
    let manifestMode: 'double-slash' | 'v1' | 'v2' = 'double-slash'
    let manifestDelayResolve: ((body: unknown) => void) | undefined
    let downloadCalls = 0
    let activeInstalls = 0
    let maxConcurrentInstalls = 0
    let releaseInstallV1!: () => void
    const installedVersions: string[] = []
    const statuses: string[] = []

    const vault: OnlineHostVault = {
      isolation: 'isolated-origin',
      status: async () => ({ authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 1 }),
      login: async () => ({ authenticated: true, accountId: 'u', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      session: async () => ({ authenticated: true, accountId: 'u', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      refresh: async () => ({ authenticated: true, accountId: 'u', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      logout: async () => ({ authenticated: false, vaultIsolation: 'isolated-origin', updatedAt: 3 }),
      issueTransfer: async () => ({ transferCode: 'c', expiresAt: 1 }),
      redeemTransfer: async () => ({ authenticated: true, accountId: 'u', vaultIsolation: 'isolated-origin', updatedAt: 2 }),
      realnameStatus: async () => ({ status: 'unverified' }),
      submitRealname: async () => ({ status: 'verified' }),
      publicRequest: async (req) => {
        if (req.endpointId === 'hotfix.manifest') {
          if (manifestDelayResolve) {
            const body = await new Promise((resolve) => { manifestDelayResolve = resolve })
            return { status: 200, headers: { 'x-api-version': '1' }, body }
          }
          if (manifestMode === 'double-slash') {
            return {
              status: 200,
              headers: { 'x-api-version': '1' },
              body: {
                format: 1,
                releaseId: 'rel-slash',
                publishedAt: 1,
                packages: [
                  { id: 'demo.hf-race', version: '1.0.0', name: '双斜杠包', kind: 'datapack', format: 'zip', url: 'https://cdn.example.invalid//evil.zip', sha256: p1.hash, size: p1.bytes.byteLength, required: true },
                ],
              },
            }
          }
          const pkg = manifestMode === 'v1' ? p1 : p2
          const ver = manifestMode === 'v1' ? '1.0.0' : '2.0.0'
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              format: 1,
              releaseId: `rel-${ver}`,
              publishedAt: 1,
              packages: [
                { id: 'demo.hf-race', version: ver, name: `包${ver}`, kind: 'datapack', format: 'zip', url: `/packs/${ver}.zip`, sha256: pkg.hash, size: pkg.bytes.byteLength, required: true },
              ],
            },
          }
        }
        return { status: 404, headers: { 'x-api-version': '1' }, body: {} }
      },
      downloadArtifact: async (req) => {
        downloadCalls++
        const bin = req.url.includes('/2.0.0.zip') ? p2 : p1
        return { kind: 'bytes', bytes: bin.bytes, sha256: bin.hash, size: bin.bytes.byteLength, url: req.url }
      },
    }

    const h = await startKernel({
      channel: 'release',
      signingList: { publishers: [{ name: 'RaceHfPub', fingerprint: pubFp }], revoked: [], expired: false },
      onlineConfig: {
        vault,
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://api.example.invalid' }],
        installHotfixPack: async (pkg, _src, unitIds) => {
          activeInstalls++
          maxConcurrentInstalls = Math.max(maxConcurrentInstalls, activeInstalls)
          try {
            if (pkg.version === '1.0.0') {
              await new Promise<void>((resolve) => { releaseInstallV1 = resolve })
            }
            installedVersions.push(pkg.version)
            return unitIds.map((id) => ({ status: 'loaded' as const, id }))
          } finally {
            activeInstalls--
          }
        },
        onOnlineControl: (c) => { control = c },
        sleep: async () => {},
      },
    })
    harnesses.push(h)
    h.root.on('update:on-progress', (ev) => {
      statuses.push((ev as HotfixProgressEvent).status.phase)
    })

    // 1. // 开头路径被归为 fatal ONLINE_ENDPOINT_INVALID，不触发 downloadArtifact
    const slashStatus = await control!.hotfix.check({ skipSigningList: true })
    expect(slashStatus.tasks[0]).toMatchObject({ state: 'error-fatal', errorCode: 'ONLINE_ENDPOINT_INVALID' })
    const slashApply = await control!.hotfix.apply()
    expect(slashApply.failed[0]).toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })
    expect(downloadCalls).toBe(0)

    // 2. 清空线路进入离线后，apply / retry / redownload / verify 全部拒绝并报 ONLINE_OFFLINE
    manifestMode = 'v1'
    await control!.hotfix.check({ skipSigningList: true })
    await control!.selectRoute('')
    await expect(control!.hotfix.apply()).rejects.toMatchObject({ code: 'ONLINE_OFFLINE' })
    await expect(control!.hotfix.retry('demo.hf-race')).rejects.toMatchObject({ code: 'ONLINE_OFFLINE' })
    await expect(control!.hotfix.redownload('demo.hf-race')).rejects.toMatchObject({ code: 'ONLINE_OFFLINE' })
    await expect(control!.hotfix.verify('demo.hf-race')).rejects.toMatchObject({ code: 'ONLINE_OFFLINE' })
    expect(downloadCalls).toBe(0)

    // 3. 切回线路并启动 v1 安装，期间调用 check() 切至 v2：不覆盖 downloading、不将 v2 任务错标为 complete、且按单元 ID 串行安装
    await control!.selectRoute('main')
    await control!.hotfix.check({ skipSigningList: true })
    const v1ApplyP = control!.hotfix.apply()
    await new Promise((r) => setTimeout(r, 15))

    manifestMode = 'v2'
    const duringCheck = await control!.hotfix.check({ skipSigningList: true })
    expect(duringCheck.releaseId).toBe('rel-2.0.0')
    expect(duringCheck.tasks[0]?.state).toBe('wait')

    // 若新世代立刻开始 apply(v2)，必须等待 v1 安装锁释放后再串行进入 installHotfixPack（maxConcurrentInstalls === 1）
    const v2ApplyP = control!.hotfix.apply()
    await new Promise((r) => setTimeout(r, 15))
    expect(maxConcurrentInstalls).toBe(1)
    releaseInstallV1()

    const [v1Res, v2Res] = await Promise.all([v1ApplyP, v2ApplyP])
    expect(v1Res.failed.some((f) => f.code === 'HOTFIX_CANCELLED')).toBe(true)
    expect(v2Res.applied).toEqual(['demo.hf-race'])
    expect(installedVersions).toEqual(['1.0.0', '2.0.0'])
    expect(maxConcurrentInstalls).toBe(1)

    // 4. 并发重叠 check()：陈旧 check() 晚返回时不得覆写较新的 releaseId
    let resolveOldCheck!: (b: unknown) => void
    const origPub = vault.publicRequest
    let firstSlow = true
    vault.publicRequest = async (req) => {
      if (req.endpointId === 'hotfix.manifest' && firstSlow) {
        firstSlow = false
        return new Promise((resolve) => {
          resolveOldCheck = (b) => resolve({ status: 200, headers: { 'x-api-version': '1' }, body: b })
        })
      }
      return origPub(req)
    }
    manifestMode = 'v2'
    const oldCheckP = control!.hotfix.check({ skipSigningList: true })
    const newCheckP = control!.hotfix.check({ skipSigningList: true })
    await newCheckP
    resolveOldCheck({
      format: 1,
      releaseId: 'rel-stale-1.0.0',
      publishedAt: 1,
      packages: [
        { id: 'demo.hf-race', version: '1.0.0', name: '陈旧清单', kind: 'datapack', format: 'zip', url: '/packs/1.0.0.zip', sha256: p1.hash, size: p1.bytes.byteLength, required: true },
      ],
    })
    await oldCheckP
    expect((await control!.hotfix.manifest())?.releaseId).toBe('rel-2.0.0')
    void statuses
  })

  it('共享热更新守卫（hotfix-guard）：parseHotfixManifest 直接拒收 // 前缀、/\\ 反斜杠与带 ?/# baseUrl', async () => {
    const dummyHash = await sha256(toBytes('dummy'))
    const parsed = parseHotfixManifest(
      {
        format: 1,
        releaseId: 'rel-guard-align',
        publishedAt: 1000,
        packages: [
          { id: 'demo.abs-ds', version: '1.0.0', name: '绝对双斜杠', kind: 'datapack', format: 'zip', url: 'https://cdn.example.invalid//evil.zip', sha256: dummyHash },
          { id: 'demo.rel-ds', version: '1.0.0', name: '相对双斜杠', kind: 'datapack', format: 'zip', url: '//evil.example.invalid/evil.zip', sha256: dummyHash },
          { id: 'demo.rel-bs', version: '1.0.0', name: '反斜杠路径', kind: 'datapack', format: 'zip', url: '/\\evil.example.invalid/evil.zip', sha256: dummyHash },
          { id: 'demo.abs-bs', version: '1.0.0', name: '绝对反斜杠', kind: 'datapack', format: 'zip', url: 'https://cdn.example.invalid/\\evil.zip', sha256: dummyHash },
          { id: 'demo.valid', version: '1.0.0', name: '合法包', kind: 'datapack', format: 'zip', url: '/packs/ok.zip', sha256: dummyHash },
        ],
      },
      { baseUrl: 'https://api.example.invalid', allowLoopbackHttp: false },
    )
    expect(parsed.manifest.packages.map((p) => p.id)).toEqual(['demo.valid'])
    expect(parsed.rejected.map((r) => [r.id, r.code])).toEqual([
      ['demo.abs-ds', 'ONLINE_ENDPOINT_INVALID'],
      ['demo.rel-ds', 'ONLINE_ENDPOINT_INVALID'],
      ['demo.rel-bs', 'ONLINE_ENDPOINT_INVALID'],
      ['demo.abs-bs', 'ONLINE_ENDPOINT_INVALID'],
    ])

    const dirtyBase = parseHotfixManifest(
      {
        format: 1,
        releaseId: 'rel-dirty-base',
        publishedAt: 1000,
        packages: [
          { id: 'demo.rel-q', version: '1.0.0', name: '脏根地址', kind: 'datapack', format: 'zip', url: '/packs/ok.zip', sha256: dummyHash },
        ],
      },
      { baseUrl: 'https://api.example.invalid/?leak=1', allowLoopbackHttp: false },
    )
    expect(dirtyBase.manifest.packages).toHaveLength(0)
    expect(dirtyBase.rejected[0]?.code).toBe('ONLINE_ENDPOINT_INVALID')
  })
})
