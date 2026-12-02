// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 契约版本与兼容窗口（设计文稿 §13.2 L6、§14.7 V1／V2／V4）。
// 契约写作 `<大插件名>@<主版本>`；guard 接受的范围是 [current-1, current]（保证 N-1 兼容）。

export interface ContractRef {
  id: string
  major: number
}

const CONTRACT = /^([a-z][a-z0-9-]*)@([1-9][0-9]*)$/
const IMPL_SLOT = /^[a-z][a-z0-9]*:[a-z][a-z0-9]*(?:-[a-z0-9]+)*@[1-9][0-9]*$/
/** 当前框架支持的剧本 IR 主版本，装载器和编辑器共用。 */
export const IR_CURRENT = 1

const IR_RANGE = /^\^([1-9][0-9]*)$/

export function isImplSlotName(text: string): boolean {
  return IMPL_SLOT.test(text)
}

export function parseContract(text: string): ContractRef | undefined {
  const m = CONTRACT.exec(text)
  if (!m) return undefined
  return { id: m[1]!, major: Number(m[2]) }
}

/** 单元声明的主版本 target 能否在框架当前主版本 current 上运行（V1、V2）。 */
export function majorCompatible(target: number, current: number): boolean {
  return target === current || target === current - 1
}

/** `targets` 中的一项能否匹配 RPM 里的某个根插件契约。 */
export function contractCompatible(target: string, rootContracts: readonly string[]): boolean {
  const t = parseContract(target)
  if (!t) return false
  for (const c of rootContracts) {
    const r = parseContract(c)
    if (r && r.id === t.id) return majorCompatible(t.major, r.major)
  }
  return false
}

/** 解析数据包／资源包 manifest 的 `ir: "^N"`（IR4、V4）。 */
export function parseIrRange(text: string): number | undefined {
  const m = IR_RANGE.exec(text)
  return m ? Number(m[1]) : undefined
}
