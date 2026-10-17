import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import { unicodeData } from './build/unicode-plugin'
import { rpmPlugin } from './build/rpm-plugin'
import { isolationPlugin } from './build/isolation-plugin'
import { acgcoreWasm } from './build/acgcore-plugin'

// 开发期的两个源（设计文稿 TBD 16 I1：开发服务器的第二个端口作信任页的独立源）。生产子域仍待定。
export const DEV_SHELL_ORIGIN = 'http://localhost:5173'
export const DEV_TRUST_ORIGIN = 'http://localhost:5174'

// 开发与预览服务器的 CSP：与 Tauri 一样不放行 unsafe-eval，使 eval／new Function 可被观测留痕（§15.8）。
// 网页正式部署须由托管方下发同等响应头（生产子域待 TBD 16）。
const WEB_CSP = [
  "default-src 'self'",
  "script-src 'self' blob:",
  `connect-src 'self' ws://localhost:5173 ws://localhost:5174`,
  `frame-src 'self' ${DEV_TRUST_ORIGIN}`,
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
].join('; ')

const BROWSERS = ['webkit', 'chromium', 'firefox'] as const
const requested = process.env.MR_TEST_BROWSER
if (requested !== undefined && !(BROWSERS as readonly string[]).includes(requested)) throw new Error(`MR_TEST_BROWSER 只能取 ${BROWSERS.join('／')}：${requested}`)
const testBrowser = requested as (typeof BROWSERS)[number] | undefined

export default defineConfig(({ mode }) => {
  const isTest = mode === 'test'
  // buildChannel 由构建命令的 mode 决定、经 define 编译期注入（TBD 1）；release 以外一律是 debug
  const channel = mode === 'release' ? 'release' : 'debug'
  // 构建目标由 build/editor.mjs、build/dev.mjs --editor 经环境变量交入（附录 D Q54）；缺省为游戏运行时
  const target = process.env.MR_BUILD_TARGET === 'editor' ? 'editor' : 'runtime'
  return {
    plugins: [unicodeData(), isolationPlugin(), acgcoreWasm(), ...(isTest ? [] : [rpmPlugin(channel, target)])],
    define: isTest ? {} : {
      __MR_SHELL_ORIGIN__: JSON.stringify(DEV_SHELL_ORIGIN),
      __MR_TRUST_ORIGIN__: JSON.stringify(DEV_TRUST_ORIGIN),
      __MR_TRUST_PAGE__: JSON.stringify(`${DEV_TRUST_ORIGIN}/trust.html`),
    },
    // 测试模式不加 CSP：Vitest 浏览器页自身依赖内联脚本
    server: { port: 5173, strictPort: true, headers: isTest ? {} : { 'Content-Security-Policy': WEB_CSP } },
    preview: { port: 5173, strictPort: true, headers: { 'Content-Security-Policy': WEB_CSP } },
    // 契约测试「两端各跑一遍」（§22.3 R6）：node 项目跑单元测试与契约测试；web 项目在系统 Edge 里再跑一遍契约测试。
    // MR_TEST_BROWSER=webkit／chromium／firefox 时改用 Playwright 自带的该浏览器（WSL 等没有系统 Edge 的环境），不设即系统 Edge。
    test: {
      projects: [
        {
          extends: true,
          test: {
            name: 'node',
            environment: 'node',
            include: ['test/unit/**/*.test.ts', 'test/contract/**/*.test.ts'],
          },
        },
        {
          extends: true,
          test: {
            name: 'web',
            // 界面测试需要真实 DOM，只在浏览器里跑
            include: ['test/contract/**/*.test.ts', 'test/ui/**/*.test.ts'],
            browser: {
              enabled: true,
              headless: true,
              provider: playwright(testBrowser ? {} : { launchOptions: { channel: 'msedge' } }),
              instances: [{ browser: testBrowser ?? 'chromium' }],
            },
          },
        },
      ],
    },
  }
})
