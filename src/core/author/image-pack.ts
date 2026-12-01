// SPDX-License-Identifier: AGPL-3.0-only
import { IR_CURRENT } from '../../shared/contract'
import { toBytes } from '../../shared/bytes'
import { sha256 } from '../../shared/hash'
import type { HostBackend } from '../../shared/host-types'
import { canonicalize } from '../../shared/jcs'
import { packFilename, publishPack, type PackFormat, type PackIdentity } from '../../shared/pack-output'
import { PACK_FILE_BYTES, DECODED_ASSET_BYTES } from '../../shared/pack-source'
import { isPortablePath, isSecureUiPath, isVpath } from '../../shared/paths'
import { crc32 } from '../../shared/zip'

export function checkImagePath(path: string) {
  if (!isVpath(path) || !isPortablePath(path) || !/\.png$/i.test(path) ||
      path.split('/').some(part => toBytes(part).length > 255) || toBytes(path).length > 0xffff) {
    throw new Error('图片资源路径无效：' + path + '。请使用 assets/命名空间/类别/文件名.png。')
  }
  if (isSecureUiPath(path)) throw new Error('图片资源路径属于安全界面保留目录：' + path)
}

/** 浏览器可能容忍截断的图片。先检查 PNG 分块边界、校验和及解码预算，再请浏览器解码像素。 */
export function checkPng(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) throw new Error('文件不是完整的 PNG 图片。')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint32(16), height = view.getUint32(20)
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw new Error('PNG 图片缺少有效的图像头。')
  if (!width || !height || width * height * 4 > DECODED_ASSET_BYTES) throw new Error('PNG 图片的尺寸无效或超出解码预算。')
  let hasData = false
  for (let i = 8; i + 12 <= bytes.length;) {
    const size = view.getUint32(i), type = view.getUint32(i + 4), end = i + size + 8
    if (end + 4 > bytes.length || crc32(bytes.subarray(i + 4, end)) !== view.getUint32(end)) throw new Error('PNG 图片内容损坏。')
    i = end + 4
    if (type === 0x49444154 && size) hasData = true
    if (type === 0x49454e44 && !size && hasData && i === bytes.length) return { width, height }
    if (type === 0x49454e44) break
  }
  throw new Error('PNG 图片数据或结束标记不完整。')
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
