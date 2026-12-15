// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 装载管线 ①–③（设计文稿 §15.3）：解析清单、版本求解（清单格式）、签名核验。
// 只产出事实（清单、内容、签名状态、归档 hash、文件表），是否放行由 guard 判定。

import { fromBase64, utf8Decode } from '../../shared/bytes'
import { verifySignature } from '../../shared/signature'
import { isSignatureAlgorithm } from '../../shared/signature-profile'
import { publicKeyFingerprint } from '../../shared/ed25519'
import { sha256, type TaggedHash } from '../../shared/hash'
import { canonicalize } from '../../shared/jcs'
import { isSecureUiPath } from '../../shared/paths'
import { ZipError } from '../../shared/zip'
import type { ContentFacts, SignatureFacts } from './guard/judge'
import { parseManifest, type BundleManifest, type UnitManifest } from './manifest'
import { PackError, subReader, type PackReader } from './packs/reader'
import { copyFileSourceInfo, copySourceInfo } from '../../shared/source-info'
import { parseDataFile, type DataWrite } from './data-entries'
import type { FileFact } from '../../shared/trust-types'

export type FileRecord = FileFact

export interface InspectedUnit {
  manifest: UnitManifest
  content: ContentFacts
  signature: SignatureFacts & { publicKey?: Uint8Array }
  /** 归档 hash（TBD 17）：全部文件「路径 → sha256」表的 JCS 后 SHA-256。 */
  archiveHash: TaggedHash
  /** 完整文件表，供未签名单元重新批准时逐文件比对（UA4、TBD 17）。 */
  fileTable: Record<string, FileRecord>
  reader: PackReader
  /** 数据包 data/ 下解析出的条目（TBD 7）；与哈希同一次读取。 */
  dataWrites: DataWrite[]
}

export type InspectResult =
  | { ok: true; kind: 'unit'; unit: InspectedUnit }
  | { ok: true; kind: 'bundle'; manifest: BundleManifest; units: InspectResult[] }
  | { ok: false; code: 'LOADER_MANIFEST_INVALID' | 'LOADER_VERSION_UNSATISFIED' | 'GUARD_BUDGET_EXCEEDED' | 'GUARD_SIGNATURE_INVALID'; detail: string }

const TOP_LEVEL_FILES = ['pack.json', 'signature.json']
const CONTENT_DIRS = ['data/', 'assets/', 'code/']

export async function inspect(reader: PackReader, nested = false): Promise<InspectResult> {
  try {
    return await inspectInner(reader, nested)
  } catch (e) {
    if (e instanceof PackError || e instanceof ZipError) return { ok: false, code: e.code, detail: e.message }
    return { ok: false, code: 'LOADER_MANIFEST_INVALID', detail: '读取包内容失败' }
  }
}

