// 复用 Vitest 的真实浏览器运行器，由 Playwright MCP 把测试页载入已启动的 debug WebView。
// 不启动浏览器、不改变应用 CSP 或 IPC；结果先由运行器收集，再在恢复外壳后经调试路由回传。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import type { BrowserProviderOption } from 'vitest/node'
import { playwright } from '@vitest/browser-playwright'
import { unicodeData } from '../../build/unicode-plugin.ts'
import { isolationPlugin } from '../../build/isolation-plugin.ts'
import { acgcoreWasm } from '../../build/acgcore-plugin.ts'

const output = resolve('src-tauri/target/native-contract')
mkdirSync(output, { recursive: true })
let currentSession = ''
let reportJson: string | undefined
let reportRead: (() => void) | undefined
const provider: BrowserProviderOption = {
  name: 'native-mcp',
  options: {},
  // 只复用已安装适配器的服务器工厂，不带入它的预启动钩子，不启动额外浏览器。
  serverFactory: playwright().serverFactory,
  providerFactory: () => ({
    name: 'native-mcp',
    supportsParallelism: false,
    getCommandsContext: () => ({}),
    async openPage(sessionId, url) {
      currentSession = sessionId
      writeFileSync(resolve(output, 'ready.json'), JSON.stringify({ sessionId, url }))
      const script = readFileSync(resolve('test/host/native-runner.js'), 'utf8')
        .replace('__NATIVE_REQUEST__', JSON.stringify({ sessionId, url }))
      writeFileSync(resolve(output, 'run-native.js'), script)
      console.log(`原生契约测试等待 Playwright MCP 打开：${url}`)
    },
    async close() {},
  }),
}

export default defineConfig({
  plugins: [unicodeData(), isolationPlugin(), acgcoreWasm(), {
    name: 'native-contract-report',
    configureServer(server) {
      server.middlewares.use('/__native-summary', (_request, response) => {
        response.setHeader('Content-Type', 'application/json')
        response.statusCode = reportJson ? 200 : 202
        response.end(reportJson ?? '{"pending":true}')
        if (reportJson) reportRead?.()
      })
    },
  }],
  test: {
    name: 'native',
    include: ['test/contract/**/*.test.ts'],
    fileParallelism: false,
    api: { host: '127.0.0.1', port: 5187, strictPort: true },
    reporters: ['default', ['json', { outputFile: resolve(output, 'result.json') }], {
      async onTestRunEnd(modules, unhandledErrors, reason) {
        const tests = modules.flatMap(module => [...module.children.allTests()].map(test => ({
          file: module.relativeModuleId, name: test.fullName, result: test.result(),
        })))
        reportJson = JSON.stringify({
          sessionId: currentSession, reason, unhandledErrors,
          files: modules.map(module => ({ file: module.relativeModuleId, state: module.state(), errors: module.errors() })),
          tests,
          passed: reason === 'passed' && unhandledErrors.length === 0 && modules.every(module => module.ok())
            // 明确跳过单独统计；未完成、失败或全套未执行都不能被记成通过。
            && tests.some(test => test.result.state === 'passed')
            && tests.every(test => test.result.state === 'passed' || test.result.state === 'skipped'),
        })
        writeFileSync(resolve(output, 'summary.json'), reportJson)
        // 等 MCP 取走报告再退出服务器；即使测试失败或连接中断，也最多等待十秒。
        await new Promise<void>(resolve => {
          const timeout = setTimeout(resolve, 10000)
          reportRead = () => { clearTimeout(timeout); resolve() }
        })
      },
    }],
    browser: {
      enabled: true,
      headless: true,
      provider,
      instances: [{ browser: 'chromium' }],
      screenshotFailures: false,
      commands: {
        // Vitest 已在页面内设置测试 iframe 的尺寸。此纯契约套件不操纵原生窗口大小。
        __vitest_viewport() {},
      },
    },
  },
})
