// Asset（设计文稿 §19，附录 D Q35／Q45／Q50／Q57，doc-v1.45.0）：两端各跑一遍。
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { AcquireOptions, AssetHandle } from '../../src/core/asset/index'
import { sha256 } from '../../src/shared/hash'
import { toBytes } from '../../src/shared/bytes'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

interface Probe { got: unknown[] }
const probe = () => (globalThis as unknown as { __as: Probe }).__as
beforeEach(() => {
  ;(globalThis as unknown as { __as: Probe }).__as = { got: [] }
})

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const pack = (id: string, files: Record<string, string>) => makeUnit({ ...baseManifest, id, kind: 'resourcepack', ir: '^1' }, files)
const keys = newKeyPair()
const code = async (manifest: Record<string, unknown>, body: string) =>
  makeUnit({ ...baseManifest, kind: 'plugin', entry: 'code/index.js', budget: {}, ...manifest }, { 'code/index.js': body }, await keys)

const TXT = 'assets/demo/text/hello.txt'
const JSN = 'assets/demo/data/card.json'
const BIN = 'assets/demo/image/bg.bin'

async function setup() {
  h = await startKernel({ asset: true })
  const events: string[][] = []
  h.root.on('asset:on-invalidate', (p) => void events.push([...p.vpaths]))
  const svc = {
    acquire: h.root.get('asset:acquire') as (vpath: string, opts: AcquireOptions) => Promise<AssetHandle>,
    release: h.root.get('asset:release') as (handle: AssetHandle) => void,
    exists: h.root.get('asset:exists') as (vpath: string) => boolean,
    list: h.root.get('asset:list') as (prefix: string) => string[],
    fingerprint: h.root.get('asset:fingerprint') as (vpath: string) => Promise<string>,
    invalidate: h.root.get('asset:invalidate') as (target: string) => void,
  }
  return { h, events, ...svc }
}

