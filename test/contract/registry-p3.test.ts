// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 商店 P3 跨端宿主集成契约测试：覆盖双签闭包装载、Web ZIP 校验、Web Locks 互斥与延后、
// 失败逆序回滚、离线启动恢复、运行期吊销与 trusted-realm 持久化隔离、安全卸载与三种非特权入口。

import { getPublicKeyAsync, signAsync } from '@noble/ed25519'
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js'
import { slh_dsa_sha2_192s } from '@noble/post-quantum/slh-dsa.js'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createManagedLoadAuthority } from '../../src/boot/managed-load'
import { createRegistryCoordinator } from '../../src/boot/registry-coordinator'
import { createRegistryHostContext } from '../../src/host/shared/registry-context'
import type { TrustRegistryStorage } from '../../src/host/web/registry-store'
import { toBase64, toBytes } from '../../src/shared/bytes'
import type { TaggedHash } from '../../src/shared/hash'
import { canonicalize as hostCanonicalize } from '../../src/shared/jcs'
import {
  RegistryRpcError,
  type InstallIntent,
  type RegistryDailyAlgorithm,
  type RegistryDigest,
  type RegistryPackageManifestDocument,
  type RegistryRevocation,
  type RegistryRootAlgorithm,
  type RegistryRootDocument,
  type RegistryTrustState,
  type TrustRegistryClient,
} from '../../src/shared/registry-types'
import { writeZip } from '../../src/shared/zip'
import { serveTrustPage } from '../../src/trust/page'
import { createRegistryVault, type PendingRegistryConfirm } from '../../src/trust/registry-vault'
import {
  canonicalBytes,
  createRegistryTrust,
  encodeBase64Url,
  extractAndVerifyZipFacts,
  planUninstall,
  resolveInstallClosure,
  signatureMessage,
  validateDocument,
  verifyRegistrySignature,
} from '../../src/trust/registry/index'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'

const FIXED_NOW_ISO = '2026-12-06T12:00:00Z'
const FIXED_EXP_ISO = '2026-12-06T17:00:00Z'
const ROOT_EXP_ISO = '2027-12-06T12:00:00Z'
const NOW_MS = Date.parse('2026-12-06T12:10:00Z')

async function sha256Tag(bytes: Uint8Array): Promise<RegistryDigest> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return `sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')}`
}

interface ShopFixtureKeys {
  readonly roots: Array<{ readonly publicKey: Uint8Array; readonly secretKey: Uint8Array; readonly keyId: RegistryDigest }>
  readonly release: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array; readonly keyId: RegistryDigest }
  readonly catalog: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array; readonly keyId: RegistryDigest }
  readonly revocation: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array; readonly keyId: RegistryDigest }
  readonly publisher: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array; readonly keyId: RegistryDigest }
}

let sharedKeys: ShopFixtureKeys
let sharedTrustedRoot: RegistryRootDocument

beforeAll(async () => {
  const mkSlh = async () => {
    const kp = slh_dsa_sha2_192s.keygen()
    return { publicKey: kp.publicKey, secretKey: kp.secretKey, keyId: await sha256Tag(kp.publicKey) }
  }
  const mkMl = async () => {
    const kp = ml_dsa65.keygen()
    return { publicKey: kp.publicKey, secretKey: kp.secretKey, keyId: await sha256Tag(kp.publicKey) }
  }
  sharedKeys = {
    roots: [await mkSlh(), await mkSlh(), await mkSlh()],
    release: await mkMl(),
    catalog: await mkMl(),
    revocation: await mkMl(),
    publisher: await mkMl(),
  }
  const pubKeyEntry = <A extends RegistryDailyAlgorithm | RegistryRootAlgorithm>(
    kp: { readonly publicKey: Uint8Array; readonly keyId: RegistryDigest },
    alg: A,
  ) => ({
    keyId: kp.keyId,
    alg,
    publicKey: encodeBase64Url(kp.publicKey),
  })
  const rootBody = {
    schema: 1 as const,
    registry: 'weftale.official' as const,
    type: 'root' as const,
    version: 1,
    issuedAt: FIXED_NOW_ISO,
    expiresAt: ROOT_EXP_ISO,
    keys: [
      ...sharedKeys.roots.map((k) => pubKeyEntry(k, 'slh-dsa-sha2-192s')),
      pubKeyEntry(sharedKeys.release, 'ml-dsa-65'),
      pubKeyEntry(sharedKeys.catalog, 'ml-dsa-65'),
      pubKeyEntry(sharedKeys.revocation, 'ml-dsa-65'),
    ] as unknown as RegistryRootDocument['signed']['keys'],
    roles: {
      root: { threshold: 2, keyIds: [sharedKeys.roots[0]!.keyId, sharedKeys.roots[1]!.keyId, sharedKeys.roots[2]!.keyId] as [RegistryDigest, ...RegistryDigest[]] },
      release: { threshold: 1 as const, keyIds: [sharedKeys.release.keyId] as [RegistryDigest] },
      catalog: { threshold: 1 as const, keyIds: [sharedKeys.catalog.keyId] as [RegistryDigest] },
      revocation: { threshold: 1 as const, keyIds: [sharedKeys.revocation.keyId] as [RegistryDigest] },
    },
    retiredReleaseKeys: [],
    minCatalogSequence: 1,
    minRevocationSequence: 1,
  }
  sharedTrustedRoot = {
    signed: rootBody,
    signatures: [
      signBody('root', rootBody, sharedKeys.roots[0]!, 'slh-dsa-sha2-192s'),
      signBody('root', rootBody, sharedKeys.roots[1]!, 'slh-dsa-sha2-192s'),
    ] as unknown as RegistryRootDocument['signatures'],
  }
}, 45_000)

function signBody<
  R extends 'root' | 'release' | 'catalog' | 'revocation' | 'publisher',
  A extends (R extends 'root' ? RegistryRootAlgorithm : RegistryDailyAlgorithm),
>(
  role: R,
  signed: unknown,
  kp: { readonly secretKey: Uint8Array; readonly keyId: RegistryDigest },
  alg: A,
) {
  const msg = signatureMessage(role, signed)
  const rawSig = alg === 'slh-dsa-sha2-192s'
    ? slh_dsa_sha2_192s.sign(msg, kp.secretKey)
    : ml_dsa65.sign(msg, kp.secretKey)
  return {
    role,
    keyId: kp.keyId,
    alg,
    value: encodeBase64Url(rawSig),
  }
}

interface PublishedPkg {
  readonly id: string
  readonly version: string
  readonly manifest: RegistryPackageManifestDocument
  readonly manifestRef: { readonly sha256: RegistryDigest; readonly bytes: number }
  readonly zipBytes: Uint8Array
}

function createMemoryRegistryStorage(): TrustRegistryStorage {
  let state: RegistryTrustState | null = null
  const blobs = new Map<string, Uint8Array>()
  return {
    async load() {
      return state ? structuredClone(state) : null
    },
    async compareExchange(expected, next) {
      const same = expected === null
        ? state === null
        : (state !== null && hostCanonicalize(state) === hostCanonicalize(expected))
      if (!same) return false
      state = structuredClone(next)
      return true
    },
    async hasBlob(sha) {
      return blobs.has(sha)
    },
    async putBlob(sha, bytes) {
      blobs.set(sha, new Uint8Array(bytes))
    },
    async readBlob(sha) {
      const b = blobs.get(sha)
      return b ? new Uint8Array(b) : null
    },
    async gcBlobs(keep) {
      const keepSet = new Set<string>(keep)
      let removed = 0
      let kept = 0
      for (const k of [...blobs.keys()]) {
        if (keepSet.has(k)) kept++
        else {
          blobs.delete(k)
          removed++
        }
      }
      return { removed, kept }
    },
  }
}

