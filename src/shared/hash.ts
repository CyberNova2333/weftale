// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// SHA-256（设计文稿 TBD 4：哈希算法为 SHA-256）。
// 对外一律写作 `sha256:<64 位小写十六进制>`，与 RPM 的 entryHash、manifestHash 同一写法。

import { toBytes, toHex, type BytesLike } from './bytes.ts'

export type TaggedHash = `sha256:${string}`

const TAGGED = /^sha256:[0-9a-f]{64}$/

export async function sha256Bytes(data: BytesLike): Promise<Uint8Array> {
  const bytes = toBytes(data)
  // 复制一份，避免把 SharedArrayBuffer 或偏移视图直接交给 digest
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice())
  return new Uint8Array(digest)
}

export async function sha256(data: BytesLike): Promise<TaggedHash> {
  return `sha256:${toHex(await sha256Bytes(data))}`
}

export function isTaggedHash(value: unknown): value is TaggedHash {
  return typeof value === 'string' && TAGGED.test(value)
}
