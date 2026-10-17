// 信任页通道的失败路径（漏洞审计报告 P2-04）：只在网页端跑。
import { describe, expect, it } from 'vitest'
import { connectTrustFrame, TRUST_READY_MS } from '../../src/host/shared/trust-frame'

describe('connectTrustFrame', () => {
  it('信任页逾期不应答：撤掉 iframe、按超时拒绝，不留挂起的 Promise', async () => {
    expect(TRUST_READY_MS).toBe(10_000)
    // about:blank 能加载但不会应答握手
    await expect(connectTrustFrame('about:blank', 'https://trust.invalid', 300)).rejects.toThrow('信任页没有应答')
    expect(document.querySelector('iframe[data-mr-trust-frame]')).toBeNull()
  })
})
