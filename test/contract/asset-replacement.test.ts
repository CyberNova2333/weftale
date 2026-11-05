// Phase 2 出口核验：内置资源包的每个实际资产路径都可被后挂资源包替换，卸载后回落。
// 只使用 bytes 与内容指纹，避免把图像／音频／字体解码差异混入来源栈判定。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { makeUnit } from '../helpers/packs'
import type { AcquireOptions, AssetHandle } from '../../src/core/asset/index'
import { sha256 } from '../../src/shared/hash'
import { toBytes } from '../../src/shared/bytes'

const sources = import.meta.glob('../../builtin/**/*', { query: '?raw', import: 'default' })
const builtin = (files: Record<string, Uint8Array>) => ({ form: 'builtin' as const, source: { files } })
const resourcePacks = [...new Set(Object.keys(sources).map((path) => /^..\/..\/builtin\/([^/]+)\//.exec(path)?.[1]).filter((name): name is string => {
  if (!name) return false
  return Object.keys(sources).some((path) => path.includes(`/builtin/${name}/assets/`))
}))].sort()

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

async function readPack(name: string) {
  const prefix = `../../builtin/${name}/`
  const manifestSource = sources[`${prefix}pack.json`]
  if (!manifestSource) throw new Error(`找不到内置包清单：${name}`)
  const manifest = JSON.parse(await manifestSource() as string) as Record<string, unknown>
  const content: Record<string, string> = {}
  for (const [path, read] of Object.entries(sources)) {
    if (path.startsWith(prefix + 'assets/')) content[path.slice(prefix.length)] = await read() as string
  }
  return makeUnit(manifest, content)
}

describe('内置资产的整体替换', () => {
  it.each(resourcePacks)('%s：全部资产路径均可替换，枚举不重复，卸载后回落', async (name) => {
    h = await startKernel({ asset: true })
    const acquire = h.root.get('asset:acquire') as (vpath: string, opts: AcquireOptions) => Promise<AssetHandle>
    const release = h.root.get('asset:release') as (handle: AssetHandle) => void
    const list = h.root.get('asset:list') as (prefix: string) => string[]
    const fingerprint = h.root.get('asset:fingerprint') as (vpath: string) => Promise<string>
    const exists = h.root.get('asset:exists') as (vpath: string) => boolean

    const base = await readPack(name)
    const paths = Object.keys(base).filter((path) => path.startsWith('assets/')).sort()
    expect(paths.length).toBeGreaterThan(0)
    expect((await h.control.load(builtin(base))).map((unit) => unit.status)).toEqual(['loaded'])
    const before = Object.fromEntries(await Promise.all(paths.map(async (path) => [path, await fingerprint(path)] as const)))
    expect(list('assets/')).toEqual(paths)

    const replacement = (path: string) => `替换：${name}：${path}`
    const overlay = await makeUnit({
      format: 1, id: `demo.replacement.${name}`, version: '1.0.0', name: '整体替换夹具', publisher: 'Tester',
      kind: 'resourcepack', ir: '^1', persistence: 'none',
    }, Object.fromEntries(paths.map((path) => [path, replacement(path)])))
    expect((await h.control.load(builtin(overlay))).map((unit) => unit.status)).toEqual(['loaded'])

    for (const path of paths) {
      expect(exists(path)).toBe(true)
      expect(await fingerprint(path)).toBe(await sha256(toBytes(replacement(path))))
      const handle = await acquire(path, { as: 'bytes' })
      expect(new TextDecoder().decode(handle.value as ArrayBuffer)).toBe(replacement(path))
      release(handle)
    }
    expect(list('assets/')).toEqual(paths)

    await h.control.unload(`demo.replacement.${name}`)
    for (const path of paths) expect(await fingerprint(path)).toBe(before[path])
  }, 30_000)
})
