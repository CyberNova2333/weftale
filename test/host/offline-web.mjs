// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// node test/host/offline-web.mjs <旧版目录> <新版目录> --shell-origin=https://… --trust-origin=https://… [--openssl=/路径/openssl]
// 使用与两个 release 构建一致的显式源；浏览器进程内把域名解析到本机，不改系统 DNS 或证书。
// 每次冷启动都退出浏览器进程，复用同一份临时用户数据。
import assert from 'node:assert/strict'
import { localStoryFiles, verifyOfflinePack } from './offline-pack.mjs'
import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import { createRequire } from 'node:module'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { createSecureContext } from 'node:tls'
import { parseArgs } from 'node:util'
import { parseWebOrigins, shellCsp, trustCsp } from '../../build/web-origins.ts'
const require = createRequire(import.meta.url)
const { chromium } = createRequire(require.resolve('@vitest/browser-playwright'))('playwright')

const { values, positionals } = parseArgs({
  options: { 'shell-origin': { type: 'string' }, 'trust-origin': { type: 'string' }, openssl: { type: 'string', default: 'openssl' } },
  allowPositionals: true,
})
assert.equal(positionals.length, 2, '请给出两个不同版本的网页发布目录')
const releases = positionals.map(path => resolve(path))
const origins = parseWebOrigins(values['shell-origin'], values['trust-origin'])
const sites = [new URL(origins.shell), new URL(origins.trust)]
for (const site of sites) assert.equal(isIP(site.hostname.replace(/^\[|\]$/g, '')), 0, '断网验收须使用可在浏览器内解析的测试域名')
const site = origins.shell + '/game/'

function releaseManifest(dir, worker, origin) {
  const line = readFileSync(join(dir, worker), 'utf8').split('\n', 1)[0]
  assert.ok(line.startsWith('const release = '), `离线清单格式不符：${worker}`)
  const manifest = JSON.parse(line.slice('const release = '.length))
  assert.equal(manifest.origin, origin, `离线清单的源与验收参数不符：${worker}`)
  assert.ok(manifest.files && Object.keys(manifest.files).length, `离线清单为空：${worker}`)
  for (const [name, expected] of Object.entries(manifest.files)) {
    const file = resolve(dir, name)
    assert.ok(file.startsWith(resolve(dir) + sep), `离线清单路径超出发布目录：${name}`)
    const actual = 'sha256-' + createHash('sha256').update(readFileSync(file)).digest('base64')
    assert.equal(actual, expected, `离线清单字节不符：${name}`)
  }
  return manifest
}

const versions = releases.map(dir => {
  const workers = readdirSync(dir).filter(name => /^offline-[a-f0-9]{64}\.js$/.test(name))
  assert.equal(workers.length, 1, `发布目录须有且只有一个外壳离线清单：${dir}`)
  const worker = workers[0]
  const revision = worker.slice('offline-'.length, -'.js'.length)
  const shell = releaseManifest(dir, worker, origins.shell)
  assert.equal(shell.entry, 'index.html', '外壳离线入口不符')
  assert.ok(shell.files['index.html'], '外壳清单缺少入口')
  const html = readFileSync(join(dir, 'index.html'), 'utf8')
  assert.ok(html.includes(`href="./offline-app/${revision}/"`), '入口与外壳离线版本不符')
  const trustId = html.match(/data-offline-trust="([a-f0-9]{64})"/)?.[1]
  assert.ok(trustId, '入口缺少信任页离线版本')
  const trustDir = join(dir, 'offline-trust', trustId)
  const trust = releaseManifest(trustDir, 'worker.js', origins.trust)
  assert.ok(trust.files['trust.html'], '信任清单缺少入口')
  assert.equal(readFileSync(join(dir, 'web-shell.csp'), 'utf8').trim(), shellCsp(origins), '外壳 CSP 与验收源不符')
  assert.equal(readFileSync(join(dir, 'web-trust.csp'), 'utf8').trim(), trustCsp(origins), '信任页 CSP 与验收源不符')
  const rpmPath = `offline-app/${revision}/rpm.json`
  assert.ok(shell.files[rpmPath], '外壳清单缺少 RPM')
  const rpm = JSON.parse(readFileSync(join(dir, rpmPath), 'utf8'))
  assert.equal(rpm.buildChannel, 'release', '断网验收须使用 release 产物')
  assert.ok(!rpm.buildId.endsWith('-dirty'), '断网验收须使用已提交的发布版本')
  return { worker, buildId: rpm.buildId, shellFiles: Object.keys(shell.files).length, trustFiles: Object.keys(trust.files).length }
})
assert.notEqual(versions[0].worker, versions[1].worker, '两个外壳版本应当不同')
console.log(JSON.stringify({ origins, versions }))

