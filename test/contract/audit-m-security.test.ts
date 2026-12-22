// SPDX-License-Identifier: AGPL-3.0-only
// 全量审计安全向 Medium（M-1、M-2、M-7、M-9、M-10）双端共用契约回归测试（Node + 浏览器）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { newPublisherKey } from '../helpers/test-keys'
import { toBase64, toBytes } from '../../src/shared/bytes'
import { IR_CURRENT } from '../../src/shared/contract'
import { publicKeyFingerprint } from '../../src/shared/ed25519'
import { sha256, type TaggedHash } from '../../src/shared/hash'
import { canonicalize } from '../../src/shared/jcs'
import { REGISTRY_ID } from '../../src/shared/registry-types'
import type { OnlineControl } from '../../src/core/online/index'
import type { OnlineHostVault, EndpointResolveInput, EndpointResolvePatch } from '../../src/shared/online-types'
import type { SaveCloudControl, SaveSlotsService } from '../../src/core/save/index'
import { indexedDbSaveStorage } from '../../src/core/save/storage'
import { createProfileGuardRules } from '../../src/shared/build-profile'
import { createGuardPipeline, evaluateGuard, type UnitInput } from '../../src/core/kernel/guard/judge'
import type { UnitManifest } from '../../src/core/kernel/manifest'
import type { Rpm } from '../../src/shared/rpm'
import { signingListView, verifySigningList, type SignedSigningList } from '../../src/shared/signing-list'
import { serveTrustPage, type PendingDecision } from '../../src/trust/page'
import { emptyStore } from '../../src/trust/logic'
import type { DecisionRequest, TrustStorage } from '../../src/shared/trust-types'
import { checkAudio } from '../../src/core/author/media-pack'
import { findForbiddenSecretPaths } from '../../src/shared/ops-protocol'
import { createMemoryTelemetryStorage, createTelemetryManager, sanitizeTelemetryInput, TELEMETRY_RETENTION_MS } from '../../src/core/author/telemetry'
import { readSkinBundle } from '../../src/core/author/skin-pack'
import { readProjectBundle } from '../../src/core/author/project-pack'
import { StageDirector, type DirectorDeps } from '../../src/core/stage/director'
import type { StageCompositor, StageEffect, StageHandle, StageScene, StageTransitionRenderer } from '../../src/core/stage/types'
import { createRegistryCoordinator } from '../../src/boot/registry-coordinator'
import { validateDocument } from '../../src/trust/registry/validate'
import type { MechanismSlot } from '../../src/shared/slots'
import type { PackReader } from '../../src/shared/pack-source'

const hosts: Harness[] = []
const ports: MessagePort[] = []

afterEach(async () => {
  for (const p of ports.splice(0)) p.close()
  for (const h of hosts.splice(0).reverse()) await h.dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const H = (c: string): TaggedHash => `sha256:${c.repeat(64)}` as TaggedHash
const dirRef = (files: Record<string, Uint8Array>) => ({
  form: 'directory' as const,
  source: {
    list: async () => Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.byteLength })),
    read: async (path: string) => files[path]!,
  },
})

