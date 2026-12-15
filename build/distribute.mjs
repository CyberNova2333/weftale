// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 按发行配置（Distribution Profile）构建静态裁剪后的成品发行产物：
//   pnpm run build:dist -- --profile=path/to/distribution.profile.json [--host=web --shell-origin=https://... --trust-origin=https://...]
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'vite'

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)

const profileArg = arg('profile') ?? process.env.ADV_DISTRIBUTION_PROFILE
if (!profileArg) {
  console.error('用法：pnpm run build:dist -- --profile=<发行配置文件> [--host=web --shell-origin=https://... --trust-origin=https://...]')
  process.exit(2)
}

const profilePath = resolve(profileArg)
if (!existsSync(profilePath)) {
  console.error(`发行配置文件不存在：${profilePath}`)
  process.exit(1)
}

let raw
try {
  raw = JSON.parse(readFileSync(profilePath, 'utf8'))
} catch (e) {
  console.error(`解析发行配置 JSON 失败：${e instanceof Error ? e.message : String(e)}`)
  process.exit(1)
}

const buildMode = raw?.buildMode
if (buildMode !== 'release' && buildMode !== 'debug') {
  console.error(`发行配置 buildMode 无效：${String(buildMode)}（只能为 release 或 debug）`)
  process.exit(1)
}

const host = arg('host') ?? process.env.ADV_BUILD_HOST ?? ''
if (host === 'web') {
  process.env.ADV_BUILD_HOST = 'web'
  process.env.ADV_WEB_PAGES = process.argv.includes('--pages') ? '1' : '0'
  process.env.ADV_WEB_SHELL_ORIGIN = arg('shell-origin') ?? process.env.ADV_WEB_SHELL_ORIGIN ?? ''
  process.env.ADV_WEB_TRUST_ORIGIN = arg('trust-origin') ?? process.env.ADV_WEB_TRUST_ORIGIN ?? ''
} else if (host) {
  console.error(`不支持的 --host 参数：${host}（留空构建本地宿主产物，或设为 web）`)
  process.exit(2)
}

process.env.ADV_BUILD_TARGET = 'runtime'
process.env.ADV_DISTRIBUTION_PROFILE = profilePath
await build({ mode: buildMode, configLoader: 'bundle' })
