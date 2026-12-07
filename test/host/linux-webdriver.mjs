#!/usr/bin/env node
// Linux（WebKitGTK）零额外 npm 依赖的 W3C WebDriver 自动化运行器（Q121／§22.3 R6）：
// 通过 tauri-driver（默认监听 4444）与 webkit2gtk-driver（WebKitWebDriver）驱动本地 debug 宿主，
// 支持冒烟检查（smoke）、包写出检查（pack-writer）、共用原生契约（contract）与断网冷启动（offline）。
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { localStoryFiles, verifyOfflinePack } from './offline-pack.mjs'
import { runRegistryE2e } from './linux-registry-e2e.mjs'
import { networkInterfaces, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const DEFAULT_BINARY = resolve(ROOT, 'src-tauri/target/debug/tauri-adv-framework')
const CONTRACT_DIR = resolve(ROOT, 'src-tauri/target/native-contract')

function parseArgs(argv) {
  let mode = 'smoke'
  let binary = DEFAULT_BINARY
  let driverUrl
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--mode' && argv[i + 1]) mode = argv[++i]
    else if (arg === '--binary' && argv[i + 1]) binary = resolve(argv[++i])
    else if (arg === '--webdriver-url' && argv[i + 1]) driverUrl = argv[++i]
    else throw new Error(`未知参数：${arg}`)
  }
  if (!['smoke', 'pack-writer', 'contract', 'offline', 'registry'].includes(mode)) throw new Error(`不支持的 --mode：${mode}`)
  return { mode, binary, driverUrl }
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close((err) => (err ? reject(err) : resolvePort(address.port)))
    })
    server.on('error', reject)
  })
}

async function waitForHttp(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/status`)
      if (res.ok) return
    } catch {
      // 驱动尚在拉起
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`WebDriver 服务未在 ${timeoutMs}ms 内就绪：${url}`)
}

class WebDriverClient {
  #baseUrl
  #sessionId = ''

  constructor(baseUrl) {
    this.#baseUrl = baseUrl.replace(/\/$/, '')
  }

  async #req(method, path, body) {
    const res = await fetch(`${this.#baseUrl}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok || json.value?.error) {
      const err = json.value?.error ?? `HTTP_${res.status}`
      const msg = json.value?.message ?? JSON.stringify(json)
      throw new Error(`WebDriver 请求失败 ${method} ${path}: ${err} (${msg})`)
    }
    return json.value
  }

  async start(binary, args = []) {
    const tauriOptions = { application: binary }
    if (Array.isArray(args) && args.length > 0) tauriOptions.args = args
    const created = await this.#req('POST', '/session', {
      capabilities: {
        alwaysMatch: {
          'tauri:options': tauriOptions,
        },
      },
    })
    this.#sessionId = created.sessionId
    if (!this.#sessionId) throw new Error('WebDriver 未返回 sessionId')
    await this.#req('POST', `/session/${this.#sessionId}/timeouts`, { script: 600_000, pageLoad: 60_000, implicit: 0 })
  }

  async close() {
    if (!this.#sessionId) return
    const id = this.#sessionId
    this.#sessionId = ''
    await this.#req('DELETE', `/session/${id}`).catch(() => {})
  }

  url() {
    return this.#req('GET', `/session/${this.#sessionId}/url`)
  }

  goto(url) {
    return this.#req('POST', `/session/${this.#sessionId}/url`, { url })
  }

  async findCss(selector) {
    return this.#req('POST', `/session/${this.#sessionId}/element`, { using: 'css selector', value: selector })
  }


  async switchToFrame(elementRef) {
    await this.#req('POST', `/session/${this.#sessionId}/frame`, { id: elementRef })
  }

  async switchToParent() {
    await this.#req('POST', `/session/${this.#sessionId}/frame/parent`, {})
  }

  async evalAsync(fnSource, arg = null) {
    const script = `
      const arg = arguments[0];
      const done = arguments[1];
      Promise.resolve().then(() => (${fnSource})(arg)).then(
        (value) => done({ ok: true, value: value === undefined ? null : value }),
        (error) => done({ ok: false, error: String(error && error.stack ? error.stack : error) })
      );
    `
    const envelope = await this.#req('POST', `/session/${this.#sessionId}/execute/async`, { script, args: [arg] })
    if (!envelope || envelope.ok !== true) throw new Error(envelope?.error ?? 'WebDriver 脚本执行失败')
    return envelope.value
  }

  async waitFor(fnSource, arg = null, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const ok = await this.evalAsync(fnSource, arg).catch(() => false)
      if (ok) return true
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error(`等待条件超时（${timeoutMs}ms）：${fnSource}`)
  }
}