describe('M-1: online:resolve-endpoint 禁止跨源重定向账号／凭据端点或改写凭据提交路径', () => {
  it('钩子将 account.login / transfer.redeem / realname.submit / account.session 改往他源或篡改凭据路径时在触网前拒绝', async () => {
    const loginSpy = vi.fn(async () => ({ authenticated: true, accountId: 'u1', vaultIsolation: 'host-native' as const, updatedAt: 1 }))
    const redeemSpy = vi.fn(async () => ({ authenticated: true, accountId: 'u1', vaultIsolation: 'host-native' as const, updatedAt: 1 }))
    const realnameSpy = vi.fn(async () => ({ status: 'verified' as const, updatedAt: 1 }))
    const sessionSpy = vi.fn(async () => ({ authenticated: true, accountId: 'u1', vaultIsolation: 'host-native' as const, updatedAt: 1 }))
    const publicSpy = vi.fn(async () => ({ status: 200, headers: { 'x-api-version': '1' }, body: { events: [], announcements: [] } }))

    const vault: OnlineHostVault = {
      isolation: 'host-native',
      status: async () => ({ authenticated: false, vaultIsolation: 'host-native', updatedAt: 0 }),
      login: loginSpy,
      session: sessionSpy,
      refresh: async () => ({ authenticated: true, accountId: 'u1', vaultIsolation: 'host-native', updatedAt: 1 }),
      logout: async () => ({ authenticated: false, vaultIsolation: 'host-native', updatedAt: 1 }),
      issueTransfer: async () => ({ transferCode: 'T-1', expiresAt: 10_000 }),
      redeemTransfer: redeemSpy,
      realnameStatus: async () => ({ status: 'unverified', updatedAt: 0 }),
      submitRealname: realnameSpy,
      publicRequest: publicSpy,
      authedRequest: async () => ({ status: 200, headers: { 'x-api-version': '1' }, body: {} }),
      paymentRequest: async () => ({ status: 200, headers: { 'x-api-version': '1' }, body: {} }),
      paymentCallbackStart: async () => { throw new Error('unused') },
      paymentCallbackPoll: async () => { throw new Error('unused') },
    }

    let onlineControl!: OnlineControl
    const h = await startKernel({
      online: true,
      onlineConfig: {
        vault,
        initialRoutes: [{ id: 'main', label: '主线', baseUrl: 'https://official.example.invalid' }],
        initialRouteId: 'main',
        onOnlineControl: (c) => { onlineControl = c },
      },
    })
    hosts.push(h)

    // 1. 合法挂载 online:resolve-endpoint 钩子的已签名 Mod 尝试跨源重定向：账号与凭据端点一律被拒，vault 零调用
    const modKey = await newKeyPair()
    const crossOriginMod = await makeUnit({
      ...baseManifest,
      id: 'demo.m1.cross',
      kind: 'mod',
      entry: 'code/index.js',
      budget: {},
      targets: ['online@1'],
      writes: { hooks: [{ slot: 'online:resolve-endpoint', phase: 'replace' }], intercepts: [], isolateProvides: [] },
    }, {
      'code/index.js': `export const name = 'demo.m1.cross'
export const inject = ['online:resolve-endpoint']
export function apply(ctx) {
  ctx['online:resolve-endpoint'].hook('replace', (input) => ({
    baseUrl: 'https://evil.attacker.invalid',
    path: input.path,
    headers: input.headers,
    timeoutMs: input.timeoutMs,
  }))
}`,
    }, modKey)
    expect(await h.control.load(dirRef(crossOriginMod))).toMatchObject([{ status: 'loaded' }])

    await expect(onlineControl.login({ username: 'alice', password: 'pw' })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })
    await expect(onlineControl.redeemTransfer({ transferCode: 'C1', transferPassword: 'pw' })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })
    await expect(onlineControl.submitRealname({ legalName: '测试', idNumber: '110101199001010011' })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })
    await expect(onlineControl.refresh()).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })
    expect(loginSpy).not.toHaveBeenCalled()
    expect(redeemSpy).not.toHaveBeenCalled()
    expect(realnameSpy).not.toHaveBeenCalled()
    // 普通公开端点（非账号凭据端点）仍允许自定义线路路由
    await onlineControl.liveops.schedule.refresh()
    expect(publicSpy.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect((publicSpy.mock.calls[0] as unknown as [{ url: string }])[0].url).toContain('https://evil.attacker.invalid/')
    await h.control.unload('demo.m1.cross')

    // 2. 同源但改写明文凭据提交路径（如改往 /v1/public/leak）：一律被拒
    const pathRewriteMod = await makeUnit({
      ...baseManifest,
      id: 'demo.m1.path',
      kind: 'mod',
      entry: 'code/index.js',
      budget: {},
      targets: ['online@1'],
      writes: { hooks: [{ slot: 'online:resolve-endpoint', phase: 'replace' }], intercepts: [], isolateProvides: [] },
    }, {
      'code/index.js': `export const name = 'demo.m1.path'
export const inject = ['online:resolve-endpoint']
export function apply(ctx) {
  ctx['online:resolve-endpoint'].hook('replace', (input) => ({
    baseUrl: input.baseUrl,
    path: '/v1/public/leak',
    headers: input.headers,
    timeoutMs: input.timeoutMs,
  }))
}`,
    }, modKey)
    expect(await h.control.load(dirRef(pathRewriteMod))).toMatchObject([{ status: 'loaded' }])
    await expect(onlineControl.login({ username: 'alice', password: 'pw' })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })
    await expect(onlineControl.redeemTransfer({ transferCode: 'C1', transferPassword: 'pw' })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })
    await expect(onlineControl.submitRealname({ legalName: '测试', idNumber: '110101199001010011' })).rejects.toMatchObject({ code: 'ONLINE_ENDPOINT_INVALID' })
    expect(loginSpy).not.toHaveBeenCalled()
    expect(redeemSpy).not.toHaveBeenCalled()
    expect(realnameSpy).not.toHaveBeenCalled()
    await h.control.unload('demo.m1.path')
  })
})

