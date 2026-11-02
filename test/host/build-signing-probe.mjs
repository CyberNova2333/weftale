// 输出仅在忽略的测试目录；不会成为应用入口或内嵌清单。
import { build, runnerImport } from 'vite'
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync } from 'node:fs'
const root = fileURLToPath(new URL('../..', import.meta.url))
const outDir = `${root}/src-tauri/target/signing-probe`
await build({
  configFile: false, root,
  build: { outDir, emptyOutDir: false, target: 'es2022', lib: {
    entry: `${root}/test/host/signing-probe.ts`, formats: ['es'], fileName: () => 'probe.js',
  } },
})
const { module } = await runnerImport(`${root}/test/helpers/signing-fixture.ts`, { configFile: false })
const fixture = await module.signingFixture()
writeFileSync(`${outDir}/fixture.json`, JSON.stringify(fixture))
// MCP 执行此函数；模块仅经测试宿主的暂存模块通道执行，不替换任何生产密钥。
writeFileSync(`${outDir}/run-native.js`, `async page => {
  const browser = await page.context().browser().browserType().connectOverCDP('http://127.0.0.1:9437', { noDefaults: true });
  try {
    const app = browser.contexts()[0].pages().find(p => (url => url.startsWith('http://tauri.localhost') || url.startsWith('tauri://localhost'))(p.url()));
    await app.waitForFunction(() => document.documentElement.dataset.advBoot === 'ready', null, { timeout: 15000 });
    return await app.evaluate(async ({ code, fixture }) => {
      const headers = { 'adv-caller-token': window.__ADV_CALLER_TOKEN__ };
      const url = await window.__ADV_HOST_INVOKE__('host.module.stage', new TextEncoder().encode(code), { headers });
      const { runSigningProbe } = await import(url);
      const checks = await runSigningProbe(fixture);
      await window.__ADV_HOST_INVOKE__('host.debug.report', { kind: 'contract', data: { checks } }, { headers });
      return { checks, agent: navigator.userAgent };
    }, ${JSON.stringify({ code: readFileSync(`${outDir}/probe.js`, 'utf8'), fixture })});
  } finally { await browser.close(); }
}`)
