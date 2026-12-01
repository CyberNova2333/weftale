// SPDX-License-Identifier: AGPL-3.0-only
import { IR_CURRENT } from '../../shared/contract'
import { toBytes } from '../../shared/bytes'
import { sha256 } from '../../shared/hash'
import type { HostBackend } from '../../shared/host-types'
import { canonicalize } from '../../shared/jcs'
import { packFilename, publishPack, type PackFormat, type PackIdentity } from '../../shared/pack-output'
import { PACK_FILE_BYTES } from '../../shared/pack-source'
import { isPortablePath, isSecureUiPath, isVpath } from '../../shared/paths'
import { checkPng } from './png'

export { checkPng }

export function checkImagePath(path: string) {
  if (!isVpath(path) || !isPortablePath(path) || !/\.png$/i.test(path) ||
      path.split('/').some(part => toBytes(part).length > 255) || toBytes(path).length > 0xffff) {
    throw new Error('图片资源路径无效：' + path + '。请使用 assets/命名空间/类别/文件名.png。')
  }
  if (isSecureUiPath(path)) throw new Error('图片资源路径属于安全界面保留目录：' + path)
}

export async function prepareImage(file: Blob, host?: HostBackend) {
  if (file.size > PACK_FILE_BYTES) throw new Error('PNG 图片超出单文件预算。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  checkPng(bytes)
  const blob = file.slice(0, file.size, 'image/png')
  if (typeof createImageBitmap !== 'function') throw new Error('当前环境不支持 PNG 纹理解码。')
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(blob) }
  catch { throw new Error('PNG 图片无法解码，请检查文件内容。') }
  const { width, height } = bitmap
  bitmap.close()
  const hash = await sha256(bytes)
  return Object.freeze({
    blob, width, height, hash,
    async publish(identity: PackIdentity, path: string, format: PackFormat) {
      checkImagePath(path)
      const filename = packFilename(identity)
      const { id, name, version, publisher } = identity
      const manifest = { format: 1, kind: 'resourcepack', ir: '^' + IR_CURRENT, id, name, version, publisher, files: { [path]: hash } }
      return publishPack({ 'pack.json': toBytes(canonicalize(manifest)), [path]: new Uint8Array(await blob.arrayBuffer()) }, filename, format, host)
    },
  })
}
export type WorkspaceImage = Awaited<ReturnType<typeof prepareImage>>
