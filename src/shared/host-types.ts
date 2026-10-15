// 宿主后端 host:backend@1 的条目形状（设计文稿 §22.3 R2／R4、TBD 10）。
// 宿主差异只存在于 src/host/<web|tauri>/ 的实现里；核心层只认这份接口，不判断运行环境。

import type { CapDescriptor } from '../core/kernel/guard/judge'

/** TBD 10 维度二：宿主能力档。 */
export type HostTier = 'web' | 'tauri-desktop' | 'tauri-mobile'

export interface HostBackend {
  /** 实现位条目名。 */
  readonly name: string
  readonly tier: HostTier
  /** 本宿主提供的能力（含敏感度档与是否可用）。 */
  capabilities(): readonly CapDescriptor[]
  /** 为某个单元构造能力对象；只会对已批准的能力调用。 */
  createCap(name: string, unit: { id: string }): unknown
  /** 执行包内 ESM（§8.9 代价 2 的执行方式：网页 blob:，Tauri 自定义协议）。 */
  importModule(code: Uint8Array, label: string): Promise<Record<string, unknown>>
}