async function withManagedSession(options, run) {
  if (!existsSync(options.binary)) throw new Error(`找不到 debug 宿主可执行文件：${options.binary}，请先编译`)
  const dataRoot = mkdtempSync(join(tmpdir(), 'weftale-wd-'))
  let driverProc
  let baseUrl = options.driverUrl
  try {
    if (!baseUrl) {
      const port = await freePort()
      const nativePort = await freePort()
      baseUrl = `http://127.0.0.1:${port}`
      const cargoBin = join(process.env.HOME ?? '/root', '.cargo/bin')
      const pathEnv = `${cargoBin}:${process.env.PATH ?? ''}`
      driverProc = spawn(
        'xvfb-run',
        ['-a', 'tauri-driver', '--port', String(port), '--native-port', String(nativePort)],
        {
          cwd: ROOT,
          detached: true,
          env: {
            ...process.env,
            PATH: pathEnv,
            XDG_DATA_HOME: join(dataRoot, 'data'),
            XDG_CONFIG_HOME: join(dataRoot, 'config'),
            XDG_CACHE_HOME: join(dataRoot, 'cache'),
            WEBKIT_DISABLE_DMABUF_RENDERER: '1',
          },
          stdio: ['ignore', 'ignore', 'pipe'],
        },
      )
      driverProc.stderr.on('data', (chunk) => {
        if (process.env.DEBUG_WEBDRIVER) process.stderr.write(chunk)
      })
      await waitForHttp(baseUrl)
    }

    const wd = new WebDriverClient(baseUrl)
    await wd.start(options.binary)
    try {
      return await run(wd)
    } finally {
      await wd.close()
    }
  } finally {
    if (driverProc?.pid) {
      try { process.kill(-driverProc.pid, 'SIGKILL') } catch {}
    }
    rmSync(dataRoot, { recursive: true, force: true })
  }
}

async function invokeInCurrentFrame(wd, cmd, args = {}, tokenMode = 'own') {
  return wd.evalAsync(
    async ({ cmd, args, tokenMode }) => {
      const headers = tokenMode === 'missing'
        ? {}
        : { 'adv-caller-token': tokenMode === 'own' ? window.__ADV_CALLER_TOKEN__ : 'wrong' }
      try {
        const value = await Promise.race([
          window.__ADV_HOST_INVOKE__(cmd, args, { headers }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('IPC 超时')), 5000)),
        ])
        return { ok: true, value }
      } catch (error) {
        return { ok: false, error: String(error) }
      }
    },
    { cmd, args, tokenMode },
  )
}

