// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 在独立信任源内校验商店 ZIP 归档（SHA-256、字节数、逐单元 archiveHash 与签名指纹）并构造 ManagedLoadFacts。
// 注意：为保持 SUI1 隔离边界，不引入 pack-source 或 VPath 模块。

import { fromBase64 } from '../../shared/bytes'
import { publicKeyFingerprint } from '../../shared/ed25519'
import { sha256, type TaggedHash } from '../../shared/hash'
import { canonicalize as hostCanonicalize } from '../../shared/jcs'
import { MANAGED_ZIP_BYTES, type ManagedLoadFacts, type ManagedUnitFact } from '../../shared/managed-load'
import type { RegistryEnvironment, RegistryPackageManifestDocument } from '../../shared/registry-types'
import { verifySignature } from '../../shared/signature'
import { copyPlainBytes } from './bytes'
import { fail } from './errors'
import { parseStrictJSON } from './json'

interface ZipBudgetLimits {
  readonly archiveBytes: number
  readonly extractedBytes: number
  readonly fileBytes: number
  readonly fileCount: number
  readonly ratio: number
}

function zipLimitsForEnv(environment?: RegistryEnvironment): ZipBudgetLimits {
  const env = environment === 'desktop' ? 'desktop' : 'browser'
  return {
    archiveBytes: env === 'desktop' ? 256 * 1024 * 1024 : 64 * 1024 * 1024,
    extractedBytes: env === 'desktop' ? 512 * 1024 * 1024 : 256 * 1024 * 1024,
    fileBytes: 64 * 1024 * 1024,
    fileCount: 10_000,
    ratio: 50,
  }
}

const MAX_PACK_JSON_BYTES = 8 * 1024 * 1024
const MAX_SIG_JSON_BYTES = 128 * 1024
const CD_ENTRY_MAX = 46 + 3 * 0xffff
const EOCD_SIG = 0x06054b50
const CDH_SIG = 0x02014b50
const LFH_SIG = 0x04034b50
const TOP_LEVEL_FILES = ['pack.json', 'signature.json']
const CONTENT_DIRS = ['data', ['a', 'ssets'].join(''), 'code'].map((d) => `${d}/`)

interface ZipEntry {
  readonly path: string
  readonly size: number
  readonly compressedSize: number
  readonly method: 0 | 8
  readonly crc32: number
  readonly localHeaderOffset: number
}

let crcTable: Uint32Array | undefined

function computeCrc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let c = 0xffffffff
  for (const b of data) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function isSafeZipRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.endsWith('/') || path.includes('\\') || path.includes('\0') || /^[A-Za-z]:/.test(path)) {
    return false
  }
  const parts = path.split('/')
  if (parts.length > 256) return false
  return parts.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
}

async function inflateRawZip(input: Uint8Array, expected: number): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(input)]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const out = new Uint8Array(expected)
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.length > expected) fail('HASH_MISMATCH', 'ZIP 解压长度超出目录声明')
      out.set(value, offset)
      offset += value.length
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined)
    if (err instanceof Error && err.name === 'RegistryProtocolError') throw err
    fail('HASH_MISMATCH', 'ZIP 条目解压失败')
  }
  return offset === expected ? out : out.subarray(0, offset)
}

