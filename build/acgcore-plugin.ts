// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 构建期编译 acgcore 到 wasm32（设计文稿 §19.8 S1、§10.4 ③、附录 D Q52）：
// 以虚拟模块 `virtual:acgcore-wasm` 交出 Base64 文本，由 Translate 在隔离环境中实例化；主页面从不编译它。
// 离线构建：依赖只取锁文件与本机缓存，不下载新 crate；需已安装 wasm32-unknown-unknown 目标。
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

const VIRTUAL_ID = 'virtual:acgcore-wasm'
const RESOLVED_ID = '\0' + VIRTUAL_ID
const CRATE = fileURLToPath(new URL('../acgcore/', import.meta.url))
const WASM = resolve(CRATE, 'target/wasm32-unknown-unknown/release/acgcore.wasm')

export function buildAcgcore(): Uint8Array {
  try {
    execFileSync('cargo', ['build', '--offline', '--release', '--target', 'wasm32-unknown-unknown', '--manifest-path', resolve(CRATE, 'Cargo.toml')], {
      stdio: ['ignore', 'ignore', 'pipe'],
    })
  } catch (error) {
    const detail = (error as { stderr?: Buffer }).stderr?.toString('utf8').trim() ?? String(error)
    throw new Error(`acgcore 编译到 wasm32 失败（需已安装 wasm32-unknown-unknown 目标）：\n${detail}`)
  }
  return new Uint8Array(readFileSync(WASM))
}

export function acgcoreWasm(): Plugin {
  let cached: string | undefined
  return {
    name: 'adv-acgcore-wasm',
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined
    },
    load(id) {
      if (id !== RESOLVED_ID) return undefined
      for (const name of readdirSync(resolve(CRATE, 'src'))) this.addWatchFile(resolve(CRATE, 'src', name))
      this.addWatchFile(resolve(CRATE, 'Cargo.toml'))
      cached ??= Buffer.from(buildAcgcore()).toString('base64')
      return `export default ${JSON.stringify(cached)}\n`
    },
    watchChange(id) {
      if (id.startsWith(CRATE)) cached = undefined
    },
  }
}
