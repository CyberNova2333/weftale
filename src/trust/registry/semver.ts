// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Registry SemVer 解析、版本比较与区间匹配（严格不含构建元数据）。

import { fail } from './errors'

const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

export interface ParsedSemver {
  readonly major: string
  readonly minor: string
  readonly patch: string
  readonly prerelease: readonly string[]
}

export function parseSemver(value: unknown): ParsedSemver {
  if (typeof value !== 'string' || value.length > 256) fail('INVALID_VERSION', '版本须为有界 SemVer 字符串')
  const match = VERSION.exec(value)
  if (!match) fail('INVALID_VERSION', '版本须为完整 SemVer 且不含构建后缀')
  const prerelease = match[4] ? match[4].split('.') : []
  if (prerelease.some((part) => /^[0-9]+$/.test(part) && part.length > 1 && part[0] === '0')) {
    fail('INVALID_VERSION', '预发行数字标识不得含前导零')
  }
  return Object.freeze({
    major: match[1]!,
    minor: match[2]!,
    patch: match[3]!,
    prerelease: Object.freeze(prerelease),
  })
}

function numericCompare(a: string, b: string): number {
  return a.length === b.length ? (a === b ? 0 : a < b ? -1 : 1) : a.length < b.length ? -1 : 1
}

export function compareSemver(left: string, right: string): number {
  const a = parseSemver(left)
  const b = parseSemver(right)
  for (const key of ['major', 'minor', 'patch'] as const) {
    const cmp = numericCompare(a[key], b[key])
    if (cmp !== 0) return cmp
  }
  if (!a.prerelease.length || !b.prerelease.length) {
    return a.prerelease.length ? -1 : b.prerelease.length ? 1 : 0
  }
  const len = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < len; i++) {
    const x = a.prerelease[i]
    const y = b.prerelease[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xn = /^[0-9]+$/.test(x)
    const yn = /^[0-9]+$/.test(y)
    if (xn && yn) return numericCompare(x, y)
    if (xn !== yn) return xn ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}

export function validateSemverRange(range: unknown): string {
  if (typeof range !== 'string' || range.length > 518) fail('INVALID_RANGE', '版本区间无效')
  if (!range.startsWith('>=')) {
    parseSemver(range)
    return range
  }
  const match = /^>=([^ ]+) <([^ ]+)$/.exec(range)
  if (!match || compareSemver(match[1]!, match[2]!) >= 0) {
    fail('INVALID_RANGE', '版本区间须为递增的闭开区间')
  }
  return range
}

export function satisfiesSemver(version: string, range: string): boolean {
  parseSemver(version)
  validateSemverRange(range)
  if (!range.startsWith('>=')) return compareSemver(version, range) === 0
  const [lower, upper] = range.slice(2).split(' <')
  return compareSemver(version, lower!) >= 0 && compareSemver(version, upper!) < 0
}

export function isStableSemver(value: string): boolean {
  return parseSemver(value).prerelease.length === 0
}
