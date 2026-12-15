// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { defineConfig } from 'vitest/config'
import { isIP } from 'node:net'
import { playwright } from '@vitest/browser-playwright'
import { noticeReport, runtimeNotices } from './build/runtime-notices.ts'
import { unicodeData } from './build/unicode-plugin.ts'
import { rpmPlugin } from './build/rpm-plugin.ts'
import { offlinePlugin } from './build/offline-plugin.ts'
import { isolationPlugin } from './build/isolation-plugin.ts'
import { acgcoreWasm } from './build/acgcore-plugin.ts'
import { parseWebOrigins, shellCsp, trustCsp, type WebOrigins } from './build/web-origins.ts'
import { loadDistributionProfile } from './build/distribution-profile.ts'

// 开发期的两个源（设计文稿 TBD 16 I1：开发服务器的第二个端口作信任页的独立源）。生产子域仍待定。
export const DEV_SHELL_ORIGIN = 'http://localhost:5173'
export const DEV_TRUST_ORIGIN = 'http://localhost:5174'

// 开发与预览服务器的 CSP：与 Tauri 一样不放行 unsafe-eval，使 eval／new Function 可被观测留痕（§15.8）。
// 网页发布构建（pnpm run build:web）按给出的两个源另行生成 web-shell.csp／web-trust.csp，由托管方下发（附录 D Q83）。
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
const requested = process.env.ADV_TEST_BROWSER
if (requested !== undefined && !(BROWSERS as readonly string[]).includes(requested)) throw new Error(`ADV_TEST_BROWSER 只能取 ${BROWSERS.join('／')}：${requested}`)
const testBrowser = requested as (typeof BROWSERS)[number] | undefined
// ADV_TEST_HOST：web 项目的测试服务改绑到该地址。WSL 镜像网络模式下进程连不上自己的 127.0.0.1，改用 127.0.0.2 即可
const testHost = process.env.ADV_TEST_HOST
const loopbackHost = (host: string) => host === 'localhost' || host === '::1' || host === '[::1]' || (isIP(host) === 4 && host.split('.')[0] === '127')
if (testHost !== undefined && !loopbackHost(testHost)) throw new Error('ADV_TEST_HOST 只能取 localhost 或回环地址')
// ADV_TEST_PORT：只覆盖 web 项目的独立监听端口，供默认端口不可用的本机环境使用。
const testPortText = process.env.ADV_TEST_PORT
const testPort = testPortText === undefined ? undefined : Number(testPortText)
if (testPort !== undefined && (!Number.isInteger(testPort) || testPort < 1 || testPort > 65_535)) throw new Error('ADV_TEST_PORT 须为 1–65535 的整数')

/** 网页发布构建输出外壳页与信任页的 CSP，由托管方作为响应头下发（与隔离页的 codec-sandbox.csp 同一做法）。 */
function webCspFiles(origins: WebOrigins) {
  return {
    name: 'adv-web-csp',
    generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): void }) {
      this.emitFile({ type: 'asset', fileName: 'web-shell.csp', source: shellCsp(origins) })
      this.emitFile({ type: 'asset', fileName: 'web-trust.csp', source: trustCsp(origins) })
      if (process.env.ADV_WEB_PAGES === '1') this.emitFile({ type: 'asset', fileName: 'pages-build.json', source: JSON.stringify({ origins, target: process.env.ADV_BUILD_TARGET === 'editor' ? 'editor' : 'runtime' }) })
    },
  }
}

