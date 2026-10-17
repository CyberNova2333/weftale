// 隔离环境里的常驻媒体解码会话（设计文稿附录 D Q56）：按需启动、空闲即销毁、下次取用再起。只在网页端跑。
import { describe, expect, it } from 'vitest'
import { IsolatedMedia } from '../../src/core/asset/isolated'
import { silentHca } from '../helpers/hca'

const frames = () => document.querySelectorAll('iframe[data-mr-isolation]').length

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