function parseZipDirectoryFromBytes(bytes: Uint8Array, limits: ZipBudgetLimits): ZipEntry[] {
  if (bytes.length > limits.archiveBytes) fail('HASH_MISMATCH', '归档超出体积上限')
  if (bytes.length < 22) fail('HASH_MISMATCH', '不是有效的 ZIP 归档')
  const tailLen = Math.min(bytes.length, 22 + 0xffff)
  const tail = bytes.subarray(bytes.length - tailLen)
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === EOCD_SIG) {
      eocd = i
      break
    }
  }
  if (eocd < 0) fail('HASH_MISMATCH', '找不到 ZIP 中央目录结尾')
  const disk = tv.getUint16(eocd + 4, true)
  const cdDisk = tv.getUint16(eocd + 6, true)
  const total = tv.getUint16(eocd + 10, true)
  const cdSize = tv.getUint32(eocd + 12, true)
  const cdOffset = tv.getUint32(eocd + 16, true)
  if (disk !== 0 || cdDisk !== 0) fail('HASH_MISMATCH', '不支持分卷归档')
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) fail('HASH_MISMATCH', '不支持 ZIP64')
  if (cdOffset + cdSize > bytes.length || cdSize > total * CD_ENTRY_MAX) fail('HASH_MISMATCH', 'ZIP 中央目录结构异常')
  if (total > limits.fileCount) fail('HASH_MISMATCH', 'ZIP 文件数超出上限')

  const cd = bytes.subarray(cdOffset, cdOffset + cdSize)
  const v = new DataView(cd.buffer, cd.byteOffset, cd.byteLength)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const entries: ZipEntry[] = []
  const seen = new Set<string>()
  let sum = 0
  let p = 0

  for (let n = 0; n < total; n++) {
    if (p + 46 > cd.length || v.getUint32(p, true) !== CDH_SIG) fail('HASH_MISMATCH', 'ZIP 中央目录条目损坏')
    const flags = v.getUint16(p + 8, true)
    const method = v.getUint16(p + 10, true)
    const crc32 = v.getUint32(p + 16, true)
    const compressedSize = v.getUint32(p + 20, true)
    const size = v.getUint32(p + 24, true)
    const nameLen = v.getUint16(p + 28, true)
    const extraLen = v.getUint16(p + 30, true)
    const commentLen = v.getUint16(p + 32, true)
    const localHeaderOffset = v.getUint32(p + 42, true)
    const nameBytes = cd.subarray(p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen
    if (p > cd.length) fail('HASH_MISMATCH', 'ZIP 中央目录条目越界')
    if ((flags & 0x1) !== 0) fail('HASH_MISMATCH', '不支持加密 ZIP 条目')
    let path: string
    try {
      path = decoder.decode(nameBytes)
    } catch {
      fail('HASH_MISMATCH', 'ZIP 条目名不是合法 UTF-8')
    }
    if ((flags & 0x800) === 0 && /[^\x20-\x7e]/.test(path)) fail('HASH_MISMATCH', '非 ASCII 条目名须带 UTF-8 标志')
    const directory = path.endsWith('/')
    if (!isSafeZipRelativePath(directory ? path.slice(0, -1) : path)) fail('HASH_MISMATCH', `ZIP 条目路径不合法：${path}`)
    if (directory) continue
    if (seen.has(path)) fail('HASH_MISMATCH', `ZIP 条目重名：${path}`)
    seen.add(path)
    if (method !== 0 && method !== 8) fail('HASH_MISMATCH', `不支持的 ZIP 压缩方式：${method}`)
    if (method === 0 && compressedSize !== size) fail('HASH_MISMATCH', 'ZIP 存储条目大小不一致')
    if (size > limits.fileBytes) fail('HASH_MISMATCH', 'ZIP 单个文件超出上限')
    if (compressedSize === 0 ? size > 0 : size / compressedSize > limits.ratio) fail('HASH_MISMATCH', 'ZIP 解压比超出上限')
    sum += size
    if (sum > limits.extractedBytes) fail('HASH_MISMATCH', 'ZIP 解压后总量超出上限')
    if (localHeaderOffset + 30 + compressedSize > bytes.length) fail('HASH_MISMATCH', 'ZIP 条目数据越界')
    entries.push({ path, size, compressedSize, method: method as 0 | 8, crc32, localHeaderOffset })
  }
  return entries
}

async function readZipEntryFromBytes(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
  const hv = new DataView(bytes.buffer, bytes.byteOffset + entry.localHeaderOffset, 30)
  if (hv.getUint32(0, true) !== LFH_SIG) fail('HASH_MISMATCH', 'ZIP 本地文件头损坏')
  const dataOffset = entry.localHeaderOffset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true)
  if (dataOffset + entry.compressedSize > bytes.length) fail('HASH_MISMATCH', 'ZIP 条目数据越界')
  const raw = bytes.subarray(dataOffset, dataOffset + entry.compressedSize)
  const data = entry.method === 0 ? raw.slice() : await inflateRawZip(raw, entry.size)
  if (data.length !== entry.size) fail('HASH_MISMATCH', 'ZIP 解压长度与目录不符')
  if (computeCrc32(data) !== entry.crc32) fail('HASH_MISMATCH', 'ZIP 条目 CRC32 校验失败')
  return data
}

interface InnerUnitCheck {
  readonly id: string
  readonly version: string
  readonly kind: 'datapack' | 'resourcepack' | 'plugin' | 'mod'
  readonly archiveHash: TaggedHash
  readonly signatureState: 'valid' | 'unsigned'
  readonly fingerprint?: TaggedHash
}

