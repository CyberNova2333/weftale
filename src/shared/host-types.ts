// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 宿主后端 host:backend@1 的条目形状（设计文稿 §22.3 R2／R4、TBD 10）。
// 宿主差异只存在于 src/host/<web|tauri>/ 的实现里；核心层只认这份接口，不判断运行环境。

import type { CapDescriptor } from './guard-types'
import type { DirectorySource } from './pack-source'

/** 产物写出对象（附录 D Q48）：单包提交，不覆盖已有产物；commit 返回可交给装载器的目录来源。 */
export interface PackWriter {
  put(path: string, bytes: Uint8Array): Promise<void>
  commit(): Promise<DirectorySource>
  /** 只清理本次未提交的暂存内容；提交之后调用无效果。 */
  abort(): Promise<void>
}

/** TBD 10 维度二：宿主能力档。 */
export type HostTier = 'web' | 'tauri-desktop' | 'tauri-mobile'

const HOST_TIERS: ReadonlySet<string> = new Set(['web', 'tauri-desktop', 'tauri-mobile'])
export const isHostTier = (value: unknown): value is HostTier => typeof value === 'string' && HOST_TIERS.has(value)

/** 宿主后端实现名格式（与清单 registers 的 IMPL_NAME 规则一致）。 */
const HOST_BACKEND_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const isHostBackendName = (value: unknown): value is string => typeof value === 'string' && HOST_BACKEND_NAME.test(value)

/** 宿主的字体安装（设计文稿附录 D Q83）：网页与 Tauri 由 document.fonts 实现；不支持的宿主不提供。 */
export interface HostFonts {
  add(face: unknown): void
  delete(face: unknown): void
}

export interface HostBackend {
  /** 实现位条目名。 */
  readonly name: string
  readonly tier: HostTier
  /** 界面语言（BCP 47 标签，附录 D Q51、Q83）：网页与 Tauri 取 navigator.language；取不到即 'und'。 */
  language(): string
  /** 字体安装（Q83）；宿主不支持时不提供，Text 即不装章节子集字体。 */
  readonly fonts?: HostFonts
  /** 本宿主提供的能力（含敏感度档与是否可用）。 */
  capabilities(): readonly CapDescriptor[]
  /** 为某个单元构造能力对象；只会对已批准的能力调用。 */
  createCap(name: string, unit: { id: string }): unknown
  /** 建立一个产物暂存区（Q48）；宿主不支持写出时不提供此方法。 */
  createPack?(): Promise<PackWriter>
  /** 将完整 ZIP 发布到本机已保存的包，返回宿主生成的文件名。 */
  storePackZip?(bytes: Uint8Array): Promise<string>
  /** 每次独立求值包内 ESM（§8.9 代价 2 的执行方式：网页 blob:，Tauri 自定义协议）。 */
  importModule(code: Uint8Array, label: string): Promise<Record<string, unknown>>
  /** 受管装载专用：异步暂存完成后、派发 import 前同步检查；只信任 boot 固定的内置实现。 */
  importModuleGuarded?(code: Uint8Array, label: string, beforeImport: () => void): Promise<Record<string, unknown>>
}
