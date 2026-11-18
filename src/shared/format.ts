// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 界面数值格式（agy 设计稿 02 §5，Phase 0 已放行）：十进制体积、剩余时间、速率平滑、进度单调不减。纯函数。

/** 十进制：< 1 MB 显示整数 KB，1 MB ~ 999.9 MB 一位小数，≥ 1 GB 两位小数。体积未知返回 undefined，由调用方显示「计算大小中…」。 */
export function formatBytes(bytes: number | undefined): string | undefined {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return undefined
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`
  return `${Math.round(bytes)} B`
}

/** 字节差：带正负号，供逐文件变化清单使用。 */
export function formatByteDelta(delta: number): string {
  const text = formatBytes(Math.abs(delta)) ?? '0 B'
  return delta > 0 ? `+${text}` : delta < 0 ? `-${text}` : '±0 B'
}

/** 剩余时间：速率不可用或样本不足返回 undefined（显示「正在估算剩余时间…」）。 */
export function formatEta(remainingBytes: number, bytesPerSecond: number, sampledSeconds: number): string | undefined {
  if (!(bytesPerSecond > 0) || sampledSeconds < 2 || !(remainingBytes >= 0)) return undefined
  const s = Math.ceil(remainingBytes / bytesPerSecond)
  if (s >= 3600) return '超过 1 小时'
  if (s >= 60) return `约 ${Math.floor(s / 60)} 分 ${s % 60} 秒`
  return `约 ${s} 秒`
}

/** 速率的指数加权移动平均（α = 0.25，按 500 ms 采样）。 */
export function smoothSpeed(previous: number | undefined, sample: number, alpha = 0.25): number {
  return previous === undefined ? sample : previous + alpha * (sample - previous)
}

export interface ProgressPart {
  done: number
  /** 未知体积的任务不参与加权。 */
  total?: number
  /** 本轮未检查的已有包：分子分母均不计入。 */
  unchecked?: boolean
}

/** 按真实字节加权的总进度（0–100），并保证不倒退；无可计量任务返回 undefined。 */
export function overallPercent(parts: readonly ProgressPart[], previous = 0): number | undefined {
  let done = 0
  let total = 0
  for (const p of parts) {
    if (p.unchecked || p.total === undefined || !(p.total > 0)) continue
    done += Math.min(Math.max(p.done, 0), p.total)
    total += p.total
  }
  if (total === 0) return undefined
  return Math.max(previous, (done / total) * 100)
}

/** 本地时间 `YYYY-MM-DD HH:mm:ss`；不可用的时间戳返回 undefined（界面显示「未知」）。 */
export function formatTime(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms)) return undefined
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
