// SPDX-License-Identifier: AGPL-3.0-only
import type { Context } from 'cordis'
import type { AcquireOptions, AssetHandle } from '../core/asset/index'
import { sha256 } from '../shared/hash'
import type { EditorImageSource } from '../shell/editor-program'

/** 每次播放独占资源快照，图片和语言表都按正式 Asset 的读取、预算与解码规则取用。 */
export async function openEditorAssets(ctx: Context, asset: Record<string, unknown>, files: ReadonlyMap<string, Blob>, image?: EditorImageSource) {
  const unit = { id: 'editor.asset-draft', kind: 'resourcepack', version: '0.0.0+' + crypto.randomUUID() }
  ctx.provide('kernel:loader', { units: () => [unit] })
  ctx.provide('kernel:unit-files', {
    files: (id: string) => id === unit.id ? [...files.keys()] : [],
    async read(id: string, path: string) {
      const blob = files.get(path)
      if (id !== unit.id || !blob) throw new Error('工作区找不到资源：' + path)
      const bytes = new Uint8Array(await blob.arrayBuffer())
      if (path === image?.path && await sha256(bytes) !== image.hash) throw new Error('工作区图片内容已变化：' + path)
      return bytes
    },
  })
  await ctx.plugin(asset as never, {} as never)
  const invalidate = ctx.get('asset:invalidate') as (path: string) => void
  ctx.effect(() => () => { for (const path of files.keys()) invalidate(path) })
  return {
    acquire: ctx.get('asset:acquire') as (path: string, options: AcquireOptions) => Promise<AssetHandle>,
    release: ctx.get('asset:release') as (handle: AssetHandle) => void,
  }
}
