// SPDX-License-Identifier: AGPL-3.0-only
// 使用真实播放器与浏览器输入核对积木操作及响应式工作区。
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import * as asset from '../../src/core/asset/index'
import * as audio from '../../src/core/audio/index'
import * as author from '../../src/core/author/index'
import * as scriptplay from '../../src/core/scriptplay/index'
import * as stage from '../../src/core/stage/index'
import * as textModule from '../../src/core/text/index'
import { editorPlayback } from '../../src/boot/editor-playback'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import '../../src/shell/shell.css'
import '../../src/shell/playback.css'

let host: Harness | undefined
let panel: ReturnType<typeof createEditorDraftPanel> | undefined
let shell: HTMLElement | undefined
let viewport: { width: number; height: number } | undefined
afterEach(async () => {
  panel?.setActive(false)
  shell?.remove()
  await host?.dispose()
  if (viewport) await page.viewport(viewport.width, viewport.height)
  host = undefined; panel = undefined; shell = undefined; viewport = undefined
})
const wait = (check: () => void) => vi.waitFor(check, { timeout: 3000, interval: 25 })
const text = () => panel?.querySelector('.adv-dialog-text')?.textContent
const slot = (boundary: number) => panel!.querySelector<HTMLButtonElement>('.editor-slot[data-boundary="' + boundary + '"]')!
const tile = () => [...panel!.querySelectorAll<HTMLButtonElement>('.editor-template')].find(b => b.textContent === '台词')!
const capture = async (name: string) => {
  if (import.meta.env.VITE_EDITOR_CAPTURE === '1') await page.screenshot({ path: '__screenshots__/editor-block-layout/' + name + '.png' })
}
async function setup(width: number, height: number) {
  viewport = { width: innerWidth, height: innerHeight }
  await page.viewport(width, height)
  let control!: author.AuthorControl
  host = await startKernel({ author: true, scriptplay: true, asset: true, text: true, audio: true, stage: true,
    onAuthorControl: value => { control = value } })
  control.load({ ir: '1.1', id: 'draft:story', entry: 'start', nodes: { start: { body: [
    { op: 'core:say', args: { text: '从积木拼出你的故事。' } },
    { op: 'core:say', args: { text: '拖动改变顺序，舞台立即呈现。' } },
    { op: 'core:end', args: {} },
  ] } }, edges: [] })
  const playback = editorPlayback(host.root, () => new Context(),
    { text: textModule, asset, scriptplay, stage, audio, author }, host.control)
  panel = createEditorDraftPanel(control, playback)
  shell = document.createElement('div')
  shell.className = 'app-shell'
  const main = document.createElement('main')
  main.className = 'main'
  main.append(panel); shell.append(main); document.body.append(shell)
  panel.setActive(true)
  await wait(() => expect(text()).toBe('从积木拼出你的故事。'))
  await document.fonts.ready
  return { panel, control }
}
function fits() {
  const bounds = panel!.getBoundingClientRect()
  expect(panel!.scrollWidth).toBeLessThanOrEqual(panel!.clientWidth + 1)
  for (const el of panel!.querySelectorAll<HTMLElement>('button,input,textarea,select')) {
    if (!el.checkVisibility({ checkVisibilityCSS: true })) continue
    const rect = el.getBoundingClientRect()
    expect(rect.left, el.getAttribute('aria-label') ?? el.textContent ?? '').toBeGreaterThanOrEqual(bounds.left)
    expect(rect.right, el.getAttribute('aria-label') ?? el.textContent ?? '').toBeLessThanOrEqual(bounds.right + 1)
  }
}

