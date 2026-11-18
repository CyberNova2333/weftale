// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// history:view@1 的内置条目 builtin（设计文稿附录 D Q55／Q58／Q65，doc-v1.58.0；agy Phase 2 设计稿 01，修订 03 放行）。
// 外壳在模态层开容器交给它画，遮罩、焦点与 Esc 归外壳；这里只画标题栏、台词列表与回底按钮。
// 台词按 IR 原样保存，显示时按当前语言取词，换语言即重画（Q58）；重播语音经 audio:channel.playVoice（Q65）。
import type { Context } from 'cordis'
import type { IrText } from '../../shared/ir'
import { HISTORY_LIMIT, type HistoryEntry, type HistoryLog } from './history'

/** history:view@1 条目（Q65）。 */
export interface HistoryView {
  render(container: Element, options: { close(): void }): () => void
}

/** Text 与 Audio 的服务形状（只经 Cordis 取得，L2、L3）。 */
interface TextView { render(text: IrText, container: Element): Promise<void> }
interface Language { subscribe(listener: () => void): () => void }
interface AudioChannel { playVoice(vpath: string): Promise<void>; stop(channel: 'voice'): void }

/** 内置历史面板各元素的皮肤名（设计文稿附录 D Q85；名字登记在 src/shared/skin-names.ts）。 */
const SKIN: Readonly<Record<string, string>> = {
  'adv-history': 'history.frame', 'adv-history-head': 'history.head', 'adv-history-title': 'history.title', 'adv-history-cap': 'history.capacity',
  'adv-history-close': 'history.close', 'adv-history-list': 'history.list', 'adv-history-latest': 'history.latest', 'adv-history-empty': 'history.empty',
  'adv-history-entry': 'history.entry', 'adv-history-speaker': 'history.speaker', 'adv-history-text': 'history.text', 'adv-history-voice': 'history.voice',
}

const hasSpeaker = (speaker: IrText | null | undefined): speaker is IrText =>
  speaker !== undefined && speaker !== null && speaker !== '' && (!Array.isArray(speaker) || speaker.some((run) => run.text))

export function builtinHistoryView(ctx: Context, log: HistoryLog): HistoryView {
  return {
    render(container, { close }) {
      if (typeof (container as Element)?.replaceChildren !== 'function') throw new Error('history:view 需要一个容器元素')
      const doc = container.ownerDocument
      const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) => {
        const node = doc.createElement(tag)
        node.className = className
        if (Object.hasOwn(SKIN, className)) node.dataset.skin = SKIN[className]!
        if (text !== undefined) node.textContent = text
        return node
      }
      const cleanup: Array<() => void> = []
      let revision = 0
      let playing: { vpath: string; button: HTMLButtonElement } | undefined

      const root = el('div', 'adv-history')
      const head = el('div', 'adv-history-head')
      const title = el('h2', 'adv-history-title', '剧情历史回顾')
      const capacity = el('span', 'adv-history-cap', `最近 ${HISTORY_LIMIT} 条`)
      const closeButton = el('button', 'adv-history-close', '✕')
      closeButton.type = 'button'
      closeButton.setAttribute('aria-label', '关闭历史')
      closeButton.addEventListener('click', () => close())
      head.append(title, capacity, closeButton)
      const list = el('div', 'adv-history-list')
      list.tabIndex = 0
      list.setAttribute('aria-label', '台词历史，可用方向键、翻页键与 Home／End 滚动')
      const latest = el('button', 'adv-history-latest', '↓ 返回最新台词')
      latest.type = 'button'
      latest.hidden = true
      latest.addEventListener('click', () => {
        list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' })
        latest.hidden = true
      })
      const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight <= 8
      list.addEventListener('scroll', () => { latest.hidden = atBottom() })
      root.append(head, list, latest)
      container.replaceChildren(root)

      const setPlaying = (next: typeof playing) => {
        if (playing) {
          playing.button.classList.remove('playing')
          playing.button.textContent = '重播语音'
          playing.button.setAttribute('aria-pressed', 'false')
        }
        playing = next
        if (next) {
          next.button.classList.add('playing')
          next.button.textContent = '停止重播'
          next.button.setAttribute('aria-pressed', 'true')
        }
      }
      cleanup.push(ctx.on('audio:on-voice', (event) => {
        if (event.state === 'end' && playing?.vpath === event.vpath) setPlaying(undefined)
      }))

      const voiceButton = (vpath: string) => {
        const button = el('button', 'adv-history-voice', '重播语音')
        button.type = 'button'
        button.dataset.vpath = vpath
        button.setAttribute('aria-pressed', 'false')
        button.addEventListener('click', () => {
          const audio = ctx.get('audio:channel') as AudioChannel | undefined
          if (!audio) return
          // 再次点击打断重播（设计稿 01 §2.2）
          if (playing?.button === button) {
            audio.stop('voice')
            setPlaying(undefined)
            return
          }
          setPlaying({ vpath, button })
          audio.playVoice(vpath).catch(() => {
            if (playing?.button === button) setPlaying(undefined)
            button.textContent = '语音播放失败'
          })
        })
        return button
      }

      const paint = async () => {
        const current = ++revision
        const text = ctx.get('text:view') as TextView | undefined
        const entries = log.entries()
        const stick = atBottom() || current === 1
        const replaying = playing?.vpath
        if (!entries.length) {
          list.replaceChildren(el('p', 'adv-history-empty', '本次游玩还没有台词。'))
          latest.hidden = true
          return
        }
        const jobs: Array<Promise<void>> = []
        const draw = (value: IrText, target: HTMLElement) => {
          if (!text) target.textContent = typeof value === 'string' ? value : Array.isArray(value) ? value.map((run) => run.text).join('') : value.key
          else jobs.push(text.render(value, target).catch(() => { target.textContent = '（无法显示这条台词）' }))
        }
        const cards = entries.map((entry: HistoryEntry) => {
          const card = el('article', 'adv-history-entry')
          if (hasSpeaker(entry.speaker)) {
            const speaker = el('div', 'adv-history-speaker')
            draw(entry.speaker, speaker)
            card.append(speaker)
          } else {
            card.classList.add('narration')
            card.dataset.skin = 'history.entry.narration'
          }
          const body = el('div', 'adv-history-text')
          draw(entry.text, body)
          card.append(body)
          if (entry.voice) card.append(voiceButton(entry.voice))
          return card
        })
        await Promise.all(jobs)
        if (current !== revision) return
        setPlaying(undefined)
        list.replaceChildren(...cards)
        // 重画时正在重播的语音不打断，播放态挂到新画的同一条上
        const again = replaying === undefined ? undefined : [...list.querySelectorAll<HTMLButtonElement>('.adv-history-voice')].find((b) => b.dataset.vpath === replaying)
        if (again) setPlaying({ vpath: replaying!, button: again })
        // 打开时停在最新一条（设计稿 01 §3.1）；换语言或新增台词时，原本在底部的仍停在底部
        if (stick) list.scrollTop = list.scrollHeight
        latest.hidden = atBottom()
      }

      cleanup.push(log.subscribe(() => { void paint() }))
      const language = ctx.get('i18n:runtime') as Language | undefined
      if (language) cleanup.push(language.subscribe(() => { void paint() }))
      void paint()
      list.focus()

      return () => {
        revision++
        if (playing) (ctx.get('audio:channel') as AudioChannel | undefined)?.stop('voice')
        playing = undefined
        for (const dispose of cleanup.splice(0)) dispose()
        root.remove()
      }
    },
  }
}
