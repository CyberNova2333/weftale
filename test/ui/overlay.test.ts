// 下载浮层静态形态（agy 设计稿 02）：只在浏览器里跑。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderDock, renderSlot, twoClick, type SlotModel, type SlotState } from '../../src/shell/overlay'

afterEach(() => vi.useRealTimers())

const STATES: SlotState[] = ['wait', 'running', 'verifying', 'error-retry', 'error-fatal', 'cancelling', 'complete', 'pending-adjudication', 'unchecked']

describe('槽位状态', () => {
  it('九种槽位状态都能渲染，并带进度条语义', () => {
    for (const state of STATES) {
      const el = renderSlot({ key: state, name: `slot-${state}`, state, done: 10, total: 100 })
      expect(el.classList.contains(`slot-${state}`), state).toBe(true)
      expect(el.querySelector('[role="progressbar"]'), state).not.toBeNull()
    }
  })
  it('本轮未检查的槽位不出现 ✓（知情权）', () => {
    const el = renderSlot({ key: 'u', name: 'old.pack', state: 'unchecked', total: 100 })
    expect(el.textContent).not.toContain('✓')
    expect(el.textContent).toContain('本轮未核验')
    expect(renderSlot({ key: 'c', name: 'done.pack', state: 'complete', total: 100, done: 100 }).textContent).toContain('✓')
  })
  it('体积未知时不显示 0 / 0', () => {
    const el = renderSlot({ key: 'x', name: 'x', state: 'running' })
    expect(el.textContent).toContain('计算大小中…')
    expect(el.textContent).not.toMatch(/0 B \/ 0/)
    expect(renderSlot({ key: 'y', name: 'y', state: 'running', done: 12_400_000 }).textContent).toContain('已接收 12.4 MB')
  })
  it('挂起等待裁决有明确文字说明', () => {
    expect(renderSlot({ key: 'p', name: 'p', state: 'pending-adjudication' }).textContent).toContain('挂起等待裁决')
  })
  it('可重试失败给出「重试」，不可重试失败不给', () => {
    const retry = vi.fn()
    const a = renderSlot({ key: 'a', name: 'a', state: 'error-retry', detail: 'HTTP 504' }, { retry })
    a.querySelector<HTMLButtonElement>('button')!.click()
    expect(retry).toHaveBeenCalledWith('a')
    const b = renderSlot({ key: 'b', name: 'b', state: 'error-fatal', detail: '空间不足' }, { retry })
    expect([...b.querySelectorAll('button')].map((x) => x.textContent)).not.toContain('重试')
  })
})

describe('两击确认重下', () => {
  it('第一击上膛，3.5 秒内第二击才执行；超时复位', () => {
    vi.useFakeTimers()
    const fire = vi.fn()
    const b = document.createElement('button')
    twoClick(b, '重下', fire)
    b.click()
    expect(b.textContent).toBe('确认重下？')
    vi.advanceTimersByTime(3600)
    expect(b.textContent).toBe('重下')
    b.click()
    vi.advanceTimersByTime(1000)
    b.click()
    expect(fire).toHaveBeenCalledTimes(1)
    expect(b.textContent).toBe('重下')
  })
})

describe('吸底总进度', () => {
  it('没有可计量任务时不显示 0 / 0', () => {
    const dock = document.createElement('div')
    expect(renderDock(dock, { slots: [] })).toBeUndefined()
    expect(dock.textContent).toBe('当前没有下载任务')
  })
  it('按字节加权、排除未检查、单调不减；倒计时行可点击切换为停在本页', () => {
    const dock = document.createElement('div')
    const slots: SlotModel[] = [
      { key: 'a', name: 'a', state: 'running', done: 25, total: 100 },
      { key: 'b', name: 'b', state: 'unchecked', total: 1000 },
    ]
    expect(renderDock(dock, { slots, previousPercent: 30 })).toBe(30)
    const onClick = vi.fn()
    renderDock(dock, { slots, countdown: 3 }, onClick)
    const row = [...dock.querySelectorAll('button')].find((b) => b.textContent!.includes('秒后自动进入'))!
    row.click()
    expect(onClick).toHaveBeenCalled()
    renderDock(dock, { slots, stay: true })
    expect(dock.textContent).toContain('已停在本页')
  })
})
