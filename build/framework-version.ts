// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 沿用现有应用版本，并在构建前拒绝 Cargo/Tauri 漂移（§15.3，P2）。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isFrameworkVersion } from '../src/shared/framework-version.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const FRAMEWORK_VERSION_FILES = ['src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml'] as const

// 此处只读取本项目 [package] 中唯一的单行字面量 version；继承、重复或其他写法不能猜值。
export function cargoPackageVersion(source: string): string {
  let inPackage = false
  let packageCount = 0
  const versions: string[] = []
  for (const line of source.split(/\r?\n/)) {
    const text = line.trim()
    if (!text || text.startsWith('#')) continue
    if (text.startsWith('[')) {
      inPackage = /^\[package\]\s*(?:#.*)?$/.test(text)
      if (inPackage) packageCount++
      continue
    }
    if (!inPackage) continue
    if (text.includes('"""') || text.includes("'''")) throw new Error('Cargo package 版本读取不支持多行字符串')
    if (!/^(?:version|"version"|'version')(?:\s|=|\.)/.test(text)) continue
    const value = /^version\s*=\s*"([0-9A-Za-z.+-]+)"\s*(?:#.*)?$/.exec(text)?.[1]
    if (!isFrameworkVersion(value)) throw new Error('Cargo package version 必须是单行严格 SemVer 字面量')
    versions.push(value)
  }
  if (packageCount !== 1 || versions.length !== 1) throw new Error('Cargo package 必须声明唯一的发行版本')
  return versions[0]!
}

export function readFrameworkVersion(root = ROOT): string {
  const config: unknown = JSON.parse(readFileSync(resolve(root, FRAMEWORK_VERSION_FILES[0]), 'utf8'))
  const version = config !== null && typeof config === 'object' && !Array.isArray(config)
    ? (config as Record<string, unknown>).version : undefined
  if (!isFrameworkVersion(version)) throw new Error('Tauri version 缺失或不符合严格 SemVer')
  const cargo = cargoPackageVersion(readFileSync(resolve(root, FRAMEWORK_VERSION_FILES[1]), 'utf8'))
  if (version !== cargo) throw new Error('Tauri version 与 Cargo package version 不一致：拒绝构建')
  return version
}
