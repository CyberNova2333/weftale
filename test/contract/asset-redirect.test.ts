// 包内逻辑地址重定向（设计文稿 §18 Platform 六点契约，doc-v1.41.0）：两端各跑一遍；夹具全部自造。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { AcquireOptions, AssetHandle } from '../../src/core/asset/index'
import { sha256 } from '../../src/shared/hash'
import { toBytes } from '../../src/shared/bytes'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const pack = (id: string, files: Record<string, string>) => makeUnit({ ...baseManifest, id, kind: 'resourcepack', ir: '^1' }, files)
const keys = newKeyPair()
const TXT = 'assets/demo/text/hello.txt'
const OTHER = 'assets/demo/text/other.txt'

/** 一个 Mod：把 TXT 重定向到给定目标（经 platform:resolve-asset-url @replace）。 */
const redirectMod = async (id: string, target: { unit: string; version: string; path: string }) => makeUnit({
  ...baseManifest, id, kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['platform@1'],
  writes: { hooks: [{ slot: 'platform:resolve-asset-url', phase: 'replace' }], intercepts: [], isolateProvides: [] },
}, {
  'code/index.js': `export function apply(ctx) {
  ctx['platform:resolve-asset-url'].hook('replace', (q) => q.vpath === ${JSON.stringify(TXT)} ? { scheme: 'pack', ...${JSON.stringify(target)} } : q.source)
}`,
}, await keys)

async function setup() {
  h = await startKernel({ asset: true })
  const events: string[][] = []
  h.root.on('asset:on-invalidate', (p) => void events.push([...p.vpaths]))
  expect(status(await h.control.load(builtin(await pack('demo.base', { [TXT]: '底层' }))))).toEqual(['loaded:resourcepack'])
  expect(status(await h.control.load(builtin(await pack('demo.extra', { [OTHER]: '别处' }))))).toEqual(['loaded:resourcepack'])
  return {
    h, events,
    acquire: h.root.get('asset:acquire') as (vpath: string, opts: AcquireOptions) => Promise<AssetHandle>,
    exists: h.root.get('asset:exists') as (vpath: string) => boolean,
    list: h.root.get('asset:list') as (prefix: string) => string[],
    fingerprint: h.root.get('asset:fingerprint') as (vpath: string) => Promise<string>,
  }
}

describe('包内逻辑地址重定向', () => {
  it('跨已装载资源包重定向：取用、存在查询与指纹一致，枚举不造别名；登记与撤销都清缓存', async () => {
    const a = await setup()
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('底层')
    expect(status(await a.h.control.load(builtin(await redirectMod('demo.redirect', { unit: 'demo.extra', version: '1.0.0', path: OTHER })))))
      .toEqual(['loaded:mod'])
    expect(a.events).toEqual([[TXT]]) // 钩子登记：已缓存路径失效
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('别处')
    expect(a.exists(TXT)).toBe(true)
    expect(await a.fingerprint(TXT)).toBe(await sha256(toBytes('别处')))
    expect(a.list('assets/demo/')).toEqual([OTHER, TXT].sort())
    await a.h.control.unload('demo.redirect')
    expect(a.events.at(-1)).toEqual([TXT]) // 钩子撤销：再次失效
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('底层')
  })

  it('目标包不在快照、版本不符或文件不存在：明确报错，不静默改读', async () => {
    for (const [id, target] of [
      ['demo.missing-unit', { unit: 'demo.none', version: '1.0.0', path: OTHER }],
      ['demo.bad-version', { unit: 'demo.extra', version: '9.9.9', path: OTHER }],
      ['demo.missing-file', { unit: 'demo.extra', version: '1.0.0', path: 'assets/demo/text/none.txt' }],
    ] as const) {
      const a = await setup()
      await a.h.control.load(builtin(await redirectMod(id, target)))
      await expect(a.acquire(TXT, { as: 'text' })).rejects.toMatchObject({ reason: 'redirect-invalid' })
      expect(() => a.exists(TXT)).toThrow('快照')
      await h!.dispose()
      h = undefined
    }
  })

  it('目标包卸载：重定向过的逻辑路径随之失效', async () => {
    const a = await setup()
    await a.h.control.load(builtin(await redirectMod('demo.redirect', { unit: 'demo.extra', version: '1.0.0', path: OTHER })))
    expect((await a.acquire(TXT, { as: 'text' })).value).toBe('别处')
    a.events.length = 0
    await a.h.control.unload('demo.extra')
    expect(a.events[0]).toContain(TXT)
    await expect(a.acquire(TXT, { as: 'text' })).rejects.toMatchObject({ reason: 'redirect-invalid' })
  })
})