async function inspectInner(reader: PackReader, nested: boolean): Promise<InspectResult> {
  const bad = (detail: string): InspectResult => ({ ok: false, code: 'LOADER_MANIFEST_INVALID', detail })
  const listed = await reader.files()
  const files = listed.map(file => ({ path: file.path, size: file.size, ...copyFileSourceInfo(file) }))
  if (!files.some((f) => f.path === 'pack.json')) return bad('缺少 pack.json')
  let raw: unknown
  let manifestBytes: Uint8Array
  try {
    manifestBytes = (await reader.read('pack.json')).slice()
    raw = JSON.parse(utf8Decode(manifestBytes))
  } catch {
    return bad('pack.json 不是合法的 UTF-8 JSON')
  }
  const parsed = parseManifest(raw)
  if (!parsed.ok) return { ok: false, code: parsed.code, detail: parsed.detail }

  if (parsed.manifest.kind === 'bundle') {
    if (nested) return bad('分发包不得嵌套')
    const bundle = parsed.manifest
    const allowed = (p: string) => p === 'pack.json' || bundle.units.some((u) => p.startsWith(u.endsWith('/') ? u : u + '/'))
    if (!files.every((f) => allowed(f.path))) return bad('分发包根目录只能有 pack.json 与各子单元目录')
    const units: InspectResult[] = []
    for (const u of bundle.units) units.push(await inspect(subReader(reader, u), true))
    return { ok: true, kind: 'bundle', manifest: bundle, units }
  }

  const manifest = parsed.manifest
  const contentFiles = files.filter((f) => !TOP_LEVEL_FILES.includes(f.path))
  if (!contentFiles.every((f) => CONTENT_DIRS.some((d) => f.path.startsWith(d)))) return bad('包内只能有 pack.json、signature.json 与 data/、assets/、code/')

  // 逐文件计算哈希，与清单的 files 对照
  const fileTable: Record<string, FileRecord> = {}
  const dataWrites: DataWrite[] = []
  let signatureBytes: Uint8Array | undefined
  for (const f of files) {
    // 清单解析、签名、归档 hash 与数据条目必须基于各自同一次读取，避免在等待期间混入新内容。
    const bytes = f.path === 'pack.json' ? manifestBytes : (await reader.read(f.path)).slice()
    if (f.path === 'signature.json') signatureBytes = bytes
    if (manifest.kind === 'datapack' && f.path.startsWith('data/')) {
      const parsedData = parseDataFile(f.path, bytes)
      if (typeof parsedData === 'string') return bad(parsedData)
      dataWrites.push(parsedData)
    }
    const rec: FileRecord = { sha256: await sha256(bytes), size: bytes.length, ...copyFileSourceInfo(f) }
    fileTable[f.path] = rec
  }
  const declared = Object.keys(manifest.files)
  const consistent = declared.length === contentFiles.length
    && contentFiles.every((f) => manifest.files[f.path] === fileTable[f.path]!.sha256)

  // 签名核验（§16.2 四态的前三态在此区分；「是否在清单内」由 guard 判定）
  const signature: InspectedUnit['signature'] = { state: 'unsigned' }
  if (files.some((f) => f.path === 'signature.json')) {
    signature.state = 'invalid'
    try {
      const s = JSON.parse(utf8Decode(signatureBytes!)) as Record<string, unknown>
      if (typeof s.publicKey === 'string' && typeof s.signature === 'string' && Object.keys(s).length === 3 && isSignatureAlgorithm(s.alg)) {
        const publicKey = fromBase64(s.publicKey)
        if (await verifySignature(s.alg, publicKey, fromBase64(s.signature), canonicalize(raw))) {
          // 签名覆盖 pack.json（含 files 表）；文件与表不符说明已被动过（§16.2：核验失败）
          if (consistent) {
            signature.state = 'valid'
            signature.algorithm = s.alg
            signature.publicKey = publicKey
            signature.fingerprint = await publicKeyFingerprint(publicKey)
          }
        }
      }
    } catch {
      // 签名文件存在但无法解析：按核验失败处理，不能当成未签名
    }
    if (signature.state === 'invalid') return { ok: false, code: 'GUARD_SIGNATURE_INVALID', detail: '签名核验失败' }
  } else if (!consistent) {
    return bad('包内文件与清单的 files 不符')
  }

  const archiveHash = await sha256(canonicalize(Object.fromEntries(Object.entries(fileTable).map(([p, r]) => [p, r.sha256]))))
  const content: ContentFacts = {
    hasCode: contentFiles.some((f) => f.path.startsWith('code/')),
    hasData: contentFiles.some((f) => f.path.startsWith('data/')),
    hasAssets: contentFiles.some((f) => f.path.startsWith('assets/')),
    hasSecureUiAssets: contentFiles.some((f) => isSecureUiPath(f.path)),
    totalBytes: Object.values(fileTable).reduce((n, f) => n + f.size, 0),
    fileCount: files.length,
    largestFile: Object.values(fileTable).reduce((n, f) => Math.max(n, f.size), 0),
    // ZIP 读取器在读清单之前只能按全局上限 100:1 放行，这里给出实际的最大解压比，交 judge 按单元声明复核
    largestRatio: listed.reduce((n, f) => {
      if (typeof f.compressedSize !== 'number') return n
      return Math.max(n, f.compressedSize === 0 ? (f.size > 0 ? Infinity : 0) : f.size / f.compressedSize)
    }, 0),
  }
  // 不常驻整个归档。后续每次消费都复制并复核所读取的字节，阻止核验之后替换入口或内容。
  // 私有期望值不与向外提供的文件表共用可变对象。
  const expected = new Map(Object.entries(fileTable).map(([path, fact]) => [path, { ...fact, ...copyFileSourceInfo(fact) }]))
  const changedCode = signature.state === 'valid' ? 'GUARD_SIGNATURE_INVALID' : 'LOADER_MANIFEST_INVALID'
  const verifiedReader: PackReader = {
    form: reader.form,
    files: async () => [...expected].map(([path, fact]) => ({ path, size: fact.size, ...copyFileSourceInfo(fact) })),
    async read(path) {
      const fact = expected.get(path)
      if (!fact) throw new PackError('LOADER_MANIFEST_INVALID', `包内没有该文件：${path}`)
      const bytes = (await reader.read(path)).slice()
      if (bytes.length !== fact.size || await sha256(bytes) !== fact.sha256) {
        throw new PackError(changedCode, `核验后文件内容发生变化：${path}`)
      }
      return bytes
    },
  }
  if (reader.sourceInfo) verifiedReader.sourceInfo = async () => {
    const info = await reader.sourceInfo!()
    return info === undefined ? undefined : copySourceInfo(info)
  }
  return { ok: true, kind: 'unit', unit: { manifest, content, signature, archiveHash, fileTable, reader: verifiedReader, dataWrites } }
}
