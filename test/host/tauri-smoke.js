// 由 Playwright MCP browser_run_code_unsafe 的 filename 执行。
// 先启动 debug 宿主，将 Windows WebView2 或 Android WebView 的 CDP 转发到 9437。只连接已有 WebView。
// 最后一项故意破坏握手；执行后须退出该测试进程。不会写入用户信任记录。
async (page) => {
  const browser = await page.context().browser().browserType().connectOverCDP('http://127.0.0.1:9437', { noDefaults: true })
  const passed = []
  const check = (ok, name) => {
    if (!ok) throw new Error(`宿主实测失败：${name}`)
    passed.push(name)
  }
  try {
    // 宿主源随平台而变：Windows／Android 为 http://<scheme>.localhost，其余为 <scheme>://localhost（与 src-tauri/src/lib.rs 的 origin() 一致）
    const app = browser.contexts()[0].pages().find(p => (url => url.startsWith('http://tauri.localhost') || url.startsWith('tauri://localhost'))(p.url()))
    check(!!app, '连接真实 Tauri WebView')
    const originOf = scheme => (app.url().startsWith('http:') ? `http://${scheme}.localhost` : `${scheme}://localhost`)
    const trustOrigin = originOf('trust')
    const shellOrigin = originOf('tauri')
    await app.waitForFunction(() => document.documentElement.dataset.advBoot === 'ready', null, { timeout: 15_000 })
    check(true, 'RPM 校验、宿主握手与根插件装载成功')
    const frame = app.frames().find(f => f !== app.mainFrame())
    check(!!frame && await frame.evaluate(origin => location.origin === origin, trustOrigin), '信任页独立源')

    const call = (target, cmd, args = {}, token = 'own') => target.evaluate(async ({ cmd, args, token }) => {
      const headers = token === 'missing' ? {} : { 'adv-caller-token': token === 'own' ? window.__ADV_CALLER_TOKEN__ : 'wrong' }
      try {
        const value = await Promise.race([
          window.__ADV_HOST_INVOKE__(cmd, args, { headers }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('IPC 超时')), 5000)),
        ])
        return { ok: true, value }
      } catch (error) { return { ok: false, error: String(error) } }
    }, { cmd, args, token })
    const refused = (result, cmd) => !result.ok && result.error === `Command ${cmd} not found`

    check(refused(await call(app, 'host.trust.load'), 'host.trust.load'), '外壳口令不能读取信任库')
    check(refused(await call(frame, 'host.module.stage'), 'host.module.stage'), '信任页口令不能调用外壳路由')
    check(refused(await call(frame, 'host.trust.load', {}, 'missing'), 'host.trust.load'), '缺少口令等同未注册命令')
    check(refused(await call(frame, 'host.trust.load', {}, 'wrong'), 'host.trust.load'), '错误口令等同未注册命令')
    const unknown = `host.absent.${Date.now()}`
    check(refused(await call(app, unknown), unknown), '随机未知命令保留 Tauri 原生错误格式')
    check((await call(frame, 'host.trust.load')).ok, '信任页可读取 Rust 持有的信任存储')
    const onlineVaultRes = await call(frame, 'host.online.status')
    check(onlineVaultRes.ok && onlineVaultRes.value?.ok === true && onlineVaultRes.value?.data?.vaultIsolation === 'host-native', '信任页可访问 Rust 持有的 Online 凭据保险库且返回脱敏摘要')
    check(refused(await call(app, 'host.online.status'), 'host.online.status'), '外壳口令不能直接调用 Online 凭据保险库路由')
    check(refused(await call(app, 'host.online.authed'), 'host.online.authed'), '外壳口令不能直接调用 Online 受限鉴权代理路由')
    check(refused(await call(app, 'host.online.payment.request'), 'host.online.payment.request'), '外壳口令不能直接调用 Online 支付专属请求路由')
    check(refused(await call(app, 'host.online.payment.callback.start'), 'host.online.payment.callback.start'), '外壳口令不能直接调用 Online 支付回调启动路由')
    check(refused(await call(app, 'host.online.payment.callback.poll'), 'host.online.payment.callback.poll'), '外壳口令不能直接调用 Online 支付回调轮询路由')
    check(refused(await call(app, 'host.online.download.start'), 'host.online.download.start'), '外壳口令不能直接调用 Online 热更新下载路由')
    for (const regCmd of [
      'host.registry.state.load',
      'host.registry.state.cas',
      'host.registry.meta.fetch',
      'host.registry.blob.download',
      'host.registry.blob.read',
      'host.registry.blob.gc',
      'host.registry.launch.take',
    ]) {
      check(refused(await call(app, regCmd), regCmd), `外壳口令不能直接调用 ${regCmd}`)
    }
    check((await call(frame, 'host.registry.state.load')).ok, '信任页可调用 Registry 状态只读接口')
    check((await call(frame, 'host.registry.launch.take')).ok, '信任页可调用一次性深链激活提取接口')
    check(!(await call(frame, 'host.registry.state.cas', { expected: null, next: { format: 999 } })).ok, '信任页 CAS 拒绝非法格式版本且不写入状态')
    check(!(await call(frame, 'host.registry.meta.fetch', { path: '../escape' })).ok, '信任页元数据代理拒绝越界路径')
    check(!(await call(frame, 'host.registry.blob.read', { sha256: '../escape' })).ok, '信任页归档读取拒绝非内容寻址句柄')
    const trustToken = await frame.evaluate(() => window.__ADV_CALLER_TOKEN__)
    const shellToken = await app.evaluate(() => window.__ADV_CALLER_TOKEN__)
    const otherToken = (target, command, token, origin) => target.evaluate(async ({ command, token, origin }) => {
      try {
        await window.__ADV_HOST_INVOKE__(command, { sourceOrigin: origin },
          { headers: { 'adv-caller-token': token, Origin: origin } })
        return { ok: true }
      } catch (error) { return { ok: false, error: String(error) } }
    }, { command, token, origin })
    const deniedTrust = await otherToken(app, 'host.trust.load', trustToken, trustOrigin)
    check(refused(deniedTrust, 'host.trust.load'), '另一源正确口令及伪造来源不能读取信任库')
    check(refused(await otherToken(app, 'host.registry.state.load', trustToken, trustOrigin), 'host.registry.state.load'), '另一源正确口令及伪造来源不能读取 Registry 状态')
    check(refused(await otherToken(frame, 'host.module.stage', shellToken, shellOrigin), 'host.module.stage'), '另一源正确口令不能调用外壳路由')
    const baseline = await app.evaluate(async () => {
      try { await window.__TAURI_INTERNALS__.invoke('host.trust.load'); return null }
      catch (e) { return String(e) }
    })
    check(deniedTrust.error === baseline, '拒绝错误与同名 Tauri 未注册命令逐字节相同')
    check(await app.evaluate(() => {
      try { void document.querySelector('iframe').contentWindow.document; return false }
      catch (e) { return e.name === 'SecurityError' }
    }), '外壳不能直接读取信任页文档')
    // 信任页 CSP 不允许 fetch；经允许的脚本加载通道观察 HTTP 状态，不放宽 CSP。
    const missing = []
    for (const path of ['/assets/missing-test.js', '/index.html']) {
      const response = app.waitForResponse(r => r.url() === `${trustOrigin}${path}`, { timeout: 5000 })
      await frame.evaluate(path => {
        const script = document.createElement('script')
        script.src = path
        document.head.append(script)
      }, path)
      missing.push((await response).status())
    }
    check(missing.every(status => status === 404), '信任源缺失资源不回退到外壳 HTML')
    const moduleValue = await app.evaluate(async () => {
      const code = new TextEncoder().encode('export const result = 42')
      const url = await window.__ADV_HOST_INVOKE__('host.module.stage', code,
        { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } })
      return (await import(url)).result
    })
    check(moduleValue === 42, '包内 ESM 经真实 advmod 协议执行')
    // 一次性地址（漏洞审计报告 P1-03）：同一份字节每次拿到新地址、新的模块实例；取走后再取不到
    const once = await app.evaluate(async () => {
      const code = new TextEncoder().encode('export const box = {}')
      const stage = () => window.__ADV_HOST_INVOKE__('host.module.stage', code, { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } })
      const [a, b] = [await stage(), await stage()]
      const [ma, mb] = [await import(a), await import(b)]
      const again = await fetch(a).then(r => r.status, () => 'blocked')
      return { distinct: a !== b, fresh: ma.box !== mb.box, again }
    })
    check(once.distinct && once.fresh, '同一份字节再装载得到新地址与新模块实例')
    check(once.again !== 200, '模块地址取走即失效')
    // 请求体限长与前端桥并发上限（P2-01／P2-10）
    const oversize = await call(app, 'host.packs.list', { pad: 'x'.repeat(1024 * 1024 + 1) })
    check(!oversize.ok && oversize.error.includes('请求体超出上限'), '小路由的请求体超过 1 MiB 即拒绝')
    const burst = await app.evaluate(async () => {
      const results = await Promise.allSettled(Array.from({ length: 80 }, () =>
        window.__ADV_HOST_INVOKE__('host.packs.list', {}, { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } })))
      return { ok: results.filter(r => r.status === 'fulfilled').length, capped: results.filter(r => r.status === 'rejected' && String(r.reason).includes('宿主请求过多')).length }
    })
    check(burst.ok === 64 && burst.capped === 16, '前端桥同时挂起至多 64 个请求，其余直接拒绝')
    check((await call(app, 'host.packs.list')).ok, '并发高峰过后照常处理')

    const rpm = await app.evaluate(async () => (await fetch('/rpm.json')).json())
    check(!(await call(app, 'host.boot.handshake', { buildId: rpm.buildId, manifestHash: rpm.manifestHash, frameworkVersion: '' })).ok, '缺少有效发行版本的握手被拒绝')
    check(refused(await call(app, 'host.module.stage'), 'host.module.stage'), '失败后外壳路由关闭')
    check(refused(await call(frame, 'host.trust.load'), 'host.trust.load'), '失败后信任路由关闭')
    check(refused(await call(frame, 'host.registry.state.load'), 'host.registry.state.load'), '失败后 Registry 路由关闭')
    check(refused(await call(app, 'host.debug.report'), 'host.debug.report'), '失败后调试路由关闭')
    check(refused(await call(app, 'host.boot.handshake', { buildId: rpm.buildId, manifestHash: rpm.manifestHash, frameworkVersion: '' }), 'host.boot.handshake'), '失败后握手路由保持关闭')
    return { passed: passed.length, checks: passed }
  } finally {
    // 对 connectOverCDP 得到的连接执行 close 只断开连接，进程由测试启动方清理。
    await browser.close()
  }
}
