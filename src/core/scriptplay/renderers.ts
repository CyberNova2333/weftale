import type { Context } from 'cordis'
import type { IrText } from '../../shared/ir'
import type { ChoiceRenderer, DialogRenderer } from './vm'

interface TextView { render(text: IrText, container: Element): Promise<void> }
interface Language { subscribe(listener: () => void): () => void }
interface Platform { surface(): unknown }
/** Audio 的 audio:channel 形状（只经 Cordis 取得，L2、L3）；core:say 的 voice 由内置对话框经它播放（Q56）。 */
interface AudioChannel { playVoice(vpath: string): Promise<void>; stop(channel: 'voice'): void }

export function builtinRenderers(ctx: Context): { dialog: DialogRenderer; choice: ChoiceRenderer } {
  let cancelCurrent: (() => void) | undefined
  ctx.effect(() => () => cancelCurrent?.())

  function render<Value>(signal: AbortSignal | undefined, create: (view: {
    surface: HTMLElement
    region: HTMLElement
    document: Document
    text(value: IrText, target: HTMLElement): void
    listen(target: EventTarget, event: string, listener: (event: Event) => void): void
    available(): boolean
    finish(value: Value): void
    /** 本次渲染结束（推进、停止或读档）时执行。 */
    onClose(dispose: () => void): void
  }) => void): Promise<Value> {
    cancelCurrent?.()
    return new Promise((resolve, reject) => {
      const surface = (ctx.get('platform:host') as Platform | undefined)?.surface() as HTMLElement | undefined
      const text = ctx.get('text:view') as TextView | undefined
      const language = ctx.get('i18n:runtime') as Language | undefined
      if (!surface?.ownerDocument || !text || !language) return reject(new Error('内置渲染器缺少播放区或文字服务'))
      if (signal?.aborted) return reject(new DOMException('剧本已停止', 'AbortError'))
      const document = surface.ownerDocument
      const region = document.createElement('section')
      region.className = 'mr-play-view'
      const cleanup: Array<() => void> = []
      const texts: Array<{ value: IrText; target: HTMLElement }> = []
      let settled = false
      let ready = false
      let revision = 0
      let acceptAt = 0
      const finish = (value?: Value, error?: unknown) => {
        if (settled) return
        settled = true
        for (const dispose of cleanup) dispose()
        region.remove()
        if (cancelCurrent === cancel) cancelCurrent = undefined
        if (error !== undefined) reject(error)
        else resolve(value as Value)
      }
      const cancel = () => finish(undefined, new DOMException('剧本已停止', 'AbortError'))
      cancelCurrent = cancel
      signal?.addEventListener('abort', cancel, { once: true })
      cleanup.push(() => signal?.removeEventListener('abort', cancel))
      const paint = async () => {
        const current = ++revision
        ready = false
        try {
          await Promise.all(texts.map(({ value, target }) => text.render(value, target)))
          if (settled || current !== revision) return
          ready = true
          acceptAt = Date.now() + 150
          if (!surface.closest('[inert]')) (region.classList.contains('mr-dialog-view') ? region : region.querySelector<HTMLElement>('button:not(:disabled)') ?? region).focus()
        } catch (error) {
          if (!settled && current === revision) finish(undefined, error)
        }
      }
      try {
        create({
          surface, region, document,
          text: (value, target) => { texts.push({ value, target }) },
          listen(target, event, listener) {
            target.addEventListener(event, listener)
            cleanup.push(() => target.removeEventListener(event, listener))
          },
          available: () => !settled && ready && Date.now() >= acceptAt && !document.hidden && !surface.closest('[inert], [hidden]') && document.defaultView?.getComputedStyle(region).visibility !== 'hidden',
          finish: (value) => finish(value),
          onClose: (dispose) => { cleanup.push(dispose) },
        })
        cleanup.push(language.subscribe(() => { void paint() }))
        surface.append(region)
        void paint()
      } catch (error) {
        finish(undefined, error)
      }
    })
  }

  return {
    dialog: {
      say(line, signal) {
        return render<void>(signal, (view) => {
          const { document, region, surface } = view
          region.classList.add('mr-dialog-view')
          region.tabIndex = 0
          region.setAttribute('aria-label', '剧本对话，空格或回车继续')
          const panel = document.createElement('div')
          panel.className = 'mr-dialog-panel'
          const header = document.createElement('div')
          header.className = 'mr-dialog-head'
          if (line.speaker !== undefined && line.speaker !== null && line.speaker !== '' && (!Array.isArray(line.speaker) || line.speaker.some((run) => run.text))) {
            const speaker = document.createElement('span')
            speaker.className = 'mr-speaker'
            view.text(line.speaker, speaker)
            header.append(speaker)
          }
          if (line.voice) {
            const audio = ctx.get('audio:channel') as AudioChannel | undefined
            const badge = (text: string) => {
              const voice = document.createElement('span')
              voice.className = 'mr-voice'
              voice.textContent = text
              header.insertBefore(voice, header.querySelector('.mr-dialog-tools'))
            }
            if (!audio) badge('已配置语音 · 音频暂未提供')
            else {
              audio.playVoice(line.voice).catch(() => badge('语音播放失败'))
              // Q64：推进到下一句（或停止、读档）时，这一句的语音即停
              view.onClose(() => audio.stop('voice'))
            }
          }
          const toolbar = document.createElement('div')
          toolbar.className = 'mr-dialog-tools'
          toolbar.setAttribute('aria-label', '对话工具')
          let hidden = false
          let restoreAt = 0
          const hide = () => {
            hidden = !hidden
            panel.hidden = hidden
            region.setAttribute('aria-label', hidden ? '点击恢复对话框，不推进剧本' : '剧本对话，空格或回车继续')
            region.focus()
            restoreAt = Date.now() + 150
          }
          for (const label of ['AUTO', 'SKIP', 'LOG', 'SAVE', 'HIDE']) {
            const button = document.createElement('button')
            button.type = 'button'
            button.className = 'mr-tool'
            const future = ['AUTO', 'SKIP', 'LOG'].includes(label)
            button.disabled = future
            button.textContent = future ? `${label} · 暂未提供` : label === 'SAVE' ? '存读档' : '隐藏'
            if (!future) view.listen(button, 'click', () => {
              if (!view.available()) return
              if (label === 'HIDE') hide()
              else ctx.emit('platform:on-ui-request', { view: 'save' })
            })
            toolbar.append(button)
          }
          header.append(toolbar)
          const body = document.createElement('div')
          body.className = 'mr-dialog-text'
          body.setAttribute('aria-live', 'polite')
          view.text(line.text, body)
          const advance = document.createElement('span')
          advance.className = 'mr-dialog-advance'
          advance.textContent = '▼ 点击 / 空格继续'
          panel.append(header, body, advance)
          region.append(panel)
          const progress = () => {
            if (!view.available() || Date.now() < restoreAt) return
            if (hidden) hide()
            else view.finish(undefined)
          }
          view.listen(surface, 'click', (event) => {
            // 点在对话框、播放区空白处或舞台上都推进（舞台根节点 .mr-stage 在播放区最前，Q61 A1）
            const target = event.target as Element
            if (!region.contains(target) && target !== surface && !target.closest?.('.mr-stage')) return
            if (target.closest('button, a, input, textarea, select')) return
            progress()
          })
          view.listen(surface, 'keydown', (event) => {
            const key = event as KeyboardEvent
            if (!region.contains(key.target as Node) && key.target !== surface) return
            if (key.repeat || !view.available()) return
            if (key.key === 'Escape') {
              key.preventDefault()
              ctx.emit('platform:on-ui-request', { view: 'menu' })
            } else if ((key.key === ' ' || key.key === 'Enter') && !(key.target as Element).closest('button, input, textarea, select')) {
              key.preventDefault()
              progress()
            }
          })
        })
      },
    },
    choice: {
      choose(request, signal) {
        return render<number>(signal, (view) => {
          const { document, region, surface } = view
          region.classList.add('mr-choice-view')
          region.setAttribute('role', 'group')
          region.setAttribute('aria-label', '选择分支')
          const panel = document.createElement('div')
          panel.className = 'mr-choice-panel'
          if (request.prompt !== undefined) {
            const prompt = document.createElement('h2')
            prompt.className = 'mr-choice-prompt'
            view.text(request.prompt, prompt)
            panel.append(prompt)
          }
          const buttons = request.options.map((option, index) => {
            const button = document.createElement('button')
            button.className = 'mr-choice-option'
            button.type = 'button'
            button.disabled = !option.enabled
            button.setAttribute('aria-disabled', String(!option.enabled))
            const number = document.createElement('span')
            number.className = 'mr-choice-number'
            number.textContent = String(index + 1).padStart(2, '0')
            const label = document.createElement('span')
            label.className = 'mr-choice-label'
            view.text(option.text, label)
            button.append(number, label)
            if (!option.enabled) {
              const hint = document.createElement('span')
              hint.className = 'mr-choice-hint'
              view.text(option.hint ?? '条件未达成', hint)
              button.append(hint)
            }
            view.listen(button, 'click', () => { if (view.available() && option.enabled) view.finish(index) })
            panel.append(button)
            return button
          })
          const enabled = buttons.filter((button) => !button.disabled)
          if (!enabled.length) throw new Error('选项全部不可选')
          region.append(panel)
          view.listen(surface, 'keydown', (event) => {
            const key = event as KeyboardEvent
            if (!region.contains(key.target as Node) && key.target !== surface) return
            if (key.repeat || !view.available()) return
            if (key.key === 'Escape') {
              key.preventDefault()
              ctx.emit('platform:on-ui-request', { view: 'menu' })
            } else if (['Tab', 'ArrowDown', 'ArrowUp'].includes(key.key)) {
              key.preventDefault()
              const current = enabled.indexOf(document.activeElement as HTMLButtonElement)
              const direction = key.key === 'ArrowUp' || (key.key === 'Tab' && key.shiftKey) ? -1 : 1
              enabled[(current + direction + enabled.length) % enabled.length]!.focus()
            } else if (/^[1-9]$/.test(key.key)) {
              key.preventDefault()
              const index = Number(key.key) - 1
              if (request.options[index]?.enabled) view.finish(index)
            }
          })
        })
      },
    },
  }
}