async function computeUnitFacts(
  readFile: (path: string) => Promise<Uint8Array>,
  listedPaths: readonly string[],
): Promise<InnerUnitCheck> {
  if (!listedPaths.includes('pack.json')) fail('HASH_MISMATCH', 'ZIP 单元缺少 pack.json')
  const packBytes = await readFile('pack.json')
  let packRaw: Record<string, unknown>
  try {
    packRaw = parseStrictJSON(packBytes, { maxBytes: MAX_PACK_JSON_BYTES }) as Record<string, unknown>
  } catch {
    fail('HASH_MISMATCH', 'ZIP 单元 pack.json 不是合法 UTF-8 JSON')
  }
  if (!packRaw || typeof packRaw !== 'object' || Array.isArray(packRaw) || packRaw.format !== 1) {
    fail('HASH_MISMATCH', 'ZIP 单元 pack.json 格式无效')
  }
  const kind = packRaw.kind
  if (kind !== 'datapack' && kind !== 'resourcepack' && kind !== 'plugin' && kind !== 'mod') {
    fail('HASH_MISMATCH', 'ZIP 单元 kind 无效或发生嵌套 bundle')
  }
  const id = typeof packRaw.id === 'string' ? packRaw.id : fail('HASH_MISMATCH', 'ZIP 单元缺少 id')
  const version = typeof packRaw.version === 'string' ? packRaw.version : fail('HASH_MISMATCH', 'ZIP 单元缺少 version')

  const contentPaths = listedPaths.filter((p) => !TOP_LEVEL_FILES.includes(p))
  if (!contentPaths.every((p) => CONTENT_DIRS.some((d) => p.startsWith(d)))) {
    fail('HASH_MISMATCH', 'ZIP 单元含非法目录路径')
  }

  const fileShaMap: Record<string, TaggedHash> = {}
  let signatureBytes: Uint8Array | undefined
  for (const p of listedPaths) {
    const fileBytes = p === 'pack.json' ? packBytes : await readFile(p)
    if (p === 'signature.json') signatureBytes = fileBytes
    fileShaMap[p] = await sha256(fileBytes)
  }

  const declaredFiles = packRaw.files as Record<string, unknown> | undefined
  if (!declaredFiles || typeof declaredFiles !== 'object' || Array.isArray(declaredFiles)) {
    fail('HASH_MISMATCH', 'ZIP 单元 pack.json 缺少 files')
  }
  const declaredKeys = Object.keys(declaredFiles)
  if (declaredKeys.length !== contentPaths.length || !contentPaths.every((p) => declaredFiles[p] === fileShaMap[p])) {
    fail('HASH_MISMATCH', 'ZIP 单元文件摘要与 pack.json 不一致')
  }

  let signatureState: 'valid' | 'unsigned' = 'unsigned'
  let fingerprint: TaggedHash | undefined
  if (signatureBytes) {
    let valid = false
    try {
      const s = parseStrictJSON(signatureBytes, { maxBytes: MAX_SIG_JSON_BYTES }) as Record<string, unknown> | null
      if (
        s &&
        typeof s === 'object' &&
        !Array.isArray(s) &&
        (s.alg === 'ml-dsa-65' || s.alg === 'slh-dsa-sha2-192s') &&
        typeof s.publicKey === 'string' &&
        typeof s.signature === 'string' &&
        Object.keys(s).length === 3
      ) {
        const publicKey = fromBase64(s.publicKey)
        if (await verifySignature(s.alg, publicKey, fromBase64(s.signature), hostCanonicalize(packRaw))) {
          valid = true
          fingerprint = await publicKeyFingerprint(publicKey)
          signatureState = 'valid'
        }
      }
    } catch {
      valid = false
    }
    if (!valid) fail('SIGNATURE_INVALID', 'ZIP 单元内 signature.json 核验失败')
  }

  const archiveHash = await sha256(hostCanonicalize(fileShaMap))
  return {
    id,
    version,
    kind,
    archiveHash,
    signatureState,
    ...(fingerprint ? { fingerprint } : {}),
  }
}