async function createShopFixtureHarness(keys: ShopFixtureKeys) {
  const objects = new Map<string, string>()
  const blobs = new Map<string, Uint8Array>()
  const packagesByIdVer = new Map<string, PublishedPkg>()
  let catalogSeq = 0
  let revocationSeq = 0
  const revocationEntries: RegistryRevocation[] = []

  const pubKeyEntry = <A extends RegistryDailyAlgorithm | RegistryRootAlgorithm>(
    kp: { readonly publicKey: Uint8Array; readonly keyId: RegistryDigest },
    alg: A,
  ) => ({
    keyId: kp.keyId,
    alg,
    publicKey: encodeBase64Url(kp.publicKey),
  })

  const trustedRoot = sharedTrustedRoot

  async function storeJsonObject(doc: unknown) {
    const bytes = canonicalBytes(doc)
    const sha = await sha256Tag(bytes)
    const hex = sha.slice('sha256:'.length)
    objects.set(`v1/objects/sha256/${hex}.json`, new TextDecoder().decode(bytes))
    return { sha256: sha, bytes: bytes.byteLength }
  }

  async function buildSignedUnit(params: {
    readonly id: string
    readonly version: string
    readonly kind: 'datapack' | 'plugin' | 'mod'
    readonly name: string
    readonly code?: string
    readonly dataFile?: { readonly path: string; readonly value: unknown }
    readonly hooks?: readonly { readonly slot: string; readonly phase: 'before' | 'after' | 'replace' }[]
  }) {
    const manifestFields: Record<string, unknown> = {
      ...baseManifest,
      id: params.id,
      version: params.version,
      name: params.name,
      publisher: 'ShopDev',
      kind: params.kind,
      ...(params.kind === 'datapack' ? { ir: '^1' } : { budget: {}, entry: 'code/index.js', persistence: 'none' }),
      ...(params.hooks ? { targets: ['sample@2'], writes: { hooks: params.hooks, intercepts: [], isolateProvides: [] } } : {}),
    }
    const content: Record<string, string> = {}
    if (params.code !== undefined) content['code/index.js'] = params.code
    if (params.dataFile) content[params.dataFile.path] = JSON.stringify({ value: params.dataFile.value })
    const files: FileMap = await makeUnit(manifestFields, content)
    const packObj = JSON.parse(new TextDecoder().decode(files['pack.json']!))
    const sig = ml_dsa65.sign(toBytes(hostCanonicalize(packObj)), keys.publisher.secretKey)
    files['signature.json'] = toBytes(JSON.stringify({
      alg: 'ml-dsa-65',
      publicKey: toBase64(keys.publisher.publicKey),
      signature: toBase64(sig),
    }))
    const fileShaEntries: [string, TaggedHash][] = []
    for (const [p, b] of Object.entries(files)) {
      fileShaEntries.push([p, await sha256Tag(b)])
    }
    const archiveHash = await sha256Tag(toBytes(hostCanonicalize(Object.fromEntries(fileShaEntries))))
    const zipBytes = writeZip(files)
    const zipSha256 = await sha256Tag(zipBytes)
    return { files, zipBytes, zipSha256, archiveHash }
  }

  async function publishPackage(params: {
    readonly id: string
    readonly version: string
    readonly kind: 'datapack' | 'plugin' | 'mod'
    readonly name: string
    readonly code?: string
    readonly dataFile?: { readonly path: string; readonly value: unknown }
    readonly hooks?: readonly { readonly slot: string; readonly phase: 'before' | 'after' | 'replace' }[]
    readonly dependencies?: readonly { readonly pkg: PublishedPkg; readonly range?: string; readonly optional?: boolean }[]
  }): Promise<PublishedPkg> {
    const built = await buildSignedUnit(params)
    const execution = params.kind === 'datapack' ? 'data' : 'trusted-realm'
    const unitEntry = params.kind === 'datapack'
      ? {
          dir: '.',
          id: params.id,
          version: params.version,
          targets: [],
          archiveHash: built.archiveHash,
          kind: 'datapack' as const,
          execution: 'data' as const,
          ir: '^1',
          permissions: {
            caps: [],
            registers: [],
            writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
            flagNamespaces: [],
            persistence: null,
          },
        }
      : {
          dir: '.',
          id: params.id,
          version: params.version,
          targets: params.hooks ? ['sample@2'] : [],
          archiveHash: built.archiveHash,
          kind: params.kind,
          execution: 'trusted-realm' as const,
          entry: 'code/index.js',
          permissions: {
            caps: [],
            registers: [],
            writes: {
              hooks: params.hooks ? [...params.hooks] : [],
              intercepts: [],
              isolateProvides: [],
              invokes: [],
            },
            flagNamespaces: [],
            persistence: 'none' as const,
          },
        }

    const body = {
      schema: 1 as const,
      registry: 'weftale.official' as const,
      type: 'manifest' as const,
      id: params.id,
      version: params.version,
      kind: params.kind,
      name: params.name,
      summary: `${params.name} summary`,
      category: 'gameplay',
      tags: ['test'],
      license: 'MIT',
      publisher: { name: 'ShopDev', key: pubKeyEntry(keys.publisher, 'ml-dsa-65') },
      hostRange: '>=0.1.0 <1.0.0',
      environments: ['browser', 'desktop'] as const,
      units: [unitEntry] as [typeof unitEntry],
      dependencies: (params.dependencies ?? []).map((d) => ({
        id: d.pkg.id,
        range: d.range ?? `>=${d.pkg.version} <2.0.0`,
        version: d.pkg.version,
        manifest: d.pkg.manifestRef,
        environments: ['browser', 'desktop'] as const,
        optional: d.optional ?? false,
      })),
      artifact: {
        sha256: built.zipSha256,
        bytes: built.zipBytes.byteLength,
        url: `/v1/blobs/sha256/${built.zipSha256.slice(7)}.zip` as const,
        mediaType: 'application/zip' as const,
      },
      source: {
        repository: 'https://github.com/CyberNova2333/weftale-extension-shop',
        commit: 'a'.repeat(40),
        mode: 'prebuilt' as const,
        url: `https://github.com/CyberNova2333/weftale-extension-shop/releases/download/ext-${params.id}-release/${built.zipSha256.slice(7)}.zip`,
      },
    }

    const doc: RegistryPackageManifestDocument = {
      signed: body,
      signatures: [
        signBody('publisher', body, keys.publisher, 'ml-dsa-65'),
        signBody('release', body, keys.release, 'ml-dsa-65'),
      ],
    }
    const manifestRef = await storeJsonObject(doc)
    blobs.set(built.zipSha256, built.zipBytes)
    const published: PublishedPkg = { id: params.id, version: params.version, manifest: doc, manifestRef, zipBytes: built.zipBytes }
    packagesByIdVer.set(`${params.id}@${params.version}`, published)
    await rebuildCatalog()
    return published
  }

  async function rebuildCatalog() {
    catalogSeq += 1
    const byId = new Map<string, PublishedPkg[]>()
    for (const pkg of packagesByIdVer.values()) {
      const list = byId.get(pkg.id) ?? []
      list.push(pkg)
      byId.set(pkg.id, list)
    }
    const ids = [...byId.keys()].sort()
    const cards = []
    for (const id of ids) {
      const vers = byId.get(id)!.sort((a, b) => (a.version > b.version ? -1 : a.version < b.version ? 1 : 0))
      const detailRef = await storeJsonObject({
        schema: 1,
        registry: 'weftale.official',
        type: 'catalog-detail',
        id,
        versions: vers.map((v) => ({
          state: 'listed',
          version: v.version,
          environments: ['browser', 'desktop'],
          hostRange: '>=0.1.0 <1.0.0',
          manifest: v.manifestRef,
        })),
      })
      cards.push({
        id,
        name: vers[0]!.manifest.signed.name,
        summary: vers[0]!.manifest.signed.summary,
        kind: vers[0]!.manifest.signed.kind,
        category: 'gameplay',
        tags: ['test'],
        environments: ['browser', 'desktop'],
        latestStable: vers[0]!.version,
        listed: true,
        detail: detailRef,
      })
    }
    const pages = []
    if (cards.length > 0) {
      const pageRef = await storeJsonObject({ schema: 1, registry: 'weftale.official', type: 'catalog-page', items: cards })
      pages.push({ firstId: cards[0]!.id, lastId: cards[cards.length - 1]!.id, page: pageRef })
    }
    const dirRef = await storeJsonObject({ schema: 1, registry: 'weftale.official', type: 'catalog-directory', pages })
    const idxRef = await storeJsonObject({ schema: 1, registry: 'weftale.official', type: 'catalog-index', listedCount: cards.length, featured: cards.slice(0, 12), directory: dirRef })
    const headBody = {
      schema: 1,
      registry: 'weftale.official',
      type: 'catalog-head',
      sequence: catalogSeq,
      rootVersion: 1,
      issuedAt: FIXED_NOW_ISO,
      expiresAt: FIXED_EXP_ISO,
      minRevocationSequence: Math.max(1, revocationSeq),
      index: idxRef,
    }
    const signedHead = { signed: headBody, signatures: [signBody('catalog', headBody, keys.catalog, 'ml-dsa-65')] }
    objects.set('v1/head.json', new TextDecoder().decode(canonicalBytes(signedHead)))
  }

  async function publishRevocation(entry?: RegistryRevocation) {
    revocationSeq += 1
    if (entry) revocationEntries.push(entry)
    const body = {
      schema: 1,
      registry: 'weftale.official',
      type: 'revocation-list',
      sequence: revocationSeq,
      rootVersion: 1,
      issuedAt: FIXED_NOW_ISO,
      expiresAt: FIXED_EXP_ISO,
      entries: [...revocationEntries],
    }
    const doc = { signed: body, signatures: [signBody('revocation', body, keys.revocation, 'ml-dsa-65')] }
    objects.set('v1/revocations.json', new TextDecoder().decode(canonicalBytes(doc)))
    if (catalogSeq > 0) await rebuildCatalog()
  }

  await publishRevocation()

  return {
    trustedRoot,
    blobs,
    objects,
    publishPackage,
    publishRevocation,
    signingListView: () => ({
      publishers: [{ name: 'ShopDev', fingerprint: keys.publisher.keyId }],
      revoked: [],
      expired: false,
    }),
    fetchMeta: async (path: string) => {
      const text = objects.get(path)
      return text !== undefined ? { status: 200, text } : { status: 404, text: 'Not Found' }
    },
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function connectVaultViaMessageChannel(params: {
  readonly env: 'web' | 'tauri'
  readonly storage: TrustRegistryStorage
  readonly trustedRoot: RegistryRootDocument
  readonly fetchMeta: (path: string) => Promise<{ readonly status: number; readonly text: string }>
  readonly downloadBlob?: (p: { readonly id: string; readonly sha256: RegistryDigest; readonly expectedBytes: number }) => Promise<unknown>
  readonly onConfirm: (pending: PendingRegistryConfirm) => void
}): TrustRegistryClient {
  if (typeof window === 'undefined') {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { parent: null }))
  }

  const vault = createRegistryVault({
    host: createRegistryHostContext('0.1.0', params.env),
    storage: params.storage,
    trustedRoot: params.trustedRoot,
    fetchMeta: params.fetchMeta,
    ...(params.downloadBlob ? { downloadBlob: params.downloadBlob } : {}),
    onConfirm: params.onConfirm,
    now: () => NOW_MS,
  })

  serveTrustPage({
    shellOrigin: 'https://weftale.cbnv.me',
    storage: { load: async () => ({ format: 1, publishers: [], approvals: {}, consents: {}, log: [] }), save: async () => true },
    registryVault: vault,
    onDecision: () => {},
  })

  const channel = new MessageChannel()
  const waiting = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>()
  let seq = 0
  let readyResolve!: () => void
  const ready = new Promise<void>((r) => { readyResolve = r })

  channel.port1.onmessage = (ev: MessageEvent) => {
    const d = ev.data as { type?: string; id?: number; result?: unknown; error?: string }
    if (d?.type === 'ready') { readyResolve(); return }
    if (d?.id !== undefined) {
      const p = waiting.get(d.id)
      if (!p) return
      waiting.delete(d.id)
      if (d.error !== undefined) p.reject(new Error(d.error))
      else p.resolve(d.result)
    }
  }
  window.dispatchEvent(new MessageEvent('message', {
    origin: 'https://weftale.cbnv.me',
    source: window.parent,
    data: { type: 'adv-trust-connect' },
    ports: [channel.port2],
  }))

  cleanups.push(() => {
    channel.port1.close()
    channel.port2.close()
  })

  async function rpc<T>(method: string, p?: unknown): Promise<T> {
    await ready
    const id = ++seq
    const env = await new Promise<{ ok: true; data: T } | { ok: false; error: { code: string; message: string } }>((resolve, reject) => {
      waiting.set(id, { resolve: resolve as (v: unknown) => void, reject })
      channel.port1.postMessage({ id, method, params: p })
    })
    if (env.ok) return env.data
    throw new RegistryRpcError(env.error.code, env.error.message)
  }

  return {
    inspectIntent: (intent) => rpc('registry.inspectIntent', intent),
    stageBlob: (p) => rpc('registry.stageBlob', p),
    confirmOperation: (p) => rpc('registry.confirmOperation', p),
    readVerifiedBlob: (p) => rpc('registry.readVerifiedBlob', p),
    checkSecurityEpoch: (p) => rpc('registry.checkSecurityEpoch', p),
    commitReceipt: (p) => rpc('registry.commitReceipt', p),
    abortApproval: (p) => rpc('registry.abortApproval', p),
    listReceipts: () => rpc('registry.listReceipts'),
    checkRuntimeRevocations: (p) => rpc('registry.checkRuntimeRevocations', p),
    planUninstall: (p) => rpc('registry.planUninstall', p),
    commitUninstall: (p) => rpc('registry.commitUninstall', p),
    takeLaunchIntent: () => rpc('registry.takeLaunchIntent'),
  }
}

