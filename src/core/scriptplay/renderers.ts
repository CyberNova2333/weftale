// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import type { Context } from 'cordis'
import { STORY_INPUT_EVENT, isEditing, readInput, repeatedActivation, stepChoiceFocus, type InputRoute, type InputTarget } from '../../shared/input-route'
import type { IrText } from '../../shared/ir'
import type { ChoiceRenderer, DialogRenderer } from './vm'
import type { AutoplayPolicy } from './autoplay'
import { notify } from '../../shared/notify'

/** Text 的 text:view 形状（只经 Cordis 取得，L2、L3）；reveal 与 speed 见附录 D Q56／Q67。 */
interface TextView {
  render(text: IrText, container: Element, options?: { reveal?: { cps: number; signal?: AbortSignal } }): Promise<void>
  speed?(): number
}
// 播放栏位于剧本渲染区域之外，两者共用同一播放区。
const fromBackButton = (event: Event) => (event.target as Element | null)?.closest?.('.playback-bar [data-input="back"]')
interface Language { subscribe(listener: () => void): () => void }
interface Platform { surface(): unknown }
/** Audio 的 audio:channel 形状（只经 Cordis 取得，L2、L3）；core:say 的 voice 由内置对话框经它播放（Q56）。 */
interface AudioChannel { playVoice(vpath: string): Promise<void>; stop(channel: 'voice'): void }
/** audio:mixer 的解锁查询（Q59）：未解锁时 voice 直接丢弃，不会有结束事件。 */
interface AudioMixer { unlocked(): boolean }

export interface RendererOptions {
  focusOnRender?: boolean
  /** autoplay:policy@1 的生效条目（Q65）：自动与快进由内置对话框按它推进。 */
  autoplay(): AutoplayPolicy | undefined
}

