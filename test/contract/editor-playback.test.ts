// SPDX-License-Identifier: AGPL-3.0-only
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { editorPlayback } from '../../src/boot/editor-playback'
import * as scriptplay from '../../src/core/scriptplay/index'
import * as audio from '../../src/core/audio/index'
import * as stage from '../../src/core/stage/index'
import type { AuthorControl } from '../../src/core/author/index'
import type { ScriptGraph } from '../../src/shared/ir'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import { nodeProgram, playtestProgram } from '../../src/shell/editor-program'
import { baseManifest, makeUnit } from '../helpers/packs'
import { wav } from '../helpers/wav'
import type { SaveSlotsService, ProgressStatsService } from '../../src/core/save/index'
import type { ImplSlot } from '../../src/shared/slots'
import { startKernel, type Harness } from '../helpers/kernel-harness'

let host: Harness
const clean: Array<() => void> = []
afterEach(async () => { for (const dispose of clean.splice(0).reverse()) dispose(); await host?.dispose() })
const say = (text: string) => ({ op: 'core:say', args: { text } })
const end = { op: 'core:end' }
const graph = (): ScriptGraph => ({ ir: '1.1', id: 'demo:story', entry: 'start',
  nodes: { start: { body: [say('甲')] }, finish: { body: [end] } }, edges: [{ from: 'start', to: 'finish' }] })
