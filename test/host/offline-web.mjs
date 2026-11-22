// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// node test/host/offline-web.mjs <旧版目录> <新版目录>。两版的外壳源与信任源分别用 https://localhost:42441 和 https://localhost:42442。
// 每次冷启动都退出浏览器进程，复用同一份临时用户数据。
import assert from 'node:assert/strict'
import { localStoryFiles, verifyOfflinePack } from './offline-pack.mjs'
import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
const require = createRequire(import.meta.url)
const { chromium } = createRequire(require.resolve('@vitest/browser-playwright'))('playwright')

const releases = process.argv.slice(2).map(path => resolve(path))
assert.equal(releases.length, 2, '请给出两个不同版本的网页发布目录')
const rootWorker = dir => readdirSync(dir).find(name => /^offline-[a-f0-9]{64}\.js$/.test(name))
assert.notEqual(rootWorker(releases[0]), rootWorker(releases[1]), '两个外壳版本应当不同')
const temp = mkdtempSync(join(tmpdir(), 'weftale-offline-'))
const cert = join(temp, 'cert.pem')
const key = join(temp, 'key.pem')
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
  '-addext', 'subjectAltName=DNS:localhost', '-out', cert, '-keyout', key], { stdio: 'ignore' })
const tls = { cert: readFileSync(cert), key: readFileSync(key) }
const spki = new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })
const pin = createHash('sha256').update(spki).digest('base64')
let current = releases[0]
let offline = false
let fault = 'trust'
const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.otf': 'font/otf', '.png': 'image/png' }
const servers = []
function serve(port, trust) {
  const server = createServer(tls, (req, res) => {
    if (offline) { req.socket.destroy(); return }
    const url = new URL(req.url, 'https://localhost')
    const path = url.pathname.replace(trust ? /^\// : /^\/game\//, '') || 'index.html'
    if ((trust && !path.startsWith('offline-trust/')) || (!trust && !url.pathname.startsWith('/game/'))) {
      res.writeHead(404).end(); return
    }
    try {
      const bytes = readFileSync(join(current, path))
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
let context
const site = 'https://localhost:42441/game/'
const boot = async () => {
  context = await chromium.launchPersistentContext(join(temp, 'profile'), { channel: 'msedge', args: ['--ignore-certificate-errors-spki-list=' + pin] })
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
  await Promise.all([serve(42441, false), serve(42442, true)])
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
  await context?.close()
  for (const server of servers) server.close()
  rmSync(temp, { recursive: true, force: true })
}
