// 逐帧补间的结束与出错（Q61 E2；漏洞审计报告 P2-07）：不起 Stage，直接驱动。
import { describe, expect, it } from 'vitest'
import { animate } from '../../src/core/stage/motion'

describe('animate', () => {
  it('正常走完以 step(1) 收尾；中止即跳到终值并兑现', async () => {
    const seen: number[] = []
    await animate(40, undefined, (p) => void seen.push(p))
    expect(seen.at(-1)).toBe(1)
    const ctl = new AbortController()
    const aborted: number[] = []
    const pending = animate(10_000, ctl.signal, (p) => void aborted.push(p))
    ctl.abort()
    await pending
    expect(aborted.at(-1)).toBe(1)
  })

  it('step 抛错即停帧并拒绝，不会永远挂着', async () => {
    let calls = 0
    const error = new Error('渲染器出错')
    await expect(animate(10_000, undefined, () => { calls++; throw error })).rejects.toBe(error)
    const after = calls
    await new Promise((r) => setTimeout(r, 60))
    expect(calls).toBe(after)
    // 中止时的收尾、ms 为 0 时的直接终值同样如此
    const ctl = new AbortController()
    const pending = animate(10_000, ctl.signal, (p) => { if (p === 1) throw error })
    ctl.abort()
    await expect(pending).rejects.toBe(error)
    await expect(animate(0, undefined, () => { throw error })).rejects.toBe(error)
  })
})
