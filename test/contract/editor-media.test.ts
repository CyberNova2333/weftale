// SPDX-License-Identifier: AGPL-3.0-only
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as asset from '../../src/core/asset/index'
import * as audio from '../../src/core/audio/index'
import * as author from '../../src/core/author/index'
import * as scriptplay from '../../src/core/scriptplay/index'
import * as stage from '../../src/core/stage/index'
import * as textModule from '../../src/core/text/index'
import { checkAudio, checkMediaPath } from '../../src/core/author/media-pack'
import { editorPlayback } from '../../src/boot/editor-playback'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import { nodeProgram, playtestProgram } from '../../src/shell/editor-program'
import { canWriteOpfsPacks, createOpfsPack, listOpfsPacks } from '../../src/host/web/pack-writer'
import { fromBase64, toBytes } from '../../src/shared/bytes'
import { sha256 } from '../../src/shared/hash'
import type { ScriptGraph } from '../../src/shared/ir'
import type { PackOutput } from '../../src/shared/pack-output'
import type { PackPicker } from '../../src/shell/index'
import { bytesAccess, crc32 } from '../../src/shared/zip'
import { wav } from '../helpers/wav'
import { outputStore } from '../helpers/pack-writer'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'

// 自制的四像素行 PNG（左两列绿色，右两列橙红色），作为场景背景测试夹具。
const bgBytes = fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAFUlEQVR4nGNQmJAARDciHICIAZkDAH76CgEKgDNQAAAAAElFTkSuQmCC')

function adler32(data: Uint8Array): number {
  let s1 = 1, s2 = 0
  for (const b of data) {
    s1 = (s1 + b) % 65521
    s2 = (s2 + s1) % 65521
  }
  return ((s2 << 16) | s1) >>> 0
}

/** 生成纯色 RGBA PNG（无压缩 DEFLATE stored block），避免引入外部二进制图片。 */
function solidPng(width: number, height: number, rgba: readonly [number, number, number, number]): Uint8Array {
  const rowLen = 1 + width * 4
  const raw = new Uint8Array(rowLen * height)
  for (let y = 0; y < height; y++) {
    const base = y * rowLen
    raw[base] = 0
    for (let x = 0; x < width; x++) raw.set(rgba, base + 1 + x * 4)
  }
  const idat = new Uint8Array(2 + 5 + raw.length + 4)
  idat[0] = 0x78; idat[1] = 0x01; idat[2] = 0x01
  const iv = new DataView(idat.buffer)
  iv.setUint16(3, raw.length, true)
  iv.setUint16(5, (~raw.length) & 0xffff, true)
  idat.set(raw, 7)
  iv.setUint32(7 + raw.length, adler32(raw), false)

  const ihdr = new Uint8Array(13)
  const hv = new DataView(ihdr.buffer)
  hv.setUint32(0, width, false)
  hv.setUint32(4, height, false)
  ihdr[8] = 8; ihdr[9] = 6

  const chunk = (tag: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const cv = new DataView(out.buffer)
    cv.setUint32(0, data.length, false)
    for (let i = 0; i < 4; i++) out[4 + i] = tag.charCodeAt(i)
    out.set(data, 8)
    cv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
    return out
  }
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = chunk('IHDR', ihdr), c2 = chunk('IDAT', idat), c3 = chunk('IEND', new Uint8Array())
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let at = 0
  for (const part of [sig, c1, c2, c3]) { out.set(part, at); at += part.length }
  return out
}

const castBlue = solidPng(4, 4, [40, 120, 224, 255])
const castViolet = solidPng(4, 4, [180, 60, 200, 255])
const bgmWav = wav(24_000, 2400)
const seWav = wav(48_000, 4800)
const voiceWav = wav(16_000, 1600)
const extraWav = wav(44_100, 4410)

const paths = {
  bg: 'assets/demo/image/garden.png',
  cast: 'assets/demo/image/hero.png',
  bgm: 'assets/demo/audio/theme.wav',
  se: 'assets/demo/audio/chime.wav',
  voice: 'assets/demo/audio/hello.wav',
  extra: 'assets/demo/audio/encore.wav',
} as const