describe('积木工作区的真实输入与响应式布局', () => {
  it('桌面默认三分区，拖入和重排即时更新实际舞台，宽屏可切换代码并排', async () => {
    const { panel, control } = await setup(1440, 960)
    const palette = panel.querySelector<HTMLElement>('.editor-palette')!
    const canvas = panel.querySelector<HTMLElement>('.editor-stack-canvas')!
    const player = panel.querySelector<HTMLElement>('.editor-player')!
    expect(palette.querySelector('h3')!.textContent).toBe('积木库')
    expect(canvas.querySelector('h3')!.textContent).toBe('当前节点脚本')
    expect(player.querySelector('h3')!.textContent).toBe('节点预览')
    expect(palette.getBoundingClientRect().right).toBeLessThanOrEqual(canvas.getBoundingClientRect().left)
    expect(canvas.getBoundingClientRect().right).toBeLessThanOrEqual(player.getBoundingClientRect().left)
    fits()
    await userEvent.dragAndDrop(panel.querySelector<HTMLButtonElement>('.editor-handle')!, slot(2))
    await wait(() => expect(text()).toBe('拖动改变顺序，舞台立即呈现。'))
    await userEvent.dragAndDrop(tile(), slot(0))
    const field = panel.querySelector<HTMLTextAreaElement>('.editor-block textarea')!
    await userEvent.fill(field, '新的台词，立即预览。')
    await wait(() => expect(text()).toBe('新的台词，立即预览。'))
    expect((control.snapshot()!.nodes as Record<string, { body: unknown[] }>).start!.body).toHaveLength(4)
    tile().focus()
    await userEvent.keyboard(' {Home}')
    expect(panel.querySelector('.editor-slot.is-target')).toBe(slot(0))
    await capture('desktop')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(panel.querySelector<HTMLButtonElement>('.editor-modes [data-mode="split"]')!)
    const blocks = panel.querySelector<HTMLElement>('.editor-blocks')!.getBoundingClientRect()
    const code = panel.querySelector<HTMLElement>('.editor-code')!.getBoundingClientRect()
    expect(blocks.right).toBeLessThanOrEqual(code.left)
    fits()
    await capture('desktop-split')
  })

  it('真实鼠标可拖入、重排并继续点击，键盘取消后辅助点击立即生效', async () => {
    const { panel, control } = await setup(1280, 1000)
    const body = () => (control.snapshot()!.nodes as Record<string, { body: Array<{ args?: { text?: string } }> }>).start!.body
    await userEvent.dragAndDrop(tile(), slot(1))
    expect(body().map(item => item.args?.text)).toEqual(['从积木拼出你的故事。', '', '拖动改变顺序，舞台立即呈现。', undefined])
    await userEvent.dragAndDrop(panel.querySelector<HTMLButtonElement>('.editor-handle')!, slot(2))
    expect(body().map(item => item.args?.text)).toEqual(['', '从积木拼出你的故事。', '拖动改变顺序，舞台立即呈现。', undefined])
    await userEvent.click(tile())
    expect(body()).toHaveLength(5)
    let source = tile()
    source.focus()
    await userEvent.keyboard(' {Escape}')
    source.click()
    expect(body()).toHaveLength(6)
    source = tile()
    source.focus()
    await userEvent.keyboard(' {Tab}')
    source.click()
    expect(body()).toHaveLength(7)
    expect(panel.querySelector('.editor-drag-ghost')).toBeNull()
    expect(panel.querySelector('.editor-slot.is-target')).toBeNull()
  })

  it('手机竖屏各区顺序清楚，所有可见编辑控件与预览保持在视口内', async () => {
    const { panel } = await setup(390, 844)
    const palette = panel.querySelector<HTMLElement>('.editor-palette')!
    const canvas = panel.querySelector<HTMLElement>('.editor-stack-canvas')!
    const player = panel.querySelector<HTMLElement>('.editor-player')!
    expect(palette.getBoundingClientRect().bottom).toBeLessThanOrEqual(canvas.getBoundingClientRect().top)
    expect(canvas.getBoundingClientRect().bottom).toBeLessThanOrEqual(player.getBoundingClientRect().top)
    fits()
    await capture('mobile-library')
    canvas.scrollIntoView({ block: 'start' })
    await capture('mobile-stack')
    player.scrollIntoView({ block: 'start' })
    expect(text()).toBe('从积木拼出你的故事。')
    await capture('mobile-preview')
  })

  it('窄屏可逐层编辑布尔条件，嵌套结果仍是原剧本 IR 且字段不越出面板', async () => {
    const { panel, control } = await setup(390, 844)
    await userEvent.click(panel.querySelector<HTMLDetailsElement>('.editor-library [data-group="流程"]')!.querySelector('summary')!)
    await userEvent.click([...panel.querySelectorAll<HTMLButtonElement>('.editor-template')].find(button => button.textContent === '条件跳转')!)
    const condition = () => [...panel.querySelectorAll<HTMLElement>('.editor-block')]
      .find(block => block.querySelector('strong')?.textContent === '条件跳转')!.querySelector<HTMLElement>(':scope > .editor-group')!
    for (const title of ['全部满足', '任一满足', '取反']) {
      await userEvent.click([...condition().querySelectorAll<HTMLButtonElement>(':scope > .editor-actions > button')].find(button => button.textContent === title)!)
    }
    await userEvent.fill(condition().querySelector<HTMLInputElement>('input')!, 'draft:review')
    const graph = control.snapshot() as { nodes: Record<string, { body: Array<{ op: string; args?: Record<string, unknown> }> }> }
    const instruction = graph.nodes.start!.body.find(item => item.op === 'core:jump-if')!
    expect(instruction.args!.when).toEqual({ not: { any: [
      { all: [{ flag: 'draft:review', op: 'set' }, { flag: '', op: 'set' }] }, { flag: '', op: 'set' },
    ] } })
    fits()
    condition().scrollIntoView({ block: 'start' })
    await capture('mobile-conditions')
  })
})
