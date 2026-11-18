// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 两端宿主声明的能力（设计文稿 TBD 10、附录 D Q52，doc-v1.36.0）。
// Phase 1 只为隔离翻译器服务：caps:raw-bytes 是 T3 字节通道，caps:fs-read 只表示「由框架代该单元读取用户本次选定的本地输入」；
// 两者都不向单元交出能力对象。网络输入随后续阶段，caps:net-fetch 暂声明不可用。
import type { CapDescriptor } from '../../shared/guard-types'

export const HOST_CAPABILITIES: readonly CapDescriptor[] = Object.freeze([
  Object.freeze({ name: 'caps:raw-bytes', sensitivity: 'T3', available: true } as const),
  Object.freeze({ name: 'caps:fs-read', sensitivity: 'T2', available: true, isolatedOnly: true } as const),
  Object.freeze({ name: 'caps:net-fetch', sensitivity: 'T2', available: false } as const),
])
