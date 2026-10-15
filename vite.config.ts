import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import { unicodeData } from './build/unicode-plugin'
import { rpmPlugin } from './build/rpm-plugin'

// 开发期的两个源（设计文稿 TBD 16 I1：开发服务器的第二个端口作信任页的独立源）。生产子域仍待定。
export const DEV_SHELL_ORIGIN = 'http://localhost:5173'
export const DEV_TRUST_ORIGIN = 'http://localhost:5174'

export default defineConfig(({ mode }) => {
  const isTest = mode === 'test'
  // buildChannel 由构建命令的 mode 决定、经 define 编译期注入（TBD 1）；release 以外一律是 debug
  const channel = mode === 'release' ? 'release' : 'debug'
  return {
    plugins: [unicodeData(), ...(isTest ? [] : [rpmPlugin(channel)])],
    define: isTest ? {} : {
      __MR_SHELL_ORIGIN__: JSON.stringify(DEV_SHELL_ORIGIN),
      __MR_TRUST_ORIGIN__: JSON.stringify(DEV_TRUST_ORIGIN),
      __MR_TRUST_PAGE__: JSON.stringify(`${DEV_TRUST_ORIGIN}/trust.html`),
    },
    server: { port: 5173, strictPort: true },
    preview: { port: 5173, strictPort: true },
    // 契约测试「两端各跑一遍」（§22.3 R6）：node 项目跑单元测试与契约测试；web 项目在系统 Edge 里再跑一遍契约测试。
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
            include: ['test/contract/**/*.test.ts'],
            browser: {
              enabled: true,
              headless: true,
              provider: playwright({ launchOptions: { channel: 'msedge' } }),
              instances: [{ browser: 'chromium' }],
            },
          },
        },
      ],
    },
  }
})
