// Playwright MCP 实测：两个真实源与 MessageChannel；隔离夹具存储，不写用户信任库。
// 先运行 pnpm run dev，将本文件作为 browser_run_code_unsafe 的 code 传入。
async (page) => {
  const passed = []
  const check = (ok, name) => {
    if (!ok) throw new Error(`信任页实测失败：${name}`)
    passed.push(name)
  }
  const shell = 'http://localhost:5173/trust-smoke'
  const trust = 'http://localhost:5174/trust-smoke'
  await page.route(shell, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><body><script type="module">
    import { connectTrustFrame } from '/src/host/shared/trust-frame.ts';
    const { binding } = await connectTrustFrame('${trust}', 'http://localhost:5174');
    window.answers = {};
    window.ask = id => binding.decide({
      codes: ['GUARD_UNSIGNED_UNAPPROVED'],
      unit: { id, version: '1.0.0', name: id, kind: 'datapack', signed: false },
      request: { publisher: { name: 'Example', normalized: 'Example', ascii: true, listed: false } },
      capabilities: [], archiveHash: 'sha256:' + 'a'.repeat(64), fileTable: {}, publisherSkeleton: 'Exarnple'
    }).then(result => answers[id] = result, error => answers[id] = error.message);
    window.ready = true;
  </script>` }))
  await page.route(trust, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><body><script type="module">
    import { serveTrustPage } from '/src/trust/page.ts';
    import { emptyStore } from '/src/trust/logic.ts';
    window.store = emptyStore();
    window.failSave = false;
    serveTrustPage({ shellOrigin: 'http://localhost:5173', storage: {
      load: async () => structuredClone(window.store),
      save: async next => { if (window.failSave) throw new Error('夹具保存失败'); window.store = structuredClone(next); return true }
    }, onDecision(pending) {
      const button = document.createElement('button');
      button.textContent = pending.request.unit.id;
      button.onclick = () => { void pending.approve().catch(() => {}) };
      document.body.append(button);
    } });
  </script>` }))
  try {
    await page.goto(shell)
    await page.waitForFunction(() => window.ready)
    const frame = page.frames().find(frame => frame.url() === trust)
    if (!frame) throw new Error('夹具信任页未建立')
    await page.evaluate(() => { void ask('demo.first'); void ask('demo.second') })
    await frame.getByRole('button', { name: 'demo.first', exact: true }).click()
    await page.waitForFunction(() => answers['demo.first'] === 'approved')
    check(await page.locator('iframe').getAttribute('data-adv-trust-active') !== null, '另一裁决尚未答复时保留信任页激活标记')
    await frame.getByRole('button', { name: 'demo.second', exact: true }).click()
    await page.waitForFunction(() => answers['demo.second'] === 'approved')
    check(await page.locator('iframe').getAttribute('data-adv-trust-active') === null, '全部裁决答复后清除激活标记')
    check(await frame.evaluate(() => Object.keys(store.approvals).length) === 2, '两个批准均保留')

    await frame.evaluate(() => { failSave = true })
    await page.evaluate(() => { void ask('demo.failure') })
    await frame.getByRole('button', { name: 'demo.failure', exact: true }).click()
    await page.waitForFunction(() => answers['demo.failure'] === '信任页处理失败')
    check(await frame.evaluate(() => !store.approvals['demo.failure']), '保存失败向外壳返回错误且不留下批准')
    check(await page.locator('iframe').getAttribute('data-adv-trust-active') === null, '失败答复不会遗留挂起标记')

    await frame.evaluate(() => { failSave = false })
    await page.evaluate(() => { void ask('demo.recovery') })
    await frame.getByRole('button', { name: 'demo.recovery', exact: true }).click()
    await page.waitForFunction(() => answers['demo.recovery'] === 'approved')
    check(await frame.evaluate(() => !!store.approvals['demo.recovery']), '单次保存失败不阻断后续批准')
    return { passed }
  } finally {
    await page.unroute(shell)
    await page.unroute(trust)
    await page.goto('http://localhost:5173/')
  }
}
