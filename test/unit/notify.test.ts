// 通知型插槽的广播（设计文稿 §3；复核审计报告 P2-42）：监听器出错不影响其他监听器，也不改变发出方的流程。
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { notify } from '../../src/shared/notify'

declare module 'cordis' {
  interface Events {
    'demo:on-notice'(value: number): void
  }
}

afterEach(() => vi.restoreAllMocks())

describe('notify', () => {
  it('所有监听器同步依次调用；同步抛错与异步拒绝都只告警，不往外抛', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const ctx = new Context()
    const seen: string[] = []
    ctx.on('demo:on-notice', (v) => { seen.push(`a${v}`); throw new Error('监听器故障') })
    ctx.on('demo:on-notice', async (v) => { seen.push(`b${v}`); throw new Error('异步故障') })
    ctx.on('demo:on-notice', (v) => void seen.push(`c${v}`))
    expect(() => notify(ctx, 'demo:on-notice', 1)).not.toThrow()
    expect(seen).toEqual(['a1', 'b1', 'c1'])
    await vi.waitFor(() => expect(warn).toHaveBeenCalled())
  })
})
