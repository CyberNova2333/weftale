// Playwright MCP：新建隔离浏览器上下文，验证真实 IndexedDB 的跨页面比较后保存，不接触用户数据库。
async page => {
  const context = await page.context().browser().newContext()
  const checks = []
  const check = (ok, name) => { if (!ok) throw new Error(name); checks.push(name) }
  const url = 'http://localhost:5174/storage-smoke'
  try {
    await context.route(url, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><script type="module">
      import { indexedDbTrustStorage } from '/src/host/web/trust-store.ts';
      window.storage = indexedDbTrustStorage();
      window.initial = await storage.load();
      window.ready = true;
    </script>` }))
    const a = await context.newPage()
    const b = await context.newPage()
    await Promise.all([a.goto(url), b.goto(url)])
    await Promise.all([a.waitForFunction(() => window.ready), b.waitForFunction(() => window.ready)])
    const save = (target, subject) => target.evaluate(subject => storage.save({ ...initial,
      log: [{ at: 1, action: 'record-publisher', subject, detail: '测试' }],
    }, initial), subject)
    const outcomes = await Promise.all([save(a, 'first'), save(b, 'second')])
    check(outcomes.filter(Boolean).length === 1, '两个页面从同一旧快照写入，只有一次成功')
    check(await a.evaluate(async () => (await storage.load()).log.length) === 1, '冲突写入没有覆盖已保存记录')
    const loser = outcomes[0] ? b : a
    check(await loser.evaluate(async () => {
      const previous = await storage.load()
      return storage.save({ ...previous, log: [...previous.log, { at: 2, action: 'record-publisher', subject: 'retry', detail: '测试' }] }, previous)
    }), '冲突方重新读取后可以保存')
    await a.reload()
    await a.waitForFunction(() => window.ready)
    check(await a.evaluate(() => initial.log.length) === 2, '重载页面后保留两次成功写入')
    return { checks }
  } finally {
    await context.close()
  }
}
