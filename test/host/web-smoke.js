// 由 Playwright MCP browser_run_code_unsafe 的 filename 执行，先运行 npm run dev。
// 所有篡改只在本次页面请求中注入，finally 恢复正常页面。
async (page) => {
  const passed = []
  const check = (ok, name) => {
    if (!ok) throw new Error(`网页实测失败：${name}`)
    passed.push(name)
  }
  const waitState = async state => {
    await page.waitForFunction(expected => document.documentElement.dataset.mrBoot === expected, state, { timeout: 15_000 })
  }
  try {
    await page.goto('http://localhost:5173/')
    await waitState('ready')
    check(true, '网页正常启动')
    check(await page.locator('iframe').getAttribute('src') === 'http://localhost:5174/trust.html', '信任页使用独立源')
    check(await page.evaluate(() => {
      try { void document.querySelector('iframe').contentWindow.document; return false }
      catch (e) { return e.name === 'SecurityError' }
    }), '外壳不能直接读取信任页文档')

    await page.route('**/rpm.json', async route => {
      const response = await route.fetch()
      const rpm = await response.json()
      await route.fulfill({ response, json: { ...rpm, manifestHash: `sha256:${'0'.repeat(64)}` } })
    })
    await page.reload()
    await waitState('refused:GUARD_RPM_HASH_MISMATCH')
    check(await page.locator('iframe').count() === 0, 'RPM 篡改在建立信任通道前被拒绝')
    await page.unrouteAll()

    await page.route('**/src/core/kernel/index.ts', async route => {
      const response = await route.fetch()
      await route.fulfill({ response, body: `${await response.text()}\nglobalThis.__tamperedKernelRan = true;` })
    })
    await page.reload()
    await waitState('refused:GUARD_ROOT_ENTRY_MISMATCH')
    check(await page.evaluate(() => !globalThis.__tamperedKernelRan), 'Kernel 字节被篡改时拒绝且不执行')
    return { passed: passed.length, checks: passed }
  } finally {
    await page.unrouteAll()
    await page.goto('http://localhost:5173/')
    await waitState('ready')
  }
}