async function runSmoke(wd) {
  const passed = []
  const check = (ok, name) => {
    if (!ok) throw new Error(`Linux WebKitGTK 冒烟失败：${name}`)
    passed.push(name)
  }

  await wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready', null, 20_000)
  const appUrl = await wd.url()
  check(appUrl.startsWith('tauri://localhost') || appUrl.startsWith('http://tauri.localhost'), '连接真实 Tauri WebKitGTK WebView')
  check(true, 'RPM 校验、宿主握手与根插件装载成功')
  await wd.waitFor(() => document.documentElement.dataset.advBootSettled === 'true', null, 5_000)
  check(true, '首帧后异步触发 boot:settled')

  const trustOrigin = appUrl.startsWith('http:') ? 'http://trust.localhost' : 'trust://localhost'
  const shellOrigin = appUrl.startsWith('http:') ? 'http://tauri.localhost' : 'tauri://localhost'

  const iframeEl = await wd.findCss('iframe')
  await wd.switchToFrame(iframeEl)
  const frameOrigin = await wd.evalAsync(() => location.origin)
  check(frameOrigin === trustOrigin, '信任页独立源')

  const refused = (res, cmd) => !res.ok && res.error === `Command ${cmd} not found`
  check(refused(await invokeInCurrentFrame(wd, 'host.module.stage'), 'host.module.stage'), '信任页口令不能调用外壳路由')
  check(refused(await invokeInCurrentFrame(wd, 'host.trust.load', {}, 'missing'), 'host.trust.load'), '缺少口令等同未注册命令')
  check(refused(await invokeInCurrentFrame(wd, 'host.trust.load', {}, 'wrong'), 'host.trust.load'), '错误口令等同未注册命令')
  check((await invokeInCurrentFrame(wd, 'host.trust.load')).ok, '信任页可读取 Rust 持有的信任存储')
  const onlineVaultRes = await invokeInCurrentFrame(wd, 'host.online.status')
  check(onlineVaultRes.ok && onlineVaultRes.value?.ok === true && onlineVaultRes.value?.data?.vaultIsolation === 'host-native', '信任页可访问 Rust 持有的 Online 凭据保险库且返回脱敏摘要')
  const regState0 = await invokeInCurrentFrame(wd, 'host.registry.state.load')
  check(regState0.ok && regState0.value === null, '信任页首次读取 Registry 状态为空')
  const regCas1 = await invokeInCurrentFrame(wd, 'host.registry.state.cas', { expected: null, next: { format: 1, probe: true } })
  check(regCas1.ok && regCas1.value === true, '信任页首次原子 CAS 写入 Registry 状态成功')
  const regCasStale = await invokeInCurrentFrame(wd, 'host.registry.state.cas', { expected: null, next: { format: 1, probe: false } })
  check(regCasStale.ok && regCasStale.value === false, '过期预期快照的 Registry CAS 返回 false')
  const regState1 = await invokeInCurrentFrame(wd, 'host.registry.state.load')
  check(regState1.ok && regState1.value?.format === 1 && regState1.value?.probe === true, '信任页读回原子持久化后的 Registry 状态')
  const regLaunch = await invokeInCurrentFrame(wd, 'host.registry.launch.take')
  check(regLaunch.ok && regLaunch.value === null, '信任页可调用一次性深链激活提取接口')
  check(!(await invokeInCurrentFrame(wd, 'host.registry.meta.fetch', { path: '../escape' })).ok, '信任页元数据代理拒绝越界路径')
  check(!(await invokeInCurrentFrame(wd, 'host.registry.blob.read', { sha256: '../escape' })).ok, '信任页归档读取拒绝非内容寻址句柄')
  check((await invokeInCurrentFrame(wd, 'host.registry.blob.gc', { keepSha256s: [] })).ok, '信任页可调用内容寻址归档 GC 路由')
  const trustToken = await wd.evalAsync(() => window.__ADV_CALLER_TOKEN__)

  // 信任页缺失资源应 404 不回退到 HTML
  for (const path of ['/assets/missing-test.js', '/index.html']) {
    const failed = await wd.evalAsync((p) => new Promise((resolve) => {
      const script = document.createElement('script')
      script.src = p
      script.onload = () => resolve(false)
      script.onerror = () => resolve(true)
      document.head.append(script)
    }), path)
    check(failed === true, `信任源缺失资源 ${path} 不回退到外壳 HTML`)
  }

  await wd.switchToParent()
  check(refused(await invokeInCurrentFrame(wd, 'host.trust.load'), 'host.trust.load'), '外壳口令不能读取信任库')
  check(refused(await invokeInCurrentFrame(wd, 'host.online.status'), 'host.online.status'), '外壳口令不能直接调用 Online 凭据保险库路由')
  check(refused(await invokeInCurrentFrame(wd, 'host.online.authed'), 'host.online.authed'), '外壳口令不能直接调用 Online 受限鉴权代理路由')
  check(refused(await invokeInCurrentFrame(wd, 'host.online.payment.request'), 'host.online.payment.request'), '外壳口令不能直接调用 Online 支付专属请求路由')
  check(refused(await invokeInCurrentFrame(wd, 'host.online.payment.callback.start'), 'host.online.payment.callback.start'), '外壳口令不能直接调用 Online 支付回调启动路由')
  check(refused(await invokeInCurrentFrame(wd, 'host.online.payment.callback.poll'), 'host.online.payment.callback.poll'), '外壳口令不能直接调用 Online 支付回调轮询路由')
  check(refused(await invokeInCurrentFrame(wd, 'host.online.download.start'), 'host.online.download.start'), '外壳口令不能直接调用 Online 热更新下载路由')
  for (const regCmd of [
    'host.registry.state.load',
    'host.registry.state.cas',
    'host.registry.meta.fetch',
    'host.registry.blob.download',
    'host.registry.blob.read',
    'host.registry.blob.gc',
    'host.registry.launch.take',
  ]) {
    check(refused(await invokeInCurrentFrame(wd, regCmd), regCmd), `外壳口令不能调用 ${regCmd}`)
  }
  check(await wd.evalAsync(() => !('registry' in window) && !('__ADV_REGISTRY__' in window)), '外壳全局对象未泄漏 registry 实例')
  const unknown = `host.absent.${Date.now()}`
  check(refused(await invokeInCurrentFrame(wd, unknown), unknown), '随机未知命令保留原生错误格式')
  const shellToken = await wd.evalAsync(() => window.__ADV_CALLER_TOKEN__)

  const crossOrigin = (cmd, token, origin) => wd.evalAsync(
    async ({ cmd, token, origin }) => {
      try {
        await window.__ADV_HOST_INVOKE__(cmd, { sourceOrigin: origin }, { headers: { 'adv-caller-token': token, Origin: origin } })
        return { ok: true }
      } catch (e) {
        return { ok: false, error: String(e) }
      }
    },
    { cmd, token, origin },
  )
  const deniedTrust = await crossOrigin('host.trust.load', trustToken, trustOrigin)
  check(refused(deniedTrust, 'host.trust.load'), '另一源正确口令及伪造来源不能读取信任库')
  check(refused(await crossOrigin('host.registry.state.load', trustToken, trustOrigin), 'host.registry.state.load'), '另一源正确口令及伪造来源不能读取 Registry 状态')

  const baseline = await wd.evalAsync(async () => {
    try { await window.__TAURI_INTERNALS__.invoke('host.trust.load'); return null }
    catch (e) { return String(e) }
  })
  check(deniedTrust.error === baseline, '拒绝错误与同名 Tauri 未注册命令一致')

  await wd.switchToFrame(iframeEl)
  check(refused(await crossOrigin('host.module.stage', shellToken, shellOrigin), 'host.module.stage'), '另一源正确口令不能调用外壳路由')
  await wd.switchToParent()

  check(await wd.evalAsync(() => {
    try { void document.querySelector('iframe').contentWindow.document; return false }
    catch (e) { return e.name === 'SecurityError' }
  }), '外壳不能直接读取信任页文档')

  const modVal = await wd.evalAsync(async () => {
    const code = new TextEncoder().encode('export const result = 42')
    const url = await window.__ADV_HOST_INVOKE__('host.module.stage', code, { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } })
    return (await import(url)).result
  })
  check(modVal === 42, '包内 ESM 经真实 advmod 协议执行')

  const once = await wd.evalAsync(async () => {
    const code = new TextEncoder().encode('export const box = {}')
    const stage = () => window.__ADV_HOST_INVOKE__('host.module.stage', code, { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } })
    const [a, b] = [await stage(), await stage()]
    const [ma, mb] = [await import(a), await import(b)]
    const again = await fetch(a).then((r) => r.status, () => 'blocked')
    return { distinct: a !== b, fresh: ma.box !== mb.box, again }
  })
  check(once.distinct && once.fresh, '同一份字节再装载得到新地址与新模块实例')
  check(once.again !== 200, '模块地址取走即失效')

  const discardedUrl = await wd.evalAsync(async () => window.__ADV_HOST_INVOKE__('host.module.stage',
    new TextEncoder().encode('export const discarded = true'),
    { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } }))
  await wd.switchToFrame(iframeEl)
  check(refused(await invokeInCurrentFrame(wd, 'host.module.discard', { url: discardedUrl }), 'host.module.discard'), '信任页来源不能撤销外壳暂存模块')
  await wd.switchToParent()
  const discarded = await wd.evalAsync(async ({ url }) => {
    const call = args => window.__ADV_HOST_INVOKE__('host.module.discard', args,
      { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } })
    const invalid = await call({ url: url + '?invalid' }).then(() => false, () => true)
    const extra = await call({ url, other: true }).then(() => false, () => true)
    const removed = await call({ url })
    const status = await fetch(url).then(response => response.status, () => 'blocked')
    const imported = await import(url).then(() => true, () => false)
    const again = await call({ url })
    return { invalid, extra, removed, status, imported, again }
  }, { url: discardedUrl })
  check(discarded.invalid && discarded.extra && discarded.removed === true, '错误撤销地址与多余参数被拒绝，合法暂存仍可精确撤销')
  check(discarded.status !== 200 && !discarded.imported, '撤销后的模块不能再读取或执行')
  check(discarded.again === false, '重复撤销同一模块返回 false')

  const oversize = await invokeInCurrentFrame(wd, 'host.packs.list', { pad: 'x'.repeat(1024 * 1024 + 1) })
  check(!oversize.ok && oversize.error.includes('请求体超出上限'), '小路由的请求体超过 1 MiB 即拒绝')

  const burst = await wd.evalAsync(async () => {
    const results = await Promise.allSettled(Array.from({ length: 80 }, () =>
      window.__ADV_HOST_INVOKE__('host.packs.list', {}, { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } })))
    return { ok: results.filter((r) => r.status === 'fulfilled').length, capped: results.filter((r) => r.status === 'rejected' && String(r.reason).includes('宿主请求过多')).length }
  })
  check(burst.ok === 64 && burst.capped === 16, '前端桥同时挂起至多 64 个请求，其余直接拒绝')
  check((await invokeInCurrentFrame(wd, 'host.packs.list')).ok, '并发高峰过后照常处理')

  const rpm = await wd.evalAsync(async () => (await fetch('/rpm.json')).json())
  const frameworkVersion = JSON.parse(readFileSync(resolve(ROOT, 'src-tauri/tauri.conf.json'), 'utf8')).version
  const validHandshake = { buildId: rpm.buildId, manifestHash: rpm.manifestHash, frameworkVersion }
  const handshake = await invokeInCurrentFrame(wd, 'host.boot.handshake', validHandshake)
  check(handshake.ok && handshake.value?.frameworkVersion === frameworkVersion, '实际原生发行版本与构建来源一致')
  check(!(await invokeInCurrentFrame(wd, 'host.boot.handshake', { ...validHandshake, frameworkVersion: frameworkVersion + '-mismatch' })).ok, '发行版本不匹配的握手被拒绝')
  check(refused(await invokeInCurrentFrame(wd, 'host.module.stage'), 'host.module.stage'), '失败后外壳路由关闭')
  await wd.switchToFrame(iframeEl)
  check(refused(await invokeInCurrentFrame(wd, 'host.trust.load'), 'host.trust.load'), '失败后信任路由关闭')
  check(refused(await invokeInCurrentFrame(wd, 'host.registry.state.load'), 'host.registry.state.load'), '失败后 Registry 路由关闭')
  await wd.switchToParent()
  check(refused(await invokeInCurrentFrame(wd, 'host.debug.report'), 'host.debug.report'), '失败后调试路由关闭')
  check(refused(await invokeInCurrentFrame(wd, 'host.boot.handshake', validHandshake), 'host.boot.handshake'), '正确参数不能恢复已失败握手')

  return { platform: 'linux-webkitgtk', passed: passed.length, checks: passed }
}

