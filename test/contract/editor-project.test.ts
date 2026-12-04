// SPDX-License-Identifier: AGPL-3.0-only
// Author 整项目多图多章节 bundle 导出、跨会话读回与游戏侧原生装载双端契约测试（设计文稿 §9、§14.7 V5、§18、§30、TBD 7／9／15，doc-v1.147.0／Q126）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as asset from '../../src/core/asset/index'
import type { AuthorControl } from '../../src/core/author/index'
import type { FlowService, VmService } from '../../src/core/scriptplay/index'
import type { I18nService } from '../../src/core/text/index'
import { fromBase64, toBase64, toBytes } from '../../src/shared/bytes'
import { sha256 } from '../../src/shared/hash'
import type { ScriptGraph } from '../../src/shared/ir'
import type { PackOutput } from '../../src/shared/pack-output'
import type { Registry } from '../../src/shared/registry'
import type { SkinEntry } from '../../src/shared/skin'
import { bytesAccess, crc32 } from '../../src/shared/zip'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { outputStore } from '../helpers/pack-writer'
import { newPublisherKey } from '../helpers/test-keys'
import { wav } from '../helpers/wav'

const hosts: Harness[] = []
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.dispose()
})

const hasBrowserMedia = typeof createImageBitmap === 'function' && typeof OfflineAudioContext === 'function' && typeof document !== 'undefined'

function adler32(data: Uint8Array): number {
  let s1 = 1
  let s2 = 0
  for (const b of data) {
    s1 = (s1 + b) % 65521
    s2 = (s2 + s1) % 65521
  }
  return ((s2 << 16) | s1) >>> 0
}

