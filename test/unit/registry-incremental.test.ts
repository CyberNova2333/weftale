// Registry 增量计算（设计文稿附录 D Q83；复核审计报告 P2-22）：只重算受影响的条目，结果与按剩余各层从头装一遍相同。
import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import { Registry, RegistryError, type LayerEntry } from '../../src/shared/registry'

function registry(): Registry<unknown> {
  const root = new Context()
  root.provide('demo:entries', new Registry<unknown>({ name: 'demo:entries', policy: 'public' }, () => ({ authorize() {} })))
  return root.get('demo:entries') as Registry<unknown>
}
const snapshot = (r: Registry<unknown>) => r.ids().map((id) => [id, r.get(id)])

/** 伪随机：同一种子得到同一组层，失败可复现。 */
function layers(seed: number, count: number): Array<{ unit: string; entries: LayerEntry[] }> {
  let x = seed
  const next = () => (x = (x * 1103515245 + 12345) % 2 ** 31)
  return Array.from({ length: count }, (_, n) => ({
    unit: `demo.u${n}`,
    entries: Array.from({ length: 1 + (next() % 5) }, () => {
      const id = `demo:e${next() % 8}`
      return next() % 2 ? { id, value: { [`k${next() % 3}`]: next() % 100 }, strategy: { '': 'merge' as const } } : { id, value: { v: next() % 100 } }
    }),
  }))
}

describe('Registry 增量计算', () => {
  it('随机装卸：生效表（含 ids 顺序）与按剩余各层从头装一遍相同', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const all = layers(seed, 6)
      const live = registry()
      for (const l of all) live.mountLayer(l.unit, l.entries)
      let remaining = [...all]
      for (const victim of [2, 0, 3]) {
        const gone = remaining[victim % remaining.length]!
        live.removeLayer(gone.unit)
        remaining = remaining.filter((l) => l !== gone)
        const fresh = registry()
        for (const l of remaining) fresh.mountLayer(l.unit, l.entries)
        expect(snapshot(live), `种子 ${seed}`).toEqual(snapshot(fresh))
      }
    }
  })
  it('已有 5 万条目时再挂一层：只通知变化的条目', () => {
    const r = registry()
    r.mountLayer('demo.big', Array.from({ length: 50_000 }, (_, i) => ({ id: `demo:e${i}`, value: { n: i } })))
    const seen: string[][] = []
    r.subscribe((changed) => void seen.push([...changed]))
    const started = performance.now()
    r.mountLayer('demo.small', [{ id: 'demo:e7', value: { n: -1 } }, { id: 'demo:new', value: {} }])
    const elapsed = performance.now() - started
    expect(seen).toEqual([['demo:e7', 'demo:new']])
    expect(r.ids().at(-1)).toBe('demo:new')
    // 只重算两条：远小于把 5 万条整体深拷贝、合并、比较一遍的耗时
    expect(elapsed).toBeLessThan(500)
  })
  it('overridePolicy 为 closed 时，后续层不得覆盖已存在的 public 条目（返回 GUARD_POLICY_CLOSED）', () => {
    const root = new Context()
    root.provide('demo:locked-override', new Registry<unknown>(
      { name: 'demo:locked-override', policy: 'public', overridePolicy: 'closed' },
      () => ({ authorize() {} }),
    ))
    const locked = root.get('demo:locked-override') as Registry<unknown>
    locked.mountLayer('demo.first', [{ id: 'demo:item', value: { v: 1 }, policy: 'public' }])
    let err: unknown
    try {
      locked.mountLayer('demo.second', [{ id: 'demo:item', value: { v: 2 }, policy: 'public' }])
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(RegistryError)
    expect((err as RegistryError).code).toBe('GUARD_POLICY_CLOSED')
    expect(locked.get('demo:item')).toEqual({ v: 1 })
  })
})
