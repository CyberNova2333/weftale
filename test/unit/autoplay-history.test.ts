// 自动／快进策略、历史记录与已读集合（设计文稿附录 D Q56／Q58／Q65，doc-v1.55.0）：不起 Kernel。
import { describe, expect, it } from 'vitest'
import { AUTOPLAY_DEFAULTS, builtinAutoplay } from '../../src/core/scriptplay/autoplay'
import { HISTORY_LIMIT, HistoryLog } from '../../src/core/scriptplay/history'
import { ProgressStats } from '../../src/core/save/progress'

describe('autoplay:policy@1 内置条目（Q58／Q65）', () => {
  it('缺省 off／1500／不跳未读；set 校验并通知订阅者，原因缺省 user；未变化不通知', () => {
    const p = builtinAutoplay()
    expect(p.get()).toEqual(AUTOPLAY_DEFAULTS)
    const seen: string[] = []
    const off = p.subscribe((s, reason) => void seen.push(`${s.mode}:${reason}`))
    p.set({ mode: 'fast' })
    p.set({ mode: 'off' }, 'unread')
    p.set({ mode: 'off' }, 'choice')
    expect(seen).toEqual(['fast:user', 'off:unread'])
    expect(() => p.set({ delayMs: 400 })).toThrow()
    expect(() => p.set({ delayMs: 5001 })).toThrow()
    expect(() => p.set({ mode: 'skip' as never })).toThrow()
    expect(() => p.set({ mode: 'auto' }, 'later' as never)).toThrow()
    p.set({ delayMs: 500, fastUnread: true })
    expect(p.get()).toEqual({ mode: 'off', delayMs: 500, fastUnread: true })
    off()
    p.set({ mode: 'auto' })
    expect(seen).toHaveLength(3)
  })
})

describe('历史记录（Q65）', () => {
  it('只留最近 500 条，台词按原样保存；clear 清空', () => {
    const log = new HistoryLog()
    for (let i = 0; i < HISTORY_LIMIT + 3; i++) log.push({ at: { graph: 'demo:g', node: 'n', pc: i }, line: { text: `第 ${i} 句`, ...(i === 0 ? { voice: 'assets/demo/voice/a.ogg' } : {}) } })
    const entries = log.entries()
    expect(entries).toHaveLength(HISTORY_LIMIT)
    expect(entries[0]!.at.pc).toBe(3)
    expect(entries.at(-1)!.text).toBe(`第 ${HISTORY_LIMIT + 2} 句`)
    log.push({ at: { graph: 'demo:g', node: 'n', pc: 0 }, line: { speaker: null, text: [{ text: '粗', bold: true }] } })
    expect(log.entries().at(-1)).toEqual({ at: { graph: 'demo:g', node: 'n', pc: 0 }, speaker: null, text: [{ text: '粗', bold: true }] })
    log.clear()
    expect(log.entries()).toEqual([])
  })
})

describe('progress:stats 已读集合（Q65）', () => {
  it('启动时载入、同步查询；记下的键合批写盘；键不合法报错', async () => {
    const written: string[][] = []
    const stats = new ProgressStats({ load: async () => ['demo:g#start#0'], add: async (keys) => void written.push([...keys]) })
    await stats.ready
    expect(stats.isRead('demo:g#start#0')).toBe(true)
    expect(stats.isRead('demo:g#start#1')).toBe(false)
    stats.markRead('demo:g#start#1')
    stats.markRead('demo:g#start#2')
    stats.markRead('demo:g#start#0')
    expect(stats.isRead('demo:g#start#1')).toBe(true)
    await stats.settle()
    expect(written).toEqual([['demo:g#start#1', 'demo:g#start#2']])
    expect(() => stats.markRead('demo:g#start')).toThrow()
    expect(() => stats.isRead('demo:g#st art#1')).toThrow()
  })
  it('载入或写盘失败只告警，内存里照样记着', async () => {
    const warnings: string[] = []
    const stats = new ProgressStats({ load: async () => { throw new Error('坏库') }, add: async () => { throw new Error('满了') } }, (m) => void warnings.push(m))
    stats.markRead('demo:g#a#0')
    await stats.settle()
    expect(stats.isRead('demo:g#a#0')).toBe(true)
    expect(warnings).toHaveLength(2)
  })
})
