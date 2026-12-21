// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网页发布构建（设计文稿附录 D Q83）：release 渠道，须给出外壳源与信任页源，输出到 dist/。
// 用法：pnpm run build:web -- --shell-origin=https://… --trust-origin=https://…
// （也可用环境变量 ADV_WEB_SHELL_ORIGIN、ADV_WEB_TRUST_ORIGIN）。没给或不合格即拒绝构建。
import { build } from 'vite'

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const profile = arg('profile')
if (profile) process.env.ADV_DISTRIBUTION_PROFILE = profile
process.env.ADV_BUILD_TARGET = 'runtime'
process.env.ADV_BUILD_HOST = 'web'
process.env.ADV_WEB_PAGES = process.argv.includes('--pages') ? '1' : '0'
process.env.ADV_WEB_SHELL_ORIGIN = arg('shell-origin') ?? process.env.ADV_WEB_SHELL_ORIGIN ?? ''
process.env.ADV_WEB_TRUST_ORIGIN = arg('trust-origin') ?? process.env.ADV_WEB_TRUST_ORIGIN ?? ''
await build({ mode: 'release', configLoader: 'bundle' })