async function runPackWriter(wd) {
  const checks = []
  const check = (cond, name) => {
    if (!cond) throw new Error(`Linux 原生写出失败：${name}`)
    checks.push(name)
  }
  await wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready', null, 20_000)
  const iframeEl = await wd.findCss('iframe')
  await wd.switchToFrame(iframeEl)
  const denied = await invokeInCurrentFrame(wd, 'host.packs.create')
  check(!denied.ok && denied.error === 'Command host.packs.create not found', '信任页不能调用写出路由')
  await wd.switchToParent()

  const create = async () => {
    const res = await invokeInCurrentFrame(wd, 'host.packs.create')
    if (!res.ok || typeof res.value !== 'string') throw new Error('无法创建测试暂存目录')
    return res.value
  }
  const payload = 'AAEC/f7/'
  const cancelled = await create()
  check(!(await invokeInCurrentFrame(wd, 'host.packs.list')).value.some((p) => p.name === cancelled), '暂存目录不出现在包列表')
  check((await invokeInCurrentFrame(wd, 'host.packs.put', { handle: cancelled, path: 'assets/demo/probe.bin', bytes: payload })).ok, '包内文件写入成功')
  check((await invokeInCurrentFrame(wd, 'host.packs.abort', { handle: cancelled })).ok
    && (await invokeInCurrentFrame(wd, 'host.packs.abort', { handle: cancelled })).ok
    && !(await invokeInCurrentFrame(wd, 'host.packs.commit', { handle: cancelled })).ok, '取消可重复，取消后不能提交')

  const traversal = await create()
  check(!(await invokeInCurrentFrame(wd, 'host.packs.put', { handle: traversal, path: '../outside.bin', bytes: payload })).ok
    && !(await invokeInCurrentFrame(wd, 'host.packs.commit', { handle: traversal })).ok, '路径越界拒绝并清理本次暂存')

  const duplicate = await create()
  await invokeInCurrentFrame(wd, 'host.packs.put', { handle: duplicate, path: 'assets/demo/probe.bin', bytes: payload })
  check(!(await invokeInCurrentFrame(wd, 'host.packs.put', { handle: duplicate, path: 'assets/demo/probe.bin', bytes: payload })).ok
    && !(await invokeInCurrentFrame(wd, 'host.packs.commit', { handle: duplicate })).ok, '重复文件拒绝覆盖并清理本次暂存')

  const handle = await create()
  await invokeInCurrentFrame(wd, 'host.packs.put', { handle, path: 'assets/demo/probe.bin', bytes: payload })
  const committed = await invokeInCurrentFrame(wd, 'host.packs.commit', { handle })
  check(committed.ok && committed.value.form === 'directory', '提交返回可读取的目录句柄')
  const read = await invokeInCurrentFrame(wd, 'host.packs.read', { handle: committed.value.handle, path: 'assets/demo/probe.bin', offset: 0, length: 1024 })
  check(read.ok && read.value.bytes === payload && read.value.size === 6, '提交后从真实磁盘读回字节完全一致')
  check(!(await invokeInCurrentFrame(wd, 'host.packs.put', { handle, path: 'extra.bin', bytes: payload })).ok, '提交后的写句柄不能再写入')
  await invokeInCurrentFrame(wd, 'host.packs.abort', { handle })
  const listed = await invokeInCurrentFrame(wd, 'host.packs.list')
  check(listed.ok && listed.value.some((p) => p.name === committed.value.name), '提交后取消不会删除已发布产物')
  const zip = await create()
  const emptyZip = 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA=='
  await invokeInCurrentFrame(wd, 'host.packs.put', { handle: zip, path: 'story.zip', bytes: emptyZip })
  const archive = await invokeInCurrentFrame(wd, 'host.packs.commitZip', { handle: zip })
  check(archive.ok && archive.value.form === 'zip' && archive.value.name.endsWith('.zip'), 'ZIP 原子提交返回归档句柄')
  const range = await invokeInCurrentFrame(wd, 'host.packs.range', { handle: archive.value.handle, offset: 0, length: 22 })
  check(range.ok && range.value === emptyZip, '已发布 ZIP 由正式归档读取接口逐字节读回')
  return { platform: 'linux-webkitgtk', passed: checks.length, checks }
}