describe('商店 P3 跨端宿主集成契约', () => {
  it('1. 端到端双签闭包（B -> A）通过 MessageChannel 信任页与受管 loadManaged 拓扑激活', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    const lib = await shop.publishPackage({
      id: 'demo.lib',
      version: '1.0.0',
      kind: 'datapack',
      name: '基础数据包',
      dataFile: { path: 'data/sample/entries/demo/lib.json', value: { name: 'Library' } },
    })
    await shop.publishPackage({
      id: 'demo.app',
      version: '1.0.0',
      kind: 'datapack',
      name: '应用数据包',
      dependencies: [{ pkg: lib }],
      dataFile: { path: 'data/sample/entries/demo/app.json', value: { name: 'App' } },
    })

    const storage = createMemoryRegistryStorage()
    const authority = createManagedLoadAuthority()
    const kernel: Harness = await startKernel({
      channel: 'release',
      managedLoad: authority.binding,
      signingList: shop.signingListView(),
    })
    cleanups.push(() => kernel.dispose())

    const trustRegistry = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      downloadBlob: async ({ sha256 }) => {
        const bytes = shop.blobs.get(sha256)
        if (!bytes) throw new Error('missing blob')
        await storage.putBlob(sha256, bytes)
        return { sha256, bytes: bytes.byteLength, cached: false }
      },
      onConfirm: (pending) => {
        void pending.approve({ trustedRealmApproved: false })
      },
    })

    const coordinator = createRegistryCoordinator({
      control: kernel.control,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: authority.issue,
      trustRegistry,
    })
    cleanups.push(() => coordinator.dispose())

    const loadedOrder: string[] = []
    kernel.root.on('kernel:on-unit-loaded', (ev: { id: string }) => { loadedOrder.push(ev.id) })

    const res = await coordinator.installFromIntent({
      schema: 1,
      registry: 'weftale.official',
      type: 'install-intent',
      id: 'demo.app',
      version: '1.0.0',
    })

    expect(res).toEqual({ status: 'installed', receipts: expect.any(Object) })
    expect(loadedOrder).toEqual(['demo.lib', 'demo.app'])
    expect(kernel.control.units().map((u) => u.id).sort()).toEqual(['demo.app', 'demo.lib'])
    expect(Object.keys(kernel.root.get('kernel:loader') as object).sort()).toEqual(['authorize', 'pending', 'released', 'units'])
  }, 30_000)

  it('2. 浏览器本地 ZIP 暂存拒绝篡改字节与错误归档哈希，精确匹配后放行', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    const pack = await shop.publishPackage({
      id: 'demo.webpack',
      version: '1.0.0',
      kind: 'datapack',
      name: '网页扩展包',
      dataFile: { path: 'data/sample/entries/demo/web.json', value: { name: 'WebItem' } },
    })

    const storage = createMemoryRegistryStorage()
    const authority = createManagedLoadAuthority()
    const kernel = await startKernel({
      channel: 'release',
      managedLoad: authority.binding,
      signingList: shop.signingListView(),
    })
    cleanups.push(() => kernel.dispose())

    const trustRegistry = connectVaultViaMessageChannel({
      env: 'web',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      onConfirm: async (pending) => {
        // 1. 未暂存任何 ZIP 直接批准被拒
        await expect(pending.approve({ trustedRealmApproved: false })).rejects.toThrow(/尚未导入/)
        // 2. 篡改 1 字节的 ZIP 暂存被拒
        const tampered = pack.zipBytes.slice()
        tampered[tampered.length - 5]! ^= 1
        await expect(pending.stageLocalBytes('demo.webpack', tampered)).rejects.toThrow(/SHA-256/)
        // 3. 精确 ZIP 通过并批准
        const staged = await pending.stageLocalBytes('demo.webpack', pack.zipBytes)
        expect(staged.blobCached).toBe(true)
        await pending.approve({ trustedRealmApproved: false })
      },
    })

    const coordinator = createRegistryCoordinator({
      control: kernel.control,
      host: createRegistryHostContext('0.1.0', 'web'),
      issueManaged: authority.issue,
      trustRegistry,
      locks: { request: async (_n, _o, cb) => cb({ held: true }) },
    })
    cleanups.push(() => coordinator.dispose())

    const res = await coordinator.installFromIntent({
      schema: 1,
      registry: 'weftale.official',
      type: 'install-intent',
      id: 'demo.webpack',
      version: '1.0.0',
    })
    expect(res).toEqual({ status: 'installed', receipts: expect.any(Object) })
    expect(kernel.control.units().map((u) => u.id)).toEqual(['demo.webpack'])
  }, 30_000)

  it('3. trusted-realm 未独立勾选返回 TRUSTED_REALM_REQUIRED 且不执行代码；升级扩权生成完整 Diff', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    const g = globalThis as Record<string, unknown>
    delete g.__p3TrustedModRan

    await shop.publishPackage({
      id: 'demo.trustedmod',
      version: '1.0.0',
      kind: 'mod',
      name: '高权限 Mod',
      hooks: [{ slot: 'sample:resolve-value', phase: 'after' }],
      code: 'export function apply(ctx) { globalThis.__p3TrustedModRan = (globalThis.__p3TrustedModRan ?? 0) + 1; ctx["sample:resolve-value"].hook("after", (v) => v); }',
    })

    const storage = createMemoryRegistryStorage()
    const authority = createManagedLoadAuthority()
    const kernel = await startKernel({
      channel: 'release',
      managedLoad: authority.binding,
      signingList: shop.signingListView(),
    })
    cleanups.push(() => kernel.dispose())

    const trustRegistry = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      downloadBlob: async ({ sha256 }) => {
        await storage.putBlob(sha256, shop.blobs.get(sha256)!)
        return { sha256, bytes: shop.blobs.get(sha256)!.byteLength, cached: false }
      },
      onConfirm: (pending) => {
        void pending.approve({ trustedRealmApproved: false })
      },
    })

    const coordinator = createRegistryCoordinator({
      control: kernel.control,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: authority.issue,
      trustRegistry,
    })
    cleanups.push(() => coordinator.dispose())

    const refused = await coordinator.installFromIntent({
      schema: 1,
      registry: 'weftale.official',
      type: 'install-intent',
      id: 'demo.trustedmod',
      version: '1.0.0',
    })
    expect(refused).toMatchObject({ status: 'declined', code: 'TRUSTED_REALM_REQUIRED' })
    expect(g.__p3TrustedModRan).toBeUndefined()

    // 检查先装 1.0.0 数据包再升级至新增依赖 1.1.0 时的权限 Diff，以及安全代次升高令旧批准失效
    const basePkg = await shop.publishPackage({
      id: 'demo.upgradable',
      version: '1.0.0',
      kind: 'datapack',
      name: '可升级包',
      dataFile: { path: 'data/sample/entries/demo/u1.json', value: { name: 'v1' } },
    })
    const newDep = await shop.publishPackage({
      id: 'demo.newdep',
      version: '1.0.0',
      kind: 'datapack',
      name: '新增依赖',
      dataFile: { path: 'data/sample/entries/demo/nd.json', value: { name: 'nd' } },
    })
    await shop.publishPackage({
      id: 'demo.upgradable',
      version: '1.1.0',
      kind: 'datapack',
      name: '可升级包',
      dependencies: [{ pkg: newDep }],
      dataFile: { path: 'data/sample/entries/demo/u2.json', value: { name: 'v2' } },
    })

    let pendingRef: PendingRegistryConfirm | undefined
    const vStorage = createMemoryRegistryStorage()
    const vaultDirect = createRegistryVault({
      host: createRegistryHostContext('0.1.0', 'tauri'),
      storage: vStorage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      downloadBlob: async ({ sha256 }) => {
        await vStorage.putBlob(sha256, shop.blobs.get(sha256)!)
        return { sha256, bytes: shop.blobs.get(sha256)!.byteLength, cached: false }
      },
      onConfirm: (p) => {
        pendingRef = p
        void p.approve({ trustedRealmApproved: false })
      },
      now: () => NOW_MS,
    })

    const p1 = await vaultDirect.inspectIntent({
      schema: 1,
      registry: 'weftale.official',
      type: 'install-intent',
      id: 'demo.upgradable',
      version: '1.0.0',
    })
    expect(p1.ok).toBe(true)
    if (!p1.ok) throw new Error(p1.error.message)
    const c1 = await vaultDirect.confirmOperation({ proposalId: p1.data.proposalId })
    expect(c1.ok).toBe(true)
    if (!c1.ok || !c1.data.approved) throw new Error('expected approval')
    const commit1 = await vaultDirect.commitReceipt({ approvalId: c1.data.approvalId, expectedEpoch: c1.data.securityEpoch })
    expect(commit1.ok).toBe(true)

    const p2 = await vaultDirect.inspectIntent({
      schema: 1,
      registry: 'weftale.official',
      type: 'install-intent',
      id: 'demo.upgradable',
      version: '1.1.0',
    })
    expect(p2.ok).toBe(true)
    if (!p2.ok) throw new Error(p2.error.message)
    expect(p2.data.operation).toBe('update')
    expect(p2.data.permissionDiff?.hasEscalation).toBe(true)
    expect(p2.data.permissionDiff?.addedPackages.map((a) => a.id)).toEqual(['demo.newdep'])
    expect(p2.data.securityEpoch).toBeGreaterThan(c1.data.securityEpoch)
    // 安全代次升高后，旧批准票据无法重放
    const staleEpochCheck = await vaultDirect.checkSecurityEpoch({ expectedEpoch: c1.data.securityEpoch, approvalId: c1.data.approvalId })
    expect(staleEpochCheck.ok && staleEpochCheck.data.current).toBe(false)
    expect(basePkg.version).toBe('1.0.0')
    expect(pendingRef).toBeDefined()
  }, 30_000)

  it('4. 浏览器缺少 Web Locks 或锁被他页持有时返回 ACTIVATION_DEFERRED，绝不伪造锁执行', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    const pkg = await shop.publishPackage({
      id: 'demo.lockpkg',
      version: '1.0.0',
      kind: 'datapack',
      name: '锁测试包',
      dataFile: { path: 'data/sample/entries/demo/lock.json', value: { name: 'Locked' } },
    })

    const storage = createMemoryRegistryStorage()
    await storage.putBlob(pkg.manifest.signed.artifact.sha256, pkg.zipBytes)
    const authority = createManagedLoadAuthority()
    const kernel = await startKernel({
      channel: 'release',
      managedLoad: authority.binding,
      signingList: shop.signingListView(),
    })
    cleanups.push(() => kernel.dispose())

    const trustRegistry = connectVaultViaMessageChannel({
      env: 'web',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      onConfirm: (pending) => { void pending.approve({ trustedRealmApproved: false }) },
    })

    const noLockCoord = createRegistryCoordinator({
      control: kernel.control,
      host: createRegistryHostContext('0.1.0', 'web'),
      issueManaged: authority.issue,
      trustRegistry,
      locks: undefined,
    })
    cleanups.push(() => noLockCoord.dispose())

    const resMissingLock = await noLockCoord.installFromIntent({
      schema: 1,
      registry: 'weftale.official',
      type: 'install-intent',
      id: 'demo.lockpkg',
      version: '1.0.0',
    })
    expect(resMissingLock).toMatchObject({ status: 'deferred', code: 'ACTIVATION_DEFERRED' })
    expect(kernel.control.units()).toEqual([])

    const busyLockCoord = createRegistryCoordinator({
      control: kernel.control,
      host: createRegistryHostContext('0.1.0', 'web'),
      issueManaged: authority.issue,
      trustRegistry,
      locks: { request: async (_name, _opts, cb) => cb(null) },
    })
    cleanups.push(() => busyLockCoord.dispose())

    const resBusy = await busyLockCoord.installFromIntent({
      schema: 1,
      registry: 'weftale.official',
      type: 'install-intent',
      id: 'demo.lockpkg',
      version: '1.0.0',
    })
    expect(resBusy).toMatchObject({ status: 'deferred', code: 'ACTIVATION_DEFERRED' })
    expect(kernel.control.units()).toEqual([])
  }, 30_000)

  it('5. 多包闭包中途装载失败自动逆序卸载已装载依赖，回执保持未提交', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    const dep = await shop.publishPackage({
      id: 'demo.gooddep',
      version: '1.0.0',
      kind: 'datapack',
      name: '正常依赖',
      dataFile: { path: 'data/sample/entries/demo/dep.json', value: { name: 'Dep' } },
    })
    await shop.publishPackage({
      id: 'demo.badapp',
      version: '1.0.0',
      kind: 'datapack',
      name: '失败主包',
      dependencies: [{ pkg: dep }],
      dataFile: { path: 'data/sample/entries/demo/app.json', value: { name: 'Bad' } },
    })

    const storage = createMemoryRegistryStorage()
    const authority = createManagedLoadAuthority()
    const kernel = await startKernel({
      channel: 'release',
      managedLoad: authority.binding,
      signingList: shop.signingListView(),
    })
    cleanups.push(() => kernel.dispose())

    let loadCalls = 0
    const wrappedControl = {
      ...kernel.control,
      async loadManaged(bytes: Uint8Array, permit: object) {
        loadCalls += 1
        if (loadCalls === 2) return [{ status: 'rejected' as const, id: 'demo.badapp', code: 'LOADER_MANAGED_DENIED' as const }]
        return kernel.control.loadManaged(bytes, permit)
      },
    }

    const trustRegistry = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      downloadBlob: async ({ sha256 }) => {
        await storage.putBlob(sha256, shop.blobs.get(sha256)!)
        return { sha256, bytes: shop.blobs.get(sha256)!.byteLength, cached: false }
      },
      onConfirm: (pending) => { void pending.approve({ trustedRealmApproved: false }) },
    })

    const coordinator = createRegistryCoordinator({
      control: wrappedControl,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: authority.issue,
      trustRegistry,
    })
    cleanups.push(() => coordinator.dispose())

    const res = await coordinator.installFromIntent({
      schema: 1,
      registry: 'weftale.official',
      type: 'install-intent',
      id: 'demo.badapp',
      version: '1.0.0',
    })
    expect(res).toMatchObject({ status: 'failed', rolledBack: true })
    expect(kernel.control.units()).toEqual([])
    const snap = await coordinator.listInstalled()
    expect(Object.keys(snap.receipts)).toEqual([])
  }, 30_000)

  it('6. 断网环境重启后由本地已提交回执与缓存 ZIP 离线恢复已装扩展图', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    await shop.publishPackage({
      id: 'demo.offline',
      version: '1.0.0',
      kind: 'datapack',
      name: '离线恢复包',
      dataFile: { path: 'data/sample/entries/demo/off.json', value: { name: 'Off' } },
    })

    const storage = createMemoryRegistryStorage()
    const auth1 = createManagedLoadAuthority()
    const k1 = await startKernel({ channel: 'release', managedLoad: auth1.binding, signingList: shop.signingListView() })
    cleanups.push(() => k1.dispose())

    const client1 = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      downloadBlob: async ({ sha256 }) => {
        await storage.putBlob(sha256, shop.blobs.get(sha256)!)
        return { sha256, bytes: shop.blobs.get(sha256)!.byteLength, cached: false }
      },
      onConfirm: (p) => { void p.approve({ trustedRealmApproved: false }) },
    })
    const c1 = createRegistryCoordinator({
      control: k1.control,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: auth1.issue,
      trustRegistry: client1,
    })
    cleanups.push(() => c1.dispose())
    expect((await c1.installFromIntent({ schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.offline', version: '1.0.0' })).status).toBe('installed')
    await k1.dispose()

    // 第二轮完全断网启动：fetchMeta 一律抛错
    const auth2 = createManagedLoadAuthority()
    const k2 = await startKernel({ channel: 'release', managedLoad: auth2.binding, signingList: shop.signingListView() })
    cleanups.push(() => k2.dispose())

    const client2 = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: async () => { throw new Error('offline') },
      onConfirm: () => {},
    })
    const c2 = createRegistryCoordinator({
      control: k2.control,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: auth2.issue,
      trustRegistry: client2,
    })
    cleanups.push(() => c2.dispose())

    const restored = await c2.restoreInstalledGraph()
    expect(restored.restoredCount).toBe(1)
    expect(k2.control.units().map((u) => u.id)).toEqual(['demo.offline'])
  }, 30_000)

  it('7. 运行期吊销巡检即时卸载数据包，命中 trusted-realm 时持久化隔离并要求干净重启', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    await shop.publishPackage({
      id: 'demo.revdata',
      version: '1.0.0',
      kind: 'datapack',
      name: '普通吊销包',
      dataFile: { path: 'data/sample/entries/demo/r.json', value: { name: 'R' } },
    })
    await shop.publishPackage({
      id: 'demo.revmod',
      version: '1.0.0',
      kind: 'mod',
      name: '高权限吊销 Mod',
      hooks: [{ slot: 'sample:resolve-value', phase: 'after' }],
      code: 'export function apply(ctx) { ctx["sample:resolve-value"].hook("after", (v) => v) }',
    })

    const storage = createMemoryRegistryStorage()
    const auth = createManagedLoadAuthority()
    const k1 = await startKernel({ channel: 'release', managedLoad: auth.binding, signingList: shop.signingListView() })
    cleanups.push(() => k1.dispose())

    const client1 = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      downloadBlob: async ({ sha256 }) => {
        await storage.putBlob(sha256, shop.blobs.get(sha256)!)
        return { sha256, bytes: shop.blobs.get(sha256)!.byteLength, cached: false }
      },
      onConfirm: (p) => { void p.approve({ trustedRealmApproved: true }) },
    })
    const c1 = createRegistryCoordinator({
      control: k1.control,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: auth.issue,
      trustRegistry: client1,
    })
    cleanups.push(() => c1.dispose())

    await c1.installFromIntent({ schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.revdata', version: '1.0.0' })
    await c1.installFromIntent({ schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.revmod', version: '1.0.0' })
    expect(k1.control.units().map((u) => u.id).sort()).toEqual(['demo.revdata', 'demo.revmod'])

    // 先吊销纯数据包 -> 即时卸载，不脏化外壳
    await shop.publishRevocation({
      ruleId: 'rev-data-1',
      selector: { kind: 'id', id: 'demo.revdata' },
      reason: 'vulnerability',
      notice: '测试数据包撤回',
      issuedAt: FIXED_NOW_ISO,
    })
    const sweep1 = await c1.runRevocationSweep()
    expect(sweep1.requiresCleanRestart).toBe(false)
    expect(k1.control.units().map((u) => u.id)).toEqual(['demo.revmod'])
    expect(c1.isDirtyRestartRequired()).toBe(false)

    // 再吊销运行中 trusted-realm Mod -> 标记必须干净重启并阻断后续安装
    await shop.publishRevocation({
      ruleId: 'rev-mod-2',
      selector: { kind: 'id', id: 'demo.revmod' },
      reason: 'malware',
      notice: '紧急安全撤回',
      issuedAt: FIXED_NOW_ISO,
    })
    const sweep2 = await c1.runRevocationSweep()
    expect(sweep2.requiresCleanRestart).toBe(true)
    expect(c1.isDirtyRestartRequired()).toBe(true)

    const blockedAfterDirty = await c1.installFromIntent({ schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.revdata', version: '1.0.0' })
    expect(blockedAfterDirty).toMatchObject({ status: 'failed', code: 'CLEAN_RESTART_REQUIRED' })

    // 干净外壳重启后跳过已隔离单元且保持洁净态
    await k1.dispose()
    const auth2 = createManagedLoadAuthority()
    const k2 = await startKernel({ channel: 'release', managedLoad: auth2.binding, signingList: shop.signingListView() })
    cleanups.push(() => k2.dispose())
    const client2 = connectVaultViaMessageChannel({ env: 'tauri', storage, trustedRoot: shop.trustedRoot, fetchMeta: async () => { throw new Error('offline') }, onConfirm: () => {} })
    const c2 = createRegistryCoordinator({ control: k2.control, host: createRegistryHostContext('0.1.0', 'tauri'), issueManaged: auth2.issue, trustRegistry: client2 })
    cleanups.push(() => c2.dispose())
    const restored = await c2.restoreInstalledGraph()
    expect(restored.skippedQuarantined).toEqual(['demo.revmod'])
    expect(k2.control.units()).toEqual([])
    expect(c2.isDirtyRestartRequired()).toBe(false)
  }, 30_000)

  it('8. 安全卸载校验反向依赖并支持级联逆序卸载与零引用归档 GC', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    const dep = await shop.publishPackage({
      id: 'demo.basedep',
      version: '1.0.0',
      kind: 'datapack',
      name: '底包',
      dataFile: { path: 'data/sample/entries/demo/b.json', value: { name: 'B' } },
    })
    await shop.publishPackage({
      id: 'demo.topapp',
      version: '1.0.0',
      kind: 'datapack',
      name: '顶包',
      dependencies: [{ pkg: dep }],
      dataFile: { path: 'data/sample/entries/demo/t.json', value: { name: 'T' } },
    })

    const storage = createMemoryRegistryStorage()
    const auth = createManagedLoadAuthority()
    const kernel = await startKernel({ channel: 'release', managedLoad: auth.binding, signingList: shop.signingListView() })
    cleanups.push(() => kernel.dispose())

    const client = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      downloadBlob: async ({ sha256 }) => {
        await storage.putBlob(sha256, shop.blobs.get(sha256)!)
        return { sha256, bytes: shop.blobs.get(sha256)!.byteLength, cached: false }
      },
      onConfirm: (p) => { void p.approve({ trustedRealmApproved: false }) },
    })
    const coordinator = createRegistryCoordinator({ control: kernel.control, host: createRegistryHostContext('0.1.0', 'tauri'), issueManaged: auth.issue, trustRegistry: client })
    cleanups.push(() => coordinator.dispose())

    await coordinator.installFromIntent({ schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.basedep', version: '1.0.0' })
    await coordinator.installFromIntent({ schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.topapp', version: '1.0.0' })

    await expect(coordinator.uninstallPackage('demo.basedep')).rejects.toMatchObject({ code: 'REVERSE_DEPENDENCY_BLOCKED' })

    const unRes = await coordinator.uninstallPackage('demo.basedep', { cascade: true })
    expect([...unRes.uninstalledIds].sort()).toEqual(['demo.basedep', 'demo.topapp'])
    expect(kernel.control.units()).toEqual([])
    expect(await storage.hasBlob(dep.manifest.signed.artifact.sha256)).toBe(false)
  }, 30_000)

  it('9. 三类非特权入口：Web /install#... 同步清碎片、weftale:// 深链与 postMessage challenge 校验', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    await shop.publishPackage({
      id: 'demo.entry',
      version: '1.0.0',
      kind: 'datapack',
      name: '入口包',
      dataFile: { path: 'data/sample/entries/demo/e.json', value: { name: 'E' } },
    })

    const storage = createMemoryRegistryStorage()
    const auth = createManagedLoadAuthority()
    const kernel = await startKernel({ channel: 'release', managedLoad: auth.binding, signingList: shop.signingListView() })
    cleanups.push(() => kernel.dispose())

    const client = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      downloadBlob: async ({ sha256 }) => {
        await storage.putBlob(sha256, shop.blobs.get(sha256)!)
        return { sha256, bytes: shop.blobs.get(sha256)!.byteLength, cached: false }
      },
      onConfirm: (p) => { void p.approve({ trustedRealmApproved: false }) },
    })

    const replaced: string[] = []
    const coordinator = createRegistryCoordinator({
      control: kernel.control,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: auth.issue,
      trustRegistry: client,
      getLocationHref: () => 'https://weftale.cbnv.me/install#v=1&registry=weftale.official&id=demo.entry&version=1.0.0',
      replaceUrl: (url) => replaced.push(url),
    })
    cleanups.push(() => coordinator.dispose())

    const webPromise = coordinator.handleInstallUrl('https://weftale.cbnv.me/install#v=1&registry=weftale.official&id=demo.entry&version=1.0.0')
    // 清碎片必须在首个异步完成前同步触发
    expect(replaced).toEqual(['/install'])
    expect((await webPromise).status).toBe('installed')

    const deepLinkRes = await coordinator.handleInstallUrl('weftale://install?v=1&registry=weftale.official&id=demo.entry&version=1.0.0')
    expect(deepLinkRes.status).toBe('installed')
    const deepLinkSlashRes = await coordinator.handleInstallUrl('weftale://install/?v=1&registry=weftale.official&id=demo.entry&version=1.0.0')
    expect(deepLinkSlashRes.status).toBe('installed')
    for (const badUrl of [
      'weftale://user:pass@install?v=1&registry=weftale.official&id=demo.entry&version=1.0.0',
      'weftale://install:8080?v=1&registry=weftale.official&id=demo.entry&version=1.0.0',
      'weftale://evil/install?v=1&registry=weftale.official&id=demo.entry&version=1.0.0',
      'weftale:///install?v=1&registry=weftale.official&id=demo.entry&version=1.0.0',
    ]) {
      expect(await coordinator.handleInstallUrl(badUrl)).toMatchObject({ status: 'failed', code: 'INVALID_INTENT' })
    }

    // postMessage challenge：强制准确源、128 位单次消费与结果回传
    const postedToShop: Array<{ data: unknown; origin: string }> = []
    const shopWin = { postMessage(data: unknown, origin: string) { postedToShop.push({ data, origin }) } }
    const msgListeners = new Set<(ev: MessageEvent) => void>()
    const hostWin = {
      addEventListener(_type: string, fn: (ev: MessageEvent) => void) { msgListeners.add(fn) },
      removeEventListener(_type: string, fn: (ev: MessageEvent) => void) { msgListeners.delete(fn) },
    }
    const bridge = coordinator.attachShopBridge(hostWin, shopWin)
    expect(bridge.challenge.type).toBe('install-challenge')

    const reqPayload = {
      schema: 1,
      registry: 'weftale.official',
      type: 'install-request',
      requestId: bridge.challenge.requestId,
      challenge: bridge.challenge.challenge,
      intent: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.entry', version: '1.0.0' },
    }

    // 错误 Origin 被忽略
    for (const fn of msgListeners) {
      fn({ origin: 'https://evil.example', source: shopWin, data: reqPayload } as unknown as MessageEvent)
    }
    expect(postedToShop.length).toBe(1) // 只有初始 challenge

    // 正确商店源被接受并回传 awaiting-confirmation 与 installed
    for (const fn of msgListeners) {
      fn({ origin: 'https://shop.weftale.cbnv.me', source: shopWin, data: reqPayload } as unknown as MessageEvent)
    }
    await vi.waitFor(() => {
      expect(postedToShop.some((m) => (m.data as { status?: string })?.status === 'installed')).toBe(true)
    })
    bridge.dispose()
  }, 30_000)

  it('10. WebKit raw-public TypeError 二次探测确认 NotSupportedError 后回退验签，真实密钥/签名错误永不回退', async () => {
    const headBody = {
      schema: 1 as const,
      registry: 'weftale.official' as const,
      type: 'catalog-head' as const,
      rootVersion: 1,
      sequence: 1,
      issuedAt: FIXED_NOW_ISO,
      expiresAt: FIXED_EXP_ISO,
      minRevocationSequence: 1,
      packageCount: 0,
      index: { sha256: `sha256:${'0'.repeat(64)}`, bytes: 2 },
    }
    const sig = signBody('catalog', headBody, sharedKeys.catalog, 'ml-dsa-65')
    const pubKey = {
      keyId: sharedKeys.catalog.keyId,
      alg: 'ml-dsa-65' as const,
      publicKey: encodeBase64Url(sharedKeys.catalog.publicKey),
    }
    const verifyFallback = createRegistryHostContext('0.1.0', 'tauri').verifyFallback

    const webkitSubtle = {
      digest: crypto.subtle.digest.bind(crypto.subtle),
      importKey: async (format: string) => {
        if (format === 'raw-public') throw new TypeError('KeyFormat must be one of raw, pkcs8, spki, jwk')
        throw new DOMException('unsupported algorithm', 'NotSupportedError')
      },
      verify: async () => false,
    } as unknown as SubtleCrypto

    await expect(
      verifyRegistrySignature(headBody, sig, pubKey, { subtle: webkitSubtle }),
    ).rejects.toMatchObject({ code: 'CRYPTO_UNAVAILABLE' })

    expect(
      await verifyRegistrySignature(headBody, sig, pubKey, { subtle: webkitSubtle, fallback: verifyFallback }),
    ).toBe(true)

    await expect(
      verifyRegistrySignature({ ...headBody, sequence: 2 }, sig, pubKey, { subtle: webkitSubtle, fallback: verifyFallback }),
    ).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })

    const nonFallbackCases: SubtleCrypto[] = [
      {
        digest: crypto.subtle.digest.bind(crypto.subtle),
        importKey: async () => { throw new DOMException('bad key', 'DataError') },
        verify: async () => true,
      } as unknown as SubtleCrypto,
      {
        digest: crypto.subtle.digest.bind(crypto.subtle),
        importKey: async () => ({}) as CryptoKey,
        verify: async () => { throw new DOMException('bad sig', 'OperationError') },
      } as unknown as SubtleCrypto,
      {
        digest: crypto.subtle.digest.bind(crypto.subtle),
        importKey: async () => { throw new TypeError('unexpected generic type error') },
        verify: async () => true,
      } as unknown as SubtleCrypto,
      {
        digest: crypto.subtle.digest.bind(crypto.subtle),
        importKey: async () => ({}) as CryptoKey,
        verify: async () => false,
      } as unknown as SubtleCrypto,
    ]
    for (const badSubtle of nonFallbackCases) {
      let calls = 0
      await expect(
        verifyRegistrySignature(headBody, sig, pubKey, {
          subtle: badSubtle,
          fallback: async () => { calls++; return true },
        }),
      ).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })
      expect(calls).toBe(0)
    }
  }, 30_000)

  it('11. H-13：ZIP 查验拦截 ed25519 / 缺失代码签名 / 指纹不匹配，且支持 retiredApprovals 完整提交', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    const pluginPkg = await shop.publishPackage({
      id: 'demo.p1zip',
      version: '1.0.0',
      kind: 'plugin',
      name: 'P1 Zip Check',
      code: 'export function activate() {}',
    })

    // 1) 无 signature.json 的 plugin ZIP 须被拒绝为 SIGNATURE_INVALID
    const codeBytes = toBytes('export function activate() {}')
    const unsignedPack = {
      ...baseManifest,
      id: 'demo.unsigned',
      version: '1.0.0',
      name: 'Unsigned',
      publisher: 'ShopDev',
      kind: 'plugin',
      budget: {},
      entry: 'code/index.js',
      persistence: 'none',
      files: { 'code/index.js': await sha256Tag(codeBytes) },
    }
    const unsignedFiles: FileMap = {
      'code/index.js': codeBytes,
      'pack.json': toBytes(JSON.stringify(unsignedPack)),
    }
    const unsignedArchiveHash = await sha256Tag(toBytes(hostCanonicalize({
      'code/index.js': await sha256Tag(codeBytes),
      'pack.json': await sha256Tag(unsignedFiles['pack.json']!),
    })))
    const unsignedZip = writeZip(unsignedFiles)
    const unsignedZipSha = await sha256Tag(unsignedZip)
    const fakePluginManifest: RegistryPackageManifestDocument = {
      ...pluginPkg.manifest,
      signed: {
        ...pluginPkg.manifest.signed,
        id: 'demo.unsigned',
        units: [{
          ...pluginPkg.manifest.signed.units[0]!,
          id: 'demo.unsigned',
          archiveHash: unsignedArchiveHash,
        }],
        artifact: {
          ...pluginPkg.manifest.signed.artifact,
          sha256: unsignedZipSha,
          bytes: unsignedZip.byteLength,
          url: `/v1/blobs/sha256/${unsignedZipSha.slice(7)}.zip`,
        },
      },
    }
    await expect(extractAndVerifyZipFacts(unsignedZip, fakePluginManifest, { environment: 'desktop' })).rejects.toMatchObject({
      code: 'SIGNATURE_INVALID',
    })

    // 2) ed25519 signature.json 须被拒绝为 SIGNATURE_INVALID
    const edPriv = new Uint8Array(32).fill(7)
    const edPub = await getPublicKeyAsync(edPriv)
    const edSig = await signAsync(toBytes(hostCanonicalize(unsignedPack)), edPriv)
    const edSigBytes = toBytes(JSON.stringify({ alg: 'ed25519', publicKey: toBase64(edPub), signature: toBase64(edSig) }))
    const edFiles: FileMap = { ...unsignedFiles, 'signature.json': edSigBytes }
    const edArchiveHash = await sha256Tag(toBytes(hostCanonicalize({
      'code/index.js': await sha256Tag(codeBytes),
      'pack.json': await sha256Tag(edFiles['pack.json']!),
      'signature.json': await sha256Tag(edSigBytes),
    })))
    const edZip = writeZip(edFiles)
    const edZipSha = await sha256Tag(edZip)
    await expect(extractAndVerifyZipFacts(edZip, {
      ...fakePluginManifest,
      signed: {
        ...fakePluginManifest.signed,
        units: [{ ...fakePluginManifest.signed.units[0]!, archiveHash: edArchiveHash }],
        artifact: { ...fakePluginManifest.signed.artifact, sha256: edZipSha, bytes: edZip.byteLength, url: `/v1/blobs/sha256/${edZipSha.slice(7)}.zip` },
      },
    })).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })

    // 3) 合法 ML-DSA signature.json 但密钥指纹与清单 publisher.keyId 不一致时拒绝
    const otherMl = ml_dsa65.keygen()
    const mismatchSigBytes = toBytes(JSON.stringify({
      alg: 'ml-dsa-65',
      publicKey: toBase64(otherMl.publicKey),
      signature: toBase64(ml_dsa65.sign(toBytes(hostCanonicalize(unsignedPack)), otherMl.secretKey)),
    }))
    const mismatchFiles: FileMap = { ...unsignedFiles, 'signature.json': mismatchSigBytes }
    const mismatchArchiveHash = await sha256Tag(toBytes(hostCanonicalize({
      'code/index.js': await sha256Tag(codeBytes),
      'pack.json': await sha256Tag(mismatchFiles['pack.json']!),
      'signature.json': await sha256Tag(mismatchSigBytes),
    })))
    const mismatchZip = writeZip(mismatchFiles)
    const mismatchZipSha = await sha256Tag(mismatchZip)
    await expect(extractAndVerifyZipFacts(mismatchZip, {
      ...fakePluginManifest,
      signed: {
        ...fakePluginManifest.signed,
        units: [{ ...fakePluginManifest.signed.units[0]!, archiveHash: mismatchArchiveHash }],
        artifact: { ...fakePluginManifest.signed.artifact, sha256: mismatchZipSha, bytes: mismatchZip.byteLength, url: `/v1/blobs/sha256/${mismatchZipSha.slice(7)}.zip` },
      },
    })).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })

    // 4) retiredApprovals 透传至 state.commitInstall 完成退役密钥签名包安装
    const retiredRelKp = ml_dsa65.keygen()
    const retiredRel = { publicKey: retiredRelKp.publicKey, secretKey: retiredRelKp.secretKey, keyId: await sha256Tag(retiredRelKp.publicKey) }
    const dpFiles = await makeUnit({
      ...baseManifest,
      id: 'demo.retired',
      version: '1.0.0',
      name: 'Retired Sig Pack',
      publisher: 'ShopDev',
      kind: 'datapack',
      ir: '^1',
    }, { 'data/sample/entries/demo/r.json': JSON.stringify({ value: 'ok' }) })
    const dpArchiveHash = await sha256Tag(toBytes(hostCanonicalize({
      'data/sample/entries/demo/r.json': await sha256Tag(dpFiles['data/sample/entries/demo/r.json']!),
      'pack.json': await sha256Tag(dpFiles['pack.json']!),
    })))
    const dpZip = writeZip(dpFiles)
    const dpZipSha = await sha256Tag(dpZip)
    const retiredManifestBody = {
      schema: 1 as const,
      registry: 'weftale.official' as const,
      type: 'manifest' as const,
      id: 'demo.retired',
      version: '1.0.0',
      kind: 'datapack' as const,
      name: 'Retired Sig Pack',
      summary: 'retired approval test',
      category: 'gameplay',
      tags: ['test'],
      license: 'MIT',
      publisher: {
        name: 'ShopDev',
        key: { keyId: sharedKeys.publisher.keyId, alg: 'ml-dsa-65' as const, publicKey: encodeBase64Url(sharedKeys.publisher.publicKey) },
      },
      hostRange: '>=0.1.0 <1.0.0',
      environments: ['browser', 'desktop'] as const,
      units: [{
        dir: '.',
        id: 'demo.retired',
        version: '1.0.0',
        targets: [],
        archiveHash: dpArchiveHash,
        kind: 'datapack' as const,
        execution: 'data' as const,
        ir: '^1',
        permissions: { caps: [], registers: [], writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] }, flagNamespaces: [], persistence: null },
      }] as [RegistryPackageManifestDocument['signed']['units'][number]],
      dependencies: [],
      artifact: { sha256: dpZipSha, bytes: dpZip.byteLength, url: `/v1/blobs/sha256/${dpZipSha.slice(7)}.zip` as const, mediaType: 'application/zip' as const },
      source: { repository: 'https://github.com/CyberNova2333/weftale-extension-shop', commit: 'a'.repeat(40), mode: 'prebuilt' as const, url: `https://github.com/CyberNova2333/weftale-extension-shop/releases/download/ext-demo.retired-release/${dpZipSha.slice(7)}.zip` },
    }
    const retiredManifestDoc: RegistryPackageManifestDocument = {
      signed: retiredManifestBody,
      signatures: [
        signBody('publisher', retiredManifestBody, sharedKeys.publisher, 'ml-dsa-65'),
        signBody('release', retiredManifestBody, retiredRel, 'ml-dsa-65'),
      ],
    }
    const retiredManifestBytes = canonicalBytes(retiredManifestDoc)
    const retiredManifestRef = { sha256: await sha256Tag(retiredManifestBytes), bytes: retiredManifestBytes.byteLength }
    const approvalDoc = {
      schema: 1 as const,
      registry: 'weftale.official' as const,
      type: 'retired-approvals' as const,
      keyId: retiredRel.keyId,
      manifestDigests: [retiredManifestRef.sha256],
    }
    const approvalBytes = canonicalBytes(approvalDoc)
    const approvalSha = await sha256Tag(approvalBytes)
    const retiredRootBody = {
      ...sharedTrustedRoot.signed,
      retiredReleaseKeys: [{
        key: { keyId: retiredRel.keyId, alg: 'ml-dsa-65' as const, publicKey: encodeBase64Url(retiredRel.publicKey) },
        accepted: { sha256: approvalSha, bytes: approvalBytes.byteLength },
      }],
    }
    const retiredRootDoc: RegistryRootDocument = {
      signed: retiredRootBody,
      signatures: [
        signBody('root', retiredRootBody, sharedKeys.roots[0]!, 'slh-dsa-sha2-192s'),
        signBody('root', retiredRootBody, sharedKeys.roots[1]!, 'slh-dsa-sha2-192s'),
      ] as unknown as RegistryRootDocument['signatures'],
    }
    const rObjects = new Map(shop.objects)
    const refStore = async (obj: unknown) => {
      const b = canonicalBytes(obj)
      const r = { sha256: await sha256Tag(b), bytes: b.byteLength }
      rObjects.set(`v1/objects/sha256/${r.sha256.slice(7)}.json`, new TextDecoder().decode(b))
      return r
    }
    await refStore(retiredManifestDoc)
    const rDetailRef = await refStore({
      schema: 1,
      registry: 'weftale.official',
      type: 'catalog-detail',
      id: 'demo.retired',
      versions: [{ state: 'listed', version: '1.0.0', environments: ['browser', 'desktop'], hostRange: '>=0.1.0 <1.0.0', manifest: retiredManifestRef }],
    })
    const rCard = {
      id: 'demo.retired',
      name: 'Retired Sig Pack',
      summary: 'retired approval test',
      kind: 'datapack',
      category: 'gameplay',
      tags: ['test'],
      environments: ['browser', 'desktop'],
      latestStable: '1.0.0',
      listed: true,
      detail: rDetailRef,
    }
    const rPageRef = await refStore({ schema: 1, registry: 'weftale.official', type: 'catalog-page', items: [rCard] })
    const rDirRef = await refStore({ schema: 1, registry: 'weftale.official', type: 'catalog-directory', pages: [{ firstId: 'demo.retired', lastId: 'demo.retired', page: rPageRef }] })
    const rIdxRef = await refStore({ schema: 1, registry: 'weftale.official', type: 'catalog-index', listedCount: 1, featured: [rCard], directory: rDirRef })
    const rHeadBody = {
      schema: 1,
      registry: 'weftale.official',
      type: 'catalog-head',
      sequence: 1,
      rootVersion: 1,
      issuedAt: FIXED_NOW_ISO,
      expiresAt: FIXED_EXP_ISO,
      minRevocationSequence: 1,
      index: rIdxRef,
    }
    rObjects.set('v1/head.json', new TextDecoder().decode(canonicalBytes({ signed: rHeadBody, signatures: [signBody('catalog', rHeadBody, sharedKeys.catalog, 'ml-dsa-65')] })))

    const rStorage = createMemoryRegistryStorage()
    await rStorage.putBlob(dpZipSha, dpZip)
    const rVault = createRegistryVault({
      host: createRegistryHostContext('0.1.0', 'tauri'),
      storage: rStorage,
      trustedRoot: retiredRootDoc,
      retiredApprovals: [approvalDoc],
      fetchMeta: async (p) => {
        const txt = rObjects.get(p)
        return txt !== undefined ? { status: 200, text: txt } : { status: 404, text: 'Not Found' }
      },
      onConfirm: (pending) => { void pending.approve({ trustedRealmApproved: false }) },
      now: () => NOW_MS,
    })
    const previewRes = await rVault.inspectIntent({ schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.retired', version: '1.0.0' })
    expect(previewRes.ok).toBe(true)
    if (!previewRes.ok) throw new Error('expected inspect ok')
    const confirmRes = await rVault.confirmOperation({ proposalId: previewRes.data.proposalId })
    expect(confirmRes.ok).toBe(true)
    if (!confirmRes.ok || !confirmRes.data.approved) throw new Error('expected approved')
    const commitRes = await rVault.commitReceipt({ approvalId: confirmRes.data.approvalId, expectedEpoch: confirmRes.data.securityEpoch })
    expect(commitRes.ok).toBe(true)
    if (commitRes.ok) expect(Object.keys(commitRes.data.receipts)).toEqual(['demo.retired'])
  }, 30_000)

  it('12. C-3/C-4：拦截跨命名空间组合包/单元冲突、依赖撤架与可选 YANKED，并验证跨根卸载保护与级联引用计数', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    const listedBase = await shop.publishPackage({
      id: 'demo.c3base',
      version: '1.0.0',
      kind: 'datapack',
      name: 'C3 Base',
      dataFile: { path: 'data/sample/entries/demo/c3b.json', value: { name: 'Base' } },
    })
    const reqTarget = await shop.publishPackage({
      id: 'demo.yankreq',
      version: '1.0.0',
      kind: 'datapack',
      name: 'Yank Req',
      dataFile: { path: 'data/sample/entries/demo/yr.json', value: { name: 'YR' } },
    })
    const optTarget = await shop.publishPackage({
      id: 'demo.yankopt',
      version: '1.0.0',
      kind: 'datapack',
      name: 'Yank Opt',
      dataFile: { path: 'data/sample/entries/demo/yo.json', value: { name: 'YO' } },
    })
    const rootWithReqYank = await shop.publishPackage({
      id: 'demo.rootreqyank',
      version: '1.0.0',
      kind: 'datapack',
      name: 'Root Req Yank',
      dataFile: { path: 'data/sample/entries/demo/rry.json', value: { name: 'RRY' } },
      dependencies: [{ pkg: reqTarget, optional: false }],
    })
    const rootWithOptYank = await shop.publishPackage({
      id: 'demo.rootoptyank',
      version: '1.0.0',
      kind: 'datapack',
      name: 'Root Opt Yank',
      dataFile: { path: 'data/sample/entries/demo/roy.json', value: { name: 'ROY' } },
      dependencies: [{ pkg: listedBase, optional: false }, { pkg: optTarget, optional: true }],
    })

    // 1) bundle 跨命名空间子单元须被 validateDocument 拒绝
    const badBundle = {
      ...listedBase.manifest,
      signed: {
        ...listedBase.manifest.signed,
        kind: 'bundle' as const,
        units: [{ ...listedBase.manifest.signed.units[0]!, dir: 'sub', id: 'alien.hijack' }] as unknown as RegistryPackageManifestDocument['signed']['units'],
      },
    }
    expect(() => validateDocument(badBundle, { kind: 'manifest' })).toThrow()

    // 2) existingUnitOwners 冲突须返回 DEPENDENCY_CONFLICT
    const fetchObj = async (ref: { readonly sha256: RegistryDigest }) => {
      const txt = shop.objects.get(`v1/objects/sha256/${ref.sha256.slice(7)}.json`)
      if (!txt) throw new Error(`missing ${ref.sha256}`)
      return txt
    }
    const headRaw = JSON.parse(shop.objects.get('v1/head.json')!)
    const revRaw = JSON.parse(shop.objects.get('v1/revocations.json')!)
    await expect(resolveInstallClosure({
      target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.c3base', version: '1.0.0' },
      environment: 'browser',
      hostVersion: '0.1.0',
      trustedRoot: shop.trustedRoot,
      signedHead: headRaw,
      signedRevocationList: revRaw,
      fetchObject: fetchObj,
      existingUnitOwners: { 'demo.c3base': 'demo.other-holder' },
      now: NOW_MS,
      fallback: createRegistryHostContext('0.1.0', 'web').verifyFallback,
    })).rejects.toMatchObject({ code: 'DEPENDENCY_CONFLICT' })

    // 3) C-4：修改索引详情使 demo.yankreq 与 demo.yankopt 变为 state: 'yanked'
    const modObjects = new Map(shop.objects)
    const storeMod = async (obj: unknown) => {
      const b = canonicalBytes(obj)
      const r = { sha256: await sha256Tag(b), bytes: b.byteLength }
      modObjects.set(`v1/objects/sha256/${r.sha256.slice(7)}.json`, new TextDecoder().decode(b))
      return r
    }
    const cardOf = async (pkg: PublishedPkg, yanked: boolean) => {
      const dRef = await storeMod({
        schema: 1,
        registry: 'weftale.official',
        type: 'catalog-detail',
        id: pkg.id,
        versions: [{
          state: yanked ? 'yanked' : 'listed',
          version: pkg.version,
          environments: ['browser', 'desktop'],
          hostRange: '>=0.1.0 <1.0.0',
          manifest: pkg.manifestRef,
          ...(yanked ? { reason: 'yanked dep test' } : {}),
        }],
      })
      return {
        id: pkg.id,
        name: pkg.manifest.signed.name,
        summary: pkg.manifest.signed.summary,
        kind: pkg.manifest.signed.kind,
        category: 'gameplay',
        tags: ['test'],
        environments: yanked ? [] : ['browser', 'desktop'],
        latestStable: yanked ? null : pkg.version,
        listed: !yanked,
        detail: dRef,
      }
    }
    const cards = [
      await cardOf(listedBase, false),
      await cardOf(rootWithOptYank, false),
      await cardOf(rootWithReqYank, false),
      await cardOf(optTarget, true),
      await cardOf(reqTarget, true),
    ].sort((a, b) => (a.id < b.id ? -1 : 1))
    const pRef = await storeMod({ schema: 1, registry: 'weftale.official', type: 'catalog-page', items: cards })
    const dirRef = await storeMod({ schema: 1, registry: 'weftale.official', type: 'catalog-directory', pages: [{ firstId: cards[0]!.id, lastId: cards[cards.length - 1]!.id, page: pRef }] })
    const idxRef = await storeMod({ schema: 1, registry: 'weftale.official', type: 'catalog-index', listedCount: 3, featured: cards.filter((c) => c.listed), directory: dirRef })
    const yHeadBody = { ...headRaw.signed, sequence: 99, index: idxRef }
    const yHead = { signed: yHeadBody, signatures: [signBody('catalog', yHeadBody, sharedKeys.catalog, 'ml-dsa-65')] }
    const yFetch = async (ref: { readonly sha256: RegistryDigest }) => {
      const txt = modObjects.get(`v1/objects/sha256/${ref.sha256.slice(7)}.json`)
      if (!txt) throw new Error(`missing ${ref.sha256}`)
      return txt
    }

    await expect(resolveInstallClosure({
      target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.rootreqyank', version: '1.0.0' },
      environment: 'browser',
      hostVersion: '0.1.0',
      trustedRoot: shop.trustedRoot,
      signedHead: yHead,
      signedRevocationList: revRaw,
      fetchObject: yFetch,
      now: NOW_MS,
      fallback: createRegistryHostContext('0.1.0', 'web').verifyFallback,
    })).rejects.toMatchObject({ code: 'HOST_REJECTED' })

    const optClosure = await resolveInstallClosure({
      target: { schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.rootoptyank', version: '1.0.0' },
      environment: 'browser',
      hostVersion: '0.1.0',
      trustedRoot: shop.trustedRoot,
      signedHead: yHead,
      signedRevocationList: revRaw,
      fetchObject: yFetch,
      now: NOW_MS,
      fallback: createRegistryHostContext('0.1.0', 'web').verifyFallback,
    })
    expect(optClosure.loadOrder.map((n) => n.id)).toEqual(['demo.c3base', 'demo.rootoptyank'])
    expect(optClosure.droppedOptional).toEqual([{ id: 'demo.yankopt', version: '1.0.0', reason: 'YANKED' }])

    // 4) planUninstall 传递级联与共享单元保留
    const withSingleUnit = (pkgId: string, unitId: string): RegistryPackageManifestDocument => ({
      ...listedBase.manifest,
      signed: {
        ...listedBase.manifest.signed,
        id: pkgId,
        units: [{ ...listedBase.manifest.signed.units[0]!, id: unitId }] as unknown as RegistryPackageManifestDocument['signed']['units'],
      },
    })
    const fakeBundleA = withSingleUnit('demo.sharedholder', 'demo.shared.unit')
    const fakeBundleB = withSingleUnit('demo.otherholder', 'demo.shared.unit')
    const shaA = `sha256:${'1'.repeat(64)}` as RegistryDigest
    const shaB = `sha256:${'2'.repeat(64)}` as RegistryDigest
    const shaMid = `sha256:${'3'.repeat(64)}` as RegistryDigest
    const shaTop = `sha256:${'4'.repeat(64)}` as RegistryDigest
    const uninstallManifests: Record<RegistryDigest, RegistryPackageManifestDocument> = {
      [shaA]: fakeBundleA,
      [shaB]: fakeBundleB,
      [shaMid]: withSingleUnit('demo.mid', 'demo.mid'),
      [shaTop]: withSingleUnit('demo.top', 'demo.top'),
    }
    const uninstallPlan = planUninstall({
      packageId: 'demo.sharedholder',
      cascadeApproved: true,
      activeReceipts: [
        {
          registry: 'weftale.official',
          packageId: 'demo.sharedholder',
          generation: 1,
          environment: 'desktop',
          graph: [{ id: 'demo.sharedholder', version: '1.0.0', manifest: { sha256: shaA, bytes: 10 }, zipSha256: shaA, dependencies: [] }],
          grantedPermissionsSha256: shaA,
          rootVersion: 1,
          catalogSequence: 1,
          revocationSequence: 1,
        },
        {
          registry: 'weftale.official',
          packageId: 'demo.mid',
          generation: 1,
          environment: 'desktop',
          graph: [
            { id: 'demo.sharedholder', version: '1.0.0', manifest: { sha256: shaA, bytes: 10 }, zipSha256: shaA, dependencies: [] },
            { id: 'demo.mid', version: '1.0.0', manifest: { sha256: shaMid, bytes: 10 }, zipSha256: shaMid, dependencies: ['demo.sharedholder'] },
          ],
          grantedPermissionsSha256: shaMid,
          rootVersion: 1,
          catalogSequence: 1,
          revocationSequence: 1,
        },
        {
          registry: 'weftale.official',
          packageId: 'demo.top',
          generation: 1,
          environment: 'desktop',
          graph: [
            { id: 'demo.sharedholder', version: '1.0.0', manifest: { sha256: shaA, bytes: 10 }, zipSha256: shaA, dependencies: [] },
            { id: 'demo.mid', version: '1.0.0', manifest: { sha256: shaMid, bytes: 10 }, zipSha256: shaMid, dependencies: ['demo.sharedholder'] },
            { id: 'demo.top', version: '1.0.0', manifest: { sha256: shaTop, bytes: 10 }, zipSha256: shaTop, dependencies: ['demo.mid'] },
          ],
          grantedPermissionsSha256: shaTop,
          rootVersion: 1,
          catalogSequence: 1,
          revocationSequence: 1,
        },
        {
          registry: 'weftale.official',
          packageId: 'demo.otherholder',
          generation: 1,
          environment: 'desktop',
          graph: [{ id: 'demo.otherholder', version: '1.0.0', manifest: { sha256: shaB, bytes: 10 }, zipSha256: shaB, dependencies: [] }],
          grantedPermissionsSha256: shaB,
          rootVersion: 1,
          catalogSequence: 1,
          revocationSequence: 1,
        },
      ],
      manifestsBySha256: uninstallManifests,
    })
    expect(uninstallPlan.removedRootIds).toContain('demo.top')
    expect(uninstallPlan.unloadUnitIds).not.toContain('demo.shared.unit')
    expect(uninstallPlan.unloadUnitIds).toContain('demo.mid')
    expect(uninstallPlan.unloadUnitIds).toContain('demo.top')
  }, 30_000)

  it('13. H-2：restoreInstalledGraph 启动前先离线复核本地吊销表隔离放行，startBackgroundMonitoring 立即触发首轮巡检', async () => {
    const shop = await createShopFixtureHarness(sharedKeys)
    await shop.publishPackage({
      id: 'demo.h2tr',
      version: '1.0.0',
      kind: 'mod',
      name: 'H2 Trusted Mod',
      hooks: [{ slot: 'sample:resolve-value', phase: 'after' }],
      code: 'export function apply(ctx) { ctx["sample:resolve-value"].hook("after", (v) => v) }',
    })

    const storage = createMemoryRegistryStorage()
    const auth1 = createManagedLoadAuthority()
    const k1 = await startKernel({ channel: 'release', managedLoad: auth1.binding, signingList: shop.signingListView() })
    cleanups.push(() => k1.dispose())

    const client1 = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: shop.fetchMeta,
      downloadBlob: async ({ sha256 }) => {
        await storage.putBlob(sha256, shop.blobs.get(sha256)!)
        return { sha256, bytes: shop.blobs.get(sha256)!.byteLength, cached: false }
      },
      onConfirm: (p) => { void p.approve({ trustedRealmApproved: true }) },
    })
    const c1 = createRegistryCoordinator({
      control: k1.control,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: auth1.issue,
      trustRegistry: client1,
    })
    cleanups.push(() => c1.dispose())

    const inst = await c1.installFromIntent({ schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.h2tr', version: '1.0.0' })
    expect(inst.status).toBe('installed')

    // 生成吊销列表并直接写入持久态（模拟重启前/离线已同步吊销列表、重启时必须先隔离再恢复加载）
    await shop.publishRevocation({
      ruleId: 'rev-h2-coldstart',
      selector: { kind: 'id', id: 'demo.h2tr' },
      reason: 'vulnerability',
      notice: 'Cold start revocation block',
      issuedAt: FIXED_NOW_ISO,
    })
    const revJson = JSON.parse(shop.objects.get('v1/revocations.json')!)
    const trustDirect = createRegistryTrust({
      anchor: shop.trustedRoot,
      storage,
      now: () => NOW_MS,
      crypto: { fallback: createRegistryHostContext('0.1.0', 'tauri').verifyFallback },
    })
    await trustDirect.acceptRevocations(revJson)

    const auth2 = createManagedLoadAuthority()
    const k2 = await startKernel({ channel: 'release', managedLoad: auth2.binding, signingList: shop.signingListView() })
    cleanups.push(() => k2.dispose())

    let metaCalls = 0
    const client2 = connectVaultViaMessageChannel({
      env: 'tauri',
      storage,
      trustedRoot: shop.trustedRoot,
      fetchMeta: async (path) => {
        metaCalls++
        return shop.fetchMeta(path)
      },
      onConfirm: (p) => { void p.approve({ trustedRealmApproved: true }) },
    })
    const statusEvents: string[] = []
    const c2 = createRegistryCoordinator({
      control: k2.control,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: auth2.issue,
      trustRegistry: client2,
      onStatus: (ev) => { statusEvents.push(`${ev.kind}:${ev.packageId ?? ''}`) },
      setIntervalFn: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearIntervalFn: () => {},
    })
    cleanups.push(() => c2.dispose())

    const restored = await c2.restoreInstalledGraph()
    expect(restored.restoredCount).toBe(0)
    expect(restored.skippedQuarantined).toContain('demo.h2tr')
    expect(k2.control.units()).toEqual([])
    expect(statusEvents.some((s) => s === 'quarantined:demo.h2tr')).toBe(true)
    expect(metaCalls).toBe(0)

    // 再安装一个干净包，验证 startBackgroundMonitoring 在启动后立即执行首轮吊销巡检（无需等待定时器）
    const storage3 = createMemoryRegistryStorage()
    const auth3 = createManagedLoadAuthority()
    const k3 = await startKernel({ channel: 'release', managedLoad: auth3.binding, signingList: shop.signingListView() })
    cleanups.push(() => k3.dispose())
    await shop.publishPackage({
      id: 'demo.h2live',
      version: '1.0.0',
      kind: 'datapack',
      name: 'H2 Live Pack',
      dataFile: { path: 'data/sample/entries/demo/h2l.json', value: { name: 'Live' } },
    })
    let revChecks = 0
    const client3 = connectVaultViaMessageChannel({
      env: 'tauri',
      storage: storage3,
      trustedRoot: shop.trustedRoot,
      fetchMeta: async (path) => {
        if (path === 'v1/revocations.json') revChecks++
        return shop.fetchMeta(path)
      },
      downloadBlob: async ({ sha256 }) => {
        await storage3.putBlob(sha256, shop.blobs.get(sha256)!)
        return { sha256, bytes: shop.blobs.get(sha256)!.byteLength, cached: false }
      },
      onConfirm: (p) => { void p.approve({ trustedRealmApproved: false }) },
    })
    const c3 = createRegistryCoordinator({
      control: k3.control,
      host: createRegistryHostContext('0.1.0', 'tauri'),
      issueManaged: auth3.issue,
      trustRegistry: client3,
      setIntervalFn: () => 99 as unknown as ReturnType<typeof setInterval>,
      clearIntervalFn: () => {},
    })
    cleanups.push(() => c3.dispose())
    await c3.installFromIntent({ schema: 1, registry: 'weftale.official', type: 'install-intent', id: 'demo.h2live', version: '1.0.0' })
    const beforeMonitor = revChecks
    c3.startBackgroundMonitoring()
    await vi.waitFor(() => {
      expect(revChecks).toBeGreaterThan(beforeMonitor)
    })
  }, 30_000)
})
