// SPDX-License-Identifier: AGPL-3.0-only
import { IR_CURRENT } from '../../shared/contract'
import { toBytes, utf8Decode } from '../../shared/bytes'
import { sha256 } from '../../shared/hash'
import type { HostBackend } from '../../shared/host-types'
import { canonicalize } from '../../shared/jcs'
import { packFilename, publishPack, type PackFormat, type PackIdentity } from '../../shared/pack-output'
import { DECODED_ASSET_BYTES, LISTING_LIMIT, PACK_BYTES, PACK_FILE_BYTES, type PackReader } from '../../shared/pack-source'
import { isPortablePath, isSecureUiPath, isVpath } from '../../shared/paths'
import { checkPng } from './png'

export type MediaKind = 'image' | 'audio'
export const IMAGE_EXT = '.png'
export const AUDIO_EXTS = ['.wav', '.ogg', '.mp3', '.m4a', '.flac', '.webm'] as const

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
}

export interface MediaAssetEntry {
  readonly path: string
  readonly kind: MediaKind
  readonly mime: string
  readonly size: number
  readonly hash: string
  readonly blob: Blob
  readonly width?: number
  readonly height?: number
  readonly durationSec?: number
  readonly sampleRate?: number
  readonly channels?: number
}

export interface AudioHeaderInfo {
  readonly durationSec: number
  readonly sampleRate: number
  readonly channels: number
}

const AUDIO_DECODE_RATE = 48_000
/** 压缩音频容器在未能精确确定总采样数前的单文件安全上限（避免压缩静音炸弹直接送入 decodeAudioData 导致 OOM，M-9）。 */
const MAX_COMPRESSED_AUDIO_BYTES = 32 * 1024 * 1024
const LANG_DIR = /^assets\/[^/]+\/lang\//iu

interface DecodedBitmap {
  readonly width: number
  readonly height: number
  close(): void
}

interface DecodedAudioBuffer {
  readonly numberOfChannels: number
  readonly length: number
  readonly duration: number
  readonly sampleRate: number
}

interface MediaGlobalApis {
  createImageBitmap?: (source: Blob) => Promise<DecodedBitmap>
  OfflineAudioContext?: new (channels: number, length: number, sampleRate: number) => {
    decodeAudioData(audioData: ArrayBuffer): Promise<DecodedAudioBuffer>
  }
}

function lowerExt(path: string): string {
  const slash = path.lastIndexOf('/')
  const name = slash >= 0 ? path.slice(slash + 1) : path
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot).toLowerCase() : ''
}

export function mediaKindFromPath(path: string): MediaKind | undefined {
  const ext = lowerExt(path)
  if (ext === IMAGE_EXT) return 'image'
  if ((AUDIO_EXTS as readonly string[]).includes(ext)) return 'audio'
  return undefined
}

export function mediaMimeFromPath(path: string): string | undefined {
  return MIME_BY_EXT[lowerExt(path)]
}

/** 校验媒体资源包内 VPath：必须为安全跨平台路径、避开 sui/lang 保留目录，且扩展名符合图片或标准音频。 */
export function checkMediaPath(path: string, expectedKind?: MediaKind): MediaKind {
  if (!isVpath(path) || !isPortablePath(path) || path.split('/').some(part => toBytes(part).length > 255) || toBytes(path).length > 0xffff) {
    throw new Error('媒体资源路径无效：' + path + '。请使用 assets/命名空间/类别/文件名。')
  }
  if (isSecureUiPath(path)) throw new Error('媒体资源路径属于安全界面保留目录：' + path)
  if (LANG_DIR.test(path)) throw new Error('语言表目录只能存放多语言 JSON 表，不能作为媒体路径：' + path)
  const kind = mediaKindFromPath(path)
  if (!kind) throw new Error('不支持的媒体文件扩展名：' + path + '（仅支持 PNG 及 WAV/OGG/MP3/M4A/FLAC/WebM）。')
  if (expectedKind && kind !== expectedKind) throw new Error('不能把资源路径修改为另一种媒体类型：' + path)
  return kind
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length))
}

