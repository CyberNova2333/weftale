// SPDX-License-Identifier: AGPL-3.0-only
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as textModule from '../../src/core/text/index'
import * as asset from '../../src/core/asset/index'
import * as audio from '../../src/core/audio/index'
import * as author from '../../src/core/author/index'
import * as scriptplay from '../../src/core/scriptplay/index'
import * as stage from '../../src/core/stage/index'
import { checkImagePath, prepareImage } from '../../src/core/author/image-pack'
import { editorPlayback } from '../../src/boot/editor-playback'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import { nodeProgram, playtestProgram } from '../../src/shell/editor-program'
import { canWriteOpfsPacks, createOpfsPack, listOpfsPacks } from '../../src/host/web/pack-writer'
import { fromBase64 } from '../../src/shared/bytes'
import { sha256 } from '../../src/shared/hash'
import { bytesAccess } from '../../src/shared/zip'
import { outputStore } from '../helpers/pack-writer'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'

// 自制的四像素行（左两列绿色，右两列橙红色），用于直接比对舞台上的像素。
const bytes = fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAFUlEQVR4nGNQmJAARDciHICIAZkDAH76CgEKgDNQAAAAAElFTkSuQmCC')
const file = () => new Blob([bytes.slice()], { type: 'image/png' })
const path = 'assets/demo/image/garden.png'
const identity = { id: 'demo.garden', name: '庭院', version: '1.0.0', publisher: 'Studio' }
const graph = { ir: '1.1', id: 'demo:walk', entry: 'gate', nodes: { gate: { body: [
  { op: 'core:bg', args: { asset: path } }, { op: 'core:say', args: { text: '到了。' } }, { op: 'core:end' },
] } }, edges: [] }
const hosts: Harness[] = [], cleanup: (() => void)[] = []
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) f()
  for (const host of hosts.splice(0).reverse()) await host.dispose()
})

