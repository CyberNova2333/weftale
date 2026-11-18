// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 隔离 codec 代理条目的形状（设计文稿附录 D Q48／Q52，doc-v1.36.0）：
// 装载器以该单元身份登记进 translate:codec@1，Translate 只经此调用，二者不互相 import（L2、L3）。
import type { JsonValue } from './jcs'

export interface CodecBudget {
  milliseconds: number
  inputBytes: number
  outputBytes: number
}

const MINUTE = 60 * 1000
const GIB = 1024 * 1024 * 1024
/** 翻译作业的默认预算（Q34）与重试时可调到的上限（Q52：墙钟 30–240 分钟、输入与输出各 1–8 GiB）。 */
export const TRANSLATE_DEFAULT_BUDGET: Readonly<CodecBudget> = Object.freeze({ milliseconds: 30 * MINUTE, inputBytes: GIB, outputBytes: GIB })
export const TRANSLATE_MAX_BUDGET: Readonly<CodecBudget> = Object.freeze({ milliseconds: 240 * MINUTE, inputBytes: 8 * GIB, outputBytes: 8 * GIB })

/** 交给 codec 的 options（Q48 字段形状）；read 由 Worker 内置桥提供，不在此出现。 */
export interface CodecRequest {
  path: string
  format: string
  rule: JsonValue
  files: Array<{ path: string; size: number }>
}

/** 框架整理后的产物：每个包的完整文件表（含生成的 pack.json），可直接交给写出器。 */
export interface CodecOutput {
  packs: Array<{ manifest: Record<string, JsonValue>; files: Array<{ path: string; bytes: Uint8Array<ArrayBuffer> }> }>
}

export interface CodecProxy {
  readonly unit: Readonly<{ id: string; version: string }>
  /** 清单声明的格式名（Q52）。 */
  readonly formats: readonly string[]
  /** 该单元已获准的能力；Translate 据此判断能否代它读取某类来源（方案 B）。 */
  readonly caps: readonly string[]
  /** 每次起一个新的隔离环境；read 由主 realm 代该单元读取本次获准输入（stage 区分剧本解析与原样复制）。 */
  run(request: CodecRequest, read: (path: string, stage: 'decode' | 'copy') => Promise<Uint8Array>, options?: { budget?: CodecBudget; signal?: AbortSignal }): Promise<CodecOutput>
}

/** 隔离执行失败的分类（与 Kernel 的 IsolationError 同形，供 Translate 按字段识别）。 */
export interface CodecFailure {
  name: 'IsolationError'
  reason: 'budget' | 'unavailable' | 'worker' | 'invalid'
  message: string
  exceeded?: { metric: keyof CodecBudget; used: number }
}