function checkWav(bytes: Uint8Array): AudioHeaderInfo {
  if (bytes.byteLength < 44 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
    throw new Error('文件不是有效的 WAV 音频。')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const riffSize = view.getUint32(4, true) + 8
  if (riffSize < 44 || riffSize > bytes.byteLength) throw new Error('WAV 音频头长度与文件大小不符。')

  let fmt: { blockAlign: number; sampleRate: number; channels: number } | undefined
  let dataSize = 0
  let offset = 12
  while (offset + 8 <= riffSize) {
    const id = ascii(bytes, offset, 4)
    const size = view.getUint32(offset + 4, true)
    const end = offset + 8 + size
    if (end > riffSize) throw new Error('WAV 音频分块数据截断。')
    if (id === 'fmt ') {
      if (size < 16) throw new Error('WAV fmt 分块不完整。')
      const format = view.getUint16(offset + 8, true)
      const channels = view.getUint16(offset + 10, true)
      const sampleRate = view.getUint32(offset + 12, true)
      const byteRate = view.getUint32(offset + 16, true)
      const blockAlign = view.getUint16(offset + 20, true)
      const bitsPerSample = view.getUint16(offset + 22, true)
      if (format !== 1 && format !== 3) throw new Error('仅支持 PCM 或 IEEE 浮点格式 WAV 音频。')
      if (channels < 1 || channels > 8) throw new Error('WAV 声道数不受支持。')
      if (sampleRate < 8000 || sampleRate > 192_000) throw new Error('WAV 采样率超出支持范围（8000–192000 Hz）。')
      if (![8, 16, 24, 32].includes(bitsPerSample) || (format === 3 && bitsPerSample !== 32)) {
        throw new Error('WAV 位深不受支持。')
      }
      if (blockAlign !== channels * (bitsPerSample / 8) || byteRate !== sampleRate * blockAlign) {
        throw new Error('WAV 采样格式参数自相矛盾。')
      }
      fmt = { blockAlign, sampleRate, channels }
    } else if (id === 'data') {
      if (!size) throw new Error('WAV 音频数据为空。')
      dataSize = size
    }
    offset = end + (size & 1)
  }
  if (!fmt || !dataSize || dataSize % fmt.blockAlign !== 0) {
    throw new Error('WAV 音频缺少完整格式或采样数据。')
  }
  const frames = dataSize / fmt.blockAlign
  const decodedBytes = fmt.channels * Math.ceil(frames * Math.max(1, AUDIO_DECODE_RATE / fmt.sampleRate)) * 4
  if (decodedBytes > DECODED_ASSET_BYTES) throw new Error('WAV 音频解码体积超出资源预算。')
  return { durationSec: frames / fmt.sampleRate, sampleRate: fmt.sampleRate, channels: fmt.channels }
}

function checkFlac(bytes: Uint8Array): AudioHeaderInfo | undefined {
  if (bytes.byteLength < 42 || ascii(bytes, 0, 4) !== 'fLaC') {
    throw new Error('文件不是有效的 FLAC 音频。')
  }
  const blockType = bytes[4]! & 0x7f
  const blockLength = (bytes[5]! << 16) | (bytes[6]! << 8) | bytes[7]!
  if (blockType !== 0 || blockLength !== 34) {
    throw new Error('FLAC 音频缺少有效的 STREAMINFO 元数据头。')
  }
  const sampleRate = (bytes[18]! << 12) | (bytes[19]! << 4) | (bytes[20]! >> 4)
  const channels = ((bytes[20]! >> 1) & 0x07) + 1
  if (sampleRate < 8000 || sampleRate > 192_000) {
    throw new Error('FLAC 采样率超出支持范围（8000–192000 Hz）。')
  }
  if (channels < 1 || channels > 8) {
    throw new Error('FLAC 声道数不受支持。')
  }
  const totalSamplesHi = bytes[21]! & 0x0f
  const totalSamplesLo = ((bytes[22]! << 24) | (bytes[23]! << 16) | (bytes[24]! << 8) | bytes[25]!) >>> 0
  const totalSamples = totalSamplesHi * 0x1_0000_0000 + totalSamplesLo
  if (totalSamples > 0) {
    const decodedBytes = channels * Math.ceil(totalSamples * Math.max(1, AUDIO_DECODE_RATE / sampleRate)) * 4
    if (decodedBytes > DECODED_ASSET_BYTES) {
      throw new Error('FLAC 音频解码体积超出资源预算。')
    }
    return { durationSec: totalSamples / sampleRate, sampleRate, channels }
  }
  if (bytes.byteLength > MAX_COMPRESSED_AUDIO_BYTES) {
    throw new Error('未声明总采样数的压缩 FLAC 音频超出预检体积上限。')
  }
  return undefined
}

function checkOgg(bytes: Uint8Array): AudioHeaderInfo | undefined {
  if (bytes.byteLength < 27 || ascii(bytes, 0, 4) !== 'OggS') {
    throw new Error('文件不是有效的 OGG 音频。')
  }
  if (bytes.byteLength > MAX_COMPRESSED_AUDIO_BYTES) {
    throw new Error('OGG 音频文件超出压缩音频预检上限。')
  }
  const segCount = bytes[26]!
  const payloadOffset = 27 + segCount
  let channels: number | undefined
  let sampleRate: number | undefined
  if (payloadOffset + 16 <= bytes.byteLength) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes[payloadOffset] === 0x01 && ascii(bytes, payloadOffset + 1, 6) === 'vorbis') {
      channels = bytes[payloadOffset + 11]
      sampleRate = view.getUint32(payloadOffset + 12, true)
    } else if (ascii(bytes, payloadOffset, 8) === 'OpusHead' && payloadOffset + 10 <= bytes.byteLength) {
      channels = bytes[payloadOffset + 9]
      sampleRate = 48_000
    }
  }
  if (channels !== undefined && sampleRate !== undefined && channels >= 1 && channels <= 8 && sampleRate >= 8000 && sampleRate <= 192_000) {
    // 扫描尾部最多 64 KiB 中最后一个 OggS 页的 granulePosition，拦截压缩静音炸弹（M-9）
    const scanStart = Math.max(0, bytes.byteLength - 65_536)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let i = bytes.byteLength - 14; i >= scanStart; i--) {
      if (bytes[i] === 0x4f && bytes[i + 1] === 0x67 && bytes[i + 2] === 0x67 && bytes[i + 3] === 0x53) {
        const lo = view.getUint32(i + 6, true)
        const hi = view.getUint32(i + 10, true)
        if (hi === 0xffffffff && lo === 0xffffffff) continue
        const granule = hi * 0x1_0000_0000 + lo
        if (granule > 0) {
          const decodedBytes = channels * Math.ceil(granule * Math.max(1, AUDIO_DECODE_RATE / sampleRate)) * 4
          if (decodedBytes > DECODED_ASSET_BYTES) {
            throw new Error('OGG 音频解码体积超出资源预算。')
          }
          return { durationSec: granule / sampleRate, sampleRate, channels }
        }
        break
      }
    }
  }
  return undefined
}

