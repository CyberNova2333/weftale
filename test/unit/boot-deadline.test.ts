// 启动期限（设计文稿附录 D Q81）：步骤失败或到期都逆序撤销；到期后仍在进行的步骤在检查点停下，之后才登记的撤销登记即执行。
import { describe, expect, it } from 'vitest'
import { BOOT_DEADLINE_MS, withDeadline } from '../../src/boot/deadline'

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

describe('启动期限', () => {
  it('启动全程 60 秒；按时完成即返回结果、不撤销', async () => {
    expect(BOOT_DEADLINE_MS).toBe(60_000)
    const undone: string[] = []
    const value = await withDeadline(async (run) => {
      run.add(() => void undone.push('a'))
      return 42
    }, 1000, () => new Error('超时'))
    expect(value).toBe(42)
    expect(undone).toEqual([])
  })
  it('步骤失败：逆序撤销已登记的步骤后抛出原错误', async () => {
    const undone: string[] = []
    await expect(withDeadline(async (run) => {
      run.add(() => void undone.push('a'))
      run.add(() => void undone.push('b'))
      throw new Error('步骤失败')
    }, 1000, () => new Error('超时'))).rejects.toThrow('步骤失败')
    expect(undone).toEqual(['b', 'a'])
  })
  it('到期：按超时拒绝并逆序撤销；仍在进行的步骤在检查点停下，之后才登记的撤销登记即执行', async () => {
    const undone: string[] = []
    let reached = false
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    await expect(withDeadline(async (run) => {
      run.add(() => void undone.push('frame'))
      await gate
      run.add(() => void undone.push('kernel'))
      run.live()
      reached = true
      return 1
    }, 50, () => new Error('启动超过期限'))).rejects.toThrow('启动超过期限')
    expect(undone).toEqual(['frame'])
    release()
    await tick(10)
    expect(undone).toEqual(['frame', 'kernel'])
    expect(reached).toBe(false)
  })
  it('H-3：withDeadline 在到期与异常撤销时中止 run.signal，按时完成时不触发 abort', async () => {
    let okSignalAborted = true
    await withDeadline(async (run) => {
      okSignalAborted = run.signal.aborted
      return 1
    }, 1000, () => new Error('超时'))
    expect(okSignalAborted).toBe(false)

    let abortedOnTimeout = false
    let capturedSignal: AbortSignal | undefined
    await expect(withDeadline(async (run) => {
      capturedSignal = run.signal
      run.signal.addEventListener('abort', () => { abortedOnTimeout = true })
      await new Promise(() => {})
    }, 30, () => new Error('启动超过期限'))).rejects.toThrow('启动超过期限')
    expect(abortedOnTimeout).toBe(true)
    expect(capturedSignal?.aborted).toBe(true)
  })
})
