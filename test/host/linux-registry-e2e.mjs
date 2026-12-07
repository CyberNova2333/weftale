// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Linux（WebKitGTK）商店 P3 全链路端到端验收：
// weftale://install?... 启动传参 -> Rust 代理元数据抓取（含 302 重定向白名单与 SHA-256 下载）
// -> 独立信任源 SUI 真实点击授权 -> 受管 loadManaged 激活 -> 真实断网重启恢复 -> 在线吊销即时卸载与 trusted-realm 隔离。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js'
import { slh_dsa_sha2_192s } from '@noble/post-quantum/slh-dsa.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const encoder = new TextEncoder()

function canonicalize(value) {
  if (value === null) return 'null'
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('JCS 不支持非有限数')
    return Object.is(value, -0) ? '0' : String(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort()
    const parts = []
    for (const k of keys) {
      const v = value[k]
      if (v === undefined) continue
      parts.push(`${JSON.stringify(k)}:${canonicalize(v)}`)
    }
    return `{${parts.join(',')}}`
  }
  throw new TypeError(`JCS 不支持的类型：${typeof value}`)
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function sha256Tag(bytes) {
  return `sha256:${sha256Hex(bytes)}`
}

function encodeBase64Url(bytes) {
  return Buffer.from(bytes).toString('base64url')
}

const crcTable = (() => {
  const tbl = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    tbl[n] = c >>> 0
  }
  return tbl
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function buildStoreZip(fileMap) {
  const localParts = []
  const cdParts = []
  let offset = 0

  for (const [name, raw] of Object.entries(fileMap)) {
    const data = raw instanceof Uint8Array ? raw : encoder.encode(String(raw))
    const nameBytes = encoder.encode(name)
    const sum = crc32(data)

    const lfh = Buffer.alloc(30 + nameBytes.length)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(0x0800, 6) // UTF-8
    lfh.writeUInt16LE(0, 8) // STORE
    lfh.writeUInt16LE(0, 10)
    lfh.writeUInt16LE(0x5421, 12)
    lfh.writeUInt32LE(sum, 14)
    lfh.writeUInt32LE(data.length, 18)
    lfh.writeUInt32LE(data.length, 22)
    lfh.writeUInt16LE(nameBytes.length, 26)
    lfh.writeUInt16LE(0, 28)
    Buffer.from(nameBytes).copy(lfh, 30)

    const cdh = Buffer.alloc(46 + nameBytes.length)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE(20, 4)
    cdh.writeUInt16LE(20, 6)
    cdh.writeUInt16LE(0x0800, 8)
    cdh.writeUInt16LE(0, 10)
    cdh.writeUInt16LE(0, 12)
    cdh.writeUInt16LE(0x5421, 14)
    cdh.writeUInt32LE(sum, 16)
    cdh.writeUInt32LE(data.length, 20)
    cdh.writeUInt32LE(data.length, 24)
    cdh.writeUInt16LE(nameBytes.length, 28)
    cdh.writeUInt16LE(0, 30)
    cdh.writeUInt16LE(0, 32)
    cdh.writeUInt16LE(0, 34)
    cdh.writeUInt16LE(0, 36)
    cdh.writeUInt32LE(0, 38)
    cdh.writeUInt32LE(offset, 42)
    Buffer.from(nameBytes).copy(cdh, 46)

    localParts.push(lfh, Buffer.from(data))
    cdParts.push(cdh)
    offset += lfh.length + data.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  const count = Object.keys(fileMap).length
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(count, 8)
  eocd.writeUInt16LE(count, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]))
}

function isoUtc(ms) {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function signBody(role, signed, kp, alg) {
  const msg = Buffer.concat([
    encoder.encode(`weftale.registry/v1/${role}\0`),
    encoder.encode(canonicalize(signed)),
  ])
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

function createFixtureShopRepo() {
  const now = Date.now()
  const issuedAt = isoUtc(now - 60_000)
  const shortExp = isoUtc(now + 5 * 3600_000)
  const rootExp = isoUtc(now + 365 * 86400_000)

  const mkSlh = () => {
    const kp = slh_dsa_sha2_192s.keygen()
    return { publicKey: kp.publicKey, secretKey: kp.secretKey, keyId: sha256Tag(kp.publicKey) }
  }
  const mkMl = () => {
    const kp = ml_dsa65.keygen()
    return { publicKey: kp.publicKey, secretKey: kp.secretKey, keyId: sha256Tag(kp.publicKey) }
  }

  const roots = [mkSlh(), mkSlh(), mkSlh()]
  const release = mkMl()
  const catalog = mkMl()
  const revocation = mkMl()
  const publisher = mkMl()

  const pubKeyDesc = (kp, alg) => ({ keyId: kp.keyId, alg, publicKey: encodeBase64Url(kp.publicKey) })
  const rootBody = {
    schema: 1,
    registry: 'weftale.official',
    type: 'root',
    version: 1,
    issuedAt,
    expiresAt: rootExp,
    keys: [
      ...roots.map((k) => pubKeyDesc(k, 'slh-dsa-sha2-192s')),
      pubKeyDesc(release, 'ml-dsa-65'),
      pubKeyDesc(catalog, 'ml-dsa-65'),
      pubKeyDesc(revocation, 'ml-dsa-65'),
    ],
    roles: {
      root: { threshold: 2, keyIds: roots.map((k) => k.keyId) },
      release: { threshold: 1, keyIds: [release.keyId] },
      catalog: { threshold: 1, keyIds: [catalog.keyId] },
      revocation: { threshold: 1, keyIds: [revocation.keyId] },
    },
    retiredReleaseKeys: [],
    minCatalogSequence: 1,
    minRevocationSequence: 1,
  }
  const trustedRoot = {
    signed: rootBody,
    signatures: [
      signBody('root', rootBody, roots[0], 'slh-dsa-sha2-192s'),
      signBody('root', rootBody, roots[1], 'slh-dsa-sha2-192s'),
    ],
  }

  const routes = new Map()
  const blobs = new Map()
  routes.set('v1/roots/1.json', canonicalize(trustedRoot))

  const storeJsonObject = (doc) => {
    const text = canonicalize(doc)
    const bytes = encoder.encode(text)
    const sha = sha256Tag(bytes)
    routes.set(`v1/objects/sha256/${sha.slice(7)}.json`, text)
    return { sha256: sha, bytes: bytes.byteLength }
  }

  const buildUnitZipAndManifest = ({ id, version, kind, name, summary, category, content, flagNamespaces = [], persistence }) => {
    const fileMap = {}
    const filesField = {}
    for (const [p, raw] of Object.entries(content)) {
      const b = encoder.encode(raw)
      fileMap[p] = b
      filesField[p] = sha256Tag(b)
    }
    const packObj = {
      format: 1,
      id,
      version,
      name,
      publisher: 'ShopDev',
      kind,
      ...(kind === 'datapack'
        ? { ir: '^1', persistence: persistence ?? 'closed', flagNamespaces }
        : { entry: 'code/index.js', budget: {}, persistence: persistence ?? 'none' }),
      files: filesField,
    }
    fileMap['pack.json'] = encoder.encode(JSON.stringify(packObj))
    const unitSig = ml_dsa65.sign(encoder.encode(canonicalize(packObj)), publisher.secretKey)
    fileMap['signature.json'] = encoder.encode(JSON.stringify({
      alg: 'ml-dsa-65',
      publicKey: Buffer.from(publisher.publicKey).toString('base64'),
      signature: Buffer.from(unitSig).toString('base64'),
    }))

    const tableHashes = {}
    for (const [p, b] of Object.entries(fileMap)) {
      tableHashes[p] = sha256Tag(b)
    }
    const archiveHash = sha256Tag(encoder.encode(canonicalize(tableHashes)))
    const zipBytes = buildStoreZip(fileMap)
    const zipSha256 = sha256Tag(zipBytes)
    blobs.set(zipSha256.slice(7), zipBytes)

    const unitEntry = kind === 'datapack'
      ? {
          dir: '.',
          id,
          version,
          targets: [],
          archiveHash,
          kind: 'datapack',
          execution: 'data',
          ir: '^1',
          permissions: {
            caps: [],
            registers: [],
            writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
            flagNamespaces,
            persistence: null,
          },
        }
      : {
          dir: '.',
          id,
          version,
          targets: [],
          archiveHash,
          kind: 'plugin',
          execution: 'trusted-realm',
          entry: 'code/index.js',
          permissions: {
            caps: [],
            registers: [],
            writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: [] },
            flagNamespaces: [],
            persistence: 'none',
          },
        }

    const body = {
      schema: 1,
      registry: 'weftale.official',
      type: 'manifest',
      id,
      version,
      kind,
      name,
      summary,
      category,
      tags: ['e2e'],
      license: 'MIT',
      publisher: { name: 'ShopDev', key: pubKeyDesc(publisher, 'ml-dsa-65') },
      hostRange: '>=0.1.0 <1.0.0',
      environments: ['browser', 'desktop'],
      units: [unitEntry],
      dependencies: [],
      artifact: {
        sha256: zipSha256,
        bytes: zipBytes.byteLength,
        url: `/v1/blobs/sha256/${zipSha256.slice(7)}.zip`,
        mediaType: 'application/zip',
      },
      source: {
        repository: 'https://github.com/CyberNova2333/weftale-extension-shop',
        commit: 'a'.repeat(40),
        mode: 'prebuilt',
        url: `https://github.com/CyberNova2333/weftale-extension-shop/releases/download/ext-${id}-release/${zipSha256.slice(7)}.zip`,
      },
    }
    const manifestDoc = {
      signed: body,
      signatures: [
        signBody('publisher', body, publisher, 'ml-dsa-65'),
        signBody('release', body, release, 'ml-dsa-65'),
      ],
    }
    const manifestRef = storeJsonObject(manifestDoc)
    return { id, version, kind, name, summary, category, manifestRef, zipSha256, zipBytes }
  }

  const storyPkg = buildUnitZipAndManifest({
    id: 'demo.shopstory',
    version: '1.0.0',
    kind: 'datapack',
    name: '商店端到端剧本包',
    summary: 'Linux WebKitGTK 全链路端到端验证数据包',
    category: 'story',
    flagNamespaces: ['shopstory'],
    persistence: 'closed',
    content: {
      'data/script/chapters/shop/story.json': JSON.stringify({
        value: { title: '商店端到端测试章节 · 星港', entry: 'shop:story' },
      }),
      'data/script/graphs/shop/story.json': JSON.stringify({
        value: {
          ir: '1.0',
          id: 'shop:story',
          entry: 'start',
          edges: [],
          nodes: {
            start: {
              body: [
                { op: 'core:say', args: { text: '商店下载并离线恢复成功。' } },
                { op: 'core:end' },
              ],
            },
          },
        },
      }),
    },
  })

  const modPkg = buildUnitZipAndManifest({
    id: 'demo.shopmod',
    version: '1.0.0',
    kind: 'plugin',
    name: '商店端到端高权限插件',
    summary: 'Linux WebKitGTK trusted-realm 授权与隔离验证插件',
    category: 'mechanics',
    persistence: 'none',
    content: {
      'code/index.js': 'export const name = "demo.shopmod"; export function apply() {}\n',
    },
  })

  const pkgs = [modPkg, storyPkg]
  const cards = pkgs.map((p) => {
    const detailRef = storeJsonObject({
      schema: 1,
      registry: 'weftale.official',
      type: 'catalog-detail',
      id: p.id,
      versions: [{
        state: 'listed',
        version: p.version,
        environments: ['browser', 'desktop'],
        hostRange: '>=0.1.0 <1.0.0',
        manifest: p.manifestRef,
      }],
    })
    return {
      id: p.id,
      name: p.name,
      summary: p.summary,
      kind: p.kind,
      category: p.category,
      tags: ['e2e'],
      environments: ['browser', 'desktop'],
      latestStable: p.version,
      listed: true,
      detail: detailRef,
    }
  })

  const pageRef = storeJsonObject({ schema: 1, registry: 'weftale.official', type: 'catalog-page', items: cards })
  const dirRef = storeJsonObject({
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-directory',
    pages: [{ firstId: cards[0].id, lastId: cards[cards.length - 1].id, page: pageRef }],
  })
  const idxRef = storeJsonObject({
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-index',
    listedCount: cards.length,
    featured: cards,
    directory: dirRef,
  })
  const headBody = {
    schema: 1,
    registry: 'weftale.official',
    type: 'catalog-head',
    sequence: 1,
    rootVersion: 1,
    issuedAt,
    expiresAt: shortExp,
    minRevocationSequence: 1,
    index: idxRef,
  }
  routes.set('v1/head.json', canonicalize({
    signed: headBody,
    signatures: [signBody('catalog', headBody, catalog, 'ml-dsa-65')],
  }))

  let revSeq = 0
  const revEntries = []
  function publishRevocation(entry) {
    revSeq += 1
    if (entry) revEntries.push(entry)
    const revBody = {
      schema: 1,
      registry: 'weftale.official',
      type: 'revocation-list',
      sequence: revSeq,
      rootVersion: 1,
      issuedAt,
      expiresAt: shortExp,
      entries: [...revEntries],
    }
    routes.set('v1/revocations.json', canonicalize({
      signed: revBody,
      signatures: [signBody('revocation', revBody, revocation, 'ml-dsa-65')],
    }))
  }
  publishRevocation()

  return { trustedRoot, storyPkg, modPkg, routes, blobs, publishRevocation, issuedAt }
}

async function createToggleableShopServer(shop, port) {
  let server
  const handler = (req, res) => {
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname)
    const rel = pathname.replace(/^\/+/, '')
    if (shop.routes.has(rel)) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' })
      res.end(shop.routes.get(rel))
      return
    }
    const relMatch = /^\/releases\/ext-[a-z0-9.-]+-release\/([0-9a-f]{64})\.zip$/.exec(pathname)
    if (relMatch && shop.blobs.has(relMatch[1])) {
      res.writeHead(302, { Location: `http://127.0.0.1:${port}/cdn/blobs/${relMatch[1]}.zip` })
      res.end()
      return
    }
    const blobMatch = /^\/cdn\/blobs\/([0-9a-f]{64})\.zip$/.exec(pathname)
    if (blobMatch && shop.blobs.has(blobMatch[1])) {
      const bytes = shop.blobs.get(blobMatch[1])
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(bytes.byteLength),
      })
      res.end(bytes)
      return
    }
    res.writeHead(404)
    res.end('Not found')
  }

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async open() {
      if (server) return
      server = createServer(handler)
      await new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen)
        server.listen(port, '127.0.0.1', resolveListen)
      })
    },
    async close() {
      if (!server) return
      const s = server
      server = undefined
      await new Promise((resolveClose) => s.close(resolveClose))
    },
  }
}

