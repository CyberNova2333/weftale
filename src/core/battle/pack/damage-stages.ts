// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 已形成的单精度伤害取整与直接扣血；不包含屏障、存活保护或其他后续效果。

const INT32_MAX = 0x7fff_ffff

export interface DamageApplication {
  /** 取最近整数后的请求伤害；半值远离零，不因 HP 不足而缩小。 */
  readonly requested: number
  /** 实际扣除的 HP。 */
  readonly applied: number
  readonly hpAfter: number
}

/** 严格接收已形成的非负 binary32 伤害与非负 int32 HP，不替输入进行近似或饱和。 */
export function roundAndApplyDamage(damage: number, hp: number): DamageApplication {
  if (!Number.isFinite(damage) || damage < 0) {
    throw new Error('伤害须为有限非负的 binary32 数值')
  }
  if (!Object.is(Math.fround(damage), damage)) {
    throw new Error('伤害须能由 binary32 精确表示')
  }
  if (!Number.isInteger(hp) || hp < 0 || hp > INT32_MAX) {
    throw new Error('HP 须为非负 int32 整数')
  }

  // 非负输入下，Math.round 的半值取较大整数就是半值远离零。
  const rounded = Math.round(damage)
  if (rounded > INT32_MAX) {
    throw new Error('取整后的请求伤害超出非负 int32 范围')
  }
  // int32 没有负零，所有整数零结果统一为正零。
  const requested = rounded === 0 ? 0 : rounded
  const available = hp === 0 ? 0 : hp
  const applied = Math.min(available, requested)
  return { requested, applied, hpAfter: available - applied }
}