describe('Asset', () => {
  it('精确路径取用 bytes／text／json；句柄冻结、bytes 各自一份副本、json 深冻结', async () => {
    const a = await setup()
    expect(status(await a.h.control.load(builtin(await pack('demo.base', { [TXT]: '你好', [JSN]: '{"rarity":{"star":4}}', [BIN]: 'ABC' }))))).toEqual(['loaded:resourcepack'])
    const t = await a.acquire(TXT, { as: 'text' })
    expect(t).toEqual({ vpath: TXT, as: 'text', value: '你好' })
    expect(Object.isFrozen(t)).toBe(true)
    const j = await a.acquire(JSN, { as: 'json' })
    expect(j.value).toEqual({ rarity: { star: 4 } })
    expect(Object.isFrozen((j.value as { rarity: object }).rarity)).toBe(true)
    const b1 = await a.acquire(BIN, { as: 'bytes' })
    const b2 = await a.acquire(BIN, { as: 'bytes' })
    new Uint8Array(b1.value as ArrayBuffer)[0] = 0
    expect([...new Uint8Array(b2.value as ArrayBuffer)]).toEqual([65, 66, 67])
    a.release(b1)
    a.release(b1) // 重复释放无效果
    expect(a.exists(TXT)).toBe(true)
    expect(a.exists('assets/demo/text/none.txt')).toBe(false)
    expect(a.list('assets/demo/')).toEqual([JSN, BIN, TXT].sort())
    expect(await a.fingerprint(TXT)).toBe(await sha256(toBytes('你好')))
  })

  it('不合法的路径、变体与形态一律报错', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { [TXT]: 'x' })))
    await expect(a.acquire('data/demo/x.json', { as: 'text' })).rejects.toMatchObject({ reason: 'invalid-vpath' })
    await expect(a.acquire('assets/demo/../x.txt', { as: 'text' })).rejects.toMatchObject({ reason: 'invalid-vpath' })
    for (const variant of ['', 'a/b', 42, { subset: 'ab', extra: 1 }]) {
      await expect(a.acquire(TXT, { as: 'text', variant: variant as never })).rejects.toMatchObject({ reason: 'unsupported' })
    }
    await expect(a.acquire(TXT, { as: 'video' as never })).rejects.toMatchObject({ reason: 'unsupported' })
    await expect(a.acquire('assets/demo/text/none.txt', { as: 'text' })).rejects.toMatchObject({ reason: 'not-found' })
    expect(() => a.list('data/')).toThrow()
  })

  it('来源栈后挂优先：新包遮住已有路径即发失效通知，卸载后回到下层', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { [TXT]: '底层', [JSN]: '{}' })))
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('底层')
    expect(a.events).toEqual([])
    expect(status(await a.h.control.load(builtin(await pack('demo.skin', { [TXT]: '皮肤', 'assets/demo/text/extra.txt': '新' }))))).toEqual(['loaded:resourcepack'])
    expect(a.events).toEqual([[TXT]])
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('皮肤')
    await a.h.control.unload('demo.skin')
    expect(a.events[1]).toEqual(['assets/demo/text/extra.txt', TXT])
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('底层')
    expect(a.exists('assets/demo/text/extra.txt')).toBe(false)
  })

  it('显式失效：前缀命中已缓存的路径', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { [TXT]: 'x', [JSN]: '{}' })))
    await a.acquire(TXT, { as: 'text' })
    await a.acquire(JSN, { as: 'json' })
    a.invalidate('assets/demo/text/')
    expect(a.events).toEqual([[TXT]])
    a.invalidate('assets/other/text/none.txt') // 未缓存：不发通知
    expect(a.events).toHaveLength(1)
    expect(() => a.invalidate('assets/demo')).toThrow()
  })

  it('数据包不进入来源栈（§19.10）', async () => {
    const a = await setup()
    const data = await makeUnit({ ...baseManifest, id: 'demo.data', kind: 'datapack', ir: '^1' }, {})
    expect(status(await a.h.control.load(builtin(data)))).toEqual(['loaded:datapack'])
    expect(a.list('assets/')).toEqual([])
  })

  it('插件经 ctx 调用函数形态的服务；卸载时未释放的句柄随其 effect 收回', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { [TXT]: '经内核' })))
    const plugin = await code({ id: 'demo.reader' }, `export const inject = ['asset:acquire']
export async function apply(ctx) { const hd = await ctx['asset:acquire']('${TXT}', { as: 'text' }); globalThis.__as.got.push(hd.value) }`)
    expect(status(await a.h.control.load(builtin(plugin)))).toEqual(['loaded:plugin'])
    expect(probe().got).toEqual(['经内核'])
    await a.h.control.unload('demo.reader')
    expect(a.h.control.units().map((u) => u.id)).toEqual(['demo.base'])
  })

  it('解码器实现位为 trusted（S2）：注册者须经用户同意，同意后按格式分派', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { [TXT]: 'abc' })))
    const plugin = await code({ id: 'demo.upper', registers: [{ slot: 'asset:decoder@1', name: 'upper' }] }, `export const inject = ['asset:decoder@1']
export function apply(ctx) { ctx['asset:decoder@1'].register('upper', { version: '1', decode: (b) => new TextDecoder().decode(b).toUpperCase() }) }`)
    expect(status(await a.h.control.load(builtin(plugin)))).toEqual(['loaded:plugin'])
    expect(a.h.decisions.at(-1)!.request.consent?.trustedTargets).toEqual(['asset:decoder@1'])
    const mod = await code(
      { id: 'demo.decode-mod', kind: 'mod', targets: ['asset@1'], writes: { hooks: [{ slot: 'asset:resolve-decoding', phase: 'replace' }], intercepts: [], isolateProvides: [] } },
      `export function apply(ctx) { ctx['asset:resolve-decoding'].hook('replace', (q) => q.as === 'text' ? 'upper' : q.as) }`)
    expect(status(await a.h.control.load(builtin(mod)))).toEqual(['loaded:mod'])
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('ABC')
    await a.h.control.unload('demo.decode-mod')
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('abc')
  })

  it('Mod 经 asset:resolve-source-order 改候选顺序：下层内容生效，卸载即还原', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await pack('demo.base', { [TXT]: '底层' })))
    await a.h.control.load(builtin(await pack('demo.skin', { [TXT]: '皮肤' })))
    const mod = await code(
      { id: 'demo.order', kind: 'mod', targets: ['asset@1'], writes: { hooks: [{ slot: 'asset:resolve-source-order', phase: 'after' }], intercepts: [], isolateProvides: [] } },
      `export function apply(ctx) { ctx['asset:resolve-source-order'].hook('after', (out) => [...out].reverse()) }`)
    expect(status(await a.h.control.load(builtin(mod)))).toEqual(['loaded:mod'])
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('底层')
    await a.h.control.unload('demo.order')
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('皮肤')
  })
})
