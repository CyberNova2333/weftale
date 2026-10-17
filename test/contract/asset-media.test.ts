// Asset 完整版（设计文稿 §19，附录 D Q56／Q57，doc-v1.45.0）：两端各跑一遍；依赖浏览器解码器的用例只在网页端跑。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { AcquireOptions, AssetHandle, Pcm } from '../../src/core/asset/index'
import { sha256 } from '../../src/shared/hash'
import fontUrl from '../../src/trust/fonts/SourceCodePro-Regular.otf?url'
import hanUrl from '../../src/trust/fonts/SourceHanSansSC-Regular.otf?url'
import { silentHca } from '../helpers/hca'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const browser = typeof createImageBitmap === 'function' && typeof FontFace === 'function' && typeof OfflineAudioContext === 'function'

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const pack = (id: string, files: Record<string, string | Uint8Array>) => makeUnit({ ...baseManifest, id, kind: 'resourcepack', ir: '^1' }, files)
const keys = newKeyPair()
const code = async (manifest: Record<string, unknown>, body: string) =>
  makeUnit({ ...baseManifest, kind: 'plugin', entry: 'code/index.js', budget: {}, ...manifest }, { 'code/index.js': body }, await keys)

async function setup() {
  h = await startKernel({ asset: true })
  const events: string[][] = []
  h.root.on('asset:on-invalidate', (p) => void events.push([...p.vpaths]))
  return {
    h, events,
    acquire: h.root.get('asset:acquire') as (vpath: string, opts: AcquireOptions) => Promise<AssetHandle>,
    release: h.root.get('asset:release') as (handle: AssetHandle) => void,
  }
}

const A = 'assets/demo/image/a.txt'
const RAW = 'assets/demo/sound/a.raw'