/** 对标准音频容器做头校验与解码预算预检，拦截伪装、截断或压缩静音炸弹文件（M-9）。 */
export function checkAudio(bytes: Uint8Array, ext: string): AudioHeaderInfo | undefined {
  if (!bytes.byteLength || bytes.byteLength > PACK_FILE_BYTES) throw new Error('音频文件为空或超出单文件预算。')
  const normalized = ext.toLowerCase()
  if (normalized === '.wav') return checkWav(bytes)
  if (normalized === '.ogg') return checkOgg(bytes)
  if (normalized === '.mp3') {
    const hasId3 = ascii(bytes, 0, 3) === 'ID3'
    const hasSync = bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0
    if (bytes.byteLength < 16 || (!hasId3 && !hasSync)) throw new Error('文件不是有效的 MP3 音频。')
    if (bytes.byteLength > MAX_COMPRESSED_AUDIO_BYTES) throw new Error('MP3 音频文件超出压缩音频预检上限。')
    return undefined
  }
  if (normalized === '.flac') return checkFlac(bytes)
  if (normalized === '.m4a') {
    if (bytes.byteLength < 16 || ascii(bytes, 4, 4) !== 'ftyp') throw new Error('文件不是有效的 M4A 音频。')
    if (bytes.byteLength > MAX_COMPRESSED_AUDIO_BYTES) throw new Error('M4A 音频文件超出压缩音频预检上限。')
    return undefined
  }
  if (normalized === '.webm') {
    if (bytes.byteLength < 16 || bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) {
      throw new Error('文件不是有效的 WebM 音频。')
    }
    if (bytes.byteLength > MAX_COMPRESSED_AUDIO_BYTES) throw new Error('WebM 音频文件超出压缩音频预检上限。')
    return undefined
  }
  throw new Error('不支持的音频扩展名：' + ext)
}

