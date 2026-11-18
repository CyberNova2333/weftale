// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 隔离 codec 的代理条目（设计文稿附录 D Q48／Q52，doc-v1.36.0）。
// 入口字节只作 Worker 源码，主 realm 从不执行；每次 run 起一个新的隔离环境，结束即销毁。
import type { CodecProxy } from '../../shared/codec-types'
import { runIsolatedCodec } from './isolated-codec'

export function createCodecProxy(init: {
  unit: { id: string; version: string }
  formats: readonly string[]
  caps: readonly string[]
  source: string
}): CodecProxy {
  const formats = Object.freeze([...init.formats])
  return Object.freeze({
    unit: Object.freeze({ id: init.unit.id, version: init.unit.version }),
    formats,
    caps: Object.freeze([...init.caps]),
    run: (request, read, options = {}) => runIsolatedCodec({
      source: init.source, formats, options: request, read,
      ...(options.budget ? { budget: options.budget } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    }),
  } satisfies CodecProxy)
}
