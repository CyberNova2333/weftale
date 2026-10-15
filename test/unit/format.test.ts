// 界面数值格式（agy 设计稿 02 §5）：十进制体积、剩余时间、速率平滑、进度单调不减。
import { describe, expect, it } from 'vitest'
import { formatByteDelta, formatBytes, formatEta, overallPercent, smoothSpeed } from '../../src/shared/format'

describe('数值格式', () => {
  it('十进制体积：KB 取整、MB 一位小数、GB 两位小数；未知体积不给 0', () => {
    expect(formatBytes(850_000)).toBe('850 KB')
    expect(formatBytes(48_200_000)).toBe('48.2 MB')
    expect(formatBytes(1_240_000_000)).toBe('1.24 GB')
    expect(formatBytes(undefined)).toBeUndefined()
    expect(formatBytes(Number.NaN)).toBeUndefined()
    expect(formatByteDelta(1200)).toBe('+1 KB')
    expect(formatByteDelta(-420)).toBe('-420 B')
  })
  it('剩余时间：样本不足或速率为零时不估算', () => {
    expect(formatEta(1e6, 0, 10)).toBeUndefined()
    expect(formatEta(1e6, 1e5, 1)).toBeUndefined()
    expect(formatEta(1.5e6, 1e5, 3)).toBe('约 15 秒')
    expect(formatEta(2e7, 1e5, 3)).toBe('约 3 分 20 秒')
    expect(formatEta(1e9, 1e5, 3)).toBe('超过 1 小时')
  })
  it('速率按 α = 0.25 平滑', () => {
    expect(smoothSpeed(undefined, 100)).toBe(100)
    expect(smoothSpeed(100, 200)).toBe(125)
  })
  it('总进度按字节加权、排除未检查与未知体积、且不倒退', () => {
    expect(overallPercent([{ done: 1, total: 4 }, { done: 0, total: 100, unchecked: true }, { done: 5 }])).toBe(25)
    expect(overallPercent([{ done: 1, total: 4 }], 40)).toBe(40)
    expect(overallPercent([{ done: 0, total: 0 }])).toBeUndefined()
  })
})
