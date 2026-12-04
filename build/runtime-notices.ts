// SPDX-License-Identifier: AGPL-3.0-only
// 用 Vite 根据实际输出模块生成的名单检查随包告知。升级未附许可文件的 npm 包时重新核对该版本上游。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

export const noticeReport = '.vite/bundled-licenses.json'
const upstreamDigests: Record<string, string> = {
  // https://github.com/cordiverse/cordis/blob/0b96d9fd517b998e44e2209560c9e5f0671ce933/LICENSE
  'cordis@4.0.0-rc.11': 'e9cb8335ea0906251ef0dbc3f3612d7f5bb525f9fbb2b50965c43906652c4117',
  // https://github.com/pixijs/colord/blob/5344fbf77b736f81cd33c21050021bc09bc9dd1d/LICENSE.md
  '@pixi/colord@2.9.6': 'a291da4a4e5f59dc6f1f0c1c8edee42d870bd051733d39ed1bbd99e6ce8586ee',
}

interface BundledPackage { name: string; version: string; text?: string }
const normalize = (text: string) => text.trim().replace(/\r\n/g, '\n')

export function verifyRuntimeNotices(packages: BundledPackage[], catalogue: string) {
  if (!packages.length) throw new Error('构建未报告第三方运行时模块，无法核对随包许可')
  const sections = new Map<string, string>()
  const parts = normalize(catalogue).split(/^===== (.+) =====\n/gm)
  for (let i = 1; i < parts.length; i += 2) {
    const key = parts[i]!
    if (sections.has(key)) throw new Error('第三方许可条目重复：' + key)
    sections.set(key, normalize(parts[i + 1]!))
  }
  for (const pkg of packages) {
    const key = pkg.name + '@' + pkg.version
    const text = sections.get(key)
    if (!text) throw new Error('缺少第三方运行时许可：' + key)
    const matches = pkg.text?.trim()
      ? text === normalize(pkg.text)
      : createHash('sha256').update(text).digest('hex') === upstreamDigests[key]
    if (!matches) throw new Error('随包许可与锁定版本原文不符：' + key)
  }
}

export function runtimeNotices(): Plugin {
  return {
    name: 'weftale-runtime-notices',
    apply: 'build',
    writeBundle(output) {
      const dir = resolve(output.dir!)
      const packages: BundledPackage[] = JSON.parse(readFileSync(resolve(dir, noticeReport), 'utf8'))
      verifyRuntimeNotices(packages, readFileSync(resolve(dir, 'licenses/runtime-dependencies.txt'), 'utf8'))
    },
  }
}