const identity = { id: 'demo.media', name: '庭院音画', version: '1.0.0', publisher: 'Studio' }
const chapter = { id: 'demo:opening', title: '庭院音画', entry: 'demo:walk' }
const fullGraph: ScriptGraph = {
  ir: '1.1',
  id: 'demo:walk',
  entry: 'gate',
  nodes: {
    gate: {
      body: [
        { op: 'core:bg', args: { asset: paths.bg } },
        { op: 'core:bgm', args: { action: 'play', asset: paths.bgm, loop: true } },
        { op: 'core:cast', args: { id: 'hero', action: 'show', asset: paths.cast, position: 'center' } },
        { op: 'core:se', args: { asset: paths.se } },
        { op: 'core:say', args: { text: '开场白。', voice: paths.voice } },
        { op: 'core:end' },
      ],
    },
  },
  edges: [],
}

const hosts: Harness[] = []
const cleanup: (() => void)[] = []
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) stop()
  for (const host of hosts.splice(0).reverse()) await host.dispose()
})

function sourceOf(out: PackOutput) {
  return out.format === 'zip' ? { form: out.format, source: bytesAccess(out.bytes) } : { form: out.format, source: out.source }
}
const blobOf = (bytes: Uint8Array) => new Blob([bytes.slice()])
const button = (el: Element, text: string) => [...el.querySelectorAll('button')].find(b => b.textContent === text)!
const wait = (fn: () => void) => vi.waitFor(fn, { timeout: 4000, interval: 25 })

function sampleStage(root: HTMLElement) {
  const canvases = [...root.querySelectorAll<HTMLCanvasElement>('.adv-stage canvas')]
  const bgCanvas = canvases.find(c => c.width === 1280 && c.height === 720)!
  const bgCtx = bgCanvas.getContext('2d')!
  const bgPixels = [0.25, 0.75].map(x => [...bgCtx.getImageData(Math.floor(bgCanvas.width * x), Math.floor(bgCanvas.height / 2), 1, 1).data])
  const castCanvas = canvases.find(c => c.width === 4 && c.height === 4)!
  expect(Number(castCanvas.parentElement?.style.zIndex)).toBeGreaterThanOrEqual(1_000_000)
  const castCtx = castCanvas.getContext('2d')!
  const castPixel = [...castCtx.getImageData(1, 1, 1, 1).data]
  return { bgPixels, castPixel }
}

