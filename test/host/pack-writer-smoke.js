async page => {
  const browser = await page.context().browser().browserType().connectOverCDP('http://127.0.0.1:9437', { noDefaults: true })
  const checks = []
  const cleanupNames = []
  const pending = new Set()
  let app
  const check = (condition, name) => {
    if (!condition) throw new Error(`原生写出实测失败：${name}`)
    checks.push(name)
  }
  const call = (target, command, args = {}) => target.evaluate(async ({ command, args }) => {
    try {
      const value = await window.__ADV_HOST_INVOKE__(command, args, { headers: { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ } })
      return { ok: true, value }
    } catch (error) { return { ok: false, error: String(error) } }
  }, { command, args })
  const create = async () => {
    const result = await call(app, 'host.packs.create')
    if (!result.ok || typeof result.value !== 'string') throw new Error('无法建立测试暂存目录')
    pending.add(result.value)
    return result.value
  }
  try {
    app = browser.contexts()[0].pages().find(candidate => (url => url.startsWith('http://tauri.localhost') || url.startsWith('tauri://localhost'))(candidate.url()))
    if (!app) throw new Error('未找到 Tauri 测试应用')
    await app.waitForFunction(() => document.documentElement.dataset.advBoot === 'ready')
    // WebView2 下经 CDP 看到的信任页 frame 网址为空，按「非主 frame」定位（与 tauri-smoke 相同）
    const trust = app.frames().find(frame => frame !== app.mainFrame())
    const denied = await call(trust, 'host.packs.create')
    check(!denied.ok && denied.error === 'Command host.packs.create not found', '信任页不能调用写出路由')
    const payload = 'AAEC/f7/'
    const cancelled = await create()
    check(!(await call(app, 'host.packs.list')).value.some(pack => pack.name === cancelled), '暂存目录不出现在包列表')
    check((await call(app, 'host.packs.put', { handle: cancelled, path: 'assets/demo/probe.bin', bytes: payload })).ok, '包内文件写入成功')
    check((await call(app, 'host.packs.abort', { handle: cancelled })).ok
      && (await call(app, 'host.packs.abort', { handle: cancelled })).ok
      && !(await call(app, 'host.packs.commit', { handle: cancelled })).ok, '取消可重复，取消后不能提交')
    const traversal = await create()
    check(!(await call(app, 'host.packs.put', { handle: traversal, path: '../outside.bin', bytes: payload })).ok
      && !(await call(app, 'host.packs.commit', { handle: traversal })).ok, '路径越界拒绝并清理本次暂存')
    const duplicate = await create()
    await call(app, 'host.packs.put', { handle: duplicate, path: 'assets/demo/probe.bin', bytes: payload })
    check(!(await call(app, 'host.packs.put', { handle: duplicate, path: 'assets/demo/probe.bin', bytes: payload })).ok
      && !(await call(app, 'host.packs.commit', { handle: duplicate })).ok, '重复文件拒绝覆盖并清理本次暂存')
    const handle = await create()
    await call(app, 'host.packs.put', { handle, path: 'assets/demo/probe.bin', bytes: payload })
    const committed = await call(app, 'host.packs.commit', { handle })
    check(committed.ok && committed.value.form === 'directory', '提交返回可读取的目录句柄')
    cleanupNames.push(committed.value.name)
    const read = await call(app, 'host.packs.read', { handle: committed.value.handle, path: 'assets/demo/probe.bin', offset: 0, length: 1024 })
    check(read.ok && read.value.bytes === payload && read.value.size === 6, '提交后从真实磁盘读回字节完全一致')
    check(!(await call(app, 'host.packs.put', { handle, path: 'extra.bin', bytes: payload })).ok, '提交后的写句柄不能再写入')
    await call(app, 'host.packs.abort', { handle })
    const listed = await call(app, 'host.packs.list')
    check(listed.ok && listed.value.some(pack => pack.name === committed.value.name), '提交后取消不会删除已发布产物')
    return { passed: checks.length, checks, cleanupNames }
  } finally {
    if (app) for (const handle of pending) await call(app, 'host.packs.abort', { handle }).catch(() => {})
    await browser.close()
  }
}
