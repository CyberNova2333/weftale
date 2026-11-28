// SPDX-License-Identifier: AGPL-3.0-only
import type { Context } from 'cordis'
import type { AcquireOptions, AssetHandle } from '../core/asset/index'
import { sha256 } from '../shared/hash'
import type { EditorImageSource } from '../shell/editor-program'

/** 只在临时播放内挂载。Asset 通过包路径读取已核验的图片，仍负责预算、解码、纹理复制与释放。 */
export async function openEditorImage(ctx: Context, asset: Record<string, unknown>, image: EditorImageSource) {
  // 草稿身份仅在这个独立上下文内有效，内容摘要是临时版本的构建标识。
  const unit = { id: 'editor.image-draft', kind: 'resourcepack', version: '0.0.0+' + image.hash.slice('sha256:'.length) }
  ctx.provide('kernel:loader', { units: () => [unit] })
  ctx.provide('kernel:unit-files', {
    files: (id: string) => id === unit.id ? [image.path] : [],
    async read(id: string, path: string) {
      if (id !== unit.id || path !== image.path) throw new Error('工作区找不到图片：' + path)
      const bytes = new Uint8Array(await image.blob.arrayBuffer())
      if (await sha256(bytes) !== image.hash) throw new Error('工作区图片内容已变化：' + path)
      return bytes
    },
  })
  await ctx.plugin(asset as never, {} as never)
  const invalidate = ctx.get('asset:invalidate') as (path: string) => void
  ctx.effect(() => () => invalidate(image.path))
  return {
    acquire: ctx.get('asset:acquire') as (path: string, options: AcquireOptions) => Promise<AssetHandle>,
    release: ctx.get('asset:release') as (handle: AssetHandle) => void,
  }
}