function solidPng(width: number, height: number, rgba: readonly [number, number, number, number]): Uint8Array {
  const rowLen = 1 + width * 4
  const raw = new Uint8Array(rowLen * height)
  for (let y = 0; y < height; y++) {
    const base = y * rowLen
    raw[base] = 0
    for (let x = 0; x < width; x++) raw.set(rgba, base + 1 + x * 4)
  }
  const idat = new Uint8Array(2 + 5 + raw.length + 4)
  idat[0] = 0x78
  idat[1] = 0x01
  idat[2] = 0x01
  const iv = new DataView(idat.buffer)
  iv.setUint16(3, raw.length, true)
  iv.setUint16(5, (~raw.length) & 0xffff, true)
  idat.set(raw, 7)
  iv.setUint32(7 + raw.length, adler32(raw), false)

  const ihdr = new Uint8Array(13)
  const hv = new DataView(ihdr.buffer)
  hv.setUint32(0, width, false)
  hv.setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = 6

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
  const c1 = chunk('IHDR', ihdr)
  const c2 = chunk('IDAT', idat)
  const c3 = chunk('IEND', new Uint8Array())
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let at = 0
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const bgBytes = fromBase64('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAFUlEQVR4nGNQmJAARDciHICIAZkDAH76CgEKgDNQAAAAAElFTkSuQmCC')

function sourceOf(output: PackOutput) {
  return output.format === 'zip'
    ? { form: 'zip' as const, source: bytesAccess(output.bytes) }
    : { form: 'directory' as const, source: output.source }
}

function sampleStage(root: HTMLElement) {
  const canvases = [...root.querySelectorAll<HTMLCanvasElement>('.adv-stage canvas')]
  const bgCanvas = canvases.find((c) => c.width === 1280 && c.height === 720)!
  const bgCtx = bgCanvas.getContext('2d')!
  const bgPixels = [0.25, 0.75].map((x) => [...bgCtx.getImageData(Math.floor(bgCanvas.width * x), Math.floor(bgCanvas.height / 2), 1, 1).data])
  const castCanvas = canvases.find((c) => c.width === 4 && c.height === 4)!
  const castCtx = castCanvas.getContext('2d')!
  const castPixel = [...castCtx.getImageData(1, 1, 1, 1).data]
  return { bgPixels, castPixel }
}

describe('整项目多图多章节 bundle 导出与游戏侧契约', () => {
  it('ZIP 与目录 bundle 可一次性装入未修改的游戏内核：跨图跳转、有序双章、双语切换、皮肤登记与卸载归零', async () => {
    const store = outputStore()
    let control!: AuthorControl
    const editor = await startKernel({ host: store.host, author: true, onAuthorControl: (c) => { control = c } })
    hosts.push(editor)

    const keys = await newPublisherKey()
    const pubFp = await sha256(keys.raw)

    const project = control.createProjectWorkspace()
    const g1: ScriptGraph = {
      ir: '1.1',
      id: 'demo:act1',
      entry: 'start',
      nodes: {
        start: {
          body: [
            { op: 'core:set', args: { ops: [{ flag: 'demo:entered', op: 'set', value: true }] } },
            { op: 'studio:route', args: { to: 'hop' } },
          ],
        },
      },
      edges: [{ id: 'hop', from: 'start', to: 'demo:act2#target' }],
    }
    const g2: ScriptGraph = {
      ir: '1.1',
      id: 'demo:act2',
      entry: 'ch2Intro',
      nodes: {
        target: {
          body: [
            { op: 'core:set', args: { ops: [{ flag: 'demo:crossed', op: 'set', value: true }] } },
            { op: 'core:end' },
          ],
        },
        ch2Intro: {
          body: [
            { op: 'core:set', args: { ops: [{ flag: 'demo:ch2Done', op: 'set', value: true }] } },
            { op: 'core:end' },
          ],
        },
      },
      edges: [],
    }
    project.putGraph(g1, true)
    project.putGraph(g2)
    project.putChapter({ id: 'demo:ch1', title: '第一章', entry: 'demo:act1' })
    project.putChapter({ id: 'demo:ch2', title: '第二章', entry: 'demo:act2', after: 'demo:ch1' })
    project.setFlagNamespaces(['demo'])

    const lang = control.createLanguageWorkspace()
    lang.update('demo:greet', 'zh-Hans', '第一章启程')
    lang.update('demo:greet', 'en', 'Chapter One')
    project.setLanguages(lang)

    const skin = control.createSkinWorkspace()
    skin.setMeta({ namespace: 'demo', skinKey: 'proj-skin', skinName: '项目皮肤' })
    skin.setToken('accent', '#0564dc', 'light')
    const texPath = 'assets/demo/skin/frame.png'
    await skin.addTexture(new Blob([solidPng(8, 8, [12, 34, 56, 255]).slice()], { type: 'image/png' }), texPath)
    skin.setSlice('dialog.panel', { image: texPath, slice: [2, 2, 2, 2], repeat: 'stretch' })
    project.setSkin(skin)

    const [pluginUnit] = await control.prepareWorkshop({
      identity: { id: 'demo.route.cmd', version: '1.0.0', name: '跨图跳转命令', publisher: 'Studio' },
      command: {
        namespace: 'studio',
        command: 'route',
        steps: [
          { kind: 'flag', flag: 'demo:extRan' },
          { kind: 'edge', value: 'to', parameter: true },
        ],
      },
    })
    const sigBytes = await keys.sign(toBytes(pluginUnit!.manifest))
    await project.attachSignedPlugin({
      manifest: pluginUnit!.manifest,
      code: toBytes(pluginUnit!.source),
      signatureJson: JSON.stringify({ alg: 'ml-dsa-65', publicKey: toBase64(keys.raw), signature: toBase64(sigBytes) }),
    })

    const identity = { id: 'studio.full-project', version: '1.0.0', name: '全项目分发包', publisher: 'Studio' }
    const zipOut = await project.publish(identity, 'zip')
    const dirOut = await project.publish(identity, 'directory')

    for (const out of [zipOut, dirOut]) {
      const ref = sourceOf(out)
      // 跨会话读回：新编辑器会话不污染既有状态
      let nextControl!: AuthorControl
      const reopenEditor = await startKernel({ host: store.host, author: true, onAuthorControl: (c) => { nextControl = c } })
      hosts.push(reopenEditor)
      const reopened = await nextControl.readProjectBundle(ref)
      expect(reopened.identity).toEqual(identity)
      expect(reopened.summary).toMatchObject({
        graphCount: 2,
        chapterCount: 2,
        languageCount: 2,
        languageKeyCount: 1,
        hasSkin: true,
        skinName: '项目皮肤',
        pluginCount: 1,
        pluginIds: ['demo.route.cmd'],
      })
      expect(reopened.graphs.map((g) => g.id)).toEqual(['demo:act1', 'demo:act2'])
      expect(reopened.chapters.map((c) => c.id)).toEqual(['demo:ch1', 'demo:ch2'])
      expect(reopened.flagNamespaces).toEqual(['demo'])

      // 装入未修改的游戏内核
      const game = await startKernel({
        scriptplay: true,
        asset: true,
        text: true,
        signingList: { publishers: [{ name: 'Studio', fingerprint: pubFp }], revoked: [], expired: false },
      })
      hosts.push(game)

      const outcomes = await game.control.load(ref)
      expect(outcomes.map((o) => (o.status === 'loaded' ? `loaded:${o.kind}` : o.code))).toEqual([
        'loaded:resourcepack',
        'loaded:plugin',
        'loaded:datapack',
      ])

      const i18n = game.root.get('i18n:runtime') as I18nService
      i18n.setLanguage('zh-Hans')
      expect(await i18n.resolve({ key: 'demo:greet' })).toEqual([{ text: '第一章启程' }])
      i18n.setLanguage('en')
      expect(await i18n.resolve({ key: 'demo:greet' })).toEqual([{ text: 'Chapter One' }])

      const skinRegistry = game.root.get('ui:skins') as Registry<SkinEntry>
      expect(skinRegistry.ids()).toEqual(['demo:proj-skin'])
      expect(skinRegistry.get('demo:proj-skin')?.tokens).toBe('assets/demo/skin/tokens.json')
      const exists = game.root.get('asset:exists') as (path: string) => boolean
      expect(exists('assets/demo/skin/tokens.json')).toBe(true)
      expect(exists(texPath)).toBe(true)

      const flow = game.root.get('script:flow') as FlowService
      expect(flow.chapters().map((c) => c.id)).toEqual(['demo:ch1', 'demo:ch2'])
      const run = await flow.play('demo:ch1', 17)
      expect(run.chapter).toBe('demo:ch2')
      expect(run.result).toMatchObject({ status: 'ended', at: { graph: 'demo:act2', node: 'ch2Intro', chapter: 'demo:ch2' } })

      const flags = game.root.get('state:flags') as { has(key: string): boolean }
      for (const k of ['demo:entered', 'demo:extRan', 'demo:crossed', 'demo:ch2Done']) {
        expect(flags.has(k)).toBe(true)
      }

      // 全部卸载并验证清理干净
      await game.control.unload(`${identity.id}.data`)
      await game.control.unload('demo.route.cmd')
      await game.control.unload(`${identity.id}.assets`)
      expect(game.control.units()).toEqual([])
      expect(skinRegistry.ids()).toEqual([])
      expect(flow.chapters()).toEqual([])
      expect(exists(texPath)).toBe(false)
    }
  })

  it.skipIf(!hasBrowserMedia)('浏览器端：含 PNG 背景/立绘与 WAV 音频的整项目 bundle 装入游戏侧正常演出与读回', async () => {
    const store = outputStore()
    let control!: AuthorControl
    const editor = await startKernel({ host: store.host, author: true, onAuthorControl: (c) => { control = c } })
    hosts.push(editor)

    const bgPath = 'assets/demo/image/garden.png'
    const castPath = 'assets/demo/image/hero.png'
    const bgmPath = 'assets/demo/audio/theme.wav'
    const voicePath = 'assets/demo/audio/hello.wav'
    const castBlue = solidPng(4, 4, [40, 120, 224, 255])
    const bgmWav = wav(24_000, 2400)
    const voiceWav = wav(16_000, 1600)

    const project = control.createProjectWorkspace()
    const media = project.media()
    await media.add(bgPath, new Blob([bgBytes.slice()], { type: 'image/png' }))
    await media.add(castPath, new Blob([castBlue.slice()], { type: 'image/png' }))
    await media.add(bgmPath, new Blob([bgmWav.slice()], { type: 'audio/wav' }))
    await media.add(voicePath, new Blob([voiceWav.slice()], { type: 'audio/wav' }))

    const lang = project.languages()
    lang.update('demo:line1', 'zh-Hans', '庭院午后。')
    lang.update('demo:line1', 'en', 'Garden Afternoon.')

    const skin = control.createSkinWorkspace()
    skin.setMeta({ namespace: 'demo', skinKey: 'garden', skinName: '庭院样式' })
    skin.setToken('accent', '#16a34a', 'light')
    project.setSkin(skin)

    project.putGraph({
      ir: '1.1',
      id: 'demo:garden',
      entry: 'gate',
      nodes: {
        gate: {
          body: [
            { op: 'core:bg', args: { asset: bgPath } },
            { op: 'core:bgm', args: { action: 'play', asset: bgmPath, loop: true } },
            { op: 'core:cast', args: { id: 'hero', action: 'show', asset: castPath, position: 'center' } },
            { op: 'core:say', args: { text: { key: 'demo:line1' }, voice: voicePath } },
          ],
        },
      },
      edges: [{ id: 'done', from: 'gate', to: 'demo:outro#finish' }],
    }, true)
    project.putGraph({
      ir: '1.1',
      id: 'demo:outro',
      entry: 'finish',
      nodes: { finish: { body: [{ op: 'core:end' }] } },
      edges: [],
    })
    project.putChapter({ id: 'demo:opening', title: '庭院', entry: 'demo:garden' })

    const identity = { id: 'studio.media-proj', version: '1.0.0', name: '音画整项目', publisher: 'Studio' }
    const out = await project.publish(identity, 'zip')

    // 跨会话读回校验图片尺寸与音频采样率
    const reopened = await control.readProjectBundle(sourceOf(out))
    expect(reopened.summary).toMatchObject({
      graphCount: 2,
      chapterCount: 1,
      mediaCount: 4,
      imageCount: 2,
      audioCount: 2,
      languageCount: 2,
      languageKeyCount: 1,
      hasSkin: true,
      skinName: '庭院样式',
    })
    expect(reopened.mediaWorkspace.get(bgPath)).toMatchObject({ width: 4, height: 2 })
    expect(reopened.mediaWorkspace.get(bgmPath)).toMatchObject({ sampleRate: 24_000 })

    // 装入未修改的游戏内核
    const surface = document.createElement('div')
    const game = await startKernel({ scriptplay: true, stage: true, audio: true, text: true, surface })
    hosts.push(game)
    expect(await game.control.load(sourceOf(out))).toMatchObject([
      { status: 'loaded', kind: 'resourcepack' },
      { status: 'loaded', kind: 'datapack' },
    ])

    const acquire = game.root.get('asset:acquire') as (p: string, o: { as: 'stream' }) => Promise<asset.AssetHandle>
    const release = game.root.get('asset:release') as (h: asset.AssetHandle) => void
    const stream = await acquire(bgmPath, { as: 'stream' })
    try {
      expect((stream.value as asset.Pcm).sampleRate).toBe(48_000)
    } finally {
      release(stream)
    }

    const i18n = game.root.get('i18n:runtime') as I18nService
    i18n.setLanguage('zh-Hans')
    const flow = game.root.get('script:flow') as FlowService
    const run = flow.play('demo:opening', 7)
    try {
      await vi.waitFor(() => expect(surface.querySelector('.adv-dialog-text')?.textContent).toBe('庭院午后。'), { timeout: 4000, interval: 25 })
      await vi.waitFor(() => expect(surface.querySelectorAll('.adv-stage canvas')).toHaveLength(2), { timeout: 4000, interval: 25 })
      expect(sampleStage(surface)).toEqual({
        bgPixels: [[32, 144, 96, 255], [216, 88, 64, 255]],
        castPixel: [40, 120, 224, 255],
      })
      i18n.setLanguage('en')
      await vi.waitFor(() => expect(surface.querySelector('.adv-dialog-text')?.textContent).toBe('Garden Afternoon.'), { timeout: 4000, interval: 25 })
      await new Promise((resolve) => setTimeout(resolve, 180))
      surface.querySelector<HTMLElement>('.adv-dialog-view')!.click()
      expect((await run).result).toMatchObject({ status: 'ended', at: { graph: 'demo:outro', node: 'finish', chapter: 'demo:opening' } })
    } finally {
      await (game.root.get('script:vm') as VmService).stop()
      await run
    }
  })
})
