// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// ZIP 读取（设计文稿 TBD 14：归档格式 ZIP；TBD 7：只接受 store／deflate，拒绝路径穿越、绝对路径、重名项；
// TBD 15：单个归档 ≤ 1 GiB、文件数 ≤ 100,000、单文件 ≤ 256 MiB、解压比 ≤ 100:1）。
// 纯函数实现，只依赖浏览器与 Node 共有的 DecompressionStream；按中央目录随机读取，不整包解压。

import { PACK_BYTES, PACK_FILE_BYTES } from './pack-source'
import { isPortablePath, isSafeRelativePath } from './paths'

export interface RandomAccess {
  readonly size: number
  read(offset: number, length: number): Promise<Uint8Array>
}

export interface ZipLimits {
  archiveBytes: number
  fileCount: number
  fileBytes: number
  ratio: number
}

export interface ZipEntry {
  path: string
  size: number
  compressedSize: number
  method: 0 | 8
  crc32: number
  localHeaderOffset: number
}

export type ZipErrorCode = 'LOADER_MANIFEST_INVALID' | 'GUARD_BUDGET_EXCEEDED'

export class ZipError extends Error {
  constructor(readonly code: ZipErrorCode, message: string) {
    super(message)
    this.name = 'ZipError'
  }
}

const EOCD_SIG = 0x06054b50
const CDH_SIG = 0x02014b50
const LFH_SIG = 0x04034b50
/** 中央目录单个条目头的最大长度：固定 46 字节加名称、扩展字段、注释各至多 65535 字节。 */
export const CD_ENTRY_MAX = 46 + 3 * 0xffff

export function bytesAccess(bytes: Uint8Array): RandomAccess {
  return {
    size: bytes.length,
    async read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > bytes.length) throw new ZipError('LOADER_MANIFEST_INVALID', '读取越界')
      return bytes.subarray(offset, offset + length)
    },
  }
}

/** 解析中央目录，按限额与安全规则校验全部条目；目录项（以 / 结尾）不返回。 */
export async function readZipDirectory(src: RandomAccess, limits: ZipLimits): Promise<ZipEntry[]> {
  const bad = (m: string) => new ZipError('LOADER_MANIFEST_INVALID', m)
  const over = (m: string) => new ZipError('GUARD_BUDGET_EXCEEDED', m)
  if (src.size > limits.archiveBytes) throw over('归档超出体积上限')
  if (src.size < 22) throw bad('不是 ZIP 归档')
  const tailLen = Math.min(src.size, 22 + 0xffff)
  const tail = await src.read(src.size - tailLen, tailLen)
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === EOCD_SIG) { eocd = i; break }
  }
  if (eocd < 0) throw bad('找不到中央目录结尾')
  const disk = tv.getUint16(eocd + 4, true), cdDisk = tv.getUint16(eocd + 6, true)
  const total = tv.getUint16(eocd + 10, true), cdSize = tv.getUint32(eocd + 12, true), cdOffset = tv.getUint32(eocd + 16, true)
  if (disk !== 0 || cdDisk !== 0) throw bad('不支持分卷归档')
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw bad('不支持 ZIP64')
  if (cdOffset + cdSize > src.size) throw bad('中央目录越界')
  // 每个条目头至多 46 + 3×65535 字节：超出即不是合法的中央目录，不先读进来（漏洞审计报告 P2-19）
  if (cdSize > total * CD_ENTRY_MAX) throw bad('中央目录长度与条目数不符')
  if (total > limits.fileCount) throw over('文件数超出上限')

  const cd = await src.read(cdOffset, cdSize)
  const v = new DataView(cd.buffer, cd.byteOffset, cd.byteLength)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const entries: ZipEntry[] = []
  const seen = new Set<string>()
  let sum = 0
  let p = 0
  for (let n = 0; n < total; n++) {
    if (p + 46 > cd.length || v.getUint32(p, true) !== CDH_SIG) throw bad('中央目录条目损坏')
    const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true)
    const crc32 = v.getUint32(p + 16, true), compressedSize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true)
    const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true)
    const localHeaderOffset = v.getUint32(p + 42, true)
    const nameBytes = cd.subarray(p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen
    if (p > cd.length) throw bad('中央目录条目越界')
    if (flags & 0x1) throw bad('不支持加密条目')
    let path: string
    try {
      path = decoder.decode(nameBytes)
    } catch {
      throw bad('条目名不是合法的 UTF-8')
    }
    if (!(flags & 0x800) && /[^\x20-\x7e]/.test(path)) throw bad('非 ASCII 条目名须带 UTF-8 标志')
    // 目录项（以 / 结尾）同样先过安全路径检查再跳过：../、绝对路径的目录项也明确拒绝（TBD 7，复核审计报告 P3-01）
    const directory = path.endsWith('/')
    if (!isSafeRelativePath(directory ? path.slice(0, -1) : path)) throw bad(`条目路径不合法：${path}`)
    if (directory) continue
    if (seen.has(path)) throw bad(`条目重名：${path}`)
    seen.add(path)
    if (method !== 0 && method !== 8) throw bad(`不支持的压缩方式：${method}`)
    if (method === 0 && compressedSize !== size) throw bad('存储条目的大小不一致')
    if (size > limits.fileBytes) throw over('单个文件超出上限')
    if (compressedSize === 0 ? size > 0 : size / compressedSize > limits.ratio) throw over('解压比超出上限')
    sum += size
    if (sum > limits.archiveBytes) throw over('解压后总量超出上限')
    if (localHeaderOffset + 30 + compressedSize > src.size) throw bad('条目数据越界')
    entries.push({ path, size, compressedSize, method: method as 0 | 8, crc32, localHeaderOffset })
  }
  return entries
}

