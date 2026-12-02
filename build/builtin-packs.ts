// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置包（设计文稿 PK2、A2、附录 D Q42）：仓库 builtin/ 下每个子目录是一个单元（pack.json + data/ 或 assets/）。
// 构建期按与装载器相同的算法计算归档 hash（全部文件「路径 → sha256」表 JCS 后的 SHA-256，TBD 17），
// 登记进 RPM 的 builtinPacks 并随产物输出为 builtin/<id>.json；内置包只能是数据包或资源包。
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { canonicalize } from '../src/shared/jcs.ts'
import { parseManifest } from '../src/core/kernel/manifest.ts'

export interface BuiltinPack {
  id: string
  archiveHash: `sha256:${string}`
  files: Record<string, Uint8Array>
}

const sha256 = (data: Uint8Array | string) => `sha256:${createHash('sha256').update(data).digest('hex')}` as const

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

export function readBuiltinPacks(root: string): BuiltinPack[] {
  if (!existsSync(root)) return []
  const out: BuiltinPack[] = []
  for (const dirName of readdirSync(root).sort()) {
    const dir = join(root, dirName)
    if (!statSync(dir).isDirectory()) continue
    const files: Record<string, Uint8Array> = {}
    for (const file of walk(dir)) files[relative(dir, file).split(sep).join('/')] = new Uint8Array(readFileSync(file))
    if (!files['pack.json']) throw new Error(`内置包 ${dirName} 缺少 pack.json`)
    const parsed = parseManifest(JSON.parse(new TextDecoder().decode(files['pack.json'])))
    if (!parsed.ok) throw new Error(`内置包 ${dirName} 的清单不合格：${parsed.detail}`)
    const m = parsed.manifest
    if (m.kind !== 'datapack' && m.kind !== 'resourcepack') throw new Error(`内置包只能是数据包或资源包：${dirName}`)
    if (m.id !== dirName) throw new Error(`内置包目录名须与稳定 ID 一致：${dirName} ≠ ${m.id}`)
    const table = Object.fromEntries(Object.entries(files).map(([p, bytes]) => [p, sha256(bytes)]))
    const content = Object.keys(table).filter((p) => p !== 'pack.json' && p !== 'signature.json')
    if (content.length !== Object.keys(m.files).length || content.some((p) => m.files[p] !== table[p])) {
      throw new Error(`内置包 ${dirName} 的 files 与实际文件不符`)
    }
    out.push({ id: m.id, archiveHash: sha256(canonicalize(table)), files })
  }
  return out
}

/** 产物里的内置包文件：{ files: { 路径: Base64 } }，boot 以 builtin 形态交给装载器。 */
export function builtinPackJson(pack: BuiltinPack): string {
  return JSON.stringify({ files: Object.fromEntries(Object.entries(pack.files).map(([p, b]) => [p, Buffer.from(b).toString('base64')])) })
}
