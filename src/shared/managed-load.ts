// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 受管 ZIP 的执行准入事实与私有宿主绑定（§15.3 商店 P2）。不注册到 Cordis，也不承载商店协议或图事务。
import type { TaggedHash } from './hash'

/** 受管入口在复制前应用的压缩 ZIP 字节上限；解压预算仍由原生包检查执行。 */
export const MANAGED_ZIP_BYTES = 256 * 1024 * 1024

export interface ManagedUnitFact {
  readonly dir: string
  readonly id: string
  readonly version: string
  readonly kind: 'plugin' | 'mod' | 'datapack' | 'resourcepack'
  readonly archiveHash: TaggedHash
  readonly signatureState: 'valid' | 'unsigned'
  readonly fingerprint?: TaggedHash
}

export interface ManagedLoadFacts {
  readonly zipHash: TaggedHash
  readonly zipBytes: number
  readonly units: readonly ManagedUnitFact[]
}

/**
 * 仅由受信协调者交给 boot；协调者须真实核对安全代次、到期、取消及执行互斥。
 * P2 不创建全局锁、不证明用户同意，也不把数据库 CAS 当作执行互斥。
 */
export interface ManagedLoadLease {
  recheck(): Promise<void>
  assertCurrent(): void
}

/** boot 直接装配；许可只能来自同一绑定的私有签发者，P1 结果或 JSON 均不是许可。 */
export interface ManagedLoadBinding {
  authorize(permit: object, facts: ManagedLoadFacts): Promise<ManagedLoadLease>
}
