// Audio（设计文稿 §18 Audio，附录 D Q56／Q59／Q60，doc-v1.48.0）：两端各跑一遍；真实 Web Audio 出声见 test/ui/audio-webaudio.test.ts。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { ChannelService, MixerService } from '../../src/core/audio/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const keys = newKeyPair()
const code = async (manifest: Record<string, unknown>, body: string) =>
  makeUnit({ ...baseManifest, kind: 'plugin', entry: 'code/index.js', budget: {}, ...manifest }, { 'code/index.js': body }, await keys)

describe('Audio', () => {
  it('两个服务就位：音量缺省全为 1、越界报错；未解锁前 unlocked() 为假，bgm 指令照常兑现', async () => {
    h = await startKernel({ audio: true })
    const mixer = h.root.get('audio:mixer') as MixerService
    const channel = h.root.get('audio:channel') as ChannelService
    expect(mixer.volumes()).toEqual({ master: 1, bgm: 1, se: 1, voice: 1, ambient: 1 })
    mixer.setVolume('voice', 0.3)
    expect(mixer.volumes().voice).toBe(0.3)
    expect(() => mixer.setVolume('master', 2)).toThrow()
    expect(mixer.unlocked()).toBe(false)
    await expect(channel.play('bgm', 'assets/demo/sound/none.ogg')).resolves.toBeUndefined()
    await expect(channel.play('bgm', 'x' as never)).rejects.toMatchObject({ reason: 'invalid' })
  })

  it('两个实现位为 public（Q60）：登记替代总线不需用户同意，也不会自动替换内置条目', async () => {
    h = await startKernel({ audio: true })
    const plugin = await code({ id: 'demo.bus', registers: [{ slot: 'audio:bus@1', name: 'mono' }] }, `export const inject = ['audio:bus@1']
export function apply(ctx) { ctx['audio:bus@1'].register('mono', { build: (c, d) => { const g = c.createGain(); g.connect(d); return { input: () => g, dispose: () => g.disconnect() } } }) }`)
    expect(status(await h.control.load(builtin(plugin)))).toEqual(['loaded:plugin'])
    expect(h.decisions.at(-1)?.request.consent?.trustedTargets ?? []).not.toContain('audio:bus@1')
    const bus = h.root.get('audio:bus@1') as { names(): string[]; current(): { name: string } | undefined }
    expect(bus.names().sort()).toEqual(['builtin', 'mono'])
    expect(bus.current()?.name).toBe('builtin')
    const output = h.root.get('audio:output@1') as { current(): { name: string } | undefined }
    expect(output.current()?.name).toBe('webaudio')
  })
})
