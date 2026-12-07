// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 框架发行版本只核对严格 SemVer 形状，不与 RPM 的构建身份混用（§15.3，P2）。
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export function isFrameworkVersion(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 256) return false
  const match = VERSION.exec(value)
  if (!match || match[0] !== value) return false
  return !match[4]?.split('.').some(part => /^\d+$/.test(part) && part.length > 1 && part[0] === '0')
}
