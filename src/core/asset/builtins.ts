// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Asset 的内置条目（设计文稿 §19.3、附录 D Q35／Q56／Q57，doc-v1.45.0）：
// 精确路径解析器 exact（含字符串变体）、经 Kernel 读包的 pack 获取器、bytes／text／json 三个解码器、
// 预算与缓存的 builtin 条目。依赖浏览器的 image／font／audio 解码器见 media.ts。
import { DECODED_ASSET_BYTES } from '../../shared/pack-source'
import { variantPath, type BudgetPolicy, type CachePolicy, type Decoder, type Fetcher, type Resolver } from './pipeline'

/** ① 精确路径匹配（Q35）：每个提供该路径的资源包是一个候选，后挂者在前；字符串变体的文件排在原文件之前（Q57）。 */
export const exactResolver: Resolver = {
  resolve: (q) => {
    const at = (path: string) => q.layers.filter((l) => l.has(path)).map((l) => ({ scheme: 'pack', unit: l.unit, version: l.version, path }))
    const variant = typeof q.variant === 'string' ? variantPath(q.vpath, q.variant) : undefined
    return variant ? [...at(variant), ...at(q.vpath)] : at(q.vpath)
  },
  list: (prefix, layers) => layers.flatMap((l) => l.files().filter((p) => p.startsWith(prefix))),
}

interface UnitFiles {
  read(unitId: string, path: string): Promise<Uint8Array>
}

/**
 * ② pack:（§19.3「包读取归 Kernel」）：经 kernel:unit-files 读取，Kernel 每次读取复核 sha256。
 * 候选来源记下的版本与当前装载的不一致即拒绝，免得新内容挂在旧缓存键下（§19.6 静默错位）。
 */
export function packFetcher(files: () => UnitFiles | undefined, versionOf: (unitId: string) => string | undefined): Fetcher {
  return {
    async fetch(source) {
      if (versionOf(source.unit) !== source.version) throw new Error(`资源包 ${source.unit} 已不是 ${source.version}`)
      const service = files()
      if (!service) throw new Error('kernel:unit-files 不可用')
      return service.read(source.unit, source.path)
    },
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

/** ④ 内置解码器：按交付形态同名登记。 */
export const BUILTIN_DECODERS: Readonly<Record<'bytes' | 'text' | 'json', Decoder>> = {
  bytes: { version: '1', decode: (bytes) => bytes },
  text: { version: '1', decode: (bytes) => utf8.decode(bytes) },
  json: { version: '1', decode: (bytes) => JSON.parse(utf8.decode(bytes)) as unknown },
}

const MiB = 1024 * 1024
/** Q56：单文件 ≤ 256 MiB、解码后单个资源 ≤ 512 MiB；缓存空闲总量 ≤ 512 MiB。 */
export const BUDGET_FILE_LIMIT = 256 * MiB
export const BUDGET_DECODED_LIMIT = DECODED_ASSET_BYTES
export const CACHE_LIMIT = 512 * MiB

const mib = (n: number) => `${(n / MiB).toFixed(1)} MiB`

/** ③ 预算的 builtin 条目（Q56、Q57）。 */
export const builtinBudget: BudgetPolicy = {
  check: ({ stage, size }) => {
    if (stage === 'file' && size > BUDGET_FILE_LIMIT) return `文件 ${mib(size)}，超过单文件上限 256 MiB`
    if (stage === 'decoded' && size > BUDGET_DECODED_LIMIT) return `解码后 ${mib(size)}，超过单个资源上限 512 MiB`
    return undefined
  },
}

/** ⑤ 缓存的 builtin 条目（Q56、Q57）：引用归零后按最近最少使用保留；单条超过上限不保留，空闲总量超限从最久未用的丢起。 */
export const builtinCache: CachePolicy = {
  retain: ({ size }) => size <= CACHE_LIMIT,
  evict: (idle) => {
    let total = idle.reduce((n, e) => n + e.size, 0)
    const drop: string[] = []
    for (const e of idle) {
      if (total <= CACHE_LIMIT) break
      drop.push(e.key)
      total -= e.size
    }
    return drop
  },
}