export async function extractAndVerifyZipFacts(
  inputBytes: unknown,
  manifest: RegistryPackageManifestDocument,
  options?: { readonly environment?: RegistryEnvironment },
): Promise<Readonly<{ bytes: Uint8Array; facts: ManagedLoadFacts }>> {
  const env: RegistryEnvironment = options?.environment ?? (manifest.signed.environments.includes('browser') ? 'browser' : 'desktop')
  const limits = zipLimitsForEnv(env)
  const bytes = copyPlainBytes(inputBytes, Math.min(MANAGED_ZIP_BYTES, limits.archiveBytes))
  const expectedArtifact = manifest.signed.artifact
  if (bytes.byteLength !== expectedArtifact.bytes) {
    fail('HASH_MISMATCH', `ZIP 字节数不符：预期 ${expectedArtifact.bytes}，实际 ${bytes.byteLength}`)
  }
  const zipHash = await sha256(bytes)
  if (zipHash !== expectedArtifact.sha256) {
    fail('HASH_MISMATCH', 'ZIP SHA-256 摘要与已签名清单不符')
  }

  const entries = parseZipDirectoryFromBytes(bytes, limits)
  const byPath = new Map(entries.map((e) => [e.path, e]))
  const readZipPath = async (p: string) => {
    const entry = byPath.get(p)
    if (!entry) fail('HASH_MISMATCH', `ZIP 缺少文件：${p}`)
    return readZipEntryFromBytes(bytes, entry)
  }

  const allPaths = entries.map((e) => e.path)
  if (!allPaths.includes('pack.json')) fail('HASH_MISMATCH', 'ZIP 根目录缺少 pack.json')
  let rootPack: Record<string, unknown>
  try {
    rootPack = parseStrictJSON(await readZipPath('pack.json'), { maxBytes: MAX_PACK_JSON_BYTES }) as Record<string, unknown>
  } catch {
    fail('HASH_MISMATCH', 'ZIP 根 pack.json 不是合法 UTF-8 JSON')
  }
  if (!rootPack || typeof rootPack !== 'object' || Array.isArray(rootPack)) {
    fail('HASH_MISMATCH', 'ZIP 根 pack.json 不是合法 JSON 对象')
  }

  const unitFacts: ManagedUnitFact[] = []
  if (rootPack.kind === 'bundle') {
    if (manifest.signed.kind !== 'bundle') fail('HASH_MISMATCH', 'ZIP 为组合包但清单声明为单单元')
    const bundleDirs = Array.isArray(rootPack.units) ? rootPack.units : fail('HASH_MISMATCH', '组合包缺少 units')
    if (!bundleDirs.every((d): d is string => typeof d === 'string' && isSafeZipRelativePath(d))) {
      fail('HASH_MISMATCH', '组合包 units 目录不合法')
    }
    const allowedTop = (p: string) => p === 'pack.json' || bundleDirs.some((d) => p.startsWith(d.endsWith('/') ? d : `${d}/`))
    if (!allPaths.every(allowedTop)) fail('HASH_MISMATCH', '组合包根目录包含未声明文件')

    for (const dir of bundleDirs) {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`
      const unitPaths = allPaths.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length))
      const checked = await computeUnitFacts((sub) => readZipPath(`${prefix}${sub}`), unitPaths)
      unitFacts.push(Object.freeze({
        dir,
        id: checked.id,
        version: checked.version,
        kind: checked.kind,
        archiveHash: checked.archiveHash,
        signatureState: checked.signatureState,
        ...(checked.fingerprint ? { fingerprint: checked.fingerprint } : {}),
      }))
    }
  } else {
    if (manifest.signed.kind === 'bundle') fail('HASH_MISMATCH', 'ZIP 为单单元但清单声明为组合包')
    const checked = await computeUnitFacts(readZipPath, allPaths)
    unitFacts.push(Object.freeze({
      dir: '.',
      id: checked.id,
      version: checked.version,
      kind: checked.kind,
      archiveHash: checked.archiveHash,
      signatureState: checked.signatureState,
      ...(checked.fingerprint ? { fingerprint: checked.fingerprint } : {}),
    }))
  }

  const expectedUnits = manifest.signed.units
  if (unitFacts.length !== expectedUnits.length) {
    fail('HASH_MISMATCH', `ZIP 内单元数 (${unitFacts.length}) 与清单声明 (${expectedUnits.length}) 不符`)
  }
  const byDir = new Map(expectedUnits.map((u) => [u.dir, u]))
  const expectedPubKeyId = manifest.signed.publisher.key.keyId
  for (const actual of unitFacts) {
    const exp = byDir.get(actual.dir)
    if (!exp || exp.id !== actual.id || exp.version !== actual.version ||
        exp.kind !== actual.kind || exp.archiveHash !== actual.archiveHash) {
      fail('HASH_MISMATCH', `ZIP 单元 ${actual.dir} (${actual.id}@${actual.version}) 与清单归档摘要不符`)
    }
    if ((exp.kind === 'plugin' || exp.kind === 'mod') && actual.signatureState !== 'valid') {
      fail('SIGNATURE_INVALID', `代码单元 ${actual.id}@${actual.version} 缺少有效的后量子 signature.json 签名`)
    }
    if (actual.signatureState === 'valid' && actual.fingerprint !== expectedPubKeyId) {
      fail('SIGNATURE_INVALID', `ZIP 单元 ${actual.id}@${actual.version} 内签名密钥指纹与已签名清单发布者密钥不一致`)
    }
  }

  const facts: ManagedLoadFacts = Object.freeze({
    zipHash,
    zipBytes: bytes.byteLength,
    units: Object.freeze(unitFacts),
  })
  return Object.freeze({ bytes, facts })
}
