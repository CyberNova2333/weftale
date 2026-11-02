// 隔离环境里的常驻媒体解码会话（设计文稿附录 D Q56）：按需启动、空闲即销毁、下次取用再起。只在网页端跑。
import { describe, expect, it } from 'vitest'
import { IsolatedMedia, MEDIA_CONCURRENT, MEDIA_QUEUE, type HcaInfo } from '../../src/core/asset/isolated'
import { silentHca } from '../helpers/hca'

const frames = () => document.querySelectorAll('iframe[data-adv-isolation]').length

describe('IsolatedMedia', () => {
  it('同一会话连续解码；空闲期满即销毁隔离环境，之后再取用重新启动', async () => {
    const media = new IsolatedMedia(300)
    const before = frames()
    const a = await media.hca(silentHca({ blocks: 2 }), undefined)
    const b = await media.hca(silentHca({ blocks: 3 }), undefined)
    expect([a.channels[0]!.length, b.channels[0]!.length]).toEqual([2048, 3072])
    expect(frames()).toBe(before + 1)
    await new Promise((r) => setTimeout(r, 1500))
    expect(frames()).toBe(before)
    const c = await media.hca(silentHca({ blocks: 1 }), undefined)
    expect(c.channels).toHaveLength(2)
    media.dispose()
  })

  it('取消的请求即拒绝；坏数据报 acgcore 给出的说明', async () => {
    const media = new IsolatedMedia(300)
    const ctl = new AbortController()
    ctl.abort()
    await expect(media.hca(silentHca({ blocks: 1 }), undefined, ctl.signal)).rejects.toMatchObject({ name: 'AbortError' })
    const broken = silentHca({ blocks: 1 })
    broken[broken.length - 3]! ^= 1
    await expect(media.hca(broken, undefined)).rejects.toThrow(/校验失败/)
    media.dispose()
  })

  it('先只读文件头：批准函数拿到声道数与样本数，拒绝即不解码；头部与文件长度不符在读头部时就拒绝（复核审计报告 P1-03）', async () => {
    const media = new IsolatedMedia(300)
    const seen: HcaInfo[] = []
    const pcm = await media.hca(silentHca({ blocks: 4, delay: 100, padding: 28 }), undefined, undefined, (info) => void seen.push(info))
    expect(seen).toEqual([{ channels: 2, sampleRate: 44100, frames: 4 * 1024 - 128, encrypted: false }])
    expect(pcm.channels.map((c) => c.length)).toEqual([4 * 1024 - 128, 4 * 1024 - 128])
    await expect(media.hca(silentHca({ blocks: 2 }), undefined, undefined, () => { throw new Error('超出预算') })).rejects.toThrow('超出预算')
    const truncated = silentHca({ blocks: 4 }).slice(0, -16)
    await expect(media.hca(truncated, undefined, undefined, () => { throw new Error('不应走到批准') })).rejects.toThrow('数据不完整')
    media.dispose()
  })

  it('同时至多 16 个、排队至多 64 个，再多即拒绝；取消的请求不打断会话（附录 D Q82）', async () => {
    expect([MEDIA_CONCURRENT, MEDIA_QUEUE]).toEqual([16, 64])
    // 上一例 dispose 后的隔离环境还在关闭等待中，先等它撤完
    for (let i = 0; i < 40 && frames() > 0; i++) await new Promise((r) => setTimeout(r, 50))
    const media = new IsolatedMedia(300)
    const before = frames()
    const results = await Promise.all(Array.from({ length: MEDIA_CONCURRENT + MEDIA_QUEUE + 1 }, () =>
      media.fontSubset(new Uint8Array([1, 2, 3]), [65]).then(() => 'done', (e: Error) => e.message)))
    expect(results.filter((r) => r.includes('请求过多'))).toHaveLength(1)
    const ctl = new AbortController()
    const cancelled = media.hca(silentHca({ blocks: 2 }), undefined, ctl.signal)
    ctl.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    const after = await media.hca(silentHca({ blocks: 1 }), undefined)
    expect(after.channels).toHaveLength(2)
    expect(frames()).toBe(before + 1)
    media.dispose()
  })

  it('等会话就绪期间取消即拒绝；就绪之前 dispose 也能撤掉隔离环境（P1-09／P2-25）', async () => {
    // 上一例 dispose 后的隔离环境还在关闭等待中，先等它撤完
    for (let i = 0; i < 40 && frames() > 0; i++) await new Promise((r) => setTimeout(r, 50))
    const media = new IsolatedMedia(300)
    const before = frames()
    const ctl = new AbortController()
    const cancelled = media.hca(silentHca({ blocks: 1 }), undefined, ctl.signal)
    ctl.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    const starting = media.hca(silentHca({ blocks: 1 }), undefined)
    media.dispose()
    await expect(starting).rejects.toBeDefined()
    await new Promise((r) => setTimeout(r, 1200))
    expect(frames()).toBe(before)
  })
})