let temp
let tls
let pin
let context
let current = releases[0]
let offline = false
let fault = 'trust'
const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.otf': 'font/otf', '.png': 'image/png' }
const servers = []
function serve(port) {
  const server = createServer(tls, (req, res) => {
    if (offline) { req.socket.destroy(); return }
    const source = sites.find(candidate => candidate.host === req.headers.host && Number(candidate.port || 443) === port)
    if (!source || !req.url?.startsWith('/')) { res.writeHead(404).end(); return }
    const trust = source.origin === origins.trust
    const url = new URL(req.url, source.origin)
    const path = url.pathname.replace(trust ? /^\// : /^\/game\//, '') || 'index.html'
    if ((trust && !path.startsWith('offline-trust/')) || (!trust && !url.pathname.startsWith('/game/'))) {
      res.writeHead(404).end(); return
    }
    try {
      const file = resolve(current, path)
      if (!file.startsWith(current + sep)) { res.writeHead(404).end(); return }
      const bytes = readFileSync(file)
      const policy = path.endsWith('/codec-sandbox.html') ? 'codec-sandbox.csp' : trust ? 'web-trust.csp' : 'web-shell.csp'
      res.setHeader('Content-Security-Policy', readFileSync(join(current, policy), 'utf8').trim())
      res.setHeader('Content-Type', mime[extname(path)] ?? 'application/octet-stream')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Vary', 'Sec-Fetch-Dest')
      // 破坏一个启动时不读取的资源，在线游戏仍可用，但完整性校验必须阻止发布离线就绪。
      const damaged = (trust && fault === 'trust' && path.endsWith('.otf')) || (!trust && fault === 'shell' && path.endsWith('ir-1.schema.json'))
      res.end(damaged ? 'incomplete' : bytes)
    } catch { res.writeHead(404).end() }
  })
  servers.push(server)
  return new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok))
}
const boot = async () => {
  const mapping = [...new Set(sites.map(source => source.hostname))].map(host => `MAP ${host} 127.0.0.1`).join(', ')
  context = await chromium.launchPersistentContext(join(temp, 'profile'), {
    channel: 'msedge',
    args: ['--ignore-certificate-errors-spki-list=' + pin, '--host-resolver-rules=' + mapping, '--no-proxy-server'],
  })
  const app = context.pages()[0]
  app.setDefaultTimeout(20_000)
  app.on('pageerror', error => console.error(error.message))
  await app.goto(site)
  await app.waitForFunction(() => document.documentElement.dataset.advBoot === 'ready')
  return app
}
const status = (app, text) => app.waitForFunction(text => document.querySelector('[data-skin="shell.meta.value.offline"]')?.textContent.includes(text), text)
const stop = async () => { await context.close(); context = undefined }
try {
  temp = mkdtempSync(join(tmpdir(), 'weftale-offline-'))
  const cert = join(temp, 'cert.pem')
  const key = join(temp, 'key.pem')
  try {
    execFileSync(values.openssl, ['req', '-x509', '-newkey', 'ML-DSA-65', '-noenc', '-days', '1', '-subj', '/CN=weftale-offline-test',
      '-addext', 'subjectAltName=' + [...new Set(sites.map(source => 'DNS:' + source.hostname))].join(','),
      '-out', cert, '-keyout', key], { stdio: ['ignore', 'ignore', 'pipe'] })
  } catch (cause) {
    throw new Error('生成 ML-DSA-65 测试证书失败。请用 --openssl 指向支持 ML-DSA-65 的 OpenSSL 3.5 或更新版本。', { cause })
  }
  tls = { cert: readFileSync(cert), key: readFileSync(key), minVersion: 'TLSv1.3', ecdhCurve: 'X25519MLKEM768', sigalgs: 'mldsa65' }
  try {
    createSecureContext(tls)
  } catch (cause) {
    throw new Error(`当前 Node.js（OpenSSL ${process.versions.openssl}）无法配置 X25519MLKEM768 与 ML-DSA-65，请使用支持两者的运行时。`, { cause })
  }
  const spki = new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })
  pin = createHash('sha256').update(spki).digest('base64')
  await Promise.all([...new Set(sites.map(source => Number(source.port || 443)))].map(serve))
  let app = await boot()
  await status(app, '尚未准备好')
  assert.equal(await app.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0)
  console.log('首次准备中断：信任页校验失败，外壳没有发布离线版本')
  await stop()
  fault = ''
  app = await boot()
  await status(app, '可离线使用')
  const first = await app.evaluate(() => document.baseURI)
  await stop()
  offline = true
  app = await boot()
  await status(app, '可离线使用')
  assert.equal(await app.evaluate(() => document.baseURI), first)
  console.log('两个站点均断网，关闭浏览器后从子路径冷启动')
  await app.evaluate(async files => {
    const storage = await navigator.storage.getDirectory()
    const packs = await storage.getDirectoryHandle('adv-packs', { create: true })
    const pack = await packs.getDirectoryHandle(crypto.randomUUID(), { create: true })
    const root = await pack.getDirectoryHandle('files', { create: true })
    for (const [path, data] of Object.entries(files)) {
      let dir = root
      const parts = path.split('/')
      const name = parts.pop()
      for (const segment of parts) dir = await dir.getDirectoryHandle(segment, { create: true })
      const writer = await (await dir.getFileHandle(name, { create: true })).createWritable()
      await writer.write(data); await writer.close()
    }
    const marker = await (await pack.getFileHandle('complete', { create: true })).createWritable()
    await marker.write('1'); await marker.close()
  }, localStoryFiles())
  await verifyOfflinePack({
    evaluate: fn => app.evaluate(fn), wait: fn => app.waitForFunction(fn),
    click: selector => app.locator(selector).click(),
    approve: () => app.frameLocator('iframe[data-adv-trust-frame]').getByRole('button', { name: '批准并记录归档哈希', exact: true }).click(),
    restart: async () => { await stop(); app = await boot() },
  })
  console.log('断网时在独立信任页批准本机包；重启后缺包可取消并保留原档，重新装载后续玩')
  await stop()
  app = await boot()
  await app.locator('.home-chapter').filter({ hasText: '一封晚到的信 · 路口' }).getByRole('button').click()
  await app.waitForSelector('.adv-dialog-text')
  const advance = async () => {
    await app.waitForTimeout(180)
    await app.locator('.adv-dialog-view').focus()
    await app.keyboard.press('Space')
  }
  for (let tries = 0; tries < 8 && !await app.locator('.adv-choice-option').count(); tries++) {
    await advance()
    await app.waitForTimeout(200)
  }
  await app.waitForSelector('.adv-choice-option')
  await app.locator('[data-skin="playback.button.menu"]').click()
  await app.locator('[data-skin="modal.button.save"]').click()
  const slot = () => app.locator('.save-card').first()
  await slot().getByText('保存', { exact: true }).click()
  await slot().getByText('读取', { exact: true }).waitFor()
  await app.keyboard.press('Escape')
  const choose = async () => {
    const river = app.getByRole('button', { name: /沿河边走/ })
    await river.waitFor()
    await app.waitForTimeout(200)
    await river.click()
    await app.waitForFunction(() => document.querySelector('.adv-dialog-text')?.textContent.endsWith('钟楼背后。'))
    return app.locator('.adv-dialog-text').textContent()
  }
  const line = await choose()
  await stop()
  app = await boot()
  await app.locator('[data-skin="home.button.save"]').click()
  await slot().getByText('读取', { exact: true }).click()
  assert.equal(await choose(), line)
  console.log('断网存档，退出浏览器后读档，恢复到原分支并得到相同台词')
  await stop()
  offline = false; current = releases[1]; fault = 'shell'
  app = await boot()
  await status(app, '尚未准备好')
  assert.notEqual(await app.evaluate(() => document.baseURI), first)
  await stop()
  offline = true
  app = await boot()
  assert.equal(await app.evaluate(() => document.baseURI), first)
  await status(app, '可离线使用')
  console.log('新版准备中断后，断网冷启动仍使用上次完整版本')
  await stop()
  offline = false; fault = ''
  app = await boot()
  await status(app, '可离线使用')
  const second = await app.evaluate(() => document.baseURI)
  assert.notEqual(second, first)
  await stop()
  offline = true
  app = await boot()
  assert.equal(await app.evaluate(() => document.baseURI), second)
  console.log('联网重试后，新版可独立断网启动')
} finally {
  await context?.close().catch(() => {})
  await Promise.all(servers.map(server => new Promise(done => {
    server.close(done)
    server.closeAllConnections()
  })))
  if (temp) rmSync(temp, { recursive: true, force: true })
}
