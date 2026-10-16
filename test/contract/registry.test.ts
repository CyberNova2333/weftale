// 数据包写入 registry（设计文稿 TBD 5／7、附录 D Q43）：两端各跑一遍。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { Registry } from '../../src/shared/registry'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? 'loaded' : x.code))
const entry = (value: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ value, ...extra })
const pack = (id: string, files: Record<string, string>) => makeUnit({ ...baseManifest, id, kind: 'datapack', ir: '^1' }, files)
const entries = (h: Harness) => h.root.get('sample:entries') as Registry<Record<string, unknown>>

describe('数据包写入 registry', () => {
  it('按层写入、字段级覆盖、卸载即还原；变化通知只含条目 ID', async () => {
    h = await startKernel()
    const changes: string[][] = []
    entries(h).subscribe((ids) => void changes.push([...ids]))
    const base = await pack('demo.base', { 'data/sample/entries/demo/hero.json': entry({ name: '主角', tags: ['a'] }) })
    const patch = await pack('demo.patch', {
      'data/sample/entries/demo/hero.json': entry({ tags: ['b'], level: 2 }, { strategy: { '': 'merge', '/tags': 'append' } }),
    })
    expect(status(await h.control.load(builtin(base)))).toEqual(['loaded'])
    expect(entries(h).get('demo:hero')).toEqual({ name: '主角', tags: ['a'] })
    expect(status(await h.control.load(builtin(patch)))).toEqual(['loaded'])
    expect(entries(h).get('demo:hero')).toEqual({ name: '主角', tags: ['a', 'b'], level: 2 })
    await h.control.unload('demo.patch')
    expect(entries(h).get('demo:hero')).toEqual({ name: '主角', tags: ['a'] })
    await h.control.unload('demo.base')
    expect(entries(h).ids()).toEqual([])
    expect(changes).toEqual([['demo:hero'], ['demo:hero'], ['demo:hero'], ['demo:hero']])
  })
  it('覆盖 closed 条目 → GUARD_POLICY_CLOSED，保留原值', async () => {
    h = await startKernel()
    const locked = await pack('demo.locked', { 'data/sample/entries/demo/rule.json': entry({ v: 1 }, { policy: 'closed' }) })
    const over = await pack('demo.over', { 'data/sample/entries/demo/rule.json': entry({ v: 2 }) })
    expect(status(await h.control.load(builtin(locked)))).toEqual(['loaded'])
    expect(status(await h.control.load(builtin(over)))).toEqual(['GUARD_POLICY_CLOSED'])
    expect(entries(h).get('demo:rule')).toEqual({ v: 1 })
  })
  it('保留命名空间、未登记的 registry、不合布局的路径都拒绝', async () => {
    h = await startKernel()
    expect(status(await h.control.load(builtin(await pack('demo.core', { 'data/sample/entries/core/x.json': entry({}) }))))).toEqual(['GUARD_POLICY_CLOSED'])
    expect(status(await h.control.load(builtin(await pack('demo.other', { 'data/other/things/demo/x.json': entry({}) }))))).toEqual(['GUARD_SLOT_UNDECLARED'])
    expect(status(await h.control.load(builtin(await pack('demo.layout', { 'data/x.json': entry({}) }))))).toEqual(['LOADER_MANIFEST_INVALID'])
    expect(status(await h.control.load(builtin(await pack('demo.shape', { 'data/sample/entries/demo/x.json': '{"val":1}' }))))).toEqual(['LOADER_MANIFEST_INVALID'])
  })
  it('schema 不合格 → LOADER_MANIFEST_INVALID；成环 → LOADER_REGISTRY_CYCLE；失败时整层不挂', async () => {
    h = await startKernel()
    expect(status(await h.control.load(builtin(await pack('demo.bad', { 'data/sample/entries/demo/x.json': entry([1, 2]) }))))).toEqual(['LOADER_MANIFEST_INVALID'])
    const cyc = await pack('demo.cycle', {
      'data/sample/entries/demo/a.json': entry({ next: 'demo:b' }),
      'data/sample/entries/demo/b.json': entry({ next: 'demo:a' }),
    })
    expect(status(await h.control.load(builtin(cyc)))).toEqual(['LOADER_REGISTRY_CYCLE'])
    expect(entries(h).ids()).toEqual([])
    expect(h.control.units()).toEqual([])
  })
  it('单元只能读 registry，直接写一律拒绝', async () => {
    h = await startKernel()
    await h.control.load(builtin(await pack('demo.base', { 'data/sample/entries/demo/hero.json': entry({ name: '主角' }) })))
    const keys = newKeyPair()
    const plugin = await makeUnit({ ...baseManifest, id: 'demo.reader', kind: 'plugin', entry: 'code/index.js', budget: {} }, {
      'code/index.js': `export const inject = ['sample:entries']
export function apply(ctx) {
  const r = ctx['sample:entries']
  globalThis.__registryRead = r.get('demo:hero')
  try { r.mountLayer('demo.reader', [{ id: 'demo:evil', value: {} }]); globalThis.__registryWrite = 'written' } catch { globalThis.__registryWrite = 'refused' }
}`,
    }, await keys)
    expect(status(await h.control.load(builtin(plugin)))).toEqual(['loaded'])
    expect((globalThis as Record<string, unknown>).__registryRead).toEqual({ name: '主角' })
    expect((globalThis as Record<string, unknown>).__registryWrite).toBe('refused')
    expect(entries(h).ids()).toEqual(['demo:hero'])
  })
})