function findFileRecursive(dir, filename) {
  if (!existsSync(dir)) return undefined
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const hit = findFileRecursive(full, filename)
      if (hit) return hit
    } else if (entry.name === filename) {
      return full
    }
  }
  return undefined
}

async function waitForFileMatch(baseDir, filename, predicate, label, timeoutMs = 20_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const path = findFileRecursive(baseDir, filename)
    if (path) {
      try {
        const parsed = JSON.parse(readFileSync(path, 'utf8'))
        if (predicate(parsed)) return { path, data: parsed }
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`等待持久化文件条件超时（${label}）`)
}

async function submitRegistryDialogAndSwitchParent(wd, btnSelector) {
  await wd.evalAsync((sel) => { document.querySelector(sel).click() }, btnSelector)
  // 若提交期间在对话框内报错（如白名单/哈希/签名错误），立即抛出具体提示而非盲等
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const errText = await wd.evalAsync(() => document.querySelector('.sui-error')?.textContent?.trim() ?? '').catch(() => '')
    if (errText) {
      await wd.switchToParent().catch(() => {})
      throw new Error(`信任源商店确认对话框报错：${errText}`)
    }
    await wd.switchToParent()
    const stillActive = await wd.evalAsync(() => !!document.querySelector('iframe[data-adv-trust-active]'))
    if (!stillActive) return
    await new Promise((r) => setTimeout(r, 150))
    const iframeEl = await wd.findCss('iframe[data-adv-trust-active]').catch(() => null)
    if (!iframeEl) return
    await wd.switchToFrame(iframeEl)
  }
  await wd.switchToParent().catch(() => {})
  throw new Error('等待商店确认对话框关闭超时')
}