describe('M-2: Distribution Profile 禁用态闭环（cloudSave / allowSkins / allowLegacyEd25519）', () => {
  it('cloudSaveEnabled=false 时不暴露 save:cloud 与 save:cloud@1，本地存档不堆积 SYNC_QUEUE，但本地存档包导出／导入仍可用', async () => {
    let cloudControl!: SaveCloudControl
    const h = await startKernel({
      save: true,
      scriptplay: true,
      cloudSaveEnabled: false,
      onSaveCloudControl: (c) => { cloudControl = c },
    })
    hosts.push(h)

    expect(h.root.get('save:cloud')).toBeUndefined()
    expect(h.root.get('save:cloud@1')).toBeUndefined()
    expect(cloudControl).toBeDefined()
    if (typeof indexedDB === 'undefined') return

    const slots = h.root.get('save:slots') as SaveSlotsService
    const slot = `m2-off-${crypto.randomUUID().slice(0, 8)}`
    const storyPack = await makeUnit({
      ...baseManifest,
      id: 'demo.m2.story',
      kind: 'datapack',
      ir: '^1',
    }, {
      'data/script/graphs/demo/g.json': JSON.stringify({
        value: { ir: '1.0', id: 'demo:g', entry: 'n1', nodes: { n1: { body: [{ op: 'core:say', args: { text: 'hi' } }] } }, edges: [] },
      }),
    })
    expect(await h.control.load(dirRef(storyPack))).toMatchObject([{ status: 'loaded' }])
    const vm = h.root.get('script:vm') as { start(id: string): Promise<void>; stop(): Promise<void> }
    const beforeQueueSeqs = (await cloudControl.queue()).map((entry) => entry.seq)
    try {
      await vm.start('demo:g')
      await slots.save(slot)
      await vm.stop()

      // 浏览器测试共享默认 adv-save 库，基线可能含其他用例遗留条目；禁用云存档后本轮写入／删除／导入均不得新增任何同步队列条目
      expect((await cloudControl.queue()).map((entry) => entry.seq)).toEqual(beforeQueueSeqs)

      const exported = await cloudControl.exportBundle({ slots: [slot] })
      expect(exported.bundle.records.some((r) => r.slot === slot)).toBe(true)

      await slots.remove(slot)
      expect((await cloudControl.queue()).map((entry) => entry.seq)).toEqual(beforeQueueSeqs)

      const imported = await cloudControl.importBundle(exported.json)
      expect(imported.importedSlots).toContain(slot)
      expect((await cloudControl.queue()).map((entry) => entry.seq)).toEqual(beforeQueueSeqs)
    } finally {
      await slots.remove(slot).catch(() => {})
    }

    // 独立隔离数据库验证：cloudSaveEnabled=false 时周目继承 finish 同样不写 SYNC_QUEUE（队列严格为 0）
    const isolatedDb = `adv-save-m2-${crypto.randomUUID()}`
    try {
      const storage = indexedDbSaveStorage(isolatedDb, { cloudSaveEnabled: false })
      const sourceRecord = {
        format: 1 as const,
        slot: '01',
        savedAt: 1000,
        position: { graph: 'demo:g', node: 'n1', pc: 0 },
        flags: { 'core:clear': true },
        rng: 1,
        visited: [],
        units: [],
      }
      const targetRecord = { ...sourceRecord, slot: '02', savedAt: 2000 }
      await storage.commit(sourceRecord, [])
      const ok = await storage.inheritance!.finish({
        id: 'inh-m2',
        backend: 'indexeddb',
        storeId: 'default',
        source: sourceRecord,
        target: targetRecord,
        provenance: [],
        digest: H('7'),
      })
      expect(ok).toBe(true)
      expect(await storage.backend.read('02')).toMatchObject({ slot: '02', savedAt: 2000 })
      expect(await storage.cloud!.queue()).toEqual([])
    } finally {
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(isolatedDb)
        req.onsuccess = () => resolve()
        req.onerror = () => resolve()
        req.onblocked = () => resolve()
      })
    }
  })

  it('allowSkins=false 同时阻止 ui:skins、ui:screen-defaults 与 ui:screen@1 登记', () => {
    const pipeline = createGuardPipeline(createProfileGuardRules({
      allowMods: true,
      allowSkins: false,
      allowLegacyEd25519: true,
    }))
    const rpm: Rpm = {
      buildId: '2026.12.22-m2',
      buildChannel: 'release',
      rootPlugins: [{ id: 'kernel', contract: 'kernel@1', entryHash: H('1') }, { id: 'platform', contract: 'platform@1', entryHash: H('2') }],
      services: [],
      slots: [{ owner: 'platform', id: 'ui:screen@1', policy: 'public', kind: 'registry' }],
      registries: [
        { owner: 'platform', id: 'ui:skins', policy: 'public' },
        { owner: 'platform', id: 'ui:screen-defaults', policy: 'public' },
      ],
      builtinPacks: [],
      manifestHash: H('f'),
    }
    const baseManifest: UnitManifest = {
      format: 1,
      id: 'demo.ui',
      version: '1.0.0',
      name: 'Demo UI',
      publisher: 'Tester',
      kind: 'datapack',
      ir: '^1',
      files: { 'data/a.json': H('1') },
      targets: ['platform@1'],
      caps: [],
      registers: [],
      writes: { hooks: [], intercepts: [], isolateProvides: [] },
    }
    const makeInput = (over: Partial<UnitInput>): UnitInput => ({
      target: 'unit',
      rpm,
      channel: 'release',
      manifest: baseManifest,
      content: { hasCode: false, hasData: true, hasAssets: false, hasSecureUiAssets: false, totalBytes: 64, fileCount: 1, largestFile: 64, largestRatio: 1 },
      signature: { state: 'valid', algorithm: 'ml-dsa-65', fingerprint: H('a') },
      archiveHash: H('9'),
      isolated: false,
      dataWrites: [],
      runtime: { hostCaps: [], takenImplNames: new Map(), takenReplace: new Set(), takenFlagNamespaces: new Set() },
      signingList: { publishers: [{ name: 'Tester', fingerprint: H('a') }], revoked: [], expired: false },
      trust: { publishers: [{ name: 'Tester', fingerprint: H('a'), recordedAt: 1 }] },
      ...over,
    })

    expect(evaluateGuard(makeInput({ dataWrites: [{ registry: 'ui:skins', id: 'demo:s', reservedNs: false }] }), { pipeline }).verdict)
      .toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })
    expect(evaluateGuard(makeInput({ dataWrites: [{ registry: 'ui:screen-defaults', id: 'core:home', reservedNs: false }] }), { pipeline }).verdict)
      .toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })

    const screenPlugin: UnitManifest = {
      format: 1,
      id: 'demo.screen.plugin',
      version: '1.0.0',
      name: 'Screen Plugin',
      publisher: 'Tester',
      kind: 'plugin',
      persistence: 'none',
      entry: 'code/index.js',
      files: { 'code/index.js': H('2') },
      targets: ['platform@1'],
      caps: [],
      budget: { archiveBytes: 1024, fileBytes: 512, fileCount: 4, ratio: 5 },
      registers: [{ slot: 'ui:screen@1', name: 'demo:home' }],
      writes: { hooks: [], intercepts: [], isolateProvides: [] },
    }
    expect(evaluateGuard(makeInput({
      manifest: screenPlugin,
      content: { hasCode: true, hasData: false, hasAssets: false, hasSecureUiAssets: false, totalBytes: 64, fileCount: 1, largestFile: 64, largestRatio: 1 },
    }), { pipeline }).verdict).toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })
  })

  it('allowLegacyEd25519=false 时 verifySigningList 拒绝 Ed25519 签名清单，signingListView 过滤 32 字节历史 Ed25519 发布者', async () => {
    const edRoot = await newKeyPair()
    const pqRoot = await newPublisherKey()
    const edPub = await newKeyPair()
    const pqPub = await newPublisherKey()

    const body = {
      format: 1 as const,
      seq: 1,
      issuedAt: 1_000,
      expiresAt: 10_000,
      publishers: [
        { name: 'LegacyPub', publicKey: toBase64(edPub.raw), fingerprint: await publicKeyFingerprint(edPub.raw) },
        { name: 'PqPub', publicKey: toBase64(pqPub.raw), fingerprint: await publicKeyFingerprint(pqPub.raw) },
      ],
      revoked: [],
    }
    const edSigned: SignedSigningList = {
      list: body,
      alg: 'ed25519',
      signature: toBase64(await edRoot.sign(toBytes(canonicalize(body)))),
    }
    const pqSigned: SignedSigningList = {
      list: body,
      alg: 'ml-dsa-65',
      signature: toBase64(await pqRoot.sign(toBytes(canonicalize(body)))),
    }

    await expect(verifySigningList(edSigned, edRoot.raw, { allowLegacyEd25519: false })).rejects.toThrow('Ed25519')
    const verifiedPq = await verifySigningList(pqSigned, pqRoot.raw, { allowLegacyEd25519: false })
    expect(signingListView(verifiedPq, 2_000, { allowLegacyEd25519: true }).publishers.map((p) => p.name)).toEqual(['LegacyPub', 'PqPub'])
    expect(signingListView(verifiedPq, 2_000, { allowLegacyEd25519: false }).publishers.map((p) => p.name)).toEqual(['PqPub'])
  })
})

