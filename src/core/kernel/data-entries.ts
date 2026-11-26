// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 数据包 data/ 布局与条目文件（设计文稿 TBD 7，doc-v1.17.0）。
//   data/<域>/<registry 名>/<ns>/<局部名>.json → registry「<域>:<registry 名>」中的条目「<ns>:<局部名>」
//   条目文件：{ "value": …, "strategy"?: { "<JSON Pointer>": "replace｜merge｜append" }, "policy"?: "closed｜public" }
import { utf8Decode } from '../../shared/bytes'
import type { EntryPolicy, LayerEntry, Strategy } from '../../shared/registry'

import { RESERVED_NAMESPACES } from '../../shared/pack-identity'
export { RESERVED_NAMESPACES } from '../../shared/pack-identity'

export interface DataWrite {
  registry: string
  entry: LayerEntry
  reservedNs: boolean
}

const PATH = /^data\/([a-z][a-z0-9]*)\/([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\/([a-z0-9][a-z0-9_.-]{0,63})\/(.+)\.json$/
const STRATEGIES: readonly string[] = ['replace', 'merge', 'append']

/** 解析一个 data/ 文件；不合布局或形状即返回错误说明（装载器以 LOADER_MANIFEST_INVALID 拒绝）。 */
export function parseDataFile(path: string, bytes: Uint8Array): DataWrite | string {
  const m = PATH.exec(path)
  if (!m) return `data/ 下的路径不符合 data/<域>/<registry 名>/<ns>/<局部名>.json：${path}`
  const [, domain, name, ns, local] = m as unknown as [string, string, string, string, string]
  if (local.split('/').some((seg) => seg === '' || seg.startsWith('.'))) return `条目局部名不合法：${path}`
  let raw: unknown
  try {
    raw = JSON.parse(utf8Decode(bytes))
  } catch {
    return `条目文件不是合法的 UTF-8 JSON：${path}`
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return `条目文件须为对象：${path}`
  const r = raw as Record<string, unknown>
  if (!('value' in r)) return `条目文件缺少 value：${path}`
  if (Object.keys(r).some((k) => !['value', 'strategy', 'policy'].includes(k))) return `条目文件含未知字段：${path}`
  const entry: LayerEntry = { id: `${ns}:${local}`, value: r.value }
  if (r.strategy !== undefined) {
    if (typeof r.strategy !== 'object' || r.strategy === null || Array.isArray(r.strategy)) return `strategy 须为对象：${path}`
    const s = r.strategy as Record<string, unknown>
    if (!Object.values(s).every((v) => STRATEGIES.includes(v as string))) return `strategy 只取 replace／merge／append：${path}`
    entry.strategy = s as Record<string, Strategy>
  }
  if (r.policy !== undefined) {
    if (r.policy !== 'closed' && r.policy !== 'public') return `数据条目的 policy 只取 closed／public：${path}`
    entry.policy = r.policy as EntryPolicy
  }
  return { registry: `${domain}:${name}`, entry, reservedNs: RESERVED_NAMESPACES.includes(ns) }
}
