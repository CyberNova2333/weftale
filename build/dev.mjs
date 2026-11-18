// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 开发服务器：外壳与信任页各占一个端口，形成两个独立源（设计文稿 TBD 16 I1）。
// 用法：pnpm run dev（debug 渠道；开发服务器即 debug 渠道产物，A5）；pnpm run dev:editor 以 editor 目标启动（RPM 含 Author，附录 D Q54）
import { createServer } from 'vite'

const editor = process.argv.includes('--editor')
if (editor) process.env.ADV_BUILD_TARGET = 'editor'

const shell = await createServer({ mode: 'debug', server: { port: 5173, strictPort: true } })
const trust = await createServer({ mode: 'debug', server: { port: 5174, strictPort: true } })
await shell.listen()
await trust.listen()
console.log(editor ? '编辑器：http://localhost:5173/editor.html   信任页源：http://localhost:5174/' : '外壳：http://localhost:5173/   信任页源：http://localhost:5174/')