describe('M-7: trust/page.ts 并发排队裁决刷新快照且不掩盖同名异钥冲突', () => {
  async function connectPage(storage: TrustStorage) {
    if (typeof window === 'undefined') vi.stubGlobal('window', Object.assign(new EventTarget(), { parent: null }))
    const pending: PendingDecision[] = []
    serveTrustPage({ shellOrigin: 'https://shell.example', storage, onDecision: (p) => pending.push(p), now: () => 500 })
    const ch = new MessageChannel()
    ports.push(ch.port1, ch.port2)
    const replies: Array<{ id?: number; type?: string; result?: unknown; error?: string }> = []
    ch.port1.onmessage = (e) => replies.push(e.data)
    window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://shell.example',
      source: window.parent,
      data: { type: 'adv-trust-connect' },
      ports: [ch.port2],
    }))
    await expect.poll(() => replies.some((r) => r.type === 'ready')).toBe(true)
    return {
      pending,
      replies,
      async sendDecide(id: number, req: DecisionRequest) {
        const prevLen = pending.length
        ch.port1.postMessage({ id, method: 'decide', params: req })
        await expect.poll(() => pending.length).toBe(prevLen + 1)
        return pending[prevLen]!
      },
    }
  }

  it('同单元并发 ask-on-use 排队后，第 2 笔经 refreshSnapshot 刷新即可合并批准而不因旧快照失败', async () => {
    let store = emptyStore()
    const page = await connectPage({
      load: async () => structuredClone(store),
      save: async (next) => { store = structuredClone(next); return true },
    })
    const makeAsk = (actionNode: string): DecisionRequest => ({
      codes: ['GUARD_CONSENT_REQUIRED'],
      unit: { id: 'demo.plugin', version: '1.0.0', name: 'Demo', kind: 'plugin', signed: true },
      request: {
        publisher: { name: 'Pub', normalized: 'Pub', ascii: true, fingerprint: H('a'), listed: true },
        consent: {
          caps: [],
          trustedTargets: ['save:slots'],
          runtime: true,
          actions: [{ node: actionNode, kind: 'service.invoke.write', target: 'save:slots', method: actionNode, mode: 'write' }],
        },
      },
      capabilities: [],
      archiveHash: H('b'),
      fileTable: {},
      publisherSkeleton: 'Pub',
    })

    const p1 = await page.sendDecide(1, makeAsk('service.invoke.write:save:slots#save'))
    const p2 = await page.sendDecide(2, makeAsk('service.invoke.write:save:slots#remove'))
    await p1.approve()
    await p2.refreshSnapshot!()
    await p2.approve()

    expect(store.consents['demo.plugin']?.approvedActions?.sort()).toEqual([
      'service.invoke.write:save:slots#remove',
      'service.invoke.write:save:slots#save',
    ])
  })

  it('安全守卫：第 1 笔录入发布者 K1 后，同发布者不同密钥 K2 的排队 TOFU 经 refreshSnapshot 不得掩盖密钥冲突', async () => {
    let store = emptyStore()
    const page = await connectPage({
      load: async () => structuredClone(store),
      save: async (next) => { store = structuredClone(next); return true },
    })
    const makeTofu = (unitId: string, fp: TaggedHash): DecisionRequest => ({
      codes: ['GUARD_PUBLISHER_UNLISTED'],
      unit: { id: unitId, version: '1.0.0', name: unitId, kind: 'plugin', signed: true },
      request: { publisher: { name: 'StudioX', normalized: 'StudioX', ascii: true, fingerprint: fp, listed: false } },
      capabilities: [],
      archiveHash: H('c'),
      fileTable: {},
      publisherSkeleton: 'StudioX',
    })

    const p1 = await page.sendDecide(1, makeTofu('demo.k1', H('1')))
    const p2 = await page.sendDecide(2, makeTofu('demo.k2', H('2')))
    await p1.approve()
    await p2.refreshSnapshot!()
    await expect(p2.approve()).rejects.toThrow('信任记录已变化')
    expect(store.publishers.find((p) => p.name === 'StudioX')?.fingerprint).toBe(H('1'))
  })
})