describe('媒体资源工作区（图片与音频）', () => {
  it('路径与音频容器校验在 Node 与浏览器一致拒绝非法输入', () => {
    for (const bad of [
      'assets/demo/image/../a.png', 'assets/SUI/audio/a.wav', 'assets/demo/lang/zh.json',
      'assets/demo/audio/con.wav', 'assets/demo/video/clip.mp4', 'demo/a.png',
    ]) expect(() => checkMediaPath(bad)).toThrow()
    expect(() => checkMediaPath(paths.bg, 'audio')).toThrow()
    expect(() => checkMediaPath(paths.bgm, 'image')).toThrow()
    for (const ok of [paths.bg, paths.bgm, 'assets/demo/audio/b.ogg', 'assets/demo/audio/c.mp3', 'assets/demo/audio/d.m4a', 'assets/demo/audio/e.flac', 'assets/demo/audio/f.webm']) {
      expect(() => checkMediaPath(ok)).not.toThrow()
    }

    expect(checkAudio(bgmWav, '.wav')).toMatchObject({ sampleRate: 24_000, channels: 1 })
    for (const bad of [bgmWav.slice(0, 12), bgmWav.slice(0, -3), new Uint8Array(64)]) {
      expect(() => checkAudio(bad, '.wav')).toThrow()
    }
    const zeroData = bgmWav.slice()
    new DataView(zeroData.buffer).setUint32(40, 0, true)
    expect(() => checkAudio(zeroData, '.wav')).toThrow('为空')
    const badRate = bgmWav.slice()
    new DataView(badRate.buffer).setUint32(24, 1000, true)
    expect(() => checkAudio(badRate, '.wav')).toThrow('采样率')
    expect(() => checkAudio(new Uint8Array(32), '.ogg')).toThrow('OGG')
    expect(() => checkAudio(new Uint8Array(32), '.mp3')).toThrow('MP3')
  })

  it.skipIf(typeof document === 'undefined')('多资源工作区支持增删改、重名与跨类型拦截，并在界面绑定剧本四类音画指令', async () => {
    const store = outputStore()
    let control!: author.AuthorControl
    const editor = await startKernel({ host: store.host, author: true, stage: true, scriptplay: true, audio: true, text: true,
      onAuthorControl: c => { control = c } })
    hosts.push(editor)

    // 纯 API 多资源与重命名边界
    const work = control.createMediaWorkspace()
    await work.add(paths.bg, blobOf(bgBytes))
    await work.add(paths.cast, blobOf(castBlue))
    await work.add(paths.bgm, blobOf(bgmWav))
    expect(() => work.rename(paths.bg, 'assets/demo/image/BG.png')).not.toThrow()
    expect(() => work.rename(paths.cast, 'assets/demo/image/bg.png')).toThrow('重名')
    expect(() => work.rename(paths.bgm, 'assets/demo/audio/theme.ogg')).toThrow('扩展名')
    expect(work.remove(paths.cast)).toBe(true)
    expect(work.entries().map(e => e.path)).toEqual(['assets/demo/audio/theme.wav', 'assets/demo/image/BG.png'])

    // 界面操作：多图片与多音频上传、绑定、预演/试玩与坏文件回退保护
    const starter: ScriptGraph = { ir: '1.1', id: 'demo:walk', entry: 'gate', nodes: { gate: { body: [] } }, edges: [] }
    control.load(starter)
    const playback = editorPlayback(editor.root, () => new Context(), { text: textModule, asset, scriptplay, stage, audio, author }, editor.control)
    const panel = createEditorDraftPanel(control, playback)
    document.body.append(panel); panel.setActive(true)
    cleanup.push(() => { panel.setActive(false); panel.remove() })

    const area = panel.querySelector<HTMLDetailsElement>('.editor-images')!
    area.open = true
    const choose = (bytes: Uint8Array, name: string) => {
      const dt = new DataTransfer(); dt.items.add(new File([bytes.slice()], name))
      const input = area.querySelector<HTMLInputElement>('[type=file]')!
      input.files = dt.files; input.dispatchEvent(new Event('change'))
    }
    const selectAsset = (targetPath: string) => {
      const sel = area.querySelector<HTMLSelectElement>('[aria-label="已保存的媒体资源"]')!
      sel.value = targetPath; sel.dispatchEvent(new Event('change'))
    }

    choose(bgBytes, 'garden.png')
    await wait(() => expect(area.querySelector('figcaption')?.textContent).toContain('4 × 2'))
    button(area, '设为当前节点开场背景').click()

    choose(castBlue, 'hero.png')
    await wait(() => expect(area.querySelector('figcaption')?.textContent).toContain('4 × 4'))
    area.querySelector<HTMLInputElement>('[aria-label="立绘角色 ID"]')!.value = 'hero'
    button(area, '添加立绘').click()

    choose(bgmWav, 'theme.wav')
    await wait(() => expect(area.querySelector('figcaption')?.textContent).toContain('24000 Hz'))
    button(area, '设为节点背景音乐').click()

    choose(seWav, 'chime.wav')
    await wait(() => expect(area.querySelector('figcaption')?.textContent).toContain('48000 Hz'))
    button(area, '添加音效').click()

    // 在代码中加入台词和结束指令后，再经面板为该台词绑定语音
    const code = panel.querySelector<HTMLTextAreaElement>('.editor-source')!
    const withSay = JSON.parse(code.value) as ScriptGraph
    withSay.nodes.gate!.body.push({ op: 'core:say', args: { text: '开场白。' } }, { op: 'core:end' })
    code.value = JSON.stringify(withSay, null, 2); code.dispatchEvent(new Event('input'))

    choose(voiceWav, 'hello.wav')
    await wait(() => expect(area.querySelector('figcaption')?.textContent).toContain('16000 Hz'))
    button(area, '设为台词语音').click()

    const parsed = JSON.parse(code.value) as ScriptGraph
    const ops = parsed.nodes.gate!.body.map(ins => ins.op)
    expect(ops).toEqual(['core:bgm', 'core:bg', 'core:cast', 'core:se', 'core:say', 'core:end'])
    expect(parsed.nodes.gate!.body.find(i => i.op === 'core:say')?.args?.voice).toBe(paths.voice)

    // 节点预览与完整试玩渲染实际图片像素且无缺失资源提示，宿主自身不含临时资源
    await wait(() => expect(panel.querySelector('.adv-dialog-text')?.textContent).toBe('开场白。'))
    await wait(() => expect(panel.querySelectorAll('.adv-stage canvas').length).toBe(2))
    expect(sampleStage(panel)).toEqual({ bgPixels: [[32, 144, 96, 255], [216, 88, 64, 255]], castPixel: [40, 120, 224, 255] })
    await new Promise(resolve => setTimeout(resolve, 190))
    panel.querySelector<HTMLElement>('.editor-player .adv-dialog-view')!.click()
    await wait(() => expect(panel.querySelector('.editor-player output')?.textContent).toContain('节点预览结束'))
    expect(panel.querySelectorAll('.editor-play-issues li')).toHaveLength(0)

    button(panel, '完整试玩').click()
    await wait(() => expect(panel.querySelector('.editor-player output')?.textContent).toBe('正在试玩'))
    await wait(() => expect(panel.querySelector('.adv-dialog-text')?.textContent).toBe('开场白。'))
    await wait(() => expect(panel.querySelectorAll('.adv-stage canvas').length).toBe(2))
    expect(sampleStage(panel)).toEqual({ bgPixels: [[32, 144, 96, 255], [216, 88, 64, 255]], castPixel: [40, 120, 224, 255] })
    await new Promise(resolve => setTimeout(resolve, 190))
    panel.querySelector<HTMLElement>('.editor-player .adv-dialog-view')!.click()
    await wait(() => expect(panel.querySelector('.editor-player output')?.textContent).toContain('试玩结束 · demo:walk#gate'))
    expect(panel.querySelectorAll('.editor-play-issues li')).toHaveLength(0)
    const hostExists = editor.root.get('asset:exists') as (p: string) => boolean
    for (const p of [paths.bg, paths.cast, paths.bgm, paths.se, paths.voice]) expect(hostExists(p)).toBe(false)

    // 坏音频与残缺草稿保护既有工作区与剧本
    code.value = '{'; code.dispatchEvent(new Event('input'))
    selectAsset(paths.bgm)
    expect(button(area, '设为节点背景音乐').disabled).toBe(true)
    choose(new Uint8Array([1, 2, 3, 4]), 'broken.wav')
    await wait(() => expect(area.querySelector('output')?.textContent).toContain('broken.wav'))
    expect(area.querySelector('figcaption')?.textContent).toContain('theme.wav')
    expect(code.value).toBe('{')
  })

  it.skipIf(typeof document === 'undefined').each(['zip', 'directory'] as const)('%s 媒体包读回、修改增项并换格式导出后，独立游戏与试用画面一致', async format => {
    const { control } = await setupPanelless()
    control.load(fullGraph)
    const work = control.createMediaWorkspace()
    await work.add(paths.bg, blobOf(bgBytes))
    await work.add(paths.cast, blobOf(castBlue))
    await work.add(paths.bgm, blobOf(bgmWav))
    await work.add(paths.se, blobOf(seWav))
    await work.add(paths.voice, blobOf(voiceWav))

    const originalOut = await work.publish(identity, format)
    const originalRef = sourceOf(originalOut)

    // 新会话读回 -> 验证计数量与身份 -> 替换立绘颜色并新增一段音频 -> 换格式再导出 -> 核对原包未变
    const next = await setupPanelless()
    const reopened = await next.control.readMediaPack(originalRef)
    expect(reopened).toMatchObject({ identity, imageCount: 2, audioCount: 3, assetCount: 5 })
    await reopened.workspace.add(paths.cast, blobOf(castViolet))
    await reopened.workspace.add(paths.extra, blobOf(extraWav))
    const reexported = await reopened.workspace.publish(reopened.identity, format === 'zip' ? 'directory' : 'zip')

    const originalAgain = await next.control.readMediaPack(originalRef)
    expect(originalAgain.assetCount).toBe(5)
    expect(new Uint8Array(await originalAgain.workspace.get(paths.cast)!.blob.arrayBuffer())).toEqual(castBlue)

    // 独立游戏（不含 Author）装载再导出的媒体包与剧情包
    const surface = document.createElement('div')
    const game = await startKernel({ stage: true, scriptplay: true, audio: true, text: true, surface })
    hosts.push(game)
    expect(await game.control.load(sourceOf(reexported))).toMatchObject([{ status: 'loaded' }])
    const story = await control.exportDatapack({ ...identity, id: 'demo.story', chapter }, format)
    expect(await game.control.load(sourceOf(story))).toMatchObject([{ status: 'loaded' }])

    const fp = game.root.get('asset:fingerprint') as (p: string) => Promise<string>
    const acquire = game.root.get('asset:acquire') as (p: string, o: { as: 'stream' }) => Promise<asset.AssetHandle>
    const release = game.root.get('asset:release') as (h: asset.AssetHandle) => void
    expect(await fp(paths.bg)).toBe(await sha256(bgBytes))
    expect(await fp(paths.cast)).toBe(await sha256(castViolet))
    expect(await fp(paths.bgm)).toBe(await sha256(bgmWav))
    expect(await fp(paths.se)).toBe(await sha256(seWav))
    expect(await fp(paths.voice)).toBe(await sha256(voiceWav))
    expect(await fp(paths.extra)).toBe(await sha256(extraWav))

    for (const audioPath of [paths.bgm, paths.se, paths.voice, paths.extra]) {
      const handle = await acquire(audioPath, { as: 'stream' })
      try {
        const pcm = handle.value as asset.Pcm
        expect(pcm.sampleRate).toBe(48_000)
        expect(pcm.channels[0]!.length).toBeGreaterThan(0)
      } finally { release(handle) }
    }

    const flow = game.root.get('script:flow') as scriptplay.FlowService
    const run = flow.play(chapter.id, 1)
    try {
      await wait(() => expect(surface.querySelector('.adv-dialog-text')?.textContent).toBe('开场白。'))
      await wait(() => expect(surface.querySelectorAll('.adv-stage canvas').length).toBe(2))
      expect(sampleStage(surface)).toEqual({ bgPixels: [[32, 144, 96, 255], [216, 88, 64, 255]], castPixel: [180, 60, 200, 255] })
    } finally {
      await (game.root.get('script:vm') as scriptplay.VmService).stop()
      await run
    }
  })

  it.skipIf(typeof document === 'undefined')('缺文件、多余文件、摘要失配、语言包、损坏媒体和读取中断均拒绝读回并保留原工作区', async () => {
    const { control } = await setupPanelless()
    const work = control.createMediaWorkspace()
    await work.add(paths.bg, blobOf(bgBytes))
    await work.add(paths.bgm, blobOf(bgmWav))
    const out = await work.publish(identity, 'directory')
    if (out.format !== 'directory') throw new Error('需要目录')
    const manifest = JSON.parse(new TextDecoder().decode(await out.source.read('pack.json')))
    const original = new Map(await Promise.all((await out.source.list()).map(async f => [f.path, await out.source.read(f.path)] as const)))

    async function reject(files: Map<string, Uint8Array>, message: string, options?: { interruptPath?: string; abort?: AbortController }) {
      const ref = { form: 'directory', source: {
        list: async () => Array.from(files, ([p, b]) => ({ path: p, size: b.length })),
        read: async (p: string) => {
          if (p === options?.interruptPath) {
            if (options.abort) options.abort.abort()
            throw new Error('读取中断')
          }
          return files.get(p)!
        },
      } }
      await expect(control.readMediaPack(ref, options?.abort?.signal)).rejects.toThrow(message)
    }

    await reject(new Map(original).set('pack.json', toBytes('{')), 'pack.json')
    await reject(new Map(original).set('pack.json', toBytes(JSON.stringify({ ...manifest, ir: '^0' }))), '版本')
    await expect(control.readMediaPack({ form: 'directory', source: {
      list: async () => Array.from(original, ([p, b]) => ({ path: p, size: b.length })),
      read: async (p: string) => p === paths.bg ? bgBytes.slice(0, -1) : original.get(p)!,
    } })).rejects.toThrow('长度')
    const altered = new Map(original).set(paths.bgm, seWav)
    await reject(altered, '摘要')
    await reject(new Map(original).set('assets/demo/extra.txt', toBytes('x')), '文件集合')
    const missing = new Map(original); missing.delete(paths.bgm)
    await reject(missing, '文件集合')

    // 语言资源包不能当媒体资源包读回
    const langFiles = new Map<string, Uint8Array>([
      ['assets/demo/lang/zh.json', toBytes('{"hello":"你好"}')],
    ])
    const langHash = { 'assets/demo/lang/zh.json': await sha256(langFiles.get('assets/demo/lang/zh.json')!) }
    langFiles.set('pack.json', toBytes(JSON.stringify({ ...manifest, files: langHash })))
    await reject(langFiles, '语言表目录')

    // 清单摘要匹配但内容损坏的图片 / 音频必须在解码校验时拒绝
    const badPng = bgBytes.slice(); badPng[45]! ^= 1
    const badPngFiles = new Map(original).set(paths.bg, badPng)
    badPngFiles.set('pack.json', toBytes(JSON.stringify({ ...manifest, files: { ...manifest.files, [paths.bg]: await sha256(badPng) } })))
    await reject(badPngFiles, 'PNG')

    const badWav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0])
    const badWavFiles = new Map(original).set(paths.bgm, badWav)
    badWavFiles.set('pack.json', toBytes(JSON.stringify({ ...manifest, files: { ...manifest.files, [paths.bgm]: await sha256(badWav) } })))
    await reject(badWavFiles, 'WAV')

    // 读取中断与 AbortSignal 取消
    await reject(original, '读取中断', { interruptPath: paths.bgm })
    const abort = new AbortController()
    await expect(control.readMediaPack({ form: 'directory', source: {
      list: async () => Array.from(original, ([p, b]) => ({ path: p, size: b.length })),
      read: async (p: string) => {
        if (p === paths.bgm) abort.abort()
        return original.get(p)!
      },
    } }, abort.signal)).rejects.toThrow()

    const zip = await work.publish(identity, 'zip')
    if (zip.format !== 'zip') throw new Error('需要 ZIP')
    await expect(control.readMediaPack({ form: 'zip', source: bytesAccess(zip.bytes.slice(0, -10)) })).rejects.toThrow()
    expect(work.entries().map(e => e.path)).toEqual([paths.bgm, paths.bg])
  })

  it.skipIf(typeof document === 'undefined')('界面预览读回、取消、过期选择、替换确认与保留草稿', async () => {
    const { control } = await setupPanelless()
    control.load(fullGraph)
    const work = control.createMediaWorkspace()
    await work.add(paths.bg, blobOf(bgBytes))
    await work.add(paths.bgm, blobOf(bgmWav))
    const archive = sourceOf(await work.publish(identity, 'zip'))

    const pick = vi.fn<PackPicker['pick']>().mockResolvedValue({ label: identity.name, ref: archive })
    const panel = createEditorDraftPanel(control, undefined, {
      pick,
      list: async () => [{ label: identity.name, open: async () => archive }],
    })
    document.body.append(panel); panel.setActive(true)
    cleanup.push(() => { panel.setActive(false); panel.remove() })

    const area = panel.querySelector<HTMLDetailsElement>('.editor-images')!
    area.open = true
    const field = (label: string) => area.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!
    const saved = area.querySelector<HTMLSelectElement>('[aria-label="已保存的媒体资源"]')!
    const status = area.querySelector('[role="status"]')!
    const draft = control.saveDraft()

    // 1. 空工作区预览 ZIP -> 取消仍为空
    button(area, '选择资源包 ZIP').click()
    await wait(() => expect(status.textContent).toContain('1 张图片、1 段音频'))
    expect(button(area, '读入资源包').hidden).toBe(false)
    button(area, '取消读回').click()
    expect(status.textContent).toBe('已取消读回。')
    expect(saved.options).toHaveLength(1)

    // 2. 加入临时音频与旧 ID -> 非空工作区预览提示替换、取消与过期异步均不破坏旧工作区
    const dt = new DataTransfer(); dt.items.add(new File([seWav.slice()], 'chime.wav'))
    const fileInput = area.querySelector<HTMLInputElement>('[type=file]')!
    fileInput.files = dt.files; fileInput.dispatchEvent(new Event('change'))
    await wait(() => expect(saved.options).toHaveLength(2))
    field('资源包 ID').value = 'demo.original'

    let resolveLate!: (v: Awaited<ReturnType<PackPicker['pick']>>) => void
    pick.mockImplementationOnce(() => new Promise(resolve => { resolveLate = resolve }))
    button(area, '选择资源包 ZIP').click()
    button(area, '取消读回').click()
    resolveLate({ label: '延迟选择', ref: archive })
    await Promise.resolve()
    expect(status.textContent).toBe('已取消读回。')

    pick.mockRejectedValueOnce(new Error('读取中断'))
    button(area, '选择资源包 ZIP').click()
    await wait(() => expect(status.textContent).toContain('读取中断'))
    expect(field('资源包 ID').value).toBe('demo.original')
    expect(saved.options).toHaveLength(2)

    // 3. 浏览已保存的包 -> 警告替换 -> 确认替换恢复身份与全部媒体并保留剧图草稿
    button(area, '浏览已保存的包').click()
    await wait(() => expect(status.textContent).toContain('请选择要预览的媒体资源包'))
    button(area, '预览所选资源包').click()
    await wait(() => expect(status.textContent).toContain('确认后将替换当前工作区的全部媒体资源'))
    expect(button(area, '替换当前资源').hidden).toBe(false)
    button(area, '取消读回').click()
    expect(field('资源包 ID').value).toBe('demo.original')

    button(area, '浏览已保存的包').click()
    await wait(() => expect(status.textContent).toContain('请选择要预览的媒体资源包'))
    button(area, '预览所选资源包').click()
    await wait(() => expect(button(area, '替换当前资源').hidden).toBe(false))
    button(area, '替换当前资源').click()

    expect(saved.options).toHaveLength(3)
    expect([...saved.options].map(o => o.value)).toEqual(['', paths.bgm, paths.bg])
    expect(field('资源包 ID').value).toBe(identity.id)
    expect(field('资源包发布者').value).toBe(identity.publisher)
    expect(control.saveDraft()).toBe(draft)
  })

  it.skipIf(typeof document === 'undefined')('第二次目录发布中断保留原包、全部媒体与剧图，可重新导出 ZIP', async () => {
    const store = outputStore()
    let control!: author.AuthorControl
    const editor = await startKernel({ host: store.host, author: true, onAuthorControl: c => { control = c } })
    hosts.push(editor)
    control.load(fullGraph)
    const draft = control.saveDraft()
    const work = control.createMediaWorkspace()
    await work.add(paths.bg, blobOf(bgBytes))
    await work.add(paths.bgm, blobOf(bgmWav))
    await work.publish(identity, 'directory')
    const [original] = store.published
    const manifest = await original!.read('pack.json')

    await work.add(paths.se, blobOf(seWav))
    store.interrupt()
    await expect(work.publish(identity, 'directory')).rejects.toThrow('中断')
    expect(store.abort).toHaveBeenCalledOnce()
    expect(store.published).toEqual([original])
    expect(await original!.read('pack.json')).toEqual(manifest)
    expect(await original!.read(paths.bg)).toEqual(bgBytes)
    expect(await original!.read(paths.bgm)).toEqual(bgmWav)
    expect(control.saveDraft()).toBe(draft)
    await expect(work.publish(identity, 'zip')).resolves.toMatchObject({ filename: 'demo.media-1.0.0.zip' })
  })

  it.skipIf(!canWriteOpfsPacks())('网页私有目录中断写出后重新打开只读到原版媒体包与原内容', async () => {
    const root = await navigator.storage.getDirectory(), name = 'media-' + crypto.randomUUID()
    const home = await root.getDirectoryHandle(name, { create: true })
    let interrupt = false
    const backend = { ...testHost(), async createPack() {
      const writer = await createOpfsPack(home)
      return { ...writer, async put(target: string, data: Uint8Array) {
        await writer.put(target, data)
        if (interrupt && target === paths.bgm) throw new Error('模拟媒体写出中断')
      } }
    } }
    try {
      let control!: author.AuthorControl
      const editor = await startKernel({ host: backend, author: true, onAuthorControl: c => { control = c } })
      hosts.push(editor)
      control.load(fullGraph)
      const draft = control.saveDraft()
      const work = control.createMediaWorkspace()
      await work.add(paths.bg, blobOf(bgBytes))
      await work.add(paths.bgm, blobOf(bgmWav))
      await work.publish(identity, 'directory')
      const before = await listOpfsPacks(home)
      expect(before).toHaveLength(1)

      await work.add(paths.se, blobOf(seWav))
      interrupt = true
      await expect(work.publish(identity, 'directory')).rejects.toThrow('中断')
      const after = await listOpfsPacks(await root.getDirectoryHandle(name))
      expect(after.map(p => p.name)).toEqual(before.map(p => p.name))
      expect(await after[0]!.source.read(paths.bg)).toEqual(bgBytes)
      expect(await after[0]!.source.read(paths.bgm)).toEqual(bgmWav)
      expect(control.saveDraft()).toBe(draft)
    } finally { await root.removeEntry(name, { recursive: true }) }
  })
})

async function setupPanelless() {
  const store = outputStore()
  let control!: author.AuthorControl
  const editor = await startKernel({
    host: store.host, author: true, stage: true, audio: true, text: true, scriptplay: true,
    onAuthorControl: c => { control = c },
  })
  hosts.push(editor)
  return { store, control, editor }
}
