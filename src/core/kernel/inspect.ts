// 装载管线 ①–③（设计文稿 §15.3）：解析清单、版本求解（清单格式）、签名核验。
// 只产出事实（清单、内容、签名状态、归档 hash、文件表），是否放行由 guard 判定。

import { fromBase64, utf8Decode } from '../../shared/bytes'
import { verifyEd25519, publicKeyFingerprint } from '../../shared/ed25519'
import { sha256, type TaggedHash } from '../../shared/hash'
import { canonicalize } from '../../shared/jcs'
import { ZipError } from '../../shared/zip'
import type { ContentFacts, SignatureFacts } from './guard/judge'
import { parseManifest, type BundleManifest, type UnitManifest } from './manifest'
import { PackError, subReader, type PackReader } from './packs/reader'

export interface FileRecord {
  sha256: TaggedHash
  size: number
  modifiedAt?: number
}

export interface InspectedUnit {
  manifest: UnitManifest
  content: ContentFacts
  signature: SignatureFacts & { publicKey?: Uint8Array }
  /** 归档 hash（TBD 17）：全部文件「路径 → sha256」表的 JCS 后 SHA-256。 */
  archiveHash: TaggedHash
  /** 完整文件表，供未签名单元重新批准时逐文件比对（UA4、TBD 17）。 */
  fileTable: Record<string, FileRecord>
  reader: PackReader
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
  const files = await reader.files()
  if (!files.some((f) => f.path === 'pack.json')) return bad('缺少 pack.json')
  let raw: unknown
  try {
    raw = JSON.parse(utf8Decode(await reader.read('pack.json')))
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
  for (const f of files) {
    const rec: FileRecord = { sha256: await sha256(await reader.read(f.path)), size: f.size }
    if (f.modifiedAt !== undefined) rec.modifiedAt = f.modifiedAt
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
      const s = JSON.parse(utf8Decode(await reader.read('signature.json'))) as Record<string, unknown>
      if (s.alg === 'ed25519' && typeof s.publicKey === 'string' && typeof s.signature === 'string' && Object.keys(s).length === 3) {
        const publicKey = fromBase64(s.publicKey)
        if (await verifyEd25519(publicKey, fromBase64(s.signature), canonicalize(raw))) {
          // 签名覆盖 pack.json（含 files 表）；文件与表不符说明已被动过（§16.2：核验失败）
          if (consistent) {
            signature.state = 'valid'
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
    totalBytes: files.reduce((n, f) => n + f.size, 0),
    fileCount: files.length,
    largestFile: files.reduce((n, f) => Math.max(n, f.size), 0),
  }
  return { ok: true, kind: 'unit', unit: { manifest, content, signature, archiveHash, fileTable, reader } }
}
