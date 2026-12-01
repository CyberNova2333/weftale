// SPDX-License-Identifier: AGPL-3.0-only
import { DECODED_ASSET_BYTES } from '../../shared/pack-source'
import { crc32 } from '../../shared/zip'

/** 浏览器可能容忍截断的图片。先检查 PNG 分块边界、校验和及解码预算，再由调用方决定是否解码像素。 */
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