function stagePixels(root: HTMLElement) {
  const canvas = root.querySelector<HTMLCanvasElement>('.adv-stage canvas')!
  const ctx = canvas.getContext('2d')!
  return [.25, .75].map(x => [...ctx.getImageData(Math.floor(canvas.width * x), canvas.height / 2, 1, 1).data])
}
const colors = [[32, 144, 96, 255], [216, 88, 64, 255]]
describe('PNG 图片资源工作区', () => {
  it('无效路径、保留目录、伪装或损坏的 PNG 在写出前被拒绝', async () => {
    for (const p of ['assets/demo/image/../a.png','assets/SuI/image/a.png','assets/demo/image/aux.png','a.jpg']) {
      expect(() => checkImagePath(p)).toThrow(p)
    }
    expect(() => checkImagePath(path)).not.toThrow()
    const damaged = bytes.slice(); damaged[45]! ^= 1
    for (const input of [bytes.slice(0, 5), bytes.slice(0, -1), damaged]) {
      await expect(prepareImage(new Blob([input]))).rejects.toThrow('PNG')
    }
  })

  it.skipIf(typeof document === 'undefined')('第二次目录发布中断保留原包及图片，可再次导出 ZIP', async () => {
    const store = outputStore()
    let control!: author.AuthorControl
    const editor = await startKernel({ host: store.host, author: true, onAuthorControl: c => { control = c } }); hosts.push(editor)
    control.load(graph)
    const draft = control.saveDraft(), image = await control.prepareImage(file())
    expect([image.width, image.height]).toEqual([4, 2])
    await image.publish(identity, path, 'directory')
    const [original] = store.published
    const manifest = await original!.read('pack.json')
    expect(JSON.parse(new TextDecoder().decode(manifest)).files).toEqual({ [path]: await sha256(bytes) })
    store.interrupt()
    await expect(image.publish(identity, path, 'directory')).rejects.toThrow('中断')
    expect(control.saveDraft()).toBe(draft)
    expect(store.abort).toHaveBeenCalledOnce()
    expect(store.published).toEqual([original])
    expect(await original!.read('pack.json')).toEqual(manifest)
    expect(await original!.read(path)).toEqual(bytes)
    await expect(image.publish(identity, path, 'zip')).resolves.toMatchObject({ filename: 'demo.garden-1.0.0.zip' })
  })

  it.skipIf(!canWriteOpfsPacks())('重新打开网页私有目录只读到中断前的资源包，图片字节与剧情草稿不变', async () => {
    const root = await navigator.storage.getDirectory(), name = 'image-test-' + crypto.randomUUID()
    const home = await root.getDirectoryHandle(name, { create: true })
    try {
      let interrupt = false, control!: author.AuthorControl
      const host = { ...testHost(), async createPack() {
        const writer = await createOpfsPack(home)
        return { ...writer, async put(target: string, data: Uint8Array) {
          await writer.put(target, data)
          if (interrupt && target === path) throw new Error('模拟图片写出中断')
        } }
      } }
      const editor = await startKernel({ host, author: true, onAuthorControl: c => { control = c } }); hosts.push(editor)
      control.load(graph)
      const draft = control.saveDraft(), image = await control.prepareImage(file())
      await image.publish(identity, path, 'directory')
      const before = await listOpfsPacks(home)
      expect(before).toHaveLength(1)
      interrupt = true
      await expect(image.publish(identity, path, 'directory')).rejects.toThrow('中断')
      const after = await listOpfsPacks(await root.getDirectoryHandle(name))
      expect(after.map(pack => pack.name)).toEqual(before.map(pack => pack.name))
      expect(await after[0]!.source.read(path)).toEqual(bytes)
      expect(control.saveDraft()).toBe(draft)
    } finally { await root.removeEntry(name, { recursive: true }) }
  })

  it.skipIf(typeof document === 'undefined').each(['zip', 'directory'] as const)('%s 正式资源包、完整试玩与节点预览显示相同的左右像素', async format => {
    const store = outputStore(), surface = document.createElement('div')
    let control!: author.AuthorControl
    const game = await startKernel({ host: store.host, stage: true, scriptplay: true, audio: true, text: true, surface }); hosts.push(game)
    const editor = await startKernel({ author: true, stage: true, scriptplay: true, audio: true, text: true,
      onAuthorControl: c => { control = c } }); hosts.push(editor)
    const image = await control.prepareImage(file())
    control.load(graph)
    const original = control.saveDraft()
    const warn = vi.spyOn(console, 'warn')
    cleanup.push(() => warn.mockRestore())
    const playback = editorPlayback(editor.root, () => new Context(), { text: textModule, asset, scriptplay, stage, audio, author }, editor.control)
    for (const program of [nodeProgram(graph, 'gate'), playtestProgram(control, playback)]) {
      const el = document.createElement('div'), controller = new AbortController(), messages: string[] = []
      const run = playback.play({ ...program, image: { path, hash: image.hash, blob: image.blob } }, el,
        controller.signal, msg => messages.push(msg), 1)
      const stopped = expect(run).rejects.toMatchObject({ name: 'AbortError' })
      try {
        await vi.waitFor(() => expect(el.querySelector('.adv-dialog-text')?.textContent).toBe('到了。'))
        expect(stagePixels(el)).toEqual(colors)
        expect(messages).toEqual([])
      } finally { controller.abort(); await stopped }
    }
    expect(warn.mock.calls.flat().join(' ')).not.toContain('释放舞台资源失败')
    expect((editor.root.get('asset:exists') as (path: string) => boolean)(path)).toBe(false)
    expect(control.saveDraft()).toBe(original)
    const output = await (await prepareImage(file(), store.host)).publish(identity, path, format)
    const input = output.format === 'zip' ? { form: output.format, source: bytesAccess(output.bytes) } : { form: output.format, source: output.source }
    expect(await game.control.load(input)).toMatchObject([{ status: 'loaded' }])
    expect(await (game.root.get('asset:fingerprint') as (p: string) => Promise<string>)(path)).toBe(image.hash)
    const story = await control.exportDatapack({ ...identity, id: 'demo.story', chapter: { id: 'demo:opening', title: '庭院', entry: graph.id } }, 'zip')
    if (story.format !== 'zip') throw new Error('剧情 ZIP 写出失败')
    expect(await game.control.load({ form: 'zip', source: bytesAccess(story.bytes) })).toMatchObject([{ status: 'loaded' }])
    const flow = game.root.get('script:flow') as scriptplay.FlowService
    const handle = flow.play('demo:opening', 1)
    try {
      await vi.waitFor(() => expect(surface.querySelector('.adv-dialog-text')?.textContent).toBe('到了。'))
      expect(stagePixels(surface)).toEqual(colors)
    } finally { await (game.root.get('script:vm') as scriptplay.VmService).stop(); await handle }
  })

  it.skipIf(typeof document === 'undefined')('从文件输入设定开场背景，残缺源码受保护，替换坏图继续显示已选图片', async () => {
    let control!: author.AuthorControl
    const h = await startKernel({ author: true, onAuthorControl: c => { control = c } }); hosts.push(h)
    control.load(graph)
    const panel = createEditorDraftPanel(control); cleanup.push(() => panel.setActive(false))
    const work = panel.querySelector<HTMLElement>('.editor-images')!
    const choose = (blob: Blob, name: string) => {
      const dt = new DataTransfer(); dt.items.add(new File([blob], name))
      const f = work.querySelector<HTMLInputElement>('[type=file]')!
      f.files = dt.files; f.dispatchEvent(new Event('change'))
    }
    choose(file(), 'garden.png')
    await vi.waitFor(() => expect(work.querySelector('figcaption')?.textContent).toContain('4 × 2'))
    const apply = [...work.querySelectorAll('button')].find(b => b.textContent?.includes('开场背景'))!
    const p = work.querySelector<HTMLInputElement>('[aria-label="媒体资源路径"]')!
    p.value = 'assets/demo/image/pond.png'; p.dispatchEvent(new Event('input')); apply.click()
    const code = panel.querySelector<HTMLTextAreaElement>('.editor-source')!
    const result = JSON.parse(code.value)
    expect(result.nodes.gate.body).toEqual([{ op: 'core:bg', args: { asset: p.value } }, ...graph.nodes.gate.body.slice(1)])
    code.value = '{'; code.dispatchEvent(new Event('input')); expect(apply.disabled).toBe(true)
    choose(new Blob(['损坏']), 'broken.png')
    await vi.waitFor(() => expect(work.querySelector('output')?.textContent).toContain('broken.png'))
    expect(work.querySelector('figcaption')?.textContent).toContain('garden.png')
    expect(code.value).toBe('{')
  })
})
