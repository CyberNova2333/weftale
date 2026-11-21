// 剧情中的系统返回可能仍以底下的播放区为目标。弹窗必须在事件抵达它之前处理。
import { expect, it, vi } from 'vitest'
import { mountShell } from '../../src/shell/index'

it.skipIf(typeof document === 'undefined')('弹窗吸收返回与按键连发，关闭后底层没有收到同一次返回', () => {
  const host = document.createElement('div')
  document.body.append(host)
  try {
    mountShell(host)
    const log = host.querySelector<HTMLButtonElement>('[data-skin="shell.capsule.log"]')!
    const stage = host.querySelector<HTMLElement>('.playback-stage')!
    const behind = vi.fn()
    stage.addEventListener('keydown', behind)
    log.click()
    const close = host.querySelector<HTMLButtonElement>('[data-skin="modal.button.close"]')!
    const repeat = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true })
    expect(close.dispatchEvent(repeat)).toBe(false)
    expect(close.isConnected).toBe(true)
    const back = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    expect(stage.dispatchEvent(back)).toBe(false)
    expect(close.isConnected).toBe(false)
    expect(behind).not.toHaveBeenCalled()
  } finally {
    host.remove()
  }
})