/** 按路径类型完成结构校验、预算核对与浏览器实际解码，返回冻结的媒体条目。 */
export async function inspectMediaBytes(bytes: Uint8Array, path: string, knownHash?: string): Promise<MediaAssetEntry> {
  const kind = checkMediaPath(path)
  if (bytes.byteLength > PACK_FILE_BYTES) throw new Error('媒体文件超出单文件预算：' + path)
  const mime = mediaMimeFromPath(path)!
  const hash = knownHash ?? await sha256(bytes)

  if (kind === 'image') {
    checkPng(bytes)
    const decodeBitmap = (globalThis as unknown as MediaGlobalApis).createImageBitmap
    if (typeof decodeBitmap !== 'function') throw new Error('当前环境不支持 PNG 纹理解码。')
    const blob = new Blob([bytes.slice()], { type: mime })
    let bitmap: DecodedBitmap
    try { bitmap = await decodeBitmap(blob) }
    catch { throw new Error('PNG 图片无法解码，请检查文件内容：' + path) }
    const { width, height } = bitmap
    bitmap.close()
    if (!width || !height || width * height * 4 > DECODED_ASSET_BYTES) throw new Error('PNG 图片的尺寸无效或超出解码预算：' + path)
    return Object.freeze({ path, kind, mime, size: bytes.byteLength, hash, blob, width, height })
  }

  const header = checkAudio(bytes, lowerExt(path))
  const AudioCtx = (globalThis as unknown as MediaGlobalApis).OfflineAudioContext
  if (typeof AudioCtx !== 'function') throw new Error('当前环境不支持音频解码。')
  const blob = new Blob([bytes.slice()], { type: mime })
  const ctx = new AudioCtx(1, 1, AUDIO_DECODE_RATE)
  let decoded: DecodedAudioBuffer
  try { decoded = await ctx.decodeAudioData(bytes.slice().buffer) }
  catch { throw new Error('音频无法解码，请检查文件内容：' + path) }
  if (!decoded.numberOfChannels || !decoded.length || decoded.numberOfChannels * decoded.length * 4 > DECODED_ASSET_BYTES) {
    throw new Error('音频解码体积无效或超出资源预算：' + path)
  }
  return Object.freeze({
    path,
    kind,
    mime,
    size: bytes.byteLength,
    hash,
    blob,
    durationSec: header?.durationSec ?? decoded.duration,
    sampleRate: header?.sampleRate ?? decoded.sampleRate,
    channels: header?.channels ?? decoded.numberOfChannels,
  })
}

