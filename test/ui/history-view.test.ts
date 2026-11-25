// history:view@1 内置条目（设计文稿附录 D Q65／Q58，doc-v1.58.0；agy Phase 2 设计稿 01）。只在网页端跑。
import '../../src/shell/playback.css'
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HistoryLog } from '../../src/core/scriptplay/history'
import { builtinHistoryView } from '../../src/core/scriptplay/history-view'
import type { IrText } from '../../src/shared/ir'

const hosts: HTMLElement[] = []
afterEach(() => { for (const host of hosts.splice(0)) host.remove() })

const at = (pc: number) => ({ graph: 'demo:a', node: 'n', pc })
const flat = (text: IrText) => (typeof text === 'string' ? text : Array.isArray(text) ? text.map((run) => run.text).join('') : `〔${text.key}〕`)

function setup(lines = 30, playVoiceImpl?: (vpath: string) => Promise<void>) {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;flex-direction:column;width:480px;height:320px'
  document.body.append(host)
  hosts.push(host)
  const ctx = new Context()
  let language = 'zh'
  const languageListeners = new Set<() => void>()
  const played: string[] = []
  const stopped: string[] = []
  ctx.provide('text:view', { render: async (text: IrText, target: Element) => { target.textContent = `${language}:${flat(text)}` } })
  ctx.provide('i18n:runtime', { subscribe: (listener: () => void) => { languageListeners.add(listener); return () => languageListeners.delete(listener) } })
  ctx.provide('audio:channel', {
    playVoice: async (vpath: string) => { played.push(vpath); await playVoiceImpl?.(vpath) },
    stop: (channel: string) => { stopped.push(channel) },
  })
  const log = new HistoryLog()
  for (let i = 0; i < lines; i++) {
    log.push({ at: at(i), line: { ...(i % 3 === 0 ? {} : { speaker: `说话人${i}` }), text: `第 ${i} 句`, ...(i % 2 === 0 ? { voice: `assets/demo/voice/v${i}.ogg` } : {}) } })
  }
  const close = vi.fn()
  const view = builtinHistoryView(ctx, log)
  return {
    ctx, host, log, played, stopped, close,
    open: () => view.render(host, { close }),
    switchLanguage: () => { language = 'en'; for (const l of languageListeners) l() },
    languageListeners,
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

describe('history:view@1 内置条目', () => {
  it('打开即停在最新一条；旁白不画说话人、加引用线；有语音才有重播按钮；关闭按钮交回外壳', async () => {
    const t = setup()
    t.open()
    await settle()
    const list = t.host.querySelector<HTMLElement>('.adv-history-list')!
    const cards = [...t.host.querySelectorAll('.adv-history-entry')]
    expect(cards).toHaveLength(30)
    expect(cards[0]!.classList.contains('narration')).toBe(true)
    expect(cards[0]!.querySelector('.adv-history-speaker')).toBeNull()
    expect(cards[1]!.querySelector('.adv-history-speaker')!.textContent).toBe('zh:说话人1')
    expect(cards[1]!.querySelector('.adv-history-voice')).toBeNull()
    expect(cards[2]!.querySelector('.adv-history-voice')).not.toBeNull()
    expect(list.scrollHeight - list.scrollTop - list.clientHeight).toBeLessThanOrEqual(8)
    expect(t.host.querySelector<HTMLElement>('.adv-history-latest')!.hidden).toBe(true)
    expect(t.host.querySelector('.adv-history-cap')!.textContent).toBe('最近 500 条')
    t.host.querySelector<HTMLElement>('.adv-history-close')!.click()
    expect(t.close).toHaveBeenCalledOnce()
  })

  it('往上滚出现「返回最新台词」，点它回到底部', async () => {
    const t = setup()
    t.open()
    await settle()
    const list = t.host.querySelector<HTMLElement>('.adv-history-list')!
    const latest = t.host.querySelector<HTMLElement>('.adv-history-latest')!
    list.scrollTop = 0
    list.dispatchEvent(new Event('scroll'))
    expect(latest.hidden).toBe(false)
    latest.click()
    // 平滑滚动与 scroll 通知异步完成，等待位置和按钮状态一致；动画降频时给足 3 秒。
    await vi.waitFor(() => {
      expect(list.scrollHeight - list.scrollTop - list.clientHeight).toBeLessThanOrEqual(8)
      expect(latest.hidden).toBe(true)
    }, { timeout: 3000 })
  })

  it('重播语音经 audio:channel.playVoice，语音结束或再点一次即复原；关闭时停掉正在重播的语音', async () => {
    const t = setup()
    const dispose = t.open()
    await settle()
    const button = [...t.host.querySelectorAll<HTMLButtonElement>('.adv-history-voice')].at(-1)!
    button.click()
    expect(t.played).toEqual(['assets/demo/voice/v28.ogg'])
    expect(button.classList.contains('playing')).toBe(true)
    t.ctx.emit('audio:on-voice', { vpath: 'assets/demo/voice/v28.ogg', state: 'end' })
    expect(button.classList.contains('playing')).toBe(false)
    button.click()
    button.click()
    expect(t.stopped).toEqual(['voice'])
    expect(button.classList.contains('playing')).toBe(false)
    button.click()
    dispose()
    expect(t.stopped).toEqual(['voice', 'voice'])
    expect(t.host.childElementCount).toBe(0)
    expect(t.languageListeners.size).toBe(0)
  })

  it('换语言按当前语言重新取词；打开期间新增台词追加在末尾、仍停在底部；没有台词时给出说明', async () => {
    const t = setup()
    t.open()
    await settle()
    t.switchLanguage()
    await settle()
    expect(t.host.querySelector('.adv-history-entry .adv-history-text')!.textContent).toBe('en:第 0 句')
    t.log.push({ at: at(99), line: { speaker: '乙', text: '新的一句' } })
    await settle()
    const list = t.host.querySelector<HTMLElement>('.adv-history-list')!
    expect([...t.host.querySelectorAll('.adv-history-text')].at(-1)!.textContent).toBe('en:新的一句')
    expect(list.scrollHeight - list.scrollTop - list.clientHeight).toBeLessThanOrEqual(8)

    const empty = setup(0)
    empty.open()
    await settle()
    expect(empty.host.querySelector('.adv-history-empty')!.textContent).toBe('本次游玩还没有台词。')
  })

  it('同 vpath 多条记录各自按实例绑定：重绘／切换语言保留 playing 且 reject 时精准提示与复原', async () => {
    let rejectPlay!: (reason?: unknown) => void
    const t = setup(0, () => new Promise<void>((_, reject) => { rejectPlay = reject }))
    t.log.push({ at: at(0), line: { speaker: '甲', text: '第一句', voice: 'assets/demo/voice/dup.ogg' } })
    t.log.push({ at: at(1), line: { speaker: '乙', text: '第二句', voice: 'assets/demo/voice/dup.ogg' } })

    const dispose = t.open()
    await settle()
    const [b0, b1] = [...t.host.querySelectorAll<HTMLButtonElement>('.adv-history-voice')]
    b1!.click()
    expect(b0!.classList.contains('playing')).toBe(false)
    expect(b1!.classList.contains('playing')).toBe(true)

    t.switchLanguage()
    await settle()
    const [nb0, nb1] = [...t.host.querySelectorAll<HTMLButtonElement>('.adv-history-voice')]
    expect(nb0).not.toBe(b0)
    expect(nb1).not.toBe(b1)
    expect(nb0!.classList.contains('playing')).toBe(false)
    expect(nb1!.classList.contains('playing')).toBe(true)

    rejectPlay(new Error('decode failed'))
    await settle()
    expect(nb1!.classList.contains('playing')).toBe(false)
    expect(nb1!.textContent).toBe('语音播放失败')
    expect(nb0!.textContent).toBe('重播语音')
    dispose()
  })

  it('同 vpath 直接从条目 A 切换到条目 B：旧轨 stop 同步发送 end 不误清 B 的 playing，B 正常结束才复原', async () => {
    let activeVpath: string | undefined
    const events: string[] = []
    let t!: ReturnType<typeof setup>
    t = setup(0, (vpath) => {
      events.push(`play:${vpath}`)
      activeVpath = vpath
      return Promise.resolve()
    })
    // 复写 stop 以模拟真实 AudioEngine 在停轨时同步触发前一次的 audio:on-voice end
    const audio = t.ctx.get('audio:channel') as { stop(channel: string): void }
    const origStop = audio.stop
    audio.stop = (channel: string) => {
      origStop(channel)
      if (channel === 'voice' && activeVpath !== undefined) {
        const ending = activeVpath
        activeVpath = undefined
        t.ctx.emit('audio:on-voice', { vpath: ending, state: 'end' })
      }
    }
    t.log.push({ at: at(0), line: { speaker: '甲', text: '第一句', voice: 'assets/demo/voice/same.ogg' } })
    t.log.push({ at: at(1), line: { speaker: '乙', text: '第二句', voice: 'assets/demo/voice/same.ogg' } })

    const dispose = t.open()
    await settle()
    const [b0, b1] = [...t.host.querySelectorAll<HTMLButtonElement>('.adv-history-voice')]
    b0!.click()
    expect(b0!.classList.contains('playing')).toBe(true)

    // 从 A 直接切播同 vpath 的 B：触发 stop('voice') -> 同步 emit end('same.ogg')，不得误清刚切上的 B
    b1!.click()
    expect(b0!.classList.contains('playing')).toBe(false)
    expect(b1!.classList.contains('playing')).toBe(true)
    expect(b1!.getAttribute('aria-pressed')).toBe('true')
    expect(events).toEqual(['play:assets/demo/voice/same.ogg', 'play:assets/demo/voice/same.ogg'])

    // 之后 B 本身正常播完：应复原为未播放
    t.ctx.emit('audio:on-voice', { vpath: 'assets/demo/voice/same.ogg', state: 'end' })
    expect(b1!.classList.contains('playing')).toBe(false)
    expect(b1!.getAttribute('aria-pressed')).toBe('false')
    dispose()
  })
})
