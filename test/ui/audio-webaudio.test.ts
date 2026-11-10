// 内置输出 webaudio 的真实出声（设计文稿附录 D Q55 E2、Q59，doc-v1.48.0）：只在网页端跑。
// 首次用户操作前不出声、bgm 记下；一次真实点击后解锁，记下的 bgm 补播，短音效播完发 on-track-end。
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'
import type { ChannelService, MixerService } from '../../src/core/audio/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })

/** 单声道 16 位 PCM WAV。 */
function wav(rate: number, samples: number): Uint8Array {
  const out = new Uint8Array(44 + samples * 2)
  const v = new DataView(out.buffer)
  const ascii = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i) }
  ascii(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); ascii(8, 'WAVE')
  ascii(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  ascii(36, 'data'); v.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) v.setInt16(44 + i * 2, i % 20 < 10 ? 2000 : -2000, true)
  return out
}

const until = async (f: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error('等待超时')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('webaudio 输出', () => {
  it('首次用户操作后解锁：记下的 bgm 补播，短音效播完发 on-track-end', async () => {
    h = await startKernel({ audio: true })
    const files = await makeUnit({ ...baseManifest, id: 'demo.sound', kind: 'resourcepack', ir: '^1' }, {
      'assets/demo/sound/loop.wav': wav(8000, 8000),
      'assets/demo/sound/tick.wav': wav(8000, 400),
    })
    await h.control.load(builtin(files))
    const mixer = h.root.get('audio:mixer') as MixerService
    const channel = h.root.get('audio:channel') as ChannelService
    const ended: string[] = []
    h.root.on('audio:on-track-end', (p) => void ended.push(`${p.channel}:${p.vpath}`))

    await channel.play('bgm', 'assets/demo/sound/loop.wav')
    // 浏览器可能继承同一顶层页面前序用例的用户激活；只有从未激活时才断言初始锁定。
    if (!navigator.userActivation.hasBeenActive) expect(mixer.unlocked()).toBe(false)

    const target = document.createElement('button')
    target.textContent = '解锁'
    document.body.append(target)
    await userEvent.click(target)
    target.remove()
    await until(() => mixer.unlocked())

    await channel.play('se', 'assets/demo/sound/tick.wav')
    await until(() => ended.includes('se:assets/demo/sound/tick.wav'))
    // 循环的 bgm 不会自然结束
    expect(ended.some((e) => e.startsWith('bgm:'))).toBe(false)
    channel.stop('bgm')
  })
})