async function waitWithTrustDialogs(wd, conditionFn, label, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await conditionFn()) return
    const hasDialog = await wd.evalAsync(() => !!document.querySelector('iframe[data-adv-trust-active]'))
    if (hasDialog) {
      const iframeEl = await wd.findCss('iframe[data-adv-trust-active]')
      await wd.switchToFrame(iframeEl)
      const diag = await wd.evalAsync(() => {
        const err = document.querySelector('.sui-error')?.textContent?.trim() ?? ''
        const title = document.querySelector('.sui-title')?.textContent?.trim() ?? ''
        const btn = document.querySelector('.sui-foot button.primary, .sui-foot button.danger')
        const clicked = Boolean(btn && !btn.disabled && (() => { btn.click(); return true })())
        return { err, title, clicked }
      }).catch(() => ({ err: '', title: '', clicked: false }))
      await wd.switchToParent()
      if (diag.err) {
        throw new Error(`Guard 确认对话框报错（${diag.title}）：${diag.err}`)
      }
      if (diag.clicked) {
        await wd.waitFor(() => !document.querySelector('iframe[data-adv-trust-active]'), null, 15_000).catch(() => {})
      }
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  const debugSnap = await wd.evalAsync(() => ({
    boot: document.documentElement.dataset.advBoot,
    settled: document.documentElement.dataset.advBootSettled,
    chapters: [...document.querySelectorAll('.home-chapter')].map((c) => c.textContent?.trim()),
    logs: [...document.querySelectorAll('.boot-log li, .notice-log li, [role="status"]')].map((e) => e.textContent?.trim()).slice(-10),
    hasTrust: !!document.querySelector('iframe[data-adv-trust-active]'),
  })).catch(() => ({}))
  throw new Error(`等待条件超时（${label}）：${JSON.stringify(debugSnap)}`)
}

