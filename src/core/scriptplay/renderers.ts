import type { Context } from 'cordis'
import type { IrText } from '../../shared/ir'
import type { ChoiceRenderer, DialogRenderer } from './vm'
import type { AutoplayPolicy } from './autoplay'

/** Text 的 text:view 形状（只经 Cordis 取得，L2、L3）；reveal 与 speed 见附录 D Q56／Q67。 */
interface TextView {
  render(text: IrText, container: Element, options?: { reveal?: { cps: number; signal?: AbortSignal } }): Promise<void>
  speed?(): number
}
interface Language { subscribe(listener: () => void): () => void }
interface Platform { surface(): unknown }
/** Audio 的 audio:channel 形状（只经 Cordis 取得，L2、L3）；core:say 的 voice 由内置对话框经它播放（Q56）。 */
interface AudioChannel { playVoice(vpath: string): Promise<void>; stop(channel: 'voice'): void }

export interface RendererOptions {
  /** autoplay:policy@1 的生效条目（Q65）：自动与快进由内置对话框按它推进。 */
  autoplay(): AutoplayPolicy | undefined
}

export function builtinRenderers(ctx: Context, options: RendererOptions = { autoplay: () => undefined }): { dialog: DialogRenderer; choice: ChoiceRenderer } {
  let cancelCurrent: (() => void) | undefined
  ctx.effect(() => () => cancelCurrent?.())

  function render<Value>(signal: AbortSignal | undefined, create: (view: {
    surface: HTMLElement
    region: HTMLElement
    document: Document
    text(value: IrText, target: HTMLElement): void
    /** 逐字显示的文字（Q67）：首次按 cps 逐字，换语言重画时直接显示全文。 */
    reveal(value: IrText, target: HTMLElement, cps: number): void
    /** 是否仍在逐字显示中。 */
    revealing(): boolean
    /** 立即显示全文。 */
    skip(): void
    /** 逐字显示完毕时执行。 */
    onRevealed(listener: () => void): void
    listen(target: EventTarget, event: string, listener: (event: Event) => void): void
    available(): boolean
    finish(value: Value): void
    /** 本次渲染结束（推进、停止或读档）时执行。 */
    onClose(dispose: () => void): void
    /** 文字画好（含换语言后重画）时执行。 */
    onReady(listener: () => void): void
    /** 文字已画好、尚未结束、页面可见（不含防连击间隔，供自动与快进用）。 */
    ready(): boolean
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
      const texts: Array<{ value: IrText; target: HTMLElement; cps?: number }> = []
      const readyListeners: Array<() => void> = []
      const revealedListeners: Array<() => void> = []
      let revealCtl: AbortController | undefined
      let revealing = false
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
      cleanup.push(() => revealCtl?.abort())
      const paint = async () => {
        const current = ++revision
        ready = false
        revealCtl?.abort()
        try {
          await Promise.all(texts.filter((t) => t.cps === undefined).map(({ value, target }) => text.render(value, target)))
          if (settled || current !== revision) return
          // 逐字显示不挡住「可推进」：先显示其余文字，正文另行逐字；换语言重画时直接显示全文（Q67）
          for (const t of texts.filter((x) => x.cps !== undefined)) {
            const ctl = new AbortController()
            revealCtl = ctl
            revealing = true
            text.render(t.value, t.target, { reveal: { cps: current === 1 ? t.cps! : 0, signal: ctl.signal } }).then(() => {
              if (revealCtl !== ctl || settled) return
              revealing = false
              for (const listener of revealedListeners) listener()
            }, (error) => {
              if (!settled && current === revision) finish(undefined, error)
            })
          }
          ready = true
          acceptAt = Date.now() + 150
          for (const listener of readyListeners) listener()
          if (!surface.closest('[inert]')) (region.classList.contains('mr-dialog-view') ? region : region.querySelector<HTMLElement>('button:not(:disabled)') ?? region).focus()
        } catch (error) {
          if (!settled && current === revision) finish(undefined, error)
        }
      }
      try {
        create({
          surface, region, document,
          text: (value, target) => { texts.push({ value, target }) },
          reveal: (value, target, cps) => { texts.push({ value, target, cps }) },
          revealing: () => revealing,
          skip: () => revealCtl?.abort(),
          onRevealed: (listener) => { revealedListeners.push(listener) },
          listen(target, event, listener) {
            target.addEventListener(event, listener)
            cleanup.push(() => target.removeEventListener(event, listener))
          },
          available: () => !settled && ready && Date.now() >= acceptAt && !document.hidden && !surface.closest('[inert], [hidden]') && document.defaultView?.getComputedStyle(region).visibility !== 'hidden',
          finish: (value) => finish(value),
          onClose: (dispose) => { cleanup.push(dispose) },
          onReady: (listener) => { readyListeners.push(listener) },
          ready: () => !settled && ready && !document.hidden && !surface.closest('[inert], [hidden]'),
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
          // 自动与快进（Q56、Q58、Q65）：快进中不播语音、文字画好即推进；自动在语音结束（或没有语音）后等 delayMs 推进
          const policy = options.autoplay()
          const fastNow = policy?.get().mode === 'fast'
          let voiceDone = true
          let timer: ReturnType<typeof setTimeout> | undefined
          const stopTimer = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined } }
          const drive = () => {
            const state = policy?.get()
            if (!state || state.mode === 'off') return stopTimer()
            if (!view.ready()) return
            if (state.mode === 'fast') {
              view.skip()
              return view.finish(undefined)
            }
            // 自动：等逐字显示完、语音结束后再计 delayMs（Q67）
            if (voiceDone && !view.revealing() && timer === undefined) {
              timer = setTimeout(() => {
                timer = undefined
                if (policy?.get().mode === 'auto' && view.ready()) view.finish(undefined)
              }, state.delayMs)
            }
          }
          if (policy) {
            const unsubscribe = policy.subscribe(() => { stopTimer(); drive() })
            view.onClose(() => { unsubscribe(); stopTimer() })
            view.onReady(drive)
            view.onRevealed(drive)
          }
          if (line.voice && !fastNow) {
            const audio = ctx.get('audio:channel') as AudioChannel | undefined
            const badge = (text: string) => {
              const voice = document.createElement('span')
              voice.className = 'mr-voice'
              voice.textContent = text
              header.insertBefore(voice, header.querySelector('.mr-dialog-tools'))
            }
            if (!audio) badge('已配置语音 · 音频暂未提供')
            else {
              voiceDone = false
              const voicePath = line.voice
              const off = ctx.on('audio:on-voice', (event) => {
                if (event.vpath !== voicePath || event.state !== 'end') return
                voiceDone = true
                drive()
              })
              view.onClose(() => off())
              audio.playVoice(voicePath).catch(() => {
                badge('语音播放失败')
                voiceDone = true
                drive()
              })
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
          // 逐字显示（Q56、Q67）：快进中直接显示全文
          view.reveal(line.text, body, fastNow ? 0 : (ctx.get('text:view') as TextView | undefined)?.speed?.() ?? 40)
          const advance = document.createElement('span')
          advance.className = 'mr-dialog-advance'
          advance.textContent = '▼ 点击 / 空格继续'
          panel.append(header, body, advance)
          region.append(panel)
          const progress = () => {
            if (!view.available() || Date.now() < restoreAt) return
            if (hidden) hide()
            // 逐字过程中：第一下立即显示全文，第二下才推进（Q67）
            else if (view.revealing()) view.skip()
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
