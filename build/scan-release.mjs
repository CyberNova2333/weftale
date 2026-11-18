// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 发布产物扫描（设计文稿 TBD 3 C4 ①②、§15.8「发布产物中检出 dev 挂载符号 → 构建期失败」）。
// release 二进制与 dist/ 中检出任一调试标记即失败。构建插件扫 dist；release 二进制构建后用命令行扫：
//   node build/scan-release.mjs <文件或目录>...
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 调试标记：前端 dev 挂载标记（src/host/tauri/debug-report.ts）与 Rust 调试路由标记（src-tauri/src/debug.rs）。 */
export const MARKERS = ['__ADV_DEV_ONLY_MOUNT__', 'ADV-DEBUG-ROUTE-MARKER']

/** 按字节查找（标记均为 ASCII，latin1 解码逐字节保真）。 */
export function findMarkers(bytes) {
  const text = Buffer.from(bytes).toString('latin1')
  return MARKERS.filter((m) => text.includes(m))
}

export function scanPaths(paths) {
  const hits = []
  const visit = (p) => {
    if (statSync(p).isDirectory()) {
      for (const name of readdirSync(p)) visit(join(p, name))
    } else {
      const found = findMarkers(readFileSync(p))
      if (found.length) hits.push({ file: p, markers: found })
    }
  }
  for (const p of paths) visit(p)
  return hits
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const targets = process.argv.slice(2)
  if (targets.length === 0) {
    console.error('用法：node build/scan-release.mjs <文件或目录>...')
    process.exit(2)
  }
  const hits = scanPaths(targets)
  for (const h of hits) console.error(`检出调试标记 ${h.markers.join('、')}：${h.file}`)
  if (hits.length) process.exit(1)
  console.log('未检出调试标记')
}
