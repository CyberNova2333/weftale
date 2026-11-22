// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

/** 本次运行观测到的显示档位。尚未采齐前台帧时为 unknown。 */
export type FrameTier = 'unknown' | 'standard' | 'low'

export interface PerformanceTier {
  current(): FrameTier
}
