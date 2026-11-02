// native.config.ts 把本次运行信息填入忽略目录；用 Playwright MCP 执行生成的函数。
async page => {
  const request = __NATIVE_REQUEST__
  const browser = await page.context().browser().browserType().connectOverCDP('http://127.0.0.1:9437', { noDefaults: true })
  let app
  let originalUrl
  try {
    app = browser.contexts()[0].pages().find(p => (url => url.startsWith('http://tauri.localhost') || url.startsWith('tauri://localhost'))(p.url()))
    if (!app) throw new Error('未找到待测试的 Tauri 外壳；每次运行须从正常启动的应用开始')
    await app.waitForFunction(() => document.documentElement.dataset.advBoot === 'ready', null, { timeout: 15000 })
    originalUrl = app.url()
    const agent = await app.evaluate(() => navigator.userAgent)
    const cdp = await app.context().newCDPSession(app)
    await cdp.send('Network.clearBrowserCache')
    await cdp.detach()
    await app.goto(request.url)
    let report
    // 全套契约逐文件执行；移动 WebView 实测需要数分钟，最多等待十分钟，超时仍按失败报告。
    const deadline = Date.now() + 600000
    while (Date.now() < deadline) {
      const value = await app.evaluate(async () => (await fetch('/__native-summary', { cache: 'no-store' })).json())
      if (value.sessionId === request.sessionId) { report = value; break }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (!report) throw new Error('原生契约运行器未在时限内产生报告')
    await app.goto(originalUrl)
    await app.waitForFunction(() => document.documentElement.dataset.advBoot === 'ready', null, { timeout: 15000 })
    const result = { sessionId: report.sessionId, passed: report.passed, reason: report.reason, files: report.files,
      tests: report.tests.length,
      passedTests: report.tests.filter(test => test.result.state === 'passed').length,
      skipped: report.tests.filter(test => test.result.state === 'skipped'),
      failed: report.tests.filter(test => test.result.state !== 'passed' && test.result.state !== 'skipped'),
      unhandledErrors: report.unhandledErrors, agent }
    await app.evaluate(async data => {
      await window.__ADV_HOST_INVOKE__('host.debug.report', { kind: 'contract', data },
        { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } })
    }, result)
    return result
  } finally {
    // 保持同一 CDP 连接直到离开测试页，避免重连时已有 SharedWorker 触发驱动缺陷。
    if (app && originalUrl && app.url() !== originalUrl) await app.goto(originalUrl).catch(() => {})
    await browser.close()
  }
}