const comparePath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function editableMedia(map: Map<string, MediaAssetEntry>, currentHost?: () => HostBackend | undefined) {
  function assertWithinBudget(nextSize: number, replacingExisting: boolean) {
    if (!replacingExisting && map.size >= LISTING_LIMIT) throw new Error('媒体资源数量已达单包上限。')
    let total = nextSize
    for (const item of map.values()) total += item.size
    if (total > PACK_BYTES) throw new Error('媒体资源总大小超出单包上限 1 GiB。')
  }

  function hasCaseCollision(target: string, exclude?: string): boolean {
    const lower = target.toLowerCase()
    for (const key of map.keys()) {
      if (key !== exclude && key.toLowerCase() === lower) return true
    }
    return false
  }

  return {
    entries(): MediaAssetEntry[] {
      return [...map.values()].sort((a, b) => comparePath(a.path, b.path))
    },
    get(path: string): MediaAssetEntry | undefined {
      return map.get(path)
    },
    files(): Map<string, Blob> {
      return new Map([...map].map(([p, entry]) => [p, entry.blob]))
    },
    sources(): Map<string, { readonly path: string; readonly blob: Blob; readonly hash: string }> {
      return new Map([...map].map(([p, entry]) => [p, Object.freeze({ path: entry.path, blob: entry.blob, hash: entry.hash })]))
    },
    async add(path: string, file: Blob): Promise<MediaAssetEntry> {
      checkMediaPath(path)
      if (file.size > PACK_FILE_BYTES) throw new Error('媒体文件超出单文件预算：' + path)
      if (hasCaseCollision(path, map.has(path) ? path : undefined)) {
        throw new Error('包内存在大小写重名的资源路径：' + path)
      }
      const existing = map.get(path)
      assertWithinBudget(file.size - (existing?.size ?? 0), !!existing)
      const bytes = new Uint8Array(await file.arrayBuffer())
      const entry = await inspectMediaBytes(bytes, path)
      if (hasCaseCollision(path, map.has(path) ? path : undefined)) {
        throw new Error('包内存在大小写重名的资源路径：' + path)
      }
      const current = map.get(path)
      assertWithinBudget(entry.size - (current?.size ?? 0), !!current)
      map.set(path, entry)
      return entry
    },
    rename(fromPath: string, toPath: string): MediaAssetEntry {
      const existing = map.get(fromPath)
      if (!existing) throw new Error('工作区找不到媒体资源：' + fromPath)
      checkMediaPath(toPath, existing.kind)
      if (lowerExt(fromPath) !== lowerExt(toPath)) {
        throw new Error('重命名不能更改文件扩展名：' + toPath)
      }
      if (fromPath === toPath) return existing
      if (hasCaseCollision(toPath, fromPath)) {
        throw new Error('包内存在大小写重名的资源路径：' + toPath)
      }
      const moved: MediaAssetEntry = Object.freeze({ ...existing, path: toPath })
      map.delete(fromPath)
      map.set(toPath, moved)
      return moved
    },
    remove(path: string): boolean {
      return map.delete(path)
    },
    async publish(identity: PackIdentity, format: PackFormat) {
      const filename = packFilename(identity)
      const host = currentHost?.()
      const snapshot = [...map.values()].sort((a, b) => comparePath(a.path, b.path))
      if (!snapshot.length) throw new Error('请先加入至少一个图片或音频资源。')
      const content: Record<string, Uint8Array> = {}
      const hashes: Record<string, string> = {}
      let total = 0
      for (const item of snapshot) {
        const bytes = new Uint8Array(await item.blob.arrayBuffer())
        total += bytes.byteLength
        if (total > PACK_BYTES) throw new Error('媒体资源总大小超出单包上限 1 GiB。')
        hashes[item.path] = item.hash
        content[item.path] = bytes
      }
      const { id, name, version, publisher } = identity
      const manifest = { format: 1, kind: 'resourcepack', ir: '^' + IR_CURRENT, id, name, version, publisher, files: hashes }
      return publishPack({ 'pack.json': toBytes(canonicalize(manifest)), ...content }, filename, format, host)
    },
  }
}

export function createMediaWorkspace(currentHost?: () => HostBackend | undefined) {
  return editableMedia(new Map(), currentHost)
}