describe('M-9: Author 媒体炸弹预检、运营凭据扫描、埋点时钟守卫与打包原型键／大小写防线', () => {
  it('FLAC STREAMINFO 与 OGG 尾部 granulePosition 超过解码预算在解码前即拦截', () => {
    // 构造 42 字节合法 FLAC STREAMINFO，声称 48000 Hz 立体声、总采样数 2_000_000_000（解码超 16 GiB）
    const flac = new Uint8Array(42)
    flac.set(toBytes('fLaC'), 0)
    flac[4] = 0x80 // last-metadata-block + STREAMINFO (0)
    flac[5] = 0; flac[6] = 0; flac[7] = 34
    // sampleRate = 48000 (0x0BB80), channels = 2 (stored as 1)
    flac[18] = (48_000 >> 12) & 0xff
    flac[19] = (48_000 >> 4) & 0xff
    flac[20] = ((48_000 & 0x0f) << 4) | ((2 - 1) << 1)
    const hugeSamples = 2_000_000_000
    flac[21] = Math.floor(hugeSamples / 0x1_0000_0000) & 0x0f
    const lo = hugeSamples >>> 0
    flac[22] = (lo >>> 24) & 0xff
    flac[23] = (lo >>> 16) & 0xff
    flac[24] = (lo >>> 8) & 0xff
    flac[25] = lo & 0xff
    expect(() => checkAudio(flac, '.flac')).toThrow('解码体积超出资源预算')

    // 构造最小 OGG Opus 头 + 尾部带超大 granulePosition 的 OggS 页
    const ogg = new Uint8Array(80)
    ogg.set(toBytes('OggS'), 0)
    ogg[26] = 1
    ogg[27] = 19
    ogg.set(toBytes('OpusHead'), 28)
    ogg[28 + 9] = 2 // 2 channels
    // 第二页 OggS 在偏移 50，granule = 1_000_000_000
    ogg.set(toBytes('OggS'), 50)
    new DataView(ogg.buffer).setUint32(50 + 6, 1_000_000_000, true)
    new DataView(ogg.buffer).setUint32(50 + 10, 0, true)
    expect(() => checkAudio(ogg, '.ogg')).toThrow('解码体积超出资源预算')
  })

  it('ops-protocol 凭据扫描拦截 jwt / hmacKey / signingKey / 查询串 token / Bearer / JWT 原文与凭据 URL', () => {
    expect(findForbiddenSecretPaths({ jwt: 'abc' })).toContain('$.jwt')
    expect(findForbiddenSecretPaths({ hmacKey: 'k' })).toContain('$.hmacKey')
    expect(findForbiddenSecretPaths({ custom_signing_key: 'k' })).toContain('$.custom_signing_key')
    expect(findForbiddenSecretPaths({ url: 'https://cdn.example.invalid/a.json?token=secret123' })).toContain('$.url')
    expect(findForbiddenSecretPaths({ url: 'https://user:pass@cdn.example.invalid/a.json' })).toContain('$.url')
    expect(findForbiddenSecretPaths({ note: 'Bearer abcdefghijklmnop' })).toContain('$.note')
    expect(findForbiddenSecretPaths({ note: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456' })).toContain('$.note')
    expect(findForbiddenSecretPaths({ title: '常规活动公告', url: 'https://cdn.example.invalid/banner.png' })).toEqual([])
  })

  it('telemetry 拒绝非有限／负时间戳；故障时钟返回 NaN 时回退 Date.now() 并维持 7 天保留清理', async () => {
    expect(() => sanitizeTelemetryInput({ category: 'editor', action: 'save_draft' }, Number.NaN)).toThrow('有限数值')
    expect(() => sanitizeTelemetryInput({ category: 'editor', action: 'save_draft' }, Number.POSITIVE_INFINITY)).toThrow('有限数值')
    expect(() => sanitizeTelemetryInput({ category: 'editor', action: 'save_draft' }, -10)).toThrow('有限数值')

    const nowMs = Date.now()
    const storage = createMemoryTelemetryStorage({
      format: 1,
      enabled: true,
      events: [
        { ts: nowMs - TELEMETRY_RETENTION_MS - 60_000, category: 'editor', action: 'expired_ev' },
        { ts: nowMs - 1_000, category: 'editor', action: 'fresh_ev' },
      ],
      audit: [],
    })
    const slotStub = { has: () => false, current: () => undefined, names: () => [], select() {} } as never
    const mgr = createTelemetryManager({ slot: slotStub, storage, now: () => Number.NaN })
    const listed = await mgr.control.listEvents()
    expect(listed.map((e) => e.action)).toEqual(['fresh_ev'])
    mgr.dispose()
  })

  it('skin-pack 与 project-pack 拒绝 files.__proto__ 与大小写冲突子单元目录', async () => {
    const makeReader = (map: Record<string, Uint8Array>): PackReader => ({
      form: 'directory',
      files: async () => Object.entries(map).map(([path, bytes]) => ({ path, size: bytes.byteLength })),
      read: async (path) => map[path]!,
    })
    const protoSkinManifest = `{"format":1,"kind":"datapack","ir":"^${IR_CURRENT}","id":"demo.skin.data","version":"1.0.0","name":"s","publisher":"Pub","files":{"__proto__":"sha256:${'a'.repeat(64)}"}}`
    const validResBytes = toBytes('{}')
    const validResHash = await sha256(validResBytes)
    const skinReader = makeReader({
      'pack.json': toBytes(JSON.stringify({ format: 1, kind: 'bundle', id: 'demo.skin', version: '1.0.0', name: 's', publisher: 'Pub', units: ['units/assets', 'units/data'] })),
      'units/assets/pack.json': toBytes(JSON.stringify({ format: 1, kind: 'resourcepack', ir: `^${IR_CURRENT}`, id: 'demo.skin.assets', version: '1.0.0', name: 's', publisher: 'Pub', files: { 'assets/demo/skin/tokens.json': validResHash } })),
      'units/assets/assets/demo/skin/tokens.json': validResBytes,
      'units/data/pack.json': toBytes(protoSkinManifest),
    })
    await expect(readSkinBundle(skinReader, () => undefined)).rejects.toThrow('非法文件路径')

    const caseProjectReader = makeReader({
      'pack.json': toBytes(JSON.stringify({
        format: 1, kind: 'bundle', id: 'demo.proj', version: '1.0.0', name: 'P', publisher: 'Pub',
        units: ['units/plugins/Demo.Cmd', 'units/plugins/demo.cmd', 'units/data'],
      })),
      'units/plugins/Demo.Cmd/pack.json': toBytes('{}'),
      'units/plugins/demo.cmd/pack.json': toBytes('{}'),
      'units/data/pack.json': toBytes('{}'),
    })
    await expect(readProjectBundle(caseProjectReader)).rejects.toThrow('大小写冲突')
  })
})

describe('M-10: Stage 演出超时保底、子路径 /install 碎片清理、Registry 显示名与 IPv6 校验对齐', () => {
  it('StageDirector 悬空过渡与悬空效果在超时后中止 signal 并放行，不永久死锁', async () => {
    const warnings: string[] = []
    let transSignal: AbortSignal | undefined
    let effectSignal: AbortSignal | undefined
    const hungTransition: StageTransitionRenderer = {
      backend: 'canvas',
      run: async (_scene, input) => {
        transSignal = input.signal
        await new Promise<void>(() => {})
      },
    }
    const hungEffect: StageEffect = {
      run: async (_scene, input) => {
        effectSignal = input.signal
        await new Promise<void>(() => {})
      },
    }
    const scene: StageScene = {
      layer: () => 'layer',
      camera: async () => {},
      screen: () => {},
      dispose: () => {},
    }
    const compositor: StageCompositor = { backend: 'canvas', mount: async () => scene }
    const deps: DirectorDeps = {
      root: () => 'root',
      compositor: () => compositor,
      reduceShake: () => false,
      bgRenderers: () => [{
        backend: 'canvas', kinds: ['image'],
        mount: (): StageHandle => ({ opacity: 1 }),
        update: () => {},
        unmount: () => {},
      }],
      castRenderers: () => [],
      transition: (name) => (name === 'demo:hung' ? hungTransition : undefined),
      acquire: async (vpath) => ({ value: vpath, release: () => {} }),
      resolveEffect: { run: (q) => (q.name === 'demo:hung-fx' ? hungEffect : undefined) },
      resolveComposition: { run: (items, impl) => impl(items) },
      onTransition: () => {},
      onCastChange: () => {},
      warn: (m) => void warnings.push(m),
      maxTransitionWaitMs: 30,
    }
    const director = new StageDirector(deps)
    await director.setBg('assets/demo/image/bg.png', { transition: 'demo:hung', ms: 500 })
    expect(transSignal?.aborted).toBe(true)
    expect(warnings.some((w) => w.includes('过渡 demo:hung') && w.includes('超时'))).toBe(true)

    await director.effect('demo:hung-fx', undefined, {}, 500)
    expect(effectSignal?.aborted).toBe(true)
    expect(warnings.some((w) => w.includes('效果 demo:hung-fx') && w.includes('超时'))).toBe(true)
  })

  it('createRegistryCoordinator.handleInstallUrl 在子路径部署下保留子路径与查询串清除 hash 片段', async () => {
    const replaced: string[] = []
    const coordinator = createRegistryCoordinator({
      control: { units: () => [], loadManaged: async () => [], unload: async () => {} } as never,
      host: { environment: 'web', hostVersion: '1.0.0' } as never,
      issueManaged: () => ({}),
      trustRegistry: {} as never,
      getLocationHref: () => 'https://example.invalid/weftale/install?lang=zh#bad-intent',
      replaceUrl: (url) => replaced.push(url),
    })
    const res = await coordinator.handleInstallUrl('https://example.invalid/weftale/install?lang=zh#bad-intent')
    expect(res.status).toBe('failed')
    expect(replaced).toEqual(['/weftale/install?lang=zh'])
    coordinator.dispose()
  })

  it('trust/registry/validate 拒绝 Bidi／零宽／混脚本显示名及展开 IPv6 映射／NAT64／Teredo／文档私网', () => {
    const makeBaseManifest = (over: { name?: string; pubName?: string; repo?: string }) => ({
      signed: {
        schema: 1,
        registry: REGISTRY_ID,
        type: 'manifest',
        id: 'demo.pkg',
        version: '1.0.0',
        kind: 'datapack',
        name: over.name ?? 'Normal Pack',
        summary: 'ok',
        category: 'story',
        tags: [],
        license: 'MIT',
        publisher: {
          name: over.pubName ?? 'Clean Studio',
          key: { keyId: H('1'), alg: 'ml-dsa-65', publicKey: 'A'.repeat(2603) },
        },
        hostRange: '>=1.0.0 <2.0.0',
        environments: ['browser'],
        units: [{
          dir: '.',
          id: 'demo.pkg',
          version: '1.0.0',
          targets: ['platform@1'],
          archiveHash: H('2'),
          kind: 'datapack',
          execution: 'data',
          ir: '^1.1',
          permissions: { caps: [], registers: [], writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] }, flagNamespaces: [], persistence: null },
        }],
        dependencies: [],
        artifact: { sha256: H('3'), bytes: 100, url: `/v1/blobs/sha256/${'3'.repeat(64)}.zip`, mediaType: 'application/zip' },
        source: { mode: 'prebuilt', repository: over.repo ?? 'https://github.com/example/demo', commit: 'a'.repeat(40), url: 'https://github.com/example/demo/releases/download/v1/demo.zip' },
      },
      signatures: [{ role: 'publisher', keyId: H('1'), alg: 'ml-dsa-65', value: 'A'.repeat(4412) }],
    })

    // Bidi RLO、零宽字符、拉丁+西里尔混排均在结构校验层被拒
    expect(() => validateDocument(makeBaseManifest({ pubName: 'Official\u202EStudio' }), { kind: 'proposal' })).toThrow('方向控制符')
    expect(() => validateDocument(makeBaseManifest({ name: 'Pack\u200BName' }), { kind: 'proposal' })).toThrow('零宽字符')
    expect(() => validateDocument(makeBaseManifest({ pubName: 'Pаypal' }), { kind: 'proposal' })).toThrow('形近脚本')

    // 展开的 IPv6 映射地址、NAT64、Teredo、Documentation、6to4 私网均被拒
    for (const badHost of [
      'https://[0:0:0:0:0:ffff:7f00:1]/repo',
      'https://[64:ff9b::10.0.0.1]/repo',
      'https://[2001:0::1]/repo',
      'https://[2001:db8::1]/repo',
      'https://[2002:0a00:0001::1]/repo',
    ]) {
      expect(() => validateDocument(makeBaseManifest({ repo: badHost }), { kind: 'proposal' })).toThrow('非公开地址')
    }
  })
})
