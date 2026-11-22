// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

/** 系统当前是否请求减少动态效果，由 Platform 通过 Cordis 提供。 */
export interface ReducedMotion {
  current(): boolean
}