export default defineConfig(({ mode }) => {
  const isTest = mode === 'test'
  // buildChannel 由构建命令的 mode 决定、经 define 编译期注入（TBD 1）；release 以外一律是 debug
  const channel = mode === 'release' ? 'release' : 'debug'
  // 构建目标由 build/editor.mjs、build/dev.mjs --editor 经环境变量交入（附录 D Q54）；缺省为游戏运行时
  const target = process.env.ADV_BUILD_TARGET === 'editor' ? 'editor' : 'runtime'
  // 网页发布构建须显式给出两个源（附录 D Q83），没给即在这里拒绝构建；其余 release 构建（给 Tauri 用）不写任何网页源，
  // 被当作网页部署时启动即明确拒绝；开发、测试与 debug 构建照旧用 localhost
  const web: WebOrigins | undefined = channel === 'release' && process.env.ADV_BUILD_HOST === 'web'
    ? parseWebOrigins(process.env.ADV_WEB_SHELL_ORIGIN, process.env.ADV_WEB_TRUST_ORIGIN) : undefined
  const origins = web ?? (channel === 'release' ? { shell: '', trust: '' } : { shell: DEV_SHELL_ORIGIN, trust: DEV_TRUST_ORIGIN })
  const pages = web !== undefined && process.env.ADV_WEB_PAGES === '1'
  const resolvedProfile = isTest
    ? undefined
    : loadDistributionProfile(process.env.ADV_DISTRIBUTION_PROFILE, channel, target, pages)
  return {
    // 网页发布用相对基址，可部署到子路径（Q83）
    ...(web ? { base: './' } : {}),
    build: { manifest: pages, license: { fileName: noticeReport } },
    plugins: [runtimeNotices(), unicodeData(), isolationPlugin(), acgcoreWasm(), ...(isTest ? [] : [rpmPlugin(channel, target, resolvedProfile)]), ...(web ? [webCspFiles(web), ...(target === 'runtime' ? [offlinePlugin(web)] : [])] : [])],
    define: isTest ? {} : {
      __ADV_EDITOR__: JSON.stringify(target === 'editor'),
      __ADV_WEB_PAGES__: JSON.stringify(pages),
      __ADV_SHELL_ORIGIN__: JSON.stringify(origins.shell),
      __ADV_TRUST_ORIGIN__: JSON.stringify(origins.trust),
      __ADV_TRUST_PAGE__: JSON.stringify(origins.trust ? `${origins.trust}/trust.html` : ''),
      ...(resolvedProfile ? {
        __ADV_PROFILE_SHELL_MODE__: JSON.stringify(resolvedProfile.profile.shellMode),
        __ADV_PROFILE_MODS__: JSON.stringify(resolvedProfile.profile.capabilities.mods),
        __ADV_PROFILE_SHOP_MODE__: JSON.stringify(resolvedProfile.profile.capabilities.extensionShop.mode),
        __ADV_PROFILE_SKINS__: JSON.stringify(resolvedProfile.profile.capabilities.skins),
        __ADV_PROFILE_ONLINE__: JSON.stringify(resolvedProfile.profile.capabilities.online),
        __ADV_PROFILE_CLOUD_SAVE__: JSON.stringify(resolvedProfile.profile.capabilities.cloudSave),
        __ADV_PROFILE_TRANSLATION__: JSON.stringify(resolvedProfile.profile.capabilities.translation),
        __ADV_PROFILE_ALLOW_LEGACY_ED25519__: JSON.stringify(resolvedProfile.profile.signing.allowLegacyEd25519VerifyOnly),
      } : {}),
    },
    // 测试模式不加 CSP：Vitest 浏览器页自身依赖内联脚本
    server: { port: 5173, strictPort: true, headers: isTest ? {} : { 'Content-Security-Policy': WEB_CSP } },
    preview: { port: 5173, strictPort: true, headers: { 'Content-Security-Policy': WEB_CSP } },
    // 契约测试「两端各跑一遍」（§22.3 R6）：node 项目跑单元测试与契约测试；web 项目在系统 Edge 里再跑一遍契约测试。
    // ADV_TEST_BROWSER=webkit／chromium／firefox 时改用 Playwright 自带的该浏览器（WSL 等没有系统 Edge 的环境），不设即系统 Edge。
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
            // 127.0.0.2 同属本机回环，不对外暴露：写入与执行照常打开（vitest 对 localhost／127.0.0.1 以外的地址默认关闭）
            ...(testHost || testPort ? { api: {
              ...(testHost ? { host: testHost, allowWrite: true, allowExec: true } : {}),
              ...(testPort ? { port: testPort } : {}),
            } } : {}),
          },
        },
      ],
    },
  }
})