/** 读取单个条目，校验实际解压长度与 CRC32。 */
export async function readZipEntry(src: RandomAccess, entry: ZipEntry): Promise<Uint8Array> {
  const bad = (m: string) => new ZipError('LOADER_MANIFEST_INVALID', m)
  const head = await src.read(entry.localHeaderOffset, 30)
  const hv = new DataView(head.buffer, head.byteOffset, head.byteLength)
  if (hv.getUint32(0, true) !== LFH_SIG) throw bad('本地文件头损坏')
  const dataOffset = entry.localHeaderOffset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true)
  if (dataOffset + entry.compressedSize > src.size) throw bad('条目数据越界')
  const raw = await src.read(dataOffset, entry.compressedSize)
  const data = entry.method === 0 ? raw.slice() : await inflateRaw(raw, entry.size)
  if (data.length !== entry.size) throw bad('解压长度与目录不符')
  if (crc32(data) !== entry.crc32) throw bad('CRC32 校验失败')
  return data
}

async function inflateRaw(input: Uint8Array, expected: number): Promise<Uint8Array> {
  const stream = new Blob([input.slice()]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const out = new Uint8Array(expected)
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      // 声明长度之外多出来的字节即视为损坏或压缩炸弹，立刻停止
      if (offset + value.length > expected) throw new ZipError('LOADER_MANIFEST_INVALID', '解压长度超出目录声明')
      out.set(value, offset)
      offset += value.length
    }
  } catch (e) {
    await reader.cancel().catch(() => undefined)
    if (e instanceof ZipError) throw e
    throw new ZipError('LOADER_MANIFEST_INVALID', '解压失败')
  }
  return offset === expected ? out : out.subarray(0, offset)
}

let crcTable: Uint32Array | undefined

export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let c = 0xffffffff
  for (const b of data) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** 写出不压缩的标准 ZIP。先计算中央目录及文件位置，仅为整包分配一次缓冲区。 */
export function writeZip(files: Readonly<Record<string, Uint8Array>>): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder()
  let localSize = 0
  let centralSize = 0
  const entries = Object.entries(files).map(([path, bytes]) => {
    if (!isPortablePath(path) || /[\uD800-\uDFFF]/u.test(path)) throw new Error('ZIP 文件路径不合法：' + path)
    const name = encoder.encode(path)
    if (name.length > 0xffff || bytes.length > PACK_FILE_BYTES) throw new Error('ZIP 文件名或文件大小超出上限：' + path)
    const local = localSize
    localSize += 30 + name.length + bytes.length
    centralSize += 46 + name.length
    return { local, name, bytes }
  })
  if (entries.length >= 0xffff || localSize + centralSize + 22 > PACK_BYTES) throw new Error('ZIP 大小或条目数超出上限')
  const out = new Uint8Array(localSize + centralSize + 22)
  const view = new DataView(out.buffer)
  let central = localSize
  for (const { local, name, bytes } of entries) {
    const crc = crc32(bytes)
    // 两种头从「解压所需版本」开始有同一段布局。STORE、时间和可选字段保持零值。
    for (const start of [local + 4, central + 6]) {
      view.setUint16(start, 20, true)
      view.setUint16(start + 2, 0x800, true)
      view.setUint16(start + 8, 0x21, true) // DOS 日期的最早有效值，1980-01-01
      view.setUint32(start + 10, crc, true)
      view.setUint32(start + 14, bytes.length, true)
      view.setUint32(start + 18, bytes.length, true)
      view.setUint16(start + 22, name.length, true)
    }
    view.setUint32(local, LFH_SIG, true)
    out.set(name, local + 30)
    out.set(bytes, local + 30 + name.length)
    view.setUint32(central, CDH_SIG, true)
    view.setUint16(central + 4, 20, true)
    view.setUint32(central + 42, local, true)
    out.set(name, central + 46)
    central += 46 + name.length
  }
  view.setUint32(central, EOCD_SIG, true)
  view.setUint16(central + 8, entries.length, true)
  view.setUint16(central + 10, entries.length, true)
  view.setUint32(central + 12, centralSize, true)
  view.setUint32(central + 16, localSize, true)
  return out
}