describe('Asset 完整版', () => {
  it('字符串变体：扩展名前插 @v，来源栈里没有就回退原文件；新包带来变体文件即失效', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { [A]: '原', 'assets/demo/image/a@2x.txt': '二倍' })))
    expect((await a.acquire(A, { as: 'text', variant: '2x' })).value).toBe('二倍')
    expect((await a.acquire(A, { as: 'text', variant: '3x' })).value).toBe('原')
    expect((await a.acquire(A, { as: 'text' })).value).toBe('原')
    expect(a.events).toEqual([])
    await a.h.control.load(builtin(await pack('demo.hd', { 'assets/demo/image/a@3x.txt': '三倍' })))
    expect(a.events).toEqual([[A]])
    expect((await a.acquire(A, { as: 'text', variant: '3x' })).value).toBe('三倍')
  })

  it('字体子集只用于 font', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { [A]: 'x' })))
    await expect(a.acquire(A, { as: 'text', variant: { subset: 'ab' } })).rejects.toMatchObject({ reason: 'unsupported' })
  })

  it.skipIf(!browser)('font-subset（Q57）：子集字体经浏览器校验载入，只收录要的字符；不是 sfnt 的明确报错', async () => {
    const a = await setup()
    const otf = new Uint8Array(await (await fetch(fontUrl)).arrayBuffer())
    const cjk = new Uint8Array(await (await fetch(hanUrl)).arrayBuffer())
    await a.h.control.load(builtin(await pack('demo.base', { 'assets/demo/font/code.otf': otf, 'assets/demo/font/han.otf': cjk, 'assets/demo/font/bad.otf': 'not a font file' })))
    const f = await a.acquire('assets/demo/font/code.otf', { as: 'font', variant: { subset: 'AbA' } })
    const face = f.value as FontFace
    expect(face.status).toBe('loaded')
    const full = (await a.acquire('assets/demo/font/code.otf', { as: 'font' })).value as FontFace
    // family 按字体字节摘要：子集与原字体是不同的字节，名字也不同（Q57）
    expect(face.family).not.toBe(full.family)
    document.fonts.add(face)
    document.fonts.add(full)
    const width = (text: string, family: string) => {
      const c = new OffscreenCanvas(10, 10).getContext('2d')!
      c.font = `40px ${family}`
      return c.measureText(text).width
    }
    // 收录的 A、b 与原字体同宽；没收录的 C 交给回退字体（这里指定 serif）
    expect(width('Ab', `"${face.family}"`)).toBeCloseTo(width('Ab', `"${full.family}"`), 3)
    expect(width('CCCC', `"${face.family}", serif`)).toBeCloseTo(width('CCCC', 'serif'), 3)
    const h = await a.acquire('assets/demo/font/han.otf', { as: 'font', variant: { subset: '你好' } })
    expect((h.value as FontFace).status).toBe('loaded')
    await expect(a.acquire('assets/demo/font/bad.otf', { as: 'font', variant: { subset: 'a' } })).rejects.toThrow(/sfnt/)
    document.fonts.delete(face)
    document.fonts.delete(full)
  })

  it.skipIf(!browser)('hca-pcm（Q56／Q57）：.hca 在隔离环境里解码为 PCM，去掉前后静音、交付循环点；类型 56 缺 hcaKey 明确报错', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', {
      'assets/demo/sound/loop.HCA': silentHca({ blocks: 4, delay: 100, padding: 28, loop: [1, 2, 10, 24] }),
      'assets/demo/sound/locked.hca': silentHca({ blocks: 2, ciph: 56 }),
      'assets/demo/sound/bad.hca': silentHca({ blocks: 2 }),
      'assets/demo/sound/bad.hca.meta.json': '{"hcaKey":"xyz"}',
    })))
    const s = await a.acquire('assets/demo/sound/loop.HCA', { as: 'stream' })
    const pcm = s.value as Pcm
    expect(pcm.sampleRate).toBe(44100)
    expect(pcm.channels.map((c) => c.length)).toEqual([4 * 1024 - 128, 4 * 1024 - 128])
    expect(pcm.channels[0]!.every((x) => x === 0)).toBe(true)
    expect(pcm.loop).toEqual({ start: 1024 + 10 - 100, end: 2 * 1024 + (1024 - 24) - 100 })
    await expect(a.acquire('assets/demo/sound/locked.hca', { as: 'stream' })).rejects.toThrow(/hcaKey/)
    await expect(a.acquire('assets/demo/sound/bad.hca', { as: 'stream' })).rejects.toThrow(/16 位十六进制/)
  })

  it.skipIf(!browser)('hca-pcm：解码后大小在分配之前按预算判定，超出即报 budget（复核审计报告 P1-03）', async () => {
    const a = await setup()
    // 65,537 块 × 1024 样本 × 2 声道 × 4 字节，比内置预算的 512 MiB 多一块；文件本身约 1 MiB
    await a.h.control.load(builtin(await pack('demo.base', { 'assets/demo/sound/long.hca': silentHca({ blocks: 65_537 }) })))
    await expect(a.acquire('assets/demo/sound/long.hca', { as: 'stream' })).rejects.toMatchObject({ reason: 'budget' })
  })

  it.skipIf(browser)('hca-pcm：没有隔离环境的宿主明确报不支持', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { 'assets/demo/sound/b.hca': silentHca({ blocks: 1 }) })))
    await expect(a.acquire('assets/demo/sound/b.hca', { as: 'stream' })).rejects.toMatchObject({ reason: 'unavailable' })
  })

  it('变体生成器（trusted）经 asset:resolve-decoding 接入：读同包元数据，PCM 每个句柄一份副本', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { [RAW]: new Uint8Array([0, 255, 51, 102]), [`${RAW}.meta.json`]: '{"loopStart":1,"loopEnd":3}' })))
    const producer = await code({ id: 'demo.pcm', registers: [{ slot: 'asset:variant-producer@1', name: 'demo-pcm' }] }, `export const inject = ['asset:variant-producer@1']
export function apply(ctx) {
  ctx['asset:variant-producer@1'].register('demo-pcm', { version: '1', async produce(input, c) {
    const meta = await c.meta()
    const samples = Float32Array.from(input.bytes, (b) => b / 255)
    return { sampleRate: 8000, channels: [samples], loop: { start: meta.loopStart, end: meta.loopEnd } }
  } })
}`)
    expect(status(await a.h.control.load(builtin(producer)))).toEqual(['loaded:plugin'])
    expect(a.h.decisions.at(-1)!.request.consent?.trustedTargets).toEqual(['asset:variant-producer@1'])
    const mod = await code(
      { id: 'demo.raw-route', kind: 'mod', targets: ['asset@1'], writes: { hooks: [{ slot: 'asset:resolve-decoding', phase: 'after' }], intercepts: [], isolateProvides: [] } },
      `export function apply(ctx) { ctx['asset:resolve-decoding'].hook('after', (out, q) => q.as === 'stream' && q.vpath.endsWith('.raw') ? { producer: 'demo-pcm' } : out) }`)
    expect(status(await a.h.control.load(builtin(mod)))).toEqual(['loaded:mod'])
    const h1 = await a.acquire(RAW, { as: 'stream' })
    const h2 = await a.acquire(RAW, { as: 'stream' })
    const p1 = h1.value as Pcm
    expect(p1.sampleRate).toBe(8000)
    expect(p1.loop).toEqual({ start: 1, end: 3 })
    expect(Object.isFrozen(p1)).toBe(true)
    p1.channels[0]![1] = 0
    expect((h2.value as Pcm).channels[0]![1]).toBe(1)
  })

  it.skipIf(!browser)('texture：每个句柄一份 ImageBitmap，释放即 close，别人的副本不受影响', async () => {
    const a = await setup()
    const canvas = new OffscreenCanvas(3, 2)
    canvas.getContext('2d')!.fillRect(0, 0, 3, 2)
    const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    await a.h.control.load(builtin(await pack('demo.base', { 'assets/demo/image/bg.png': png })))
    const t1 = await a.acquire('assets/demo/image/bg.png', { as: 'texture' })
    const t2 = await a.acquire('assets/demo/image/bg.png', { as: 'texture' })
    const b1 = t1.value as ImageBitmap
    const b2 = t2.value as ImageBitmap
    expect(b1).not.toBe(b2)
    expect([b1.width, b1.height]).toEqual([3, 2])
    a.release(t1)
    expect(b1.width).toBe(0)
    expect(b2.width).toBe(3)
  })

  it.skipIf(!browser)('font：每个句柄一份已载入的 FontFace，family 按字体字节摘要', async () => {
    const a = await setup()
    const otf = new Uint8Array(await (await fetch(fontUrl)).arrayBuffer())
    await a.h.control.load(builtin(await pack('demo.base', { 'assets/demo/font/code.otf': otf })))
    const f1 = await a.acquire('assets/demo/font/code.otf', { as: 'font' })
    const f2 = await a.acquire('assets/demo/font/code.otf', { as: 'font' })
    const face1 = f1.value as FontFace
    const face2 = f2.value as FontFace
    expect(face1).not.toBe(face2)
    expect(face1.status).toBe('loaded')
    expect(face2.status).toBe('loaded')
    const digest = (await sha256(otf)).slice('sha256:'.length, 'sha256:'.length + 12)
    expect(face1.family).toBe(`asset-${digest}`)
    expect(face2.family).toBe(face1.family)
  })

  it.skipIf(!browser)('stream：标准音频经 decodeAudioData 整段解码为 PCM', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { 'assets/demo/sound/tone.wav': wav(8000, 800) })))
    const s = await a.acquire('assets/demo/sound/tone.wav', { as: 'stream' })
    const pcm = s.value as Pcm
    expect(pcm.sampleRate).toBe(48000)
    expect(pcm.channels).toHaveLength(1)
    // 8 kHz → 48 kHz 的重采样，各引擎首尾会多出几个样本（WebKit 多 5 个）：容差取 1 毫秒
    expect(Math.abs(pcm.channels[0]!.length - 4800)).toBeLessThanOrEqual(48)
    expect(pcm.loop).toBeUndefined()
  })
})

/** 单声道 16 位 PCM WAV：一段方波。 */
function wav(rate: number, samples: number): Uint8Array {
  const out = new Uint8Array(44 + samples * 2)
  const v = new DataView(out.buffer)
  const ascii = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i) }
  ascii(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); ascii(8, 'WAVE')
  ascii(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  ascii(36, 'data'); v.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) v.setInt16(44 + i * 2, i % 20 < 10 ? 8000 : -8000, true)
  return out
}
