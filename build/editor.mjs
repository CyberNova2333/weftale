// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// editor 构建目标（设计文稿附录 D Q49／Q54）：入口 editor.html，输出到 dist-editor/，RPM 的根插件集合含 Author。
// 用法：pnpm run build:editor（debug 渠道）；加 --release 为 release 渠道（要求与运行时产物相同的发布条件）。
import { build } from 'vite'

process.env.ADV_BUILD_TARGET = 'editor'
await build({ mode: process.argv.includes('--release') ? 'release' : 'debug', configLoader: 'bundle' })