export function builtinRenderers(ctx: Context, options: RendererOptions = { autoplay: () => undefined }): { dialog: DialogRenderer; choice: ChoiceRenderer } {
  let cancelCurrent: (() => void) | undefined
  ctx.effect(() => () => cancelCurrent?.())
  // 快进遇到未读台词时，VM 先以 unread 切回 off 再交台词（Q65）：常驻订阅记下，交到的那一句标出未读并说明为什么停
  let unreadStop = false
  let watched: AutoplayPolicy | undefined
  let unwatch: (() => void) | undefined
  const watch = () => {
    const policy = options.autoplay()
    if (policy === watched) return
    unwatch?.()
    watched = policy
    unreadStop = false
    unwatch = policy?.subscribe((_state, reason) => { if (reason === 'unread') unreadStop = true })
  }
  watch()
  ctx.effect(() => () => unwatch?.())

  function render<Value>(signal: AbortSignal | undefined, create: (view: {
    input(target: InputTarget, event: Event): ReturnType<InputRoute['resolve']>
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
      const route = ctx.get('input:route') as InputRoute | undefined
      const language = ctx.get('i18n:runtime') as Language | undefined
      if (!surface?.ownerDocument || !text || !language) return reject(new Error('内置渲染器缺少播放区或文字服务'))
      if (!route) return reject(new Error('内置渲染器缺少输入路由'))
      if (signal?.aborted) return reject(new DOMException('剧本已停止', 'AbortError'))
      const document = surface.ownerDocument
      const region = document.createElement('section')
      region.className = 'adv-play-view'
      region.dataset.skin = 'playback.view'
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
          if (options.focusOnRender !== false && !surface.closest('[inert]')) (region.classList.contains('adv-dialog-view') ? region : region.querySelector<HTMLElement>('button:not(:disabled)') ?? region).focus()
        } catch (error) {
          if (!settled && current === revision) finish(undefined, error)
        }
      }
      try {
        create({
          surface, region, document, input: (target, event) => readInput(route, target, event),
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
          region.classList.add('adv-dialog-view')
          region.tabIndex = 0
          region.setAttribute('aria-label', '剧本对话，点击或按推进键继续')
          const panel = document.createElement('div')
          panel.className = 'adv-dialog-panel'
          panel.dataset.skin = 'dialog.panel'
          const header = document.createElement('div')
          header.className = 'adv-dialog-head'
          header.dataset.skin = 'dialog.head'
          if (line.speaker !== undefined && line.speaker !== null && line.speaker !== '' && (!Array.isArray(line.speaker) || line.speaker.some((run) => run.text))) {
            const speaker = document.createElement('span')
            speaker.className = 'adv-speaker'
            speaker.dataset.skin = 'dialog.speaker'
            view.text(line.speaker, speaker)
            header.append(speaker)
          }
          // 快进因未读停在这句：说话人旁标出未读、对话框上方说明为什么停（设计稿 02 §3），推进即消失
          watch()
          if (unreadStop) {
            unreadStop = false
            const badge = document.createElement('span')
            badge.className = 'adv-unread-badge'
            badge.dataset.skin = 'dialog.unread.badge'
            badge.textContent = '★ 未读新台词'
            header.append(badge)
            const notice = document.createElement('div')
            notice.className = 'adv-unread-notice'
            notice.dataset.skin = 'dialog.unread.notice'
            notice.setAttribute('role', 'status')
            notice.textContent = 'ℹ 遭遇未读新剧本 · 快进已自动停止'
            region.append(notice)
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
            const unsubscribe = policy.subscribe(() => { stopTimer(); refreshTools(); drive() })
            view.onClose(() => { unsubscribe(); stopTimer() })
            view.onReady(drive)
            view.onRevealed(drive)
          }
          if (line.voice && !fastNow) {
            const audio = ctx.get('audio:channel') as AudioChannel | undefined
            const badge = (text: string) => {
              const voice = document.createElement('span')
              voice.className = 'adv-voice'
              voice.dataset.skin = 'dialog.voice'
              voice.textContent = text
              header.insertBefore(voice, header.querySelector('.adv-dialog-tools'))
            }
            const mixer = ctx.get('audio:mixer') as AudioMixer | undefined
            if (!audio) badge('已配置语音 · 音频暂未提供')
            else if (mixer?.unlocked() === false) {
              // Q59：解锁前 voice 直接丢弃，这一句按没有语音处理（Q65），自动照常推进；解锁提示由外壳负责
              audio.playVoice(line.voice).catch(() => undefined)
            } else {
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
          toolbar.className = 'adv-dialog-tools'
          toolbar.dataset.skin = 'dialog.toolbar'
          toolbar.setAttribute('aria-label', '对话工具')
          let restoreAt = 0
          /** 显式设置显示状态：面板、标签与「隐藏」按钮读同一处，不用取反避免与 DOM 不同步。 */
          const setHidden = (value: boolean) => {
            panel.hidden = value
            region.setAttribute('aria-label', value ? '点击恢复对话框，不推进剧本' : '剧本对话，点击或按推进键继续')
            region.focus()
            restoreAt = Date.now() + 150
          }
          const hide = () => setHidden(!panel.hidden)
          // 工具条（设计稿 02 §2；Phase 1 的存读档、隐藏保留；Q125 新增快存／快读）：AUTO／SKIP 改 autoplay:policy@1，LOG、快存／快读、存读档与设置请外壳响应（Q65、Q69、Q125）
          const toggle = (mode: 'auto' | 'fast') => {
            const current = options.autoplay()
            if (!current) return
            current.set({ mode: current.get().mode === mode ? 'off' : mode })
          }
          type Tool = 'auto' | 'fast' | 'log' | 'qsave' | 'qload' | 'save' | 'hide' | 'settings'
          const tools = {} as Record<Tool, HTMLButtonElement>
          const actions: Array<[Tool, string, () => void]> = [
            ['auto', 'AUTO', () => toggle('auto')],
            ['fast', 'SKIP', () => toggle('fast')],
            ['log', 'LOG', () => notify(ctx, 'platform:on-ui-request', { view: 'history' })],
            ['qsave', '快存', () => notify(ctx, 'platform:on-ui-request', { view: 'quick-save' })],
            ['qload', '快读', () => notify(ctx, 'platform:on-ui-request', { view: 'quick-load' })],
            ['save', '存读档', () => notify(ctx, 'platform:on-ui-request', { view: 'save' })],
            ['hide', '隐藏', () => hide()],
            ['settings', '设置', () => notify(ctx, 'platform:on-ui-request', { view: 'settings' })],
          ]
          for (const [name, label, act] of actions) {
            const button = document.createElement('button')
            button.type = 'button'
            button.className = `adv-tool adv-tool-${name}`
            button.dataset.skin = `dialog.tool.${name}`
            button.textContent = label
            view.listen(button, 'click', () => { if (view.available()) act() })
            tools[name] = button
            toolbar.append(button)
          }
          header.append(toolbar)
          const body = document.createElement('div')
          body.className = 'adv-dialog-text'
          body.dataset.skin = 'dialog.text'
          body.setAttribute('aria-live', 'polite')
          // 逐字显示（Q56、Q67）：快进中直接显示全文
          view.reveal(line.text, body, fastNow ? 0 : (ctx.get('text:view') as TextView | undefined)?.speed?.() ?? 40)
          const advance = document.createElement('span')
          advance.className = 'adv-dialog-advance'
          advance.dataset.skin = 'dialog.advance'
          function refreshTools() {
            const current = options.autoplay()
            const mode = current?.get().mode ?? 'off'
            tools.auto.disabled = !current
            tools.fast.disabled = !current
            tools.auto.classList.toggle('active', mode === 'auto')
            tools.fast.classList.toggle('active', mode === 'fast')
            tools.auto.setAttribute('aria-pressed', String(mode === 'auto'))
            tools.fast.setAttribute('aria-pressed', String(mode === 'fast'))
            tools.auto.textContent = mode === 'auto' ? 'AUTO · 播中' : 'AUTO'
            tools.fast.textContent = mode === 'fast' ? 'SKIP · 快进中' : 'SKIP'
            advance.textContent = mode === 'auto' ? '自动推进中' : mode === 'fast' ? '高速快进中' : '▼ 点击或按推进键继续'
          }
          refreshTools()
          panel.append(header, body, advance)
          region.prepend(panel)
          const progress = () => {
            if (!view.available() || Date.now() < restoreAt) return
            if (panel.hidden) setHidden(false)
            // 逐字过程中：第一下立即显示全文，第二下才推进（Q67）
            else if (view.revealing()) view.skip()
            else view.finish(undefined)
          }
          const back = () => {
            const current = options.autoplay()
            if (panel.hidden) setHidden(false)
            else if (current && current.get().mode !== 'off') current.set({ mode: 'off' })
            else notify(ctx, 'platform:on-ui-request', { view: 'menu' })
          }
          view.listen(surface, 'click', (event) => {
            const target = event.target as Element
            if (!view.available() || !target.closest) return
            if (fromBackButton(event)) {
              if (view.input('back', event)?.type === 'back') back()
              return
            }
            if (!region.contains(target) && target !== surface && !target.closest('.adv-stage')) return
            if (target.closest('button, a, input, textarea, select, [contenteditable]')) return
            if (view.input('story', event)?.type === 'advance') progress()
          })
          view.listen(surface, 'keydown', (event) => {
            const key = event as KeyboardEvent
            if (repeatedActivation(key) && fromBackButton(key)) key.preventDefault()
            if (!region.contains(key.target as Node) && key.target !== surface && !(fromBackButton(key) && view.input('control', key)?.type === 'back')) return
            if (key.defaultPrevented || key.isComposing || key.repeat || isEditing(key.target) || !view.available()) return
            const control = (key.target as Element).closest('button, a, input, textarea, select, [contenteditable]')
            const action = view.input(control ? 'control' : 'story', key)
            if (action?.type === 'back') {
              key.preventDefault()
              back()
            } else if (action?.type === 'advance') {
              key.preventDefault()
              progress()
            } else if (!key.ctrlKey && !key.metaKey && !key.altKey && !key.shiftKey && key.key === 'F5') {
              key.preventDefault()
              notify(ctx, 'platform:on-ui-request', { view: 'quick-save' })
            } else if (!key.ctrlKey && !key.metaKey && !key.altKey && !key.shiftKey && key.key === 'F9') {
              key.preventDefault()
              notify(ctx, 'platform:on-ui-request', { view: 'quick-load' })
            } else if (!key.ctrlKey && !key.metaKey && !key.altKey && /^[asl]$/i.test(key.key)) {
              // A／S／L：自动、快进、历史（设计稿 05 §3）
              key.preventDefault()
              const letter = key.key.toLowerCase()
              if (letter === 'l') notify(ctx, 'platform:on-ui-request', { view: 'history' })
              else toggle(letter === 'a' ? 'auto' : 'fast')
            }
          })
          view.listen(surface, STORY_INPUT_EVENT, (event) => {
            if (event.defaultPrevented || !view.available()) return
            const action = view.input('story', event)
            if (action?.type === 'back') {
              event.preventDefault()
              back()
            } else if (action?.type === 'advance') {
              event.preventDefault()
              progress()
            } else if (action?.type === 'history') {
              event.preventDefault()
              notify(ctx, 'platform:on-ui-request', { view: 'history' })
            } else if (action?.type === 'toggle-hide') {
              event.preventDefault()
              hide()
            } else if (action?.type === 'toggle-auto') {
              event.preventDefault()
              toggle('auto')
            } else if (action?.type === 'toggle-fast') {
              event.preventDefault()
              toggle('fast')
            }
          })
        })
      },
    },
    choice: {
      choose(request, signal) {
        return render<number>(signal, (view) => {
          const { document, region, surface } = view
          region.classList.add('adv-choice-view')
          region.setAttribute('role', 'group')
          region.setAttribute('aria-label', '选择分支')
          const panel = document.createElement('div')
          panel.className = 'adv-choice-panel'
          panel.dataset.skin = 'choice.panel'
          if (request.prompt !== undefined) {
            const prompt = document.createElement('h2')
            prompt.className = 'adv-choice-prompt'
            prompt.dataset.skin = 'choice.prompt'
            view.text(request.prompt, prompt)
            panel.append(prompt)
          }
          const buttons = request.options.map((option, index) => {
            const button = document.createElement('button')
            button.className = 'adv-choice-option'
            button.dataset.skin = 'choice.option'
            button.type = 'button'
            button.disabled = !option.enabled
            button.setAttribute('aria-disabled', String(!option.enabled))
            const number = document.createElement('span')
            number.className = 'adv-choice-number'
            number.dataset.skin = 'choice.option.number'
            number.textContent = String(index + 1).padStart(2, '0')
            const label = document.createElement('span')
            label.className = 'adv-choice-label'
            label.dataset.skin = 'choice.option.text'
            view.text(option.text, label)
            button.append(number, label)
            if (!option.enabled) {
              const hint = document.createElement('span')
              hint.className = 'adv-choice-hint'
              hint.dataset.skin = 'choice.option.hint'
              view.text(option.hint ?? '条件未达成', hint)
              button.append(hint)
            }
            view.listen(button, 'click', (event) => {
              if (view.available() && option.enabled && view.input('option', event)?.type === 'confirm') view.finish(index)
            })
            panel.append(button)
            return button
          })
          const enabled = buttons.filter((button) => !button.disabled)
          if (!enabled.length) throw new Error('选项全部不可选')
          region.append(panel)
          const back = () => notify(ctx, 'platform:on-ui-request', { view: 'menu' })
          view.listen(surface, 'click', (event) => {
            if (fromBackButton(event) &&
              view.available() && view.input('back', event)?.type === 'back') back()
          })
          view.listen(surface, 'keydown', (event) => {
            const key = event as KeyboardEvent
            if (repeatedActivation(key) && fromBackButton(key)) key.preventDefault()
            if (!region.contains(key.target as Node) && key.target !== surface && !(fromBackButton(key) && view.input('control', key)?.type === 'back')) return
            const focused = buttons.indexOf(key.target as HTMLButtonElement)
            if (key.defaultPrevented || isEditing(key.target)) return
            const action = view.input(focused >= 0 ? 'option' : 'choice', key)
            // 焦点按钮由路由确认；连发、输入法或防连击期间也不能让浏览器另合成点击。
            if (focused >= 0 && (key.key === 'Enter' || key.key === ' ')) key.preventDefault()
            if (key.repeat || key.isComposing || !view.available()) return
            if (action?.type === 'back') {
              key.preventDefault()
              back()
            } else if (action?.type === 'confirm') {
              key.preventDefault()
              const index = action.index ?? focused
              if (request.options[index]?.enabled) view.finish(index)
            } else if (action?.type === 'focus' || (key.key === 'Tab' && !key.ctrlKey && !key.altKey && !key.metaKey)) {
              key.preventDefault()
              const current = enabled.indexOf(document.activeElement as HTMLButtonElement)
              const direction = action?.type === 'focus' ? action.direction : key.shiftKey ? -1 : 1
              enabled[(current + direction + enabled.length) % enabled.length]!.focus()
            } else if (!key.ctrlKey && !key.metaKey && !key.altKey && !key.shiftKey && key.key === 'F5') {
              key.preventDefault()
              notify(ctx, 'platform:on-ui-request', { view: 'quick-save' })
            } else if (!key.ctrlKey && !key.metaKey && !key.altKey && !key.shiftKey && key.key === 'F9') {
              key.preventDefault()
              notify(ctx, 'platform:on-ui-request', { view: 'quick-load' })
            }
          })
          view.listen(surface, STORY_INPUT_EVENT, (event) => {
            if (event.defaultPrevented || !view.available()) return
            const detail = (event as CustomEvent<{ type?: string }>).detail
            if (detail?.type !== 'gamepad' && detail?.type !== 'two-finger-tap') return
            const focused = buttons.indexOf(document.activeElement as HTMLButtonElement)
            const focusedEnabled = focused >= 0 && !buttons[focused]!.disabled && request.options[focused]?.enabled === true
            const action = view.input(focusedEnabled ? 'option' : 'choice', event)
            if (action?.type === 'back') {
              event.preventDefault()
              back()
            } else if (action?.type === 'focus') {
              event.preventDefault()
              stepChoiceFocus(buttons, document.activeElement, action.direction)?.focus()
            } else if (action?.type === 'confirm') {
              event.preventDefault()
              const index = action.index ?? (focusedEnabled ? focused : -1)
              if (index >= 0 && !buttons[index]?.disabled && request.options[index]?.enabled) view.finish(index)
            }
          })
        })
      },
    },
  }
}