/** 根据已校验的媒体条目构建可编辑媒体工作区，供整项目读回恢复使用。 */
export function createMediaWorkspaceFromEntries(
  entries: readonly MediaAssetEntry[],
  currentHost?: () => HostBackend | undefined,
) {
  const map = new Map<string, MediaAssetEntry>()
  const seenLower = new Set<string>()
  for (const item of entries) {
    checkMediaPath(item.path)
    const lower = item.path.toLowerCase()
    if (seenLower.has(lower)) throw new Error('媒体资源路径重名（不区分大小写）：' + item.path)
    seenLower.add(lower)
    map.set(item.path, item)
  }
  return editableMedia(map, currentHost)
}

export type MediaWorkspace = ReturnType<typeof editableMedia>

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function parseObject(bytes: Uint8Array, path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(utf8Decode(bytes))
    if (isPlainObject(value)) return value
  } catch { /* 统一给出包内的文件位置。 */ }
  throw new Error('需要 UTF-8 编码的 JSON 对象：' + path)
}

/** 预览并读回媒体资源包（图片与音频）。确认替换前不修改当前工作区或源包。 */
export async function readMediaPack(reader: PackReader, currentHost: () => HostBackend | undefined, signal?: AbortSignal) {
  const listed = await reader.files()
  signal?.throwIfAborted()
  const sizes = new Map(listed.map(file => [file.path, file.size]))
  async function read(path: string) {
    signal?.throwIfAborted()
    const size = sizes.get(path)
    if (size === undefined) throw new Error('媒体资源包缺少文件：' + path)
    const bytes = await reader.read(path)
    signal?.throwIfAborted()
    if (bytes.byteLength !== size) throw new Error('文件长度在读取时发生变化：' + path)
    return bytes
  }
  const manifest = parseObject(await read('pack.json'), 'pack.json')
  const { format, kind, ir, id, name, version, publisher, files, ...extra } = manifest
  if (format !== 1 || kind !== 'resourcepack' || ir !== '^' + IR_CURRENT || !isPlainObject(files) || Object.keys(extra).length) {
    throw new Error('只能读回本工作区导出的媒体资源包，请检查 pack.json 的类型、版本和字段。')
  }
  if (typeof id !== 'string' || typeof name !== 'string' || typeof version !== 'string' || typeof publisher !== 'string') {
    throw new Error('pack.json 缺少有效的资源包身份字段。')
  }
  const identity = { id, name, version, publisher }
  packFilename(identity)
  const paths = Object.keys(files)
  if (!paths.length || paths.length > LISTING_LIMIT || listed.length !== paths.length + 1) {
    throw new Error('媒体资源包清单与实际文件集合不一致。')
  }

  const map = new Map<string, MediaAssetEntry>()
  const seen = new Set<string>()
  let totalBytes = 0
  let imageCount = 0
  let audioCount = 0

  for (const path of paths) {
    signal?.throwIfAborted()
    checkMediaPath(path)
    const lower = path.toLowerCase()
    if (seen.has(lower)) throw new Error('媒体资源路径重名（不区分大小写）：' + path)
    seen.add(lower)
    const declaredHash = files[path]
    if (typeof declaredHash !== 'string') throw new Error('清单缺少有效的摘要字符串：' + path)
    const bytes = await read(path)
    totalBytes += bytes.byteLength
    if (totalBytes > PACK_BYTES) throw new Error('媒体资源总大小超出单包上限 1 GiB。')
    if (declaredHash !== await sha256(bytes)) throw new Error('媒体文件摘要与清单不符：' + path)
    const entry = await inspectMediaBytes(bytes, path, declaredHash)
    signal?.throwIfAborted()
    map.set(path, entry)
    if (entry.kind === 'image') imageCount++
    else audioCount++
  }
  signal?.throwIfAborted()
  return {
    identity,
    imageCount,
    audioCount,
    assetCount: map.size,
    paths: [...map.keys()].sort(comparePath),
    workspace: editableMedia(map, currentHost),
  }
}