export async function runRegistryE2e({ binary, driverUrl, WebDriverClient, freePort, waitForHttp }) {
  if (!existsSync(binary)) throw new Error(`找不到 debug 宿主可执行文件：${binary}，请先编译`)
  const dataRoot = mkdtempSync(join(tmpdir(), 'weftale-reg-e2e-'))
  const xdgData = join(dataRoot, 'data')
  const xdgConfig = join(dataRoot, 'config')
  const xdgCache = join(dataRoot, 'cache')
  mkdirSync(xdgData, { recursive: true })
  mkdirSync(xdgConfig, { recursive: true })
  mkdirSync(xdgCache, { recursive: true })

  const shop = createFixtureShopRepo()
  const rootPath = join(dataRoot, 'debug-registry-root.json')
  writeFileSync(rootPath, canonicalize(shop.trustedRoot))

  const httpPort = await freePort()
  const server = await createToggleableShopServer(shop, httpPort)
  await server.open()

  let driverProc
  let wd
  try {
    let baseUrl = driverUrl
    if (!baseUrl) {
      const wdPort = await freePort()
      const nativePort = await freePort()
      baseUrl = `http://127.0.0.1:${wdPort}`
      const cargoBin = join(process.env.HOME ?? '/root', '.cargo/bin')
      const pathEnv = `${cargoBin}:${process.env.PATH ?? ''}`
      driverProc = spawn(
        'xvfb-run',
        ['-a', 'tauri-driver', '--port', String(wdPort), '--native-port', String(nativePort)],
        {
          cwd: ROOT,
          detached: true,
          env: {
            ...process.env,
            PATH: pathEnv,
            XDG_DATA_HOME: xdgData,
            XDG_CONFIG_HOME: xdgConfig,
            XDG_CACHE_HOME: xdgCache,
            WEBKIT_DISABLE_DMABUF_RENDERER: '1',
            ADV_DEBUG_REGISTRY_ROOT_FILE: rootPath,
            ADV_DEBUG_REGISTRY_META_BASE: server.baseUrl,
            ADV_DEBUG_REGISTRY_RELEASE_BASE: `${server.baseUrl}/releases`,
          },
          stdio: ['ignore', 'ignore', 'pipe'],
        },
      )
      await waitForHttp(baseUrl)
    }

    wd = new WebDriverClient(baseUrl)
    const checks = []

    // Phase A: weftale://install datapack + manual 302 redirect download + SUI approve + Guard TOFU + chapter visible
    await wd.start(binary, [`weftale://install?v=1&registry=weftale.official&id=demo.shopstory&version=1.0.0`])
    await wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready', null, 20_000)
    await wd.waitFor(() => document.documentElement.dataset.advBootSettled === 'true', null, 10_000)
    await wd.waitFor(() => !!document.querySelector('iframe[data-adv-trust-active]'), null, 20_000)

    let trustFrame = await wd.findCss('iframe[data-adv-trust-active]')
    await wd.switchToFrame(trustFrame)
    const shownId = await wd.evalAsync(() => document.body.textContent.includes('demo.shopstory'))
    assert.equal(shownId, true, '独立信任源对话框必须显示 demo.shopstory')
    await wd.waitFor(() => {
      const btn = document.querySelector('.sui-foot button.primary')
      return Boolean(btn && !btn.disabled)
    }, null, 10_000)
    await submitRegistryDialogAndSwitchParent(wd, '.sui-foot button.primary')

    // 首次第三方发布者会弹出 Guard TOFU 个人确认对话框，边轮询章节出现边自动确认
    await waitWithTrustDialogs(
      wd,
      () => wd.evalAsync(() => [...document.querySelectorAll('.home-chapter')].some((c) => c.textContent.includes('商店端到端测试章节 · 星港'))),
      'demo.shopstory 装载并在主页显示章节',
    )

    const blobHex = shop.storyPkg.zipSha256.slice(7)
    const blobFile = findFileRecursive(xdgData, `${blobHex}.zip`)
    assert.ok(blobFile, `Rust 原生归档缓存文件应落盘：${blobHex}.zip`)
    await waitForFileMatch(xdgData, 'registry-state.json', (st) => Boolean(st?.receipts?.['demo.shopstory']), 'demo.shopstory 回执写入')
    checks.push('Phase A: weftale://install 触发 302 重定向校验下载、SUI 确认与 demo.shopstory 装载成功')

    // Phase B: 真断网重启恢复已装扩展图并可实机进入剧情
    await wd.close()
    await server.close()
    await wd.start(binary, [])
    await wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready' && document.documentElement.dataset.advBootSettled === 'true', null, 20_000)
    const hasPromptOnOfflineRestart = await wd.evalAsync(() => !!document.querySelector('iframe[data-adv-trust-active]'))
    assert.equal(hasPromptOnOfflineRestart, false, '断网重启恢复已提交回执不得再次弹出安装授权框')
    await wd.waitFor(() => [...document.querySelectorAll('.home-chapter')].some((c) => c.textContent.includes('商店端到端测试章节 · 星港')), null, 15_000)
    await wd.evalAsync(() => {
      [...document.querySelectorAll('.home-chapter')].find((c) => c.textContent.includes('商店端到端测试章节 · 星港')).querySelector('button').click()
    })
    await wd.waitFor(() => document.querySelector('.adv-dialog-text')?.textContent.includes('商店下载并离线恢复成功。'), null, 15_000)
    checks.push('Phase B: 真断网关闭 HTTP 端口重启后无弹窗自动恢复 demo.shopstory 并可播放剧情')

    // Phase C: 恢复联机并推送吊销列表 seq=2 -> 触发 online 巡检即时卸载数据包
    await wd.close()
    await wd.start(binary, [])
    await wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready' && document.documentElement.dataset.advBootSettled === 'true', null, 20_000)
    await wd.waitFor(() => [...document.querySelectorAll('.home-chapter')].some((c) => c.textContent.includes('商店端到端测试章节 · 星港')), null, 15_000)

    shop.publishRevocation({
      ruleId: 'rev-e2e-story-001',
      selector: { kind: 'id', id: 'demo.shopstory' },
      reason: 'integrity',
      notice: 'E2E 吊销 demo.shopstory 卸载测试',
      issuedAt: shop.issuedAt,
    })
    await server.open()
    await wd.evalAsync(() => { window.dispatchEvent(new Event('online')) })
    await wd.waitFor(() => ![...document.querySelectorAll('.home-chapter')].some((c) => c.textContent.includes('商店端到端测试章节 · 星港')), null, 20_000)
    await waitForFileMatch(xdgData, 'registry-state.json', (st) => st?.revocations?.document?.signed?.sequence === 2, 'revocations seq=2 落盘')
    checks.push('Phase C: 联机吊销巡检 seq=2 即时卸载 demo.shopstory 且章节从主页移除')

    // Phase D: trusted-realm 插件必须单独勾选复选框才解锁提交 + 吊销隔离并要求干净重启
    await wd.close()
    await wd.start(binary, [`weftale://install?v=1&registry=weftale.official&id=demo.shopmod&version=1.0.0`])
    await wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready' && document.documentElement.dataset.advBootSettled === 'true', null, 20_000)
    await wd.waitFor(() => !!document.querySelector('iframe[data-adv-trust-active]'), null, 20_000)

    trustFrame = await wd.findCss('iframe[data-adv-trust-active]')
    await wd.switchToFrame(trustFrame)
    await wd.waitFor(() => !!document.getElementById('sui-trusted-realm-consent'), null, 10_000)
    const initialChecked = await wd.evalAsync(() => document.getElementById('sui-trusted-realm-consent').checked)
    assert.equal(initialChecked, false)
    // 超过 1.5s 倒计时后未勾选仍必须保持禁用
    await new Promise((r) => setTimeout(r, 1750))
    const lockedWithoutConsent = await wd.evalAsync(() => document.querySelector('.sui-foot button.danger')?.disabled === true)
    assert.equal(lockedWithoutConsent, true, 'trusted-realm 未勾选时即使倒计时结束也必须锁定同意按钮')

    await wd.evalAsync(() => document.getElementById('sui-trusted-realm-consent').click())
    await wd.waitFor(() => document.querySelector('.sui-foot button.danger')?.disabled === false, null, 5_000)
    await submitRegistryDialogAndSwitchParent(wd, '.sui-foot button.danger')

    await waitWithTrustDialogs(
      wd,
      async () => {
        const hit = findFileRecursive(xdgData, 'registry-state.json')
        if (!hit) return false
        try { return Boolean(JSON.parse(readFileSync(hit, 'utf8'))?.receipts?.['demo.shopmod']) } catch { return false }
      },
      'demo.shopmod 回执落盘',
    )

    shop.publishRevocation({
      ruleId: 'rev-e2e-mod-002',
      selector: { kind: 'id', id: 'demo.shopmod' },
      reason: 'malware',
      notice: 'E2E 吊销 trusted-realm 插件并持久化隔离',
      issuedAt: shop.issuedAt,
    })
    await wd.evalAsync(() => { window.dispatchEvent(new Event('online')) })
    await waitForFileMatch(
      xdgData,
      'registry-state.json',
      (st) => Boolean(st?.quarantined?.['demo.shopmod']) && !st?.receipts?.['demo.shopmod'],
      'demo.shopmod 持久化隔离',
    )

    // 干净重启验证仍处于隔离态且应用正常启动
    await wd.close()
    await wd.start(binary, [])
    await wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready' && document.documentElement.dataset.advBootSettled === 'true', null, 20_000)
    const afterRestart = await waitForFileMatch(
      xdgData,
      'registry-state.json',
      (st) => Boolean(st?.quarantined?.['demo.shopmod']) && !st?.receipts?.['demo.shopmod'],
      '重启后保持 quarantined 状态',
    )
    assert.ok(afterRestart.data.quarantined['demo.shopmod'])
    checks.push('Phase D: trusted-realm 单独勾选门禁与吊销持久化隔离 + 干净重启恢复通过')

    return { platform: 'linux-webkitgtk', mode: 'registry-e2e', passed: checks.length, checks }
  } finally {
    await wd?.close().catch(() => {})
    await server.close().catch(() => {})
    if (driverProc?.pid) {
      try { process.kill(-driverProc.pid, 'SIGKILL') } catch {}
    }
    rmSync(dataRoot, { recursive: true, force: true })
  }
}
