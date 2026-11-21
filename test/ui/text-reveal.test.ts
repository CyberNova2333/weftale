// 逐字显示（设计文稿附录 D Q56／Q67，doc-v1.56.0）：text:shaper@1 内置条目与内置对话框的「首击显示全文、次击推进」。只在网页端跑。
import { standardInputRoute } from '../../src/shared/input-route'
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { builtinShaper } from '../../src/core/text/shaper'
import { paint } from '../../src/core/text/view'
import { builtinRenderers } from '../../src/core/scriptplay/renderers'
import type { IrText, TextRun } from '../../src/shared/ir'

const roots: HTMLElement[] = []
afterEach(() => {
  for (const r of roots.splice(0)) r.remove()
  vi.useRealTimers()
})

const visible = (el: Element) => [...el.querySelectorAll('span span')].filter((s) => (s as HTMLElement).style.visibility !== 'hidden').map((s) => s.textContent).join('')

describe('text:shaper@1 内置条目', () => {
  it('先排好全文再逐字显示；按字素簇，不拆开代理对与组合字符；中止即显示全文', async () => {
    const box = document.createElement('div')
    document.body.append(box)
    roots.push(box)
    const runs: TextRun[] = [{ text: '甲👍🏽' }, { text: 'é!', bold: true }]
    paint(box, runs)
    const width = box.getBoundingClientRect().width
    const ctl = new AbortController()
    const done = builtinShaper.reveal(box, runs, { cps: 20, signal: ctl.signal })
    expect(visible(box)).toBe('甲')
    expect(box.getBoundingClientRect().width).toBe(width)
    await new Promise((r) => setTimeout(r, 120))
    expect(['甲👍🏽', '甲👍🏽é']).toContain(visible(box))
    ctl.abort()
    await done
    expect(visible(box)).toBe('甲👍🏽é!')
  })
  it('cps 为 0 或已中止：不拆字、直接兑现', async () => {
    const box = document.createElement('div')
    paint(box, [{ text: '全文' }])
    await builtinShaper.reveal(box, [{ text: '全文' }], { cps: 0 })
    expect(box.querySelectorAll('span span')).toHaveLength(0)
  })
})

describe('内置对话框的逐字显示（Q67 B2）', () => {
  it('逐字过程中第一下点击立即显示全文，第二下才推进', async () => {
    vi.useFakeTimers()
    const surface = document.createElement('section')
    document.body.append(surface)
    roots.push(surface)
    const ctx = new Context()
    const reveals: AbortSignal[] = []
    ctx.provide('input:route', standardInputRoute)
    ctx.provide('platform:host', { surface: () => surface })
    ctx.provide('text:view', {
      speed: () => 30,
      render: (text: IrText, target: Element, options?: { reveal?: { cps: number; signal?: AbortSignal } }) => {
        target.textContent = String(text)
        const signal = options?.reveal?.signal
        if (!options?.reveal?.cps || !signal) return Promise.resolve()
        reveals.push(signal)
        return new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }))
      },
    })
    ctx.provide('i18n:runtime', { subscribe: () => () => {} })
    const renderers = builtinRenderers(ctx)
    let done = false
    void renderers.dialog.say({ text: '很长的一句台词' }).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(200)
    const view = surface.querySelector<HTMLElement>('.adv-dialog-view')!
    expect(reveals).toHaveLength(1)
    view.click()
    await vi.advanceTimersByTimeAsync(10)
    expect(reveals[0]!.aborted).toBe(true)
    expect(done).toBe(false)
    view.click()
    await vi.advanceTimersByTimeAsync(10)
    expect(done).toBe(true)
  })
})