async function setup(save = false) {
  let control!: AuthorControl
  const gameSurface = typeof document === 'undefined' ? undefined : surface()
  host = await startKernel({ save, surface: gameSurface, author: true, scriptplay: true, audio: true, stage: true, text: true,
    onAuthorControl: c => { control = c } })
  control.load(graph())
  const playback = editorPlayback(host.root, () => new Context(), { scriptplay, audio, stage })
  return { control, playback }
}
function surface() {
  const element = document.createElement('div')
  document.body.append(element)
  clean.push(() => element.remove())
  return element
}
function session() {
  const controller = new AbortController()
  clean.push(() => controller.abort())
  return controller
}
function emitInput(el: HTMLTextAreaElement, value: string) {
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
const textAt = (el: Element) => el.querySelector('.adv-dialog-text')?.textContent
const wait = (check: () => void) => vi.waitFor(check, { timeout: 2500, interval: 20 })
const click = (el: Element, label: string) => [...el.querySelectorAll('button')].find(b => b.textContent === label)!.click()

describe('编辑器播放入口', () => {
  it('单节点忽略失效的入口和其他节点，完整试玩定位错误入口、缺少的跨图目标与章节', async () => {
    const { control, playback } = await setup()
    const g = graph()
    control.load({ ...g, entry: 'missing', nodes: { ...g.nodes, bad: null } })
    expect(nodeProgram(control.snapshot()!, 'start').graph(g.id)?.entry).toBe('start')
    expect(() => playtestProgram(control, playback)).toThrow()
    control.load({ ...g, entry: 'missing' })
    expect(() => playtestProgram(control, playback)).toThrow('missing')
    control.load({ ...g, edges: [{ id: 'go', from: 'start', to: 'demo:other#lost' }] })
    expect(() => playtestProgram(control, playback)).toThrow(/start.*go.*demo:other#lost/)
    control.load(g)
    const catalog = { ...playback, chapters: () => new Map([['demo:first', { title: '章', entry: 'demo:missing' }]]) }
    expect(() => playtestProgram(control, catalog, 'demo:first')).toThrow(/demo:first.*demo:missing/)
    const { ir: _ir, ...unversioned } = g
    control.load(unversioned)
    expect(() => playtestProgram(control, catalog)).toThrow('IR 版本')
  })
})

describe.skipIf(typeof document === 'undefined')('编辑器独立舞台', () => {
  it('两种编辑方式即时重播，输入未完成时保留原舞台和光标，关闭与退出停止播放', async () => {
    const { control, playback } = await setup()
    const panel = createEditorDraftPanel(control, playback)
    surface().append(panel)
    panel.setActive(true)
    clean.push(() => panel.setActive(false))
    await wait(() => expect(textAt(panel)).toBe('甲'))
    const area = panel.querySelector<HTMLTextAreaElement>('.editor-block textarea')!
    area.focus()
    emitInput(area, '乙')
    await wait(() => expect(textAt(panel)).toBe('乙'))
    expect(document.activeElement).toBe(area)
    const code = panel.querySelector<HTMLTextAreaElement>('.editor-source')!
    code.focus()
    emitInput(code, JSON.stringify(graph()).replace('甲', '丙'))
    await wait(() => expect(textAt(panel)).toBe('丙'))
    const before = panel.querySelector('.adv-dialog-view')
    emitInput(code, '{')
    expect(panel.querySelector('.adv-dialog-view')).toBe(before)
    expect(document.activeElement).toBe(code)
    expect([...panel.querySelectorAll('button')].find(b => b.textContent === '完整试玩')!.disabled).toBe(true)
    click(panel, '读回当前草稿')
    click(panel, '完整试玩')
    await wait(() => expect(textAt(panel)).toBe('丙'))
    click(panel, '退出试玩')
    expect(code.value).toContain('丙')
    const select = panel.querySelector<HTMLSelectElement>('[aria-label="当前节点"]')!
    select.value = 'finish'
    select.dispatchEvent(new Event('change'))
    await wait(() => expect(panel.querySelector('.editor-player output')?.textContent).toContain('结束 · demo:story#finish'))
    expect(panel.querySelector('.adv-dialog-view')).toBeNull()
    panel.open = false
    await wait(() => expect(panel.querySelector('.editor-stage')).toBeNull())
  })

  it('缺资源标明节点、指令与路径；节点内部 continue、选边、自动出边和自环都在本节点收束', async () => {
    const { control, playback } = await setup()
    const g = graph()
    g.nodes.start!.body = [{ op: 'core:bg', args: { asset: 'assets/demo/image/missing.png' } },
      { op: 'core:choice', args: { options: [{ text: '继续', edge: 'continue' }] } },
      { op: 'core:choice', args: { options: [{ text: '离开', edge: 'loop' }] } }]
    g.edges = [{ id: 'loop', from: 'start', to: 'start' }]
    control.load(g)
    const report: string[] = []
    const element = surface()
    const playing = session()
    const result = playback.play(nodeProgram(control.snapshot()!, 'start'), element, playing.signal, s => report.push(s), 42)
    for (const title of ['继续', '离开']) {
      await wait(() => expect(element.querySelector('.adv-choice-label')?.textContent).toBe(title))
      await new Promise(r => setTimeout(r, 180))
      element.querySelector<HTMLButtonElement>('.adv-choice-option')!.click()
    }
    expect(await result).toMatchObject({ status: 'ended', at: { node: 'start', pc: 2 } })
    expect(report.join(' ')).toMatch(/start.*第 1 条.*core:bg.*missing.png/)
    expect(element.querySelector('.adv-stage')).toBeTruthy()
    playing.abort()
    await wait(() => expect(element.querySelector('.adv-stage')).toBeNull())
    g.nodes.start!.body = []
    expect(await playback.play(nodeProgram(g as unknown as Record<string, unknown>, 'start'), element, session().signal, () => {}, 42))
      .toMatchObject({ status: 'ended', at: { node: 'start' } })
  })

  it('临时草稿可试写本稿旗标；未满足的章节条件阻止开局，打包后按实际旗标声明检查', async () => {
    const { control, playback } = await setup()
    const g = graph()
    g.nodes.start!.body = [{ op: 'core:set', args: { ops: [{ flag: 'demo:route', op: 'set', value: true }] } }, end]
    control.load(g)
    const run = (chapter?: string) => playback.play(playtestProgram(control, playback, chapter), surface(), session().signal, () => {}, 7)
    expect(await run()).toMatchObject({ status: 'ended' })
    const files = await makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1' }, {
      'data/script/graphs/demo/story.json': JSON.stringify({ value: g }),
      'data/script/chapters/demo/locked.json': JSON.stringify({ value: { title: '后日', entry: g.id, requires: { flag: 'demo:key', op: 'set' } } }),
    })
    expect((await host.control.load({ form: 'builtin', source: { files } }))[0]?.status).toBe('loaded')
    expect(await run()).toMatchObject({ status: 'error', detail: expect.stringContaining('命名空间') })
    await expect(run('demo:locked')).rejects.toThrow('进入条件')
  })

  it('本机包的背景、立绘、镜头和音乐在临时舞台播放，中止后释放画面并停掉循环音轨', async () => {
    const { control, playback } = await setup()
    const canvas = document.createElement('canvas')
    canvas.width = 16
    canvas.height = 12
    canvas.getContext('2d')!.fillRect(0, 0, 16, 12)
    const image = new Uint8Array(await (await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!)))).arrayBuffer())
    const art = 'assets/demo/image/test.png'
    const music = 'assets/demo/sound/test.wav'
    const files = await makeUnit({ ...baseManifest, id: 'demo.art', kind: 'resourcepack', ir: '^1' }, { [art]: image, [music]: wav(8000, 800) })
    expect((await host.control.load({ form: 'builtin', source: { files } }))[0]?.status).toBe('loaded')
    // 使用离线音频设备，验证真实音轨的启停而不要求测试机有扬声器或用户激活。
    const device = new OfflineAudioContext(1, 8000, 8000)
    const output = (host.root.get('audio:output@1') as ImplSlot<audio.AudioOutput>).current()!.impl
    vi.spyOn(output, 'unlocked').mockReturnValue(true)
    vi.spyOn(output, 'context').mockReturnValue(device as unknown as ReturnType<audio.AudioOutput['context']>)
    const track = device.createBufferSource()
    vi.spyOn(device, 'createBufferSource').mockReturnValue(track)
    const start = vi.spyOn(track, 'start')
    const stop = vi.spyOn(track, 'stop')
    const g = graph()
    g.nodes.start!.body = [
      { op: 'core:bg', args: { asset: art } }, { op: 'core:cast', args: { id: 'actor', action: 'show', asset: art } },
      { op: 'core:camera', args: { action: 'zoom', params: { scale: 1.2 }, ms: 0 } },
      { op: 'core:bgm', args: { action: 'play', asset: music } }, say('就绪'),
    ]
    control.load(g)
    const element = surface()
    const playing = session()
    const reports: string[] = []
    const run = playback.play(nodeProgram(control.snapshot()!, 'start'), element, playing.signal, s => reports.push(s), 7)
    const stopped = expect(run).rejects.toMatchObject({ name: 'AbortError' })
    await wait(() => expect(textAt(element)).toBe('就绪'))
    expect(element.querySelectorAll('.adv-stage canvas')).toHaveLength(2)
    expect(element.querySelector<HTMLElement>('.adv-stage > div > div')!.style.transform).toContain('scale(1.2)')
    expect(start).toHaveBeenCalledTimes(1)
    expect(track.loop).toBe(true)
    expect(reports).toEqual([])
    playing.abort()
    await stopped
    await wait(() => expect(stop).toHaveBeenCalledTimes(1))
    expect(element.querySelector('.adv-stage')).toBeNull()
    expect((host.root.get('stage:compose') as stage.ComposeService).snapshot().bg).toBeNull()
  })

  it('相同种子与选择在正式播放和章节试玩抵达同一结局；每次试玩独立于正式旗标与读档位置', async () => {
    const { control, playback } = await setup(true)
    const g = graph()
    g.nodes.start!.body = [{ op: 'core:set', args: { ops: [{ flag: 'demo:n', op: 'add', value: 1 }] } },
      { op: 'core:choice', args: { options: [{ text: '前往', edge: 'go' }] } }]
    g.edges = [{ id: 'go', from: 'start', to: 'demo:bridge#arrival', when: { flag: 'demo:n', op: 'eq', value: 1 } }]
    const bridge = { ...graph(), id: 'demo:bridge', entry: 'arrival', nodes: { arrival: { body: [end] } }, edges: [] }
    const next = { ...graph(), id: 'demo:next', nodes: { start: { body: [] }, a: { body: [end] }, b: { body: [end] } },
      edges: [{ from: 'start', to: 'a', weight: 1 }, { from: 'start', to: 'b', weight: 1 }] }
    const files = await makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] },
      Object.fromEntries(Object.entries({ 'graphs/demo/story': g, 'graphs/demo/bridge': bridge, 'graphs/demo/next': next,
        'chapters/demo/one': { title: '一', entry: g.id }, 'chapters/demo/two': { title: '二', entry: next.id, after: 'demo:one' },
      }).map(([key, value]) => ['data/script/' + key + '.json', JSON.stringify({ value })])))
    expect((await host.control.load({ form: 'builtin', source: { files } }))[0]?.status).toBe('loaded')
    control.load(g)
    const gameVm = host.root.get('script:vm') as scriptplay.VmService
    const flow = host.root.get('script:flow') as scriptplay.FlowService
    const flags = host.root.get('state:flags') as { snapshot(): unknown }
    const slots = host.root.get('save:slots') as SaveSlotsService
    gameVm.start(g.id, 19)
    const kept = 'editor-' + crypto.randomUUID()
    await slots.save(kept)
    const pos = gameVm.snapshot()
    const initial = flags.snapshot()
    const progress = host.root.get('progress:stats') as ProgressStatsService
    const before = await slots.list()
    progress.markRead('demo:previous#start#0')
    const gameSurface = (host.root.get('platform:host') as { surface(): HTMLElement }).surface()
    for (let i = 0; i < 2; i++) {
      const element = surface()
      const result = playback.play(playtestProgram(control, playback, 'demo:one'), element, session().signal, () => {}, 42)
      await wait(() => expect(element.querySelector('.adv-choice-label')?.textContent).toBe('前往'))
      await new Promise(r => setTimeout(r, 180))
      element.querySelector<HTMLButtonElement>('.adv-choice-option')!.click()
      const ended = await result
      expect(ended).toMatchObject({ status: 'ended', at: { graph: next.id, chapter: 'demo:two' } })
      expect(flags.snapshot()).toEqual(initial)
      expect(gameVm.snapshot()).toEqual(pos)
      expect(await slots.list()).toEqual(before)
      expect(progress.isRead('demo:previous#start#0')).toBe(true)
      if (i === 1) {
        const formal = flow.play('demo:one', 42)
        await wait(() => expect(gameSurface.querySelector('.adv-choice-label')?.textContent).toBe('前往'))
        await new Promise(r => setTimeout(r, 180))
        gameSurface.querySelector<HTMLButtonElement>('.adv-choice-option')!.click()
        expect((await formal).result).toEqual(ended)
      }
    }
    await slots.remove(kept)
  })
})