async function runContract(wd) {
  mkdirSync(CONTRACT_DIR, { recursive: true })
  const readyFile = join(CONTRACT_DIR, 'ready.json')
  rmSync(readyFile, { force: true })
  rmSync(join(CONTRACT_DIR, 'summary.json'), { force: true })

  await wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready', null, 20_000)
  const originalUrl = await wd.url()
  const agent = await wd.evalAsync(() => navigator.userAgent)

  const vitestProc = spawn(
    'pnpm',
    ['exec', 'vitest', 'run', '--config', 'test/host/native.config.ts', '--configLoader', 'bundle'],
    {
      cwd: ROOT,
      env: { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let vitestStdout = ''
  let vitestStderr = ''
  vitestProc.stdout.on('data', (d) => { vitestStdout += String(d) })
  vitestProc.stderr.on('data', (d) => { vitestStderr += String(d) })

  try {
    const deadlineReady = Date.now() + 30_000
    let request
    while (Date.now() < deadlineReady) {
      if (existsSync(readyFile)) {
        request = JSON.parse(readFileSync(readyFile, 'utf8'))
        break
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    if (!request) throw new Error(`Vitest 原生契约服务未写出 ready.json\n${vitestStdout}\n${vitestStderr}`)

    await wd.goto(request.url)
    let report
    const deadlineReport = Date.now() + 600_000
    while (Date.now() < deadlineReport) {
      const value = await wd.evalAsync(async () => (await fetch('/__native-summary', { cache: 'no-store' })).json()).catch(() => undefined)
      if (value && value.sessionId === request.sessionId) {
        report = value
        break
      }
      await new Promise((r) => setTimeout(r, 150))
    }
    if (!report) throw new Error('Linux WebKitGTK 原生契约运行器未在时限内产生报告')

    await wd.goto(originalUrl)
    await wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready', null, 20_000)
    const result = {
      platform: 'linux-webkitgtk',
      sessionId: report.sessionId,
      passed: report.passed,
      reason: report.reason,
      tests: report.tests.length,
      passedTests: report.tests.filter((t) => t.result.state === 'passed').length,
      skipped: report.tests.filter((t) => t.result.state === 'skipped').map((t) => t.name),
      failed: report.tests.filter((t) => t.result.state !== 'passed' && t.result.state !== 'skipped'),
      unhandledErrors: report.unhandledErrors,
      agent,
    }
    await invokeInCurrentFrame(wd, 'host.debug.report', { kind: 'contract', data: result })
    const exitCode = await new Promise((resolveExit) => {
      if (vitestProc.exitCode !== null) return resolveExit(vitestProc.exitCode)
      vitestProc.once('exit', (code) => resolveExit(code ?? 1))
    })
    if (exitCode !== 0 || !result.passed || result.failed.length > 0) {
      throw new Error(`Linux WebKitGTK 原生契约未全通过：${JSON.stringify({ exitCode, ...result }, null, 2)}`)
    }
    return result
  } finally {
    if (vitestProc.exitCode === null) vitestProc.kill('SIGTERM')
  }
}

async function runOffline(wd, binary) {
  if (Object.values(networkInterfaces()).flat().some(iface => iface && !iface.internal)) {
    throw new Error('请在只有回环网卡的网络命名空间中运行本项断网验收')
  }
  const ready = () => wd.waitFor(() => document.documentElement.dataset.advBoot === 'ready'
    && document.querySelector('[data-skin="shell.meta.value.offline"]')?.textContent.includes('随应用安装'))
  const restart = async () => { await wd.close(); await wd.start(binary); await ready() }
  const click = async selector => {
    await wd.waitFor(sel => {
      const button = document.querySelector(sel)
      return button && !button.disabled
    }, selector)
    await wd.evalAsync(sel => document.querySelector(sel).click(), selector)
  }
  await ready()
  await wd.waitFor(() => {
    const frame = document.querySelector('iframe[data-adv-trust-frame]')
    return frame?.tabIndex === -1 && frame.getBoundingClientRect().width === 0
  })
  await wd.evalAsync(() => [...document.querySelectorAll('.home-chapter')].find(card => card.textContent.includes('一封晚到的信 · 路口')).querySelector('button').click())
  await wd.waitFor(() => document.querySelector('.adv-dialog-text')?.textContent.includes('雨停了'))
  // 逐字显示期间第一次推进会显示全文；只在台词画面发送下一次按键。
  for (let attempt = 0; attempt < 8 && !await wd.evalAsync(() => !!document.querySelector('.adv-choice-option')); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 200))
    await wd.evalAsync(() => {
      const dialog = document.querySelector('.adv-dialog-view')
      dialog?.focus()
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }))
    })
  }
  await wd.waitFor(() => !!document.querySelector('.adv-choice-option'))
  await click('[data-skin="playback.button.menu"]')
  await click('[data-skin="modal.button.save"]')
  await click('.save-card [data-skin="save.button.write"]')
  await wd.waitFor(() => document.querySelector('.save-card [data-skin="save.button.load"]'))
  const chooseRiver = async () => {
    await wd.waitFor(() => document.querySelector('.adv-choice-option')?.textContent.includes('沿河边走'))
    await new Promise(resolve => setTimeout(resolve, 200))
    await click('.adv-choice-option')
    await wd.waitFor(() => document.querySelector('.adv-dialog-text')?.textContent.endsWith('钟楼背后。'))
    return wd.evalAsync(() => document.querySelector('.adv-dialog-text').textContent)
  }
  await click('[data-skin="modal.button.close"]')
  const line = await chooseRiver()
  await restart()
  await click('[data-skin="home.button.save"]')
  await click('.save-card [data-skin="save.button.load"]')
  if (await chooseRiver() !== line) throw new Error('断网重启后同一分支台词不一致')
  await restart()
  const created = await invokeInCurrentFrame(wd, 'host.packs.create')
  if (!created.ok) throw new Error(created.error)
  for (const [path, data] of Object.entries(localStoryFiles())) {
    const result = await invokeInCurrentFrame(wd, 'host.packs.put', { handle: created.value, path, bytes: Buffer.from(data).toString('base64') })
    if (!result.ok) throw new Error(result.error)
  }
  const committed = await invokeInCurrentFrame(wd, 'host.packs.commit', { handle: created.value })
  if (!committed.ok) throw new Error(committed.error)
  await verifyOfflinePack({
    evaluate: fn => wd.evalAsync(fn), click, wait: fn => wd.waitFor(fn), restart,
    approve: async () => {
      await wd.waitFor(() => !!document.querySelector('iframe[data-adv-trust-active]'))
      await wd.switchToFrame(await wd.findCss('iframe[data-adv-trust-active]'))
      await click('.sui-foot .primary')
      await wd.switchToParent()
    },
  })
  return { platform: 'linux-webkitgtk', checks: ['安装后断网首启', '内置故事存档、退出及离线读档', '断网审批并装载本机包', '缺包保留原档，补包续玩'] }
}

const options = parseArgs(process.argv.slice(2))
const result = options.mode === 'registry'
  ? await runRegistryE2e({ binary: options.binary, driverUrl: options.driverUrl, WebDriverClient, freePort, waitForHttp })
  : await withManagedSession(options, async (wd) => {
    if (options.mode === 'offline') return runOffline(wd, options.binary)
    if (options.mode === 'smoke') return runSmoke(wd)
    if (options.mode === 'pack-writer') return runPackWriter(wd)
    return runContract(wd)
  })
console.log(JSON.stringify(result, null, 2))
