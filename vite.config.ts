import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import { unicodeData } from './build/unicode-plugin'

// 契约测试「两端各跑一遍」（设计文稿 §22.3 R6）：
// node 项目跑单元测试与契约测试；web 项目在系统 Edge 里再跑一遍契约测试（不另装浏览器）。
export default defineConfig({
  plugins: [unicodeData()],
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
})
