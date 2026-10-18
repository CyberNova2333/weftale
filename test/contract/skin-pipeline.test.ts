// 皮肤的数据与资源分工（设计文稿附录 D Q74、Q85）：ui:skins 条目写在数据包里，tokens／controls 与图片在资源包里，
// 经真实 Kernel 装载与 Asset 取用后由皮肤引擎套上；资源包卸载后重套即回到内置样式。依赖 DOM 与图片解码，只在网页端跑。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { AcquireOptions, AssetHandle } from '../../src/core/asset/index'
import type { SkinEntry } from '../../src/shared/skin'

const browser = typeof document !== 'undefined' && typeof OffscreenCanvas === 'function'
let h: Harness | undefined
const nodes: Element[] = []
afterEach(async () => {
  await h?.dispose()
  h = undefined
  for (const n of nodes.splice(0)) n.remove()
})

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const entry = (value: unknown) => JSON.stringify({ value })

async function png(): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(8, 8)
  canvas.getContext('2d')!.fillRect(0, 0, 8, 8)
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
}

describe.runIf(browser)('皮肤：数据包登记、资源包供文件、引擎套用', () => {
  it('装载后套用；资源包卸载后重套回到内置样式', async () => {
    const { createSkinEngine } = await import('../../src/shell/skin-engine')
    h = await startKernel({ asset: true })
    const assets = await makeUnit({ ...baseManifest, id: 'demo.skin-assets', kind: 'resourcepack', ir: '^1' }, {
      'assets/demo/skin/tokens.json': JSON.stringify({ accent: '#0a0b0c' }),
      'assets/demo/skin/controls.json': JSON.stringify({ 'home.button.save': { background: '#00ff00', fill: { image: 'assets/demo/skin/fill.png', fit: 'cover' } } }),
      'assets/demo/skin/fill.png': await png(),
    })
    const data = await makeUnit({ ...baseManifest, id: 'demo.skin-data', kind: 'datapack', ir: '^1' }, {
      'data/ui/skins/demo/night.json': entry({ name: '夜色', tokens: 'assets/demo/skin/tokens.json', controls: 'assets/demo/skin/controls.json' }),
    })
    expect(status(await h.control.load(builtin(assets)))).toEqual(['loaded:resourcepack'])
    expect(status(await h.control.load(builtin(data)))).toEqual(['loaded:datapack'])
    const registry = h.root.get('ui:skins') as { ids(): string[]; get(id: string): SkinEntry | undefined }
    expect(registry.ids()).toEqual(['demo:night'])
    expect(h.control.registrySources('ui:skins', 'demo:night').map((s) => s.id)).toEqual(['demo.skin-data'])

    const button = document.createElement('button')
    button.dataset.skin = 'home.button.save'
    document.body.append(button)
    nodes.push(button)
    const acquire = h.root.get('asset:acquire') as (vpath: string, opts: AcquireOptions) => Promise<AssetHandle>
    const release = h.root.get('asset:release') as (handle: AssetHandle) => void
    const notes: string[] = []
    const engine = createSkinEngine({
      entries: () => registry.ids().map((id) => registry.get(id)!).filter(Boolean),
      acquire: (vpath, as) => acquire(vpath, { as }),
      release: (handle) => release(handle as AssetHandle),
      degrade: (note) => void notes.push(note),
    })
    try {
      await engine.apply('夜色')
      expect(notes).toEqual([])
      expect(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()).toBe('#0a0b0c')
      const style = getComputedStyle(button)
      expect(style.backgroundColor).toBe('rgb(0, 255, 0)')
      expect(style.backgroundImage).toMatch(/^url\("blob:/)
      // 资源包卸载：再套同一名字时文件取不到，记降级并回到内置样式
      await h.control.unload('demo.skin-assets')
      await engine.apply('夜色')
      expect(engine.current()).toBeUndefined()
      expect(notes.at(-1)).toContain('未能读取')
      expect(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()).toBe('')
    } finally {
      engine.dispose()
    }
  })
})
