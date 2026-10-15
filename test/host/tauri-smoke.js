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
    const app = browser.contexts()[0].pages().find(p => p.url().startsWith('http://tauri.localhost'))
    check(!!app, '连接真实 Tauri WebView')
    await app.waitForFunction(() => document.documentElement.dataset.mrBoot === 'ready', null, { timeout: 15_000 })
    check(true, 'RPM 校验、宿主握手与根插件装载成功')
    const frame = app.frames().find(f => f !== app.mainFrame())
    check(!!frame && await frame.evaluate(() => location.origin === 'http://trust.localhost'), '信任页独立源')

    const call = (target, cmd, args = {}, token = 'own') => target.evaluate(async ({ cmd, args, token }) => {
      const headers = token === 'missing' ? {} : { 'mr-caller-token': token === 'own' ? window.__MR_CALLER_TOKEN__ : 'wrong' }
      try {
        const value = await Promise.race([
          window.__MR_HOST_INVOKE__(cmd, args, { headers }),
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
    const trustToken = await frame.evaluate(() => window.__MR_CALLER_TOKEN__)
    const shellToken = await app.evaluate(() => window.__MR_CALLER_TOKEN__)
    const otherToken = (target, command, token, origin) => target.evaluate(async ({ command, token, origin }) => {
      try {
        await window.__MR_HOST_INVOKE__(command, { sourceOrigin: origin },
          { headers: { 'mr-caller-token': token, Origin: origin } })
        return { ok: true }
      } catch (error) { return { ok: false, error: String(error) } }
    }, { command, token, origin })
    const deniedTrust = await otherToken(app, 'host.trust.load', trustToken, 'http://trust.localhost')
    check(refused(deniedTrust, 'host.trust.load'), '另一源正确口令及伪造来源不能读取信任库')
    check(refused(await otherToken(frame, 'host.module.stage', shellToken, 'http://tauri.localhost'), 'host.module.stage'), '另一源正确口令不能调用外壳路由')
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
      const response = app.waitForResponse(r => r.url() === `http://trust.localhost${path}`, { timeout: 5000 })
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
      const url = await window.__MR_HOST_INVOKE__('host.module.stage', code,
        { headers: { 'mr-caller-token': window.__MR_CALLER_TOKEN__ } })
      return (await import(url)).result
    })
    check(moduleValue === 42, '包内 ESM 经真实 mrmod 协议执行')

    const rpm = await app.evaluate(async () => (await fetch('/rpm.json')).json())
    check(!(await call(app, 'host.boot.handshake', { buildId: 'mismatch', manifestHash: rpm.manifestHash })).ok, '不匹配握手被拒绝')
    check(refused(await call(app, 'host.module.stage'), 'host.module.stage'), '失败后外壳路由关闭')
    check(refused(await call(frame, 'host.trust.load'), 'host.trust.load'), '失败后信任路由关闭')
    check(refused(await call(app, 'host.debug.report'), 'host.debug.report'), '失败后调试路由关闭')
    check(refused(await call(app, 'host.boot.handshake', { buildId: rpm.buildId, manifestHash: rpm.manifestHash }), 'host.boot.handshake'), '正确参数不能恢复已失败握手')
    return { passed: passed.length, checks: passed }
  } finally {
    // 对 connectOverCDP 得到的连接执行 close 只断开连接，进程由测试启动方清理。
    await browser.close()
  }
}
