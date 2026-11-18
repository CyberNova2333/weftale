// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { IsolationError } from '../../shared/isolated-realm'
import { parseManifest } from './manifest'
import { parseDataFile } from './data-entries'
import { canonicalize, type JsonValue } from '../../shared/jcs'
import { sha256, type TaggedHash } from '../../shared/hash'
import { isPortablePath, isSafeRelativePath, isSecureUiPath } from '../../shared/paths'
import { DEFAULT_BUDGET } from './guard/judge'

type DraftFile = { path: string; bytes: Uint8Array<ArrayBuffer> } | { path: string; copyFrom: string }
interface DraftPack { manifest: Record<string, JsonValue>; files: DraftFile[] }
export type { CodecOutput } from '../../shared/codec-types'
import type { CodecOutput } from '../../shared/codec-types'

function invalid(message: string): never { throw new IsolationError('worker', message) }
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function codecPathSafe(path: unknown): path is string {
  return typeof path === 'string' && isSafeRelativePath(path) && !/^[a-z][a-z0-9+.-]*:/i.test(path)
}

/** 单元包上限的报错（隔离 Worker 交出前的核对与这里的复核共用同一说法，附录 D Q79）。 */
export const PACK_LIMIT_MESSAGES = Object.freeze({
  'file-count': '翻译产物的文件数超出单元包上限',
  'file-bytes': '翻译产物的单个文件超出单元包上限',
  'pack-bytes': '翻译产物的总量超出单元包上限',
})

function validateDraft(value: unknown, directory: ReadonlyMap<string, number>, count: (size: number) => void): DraftPack[] {
  if (!record(value) || !Array.isArray(value.packs)) invalid('翻译器结果缺少 packs 数组')
  const packs: DraftPack[] = []
  for (const candidate of value.packs as unknown[]) {
    if (!record(candidate) || !record(candidate.manifest) || !Array.isArray(candidate.files)) invalid('翻译产物缺少清单或文件数组')
    const manifest = JSON.parse(canonicalize(candidate.manifest)) as Record<string, JsonValue>
    if (manifest.kind !== 'datapack' && manifest.kind !== 'resourcepack') invalid('翻译产物只能是数据包或资源包')
    // 产物还要作为单元装载：每个包按单元包预算（TBD 15）设限，超出的不再整理（漏洞审计报告 P2-05）
    if (candidate.files.length + 1 > DEFAULT_BUDGET.fileCount) invalid(PACK_LIMIT_MESSAGES['file-count'])
    let packBytes = 0
    const within = (size: number) => {
      if (size > DEFAULT_BUDGET.fileBytes) invalid(PACK_LIMIT_MESSAGES['file-bytes'])
      packBytes += size
      if (packBytes > DEFAULT_BUDGET.archiveBytes) invalid(PACK_LIMIT_MESSAGES['pack-bytes'])
    }
    const files: DraftFile[] = []
    const paths = new Set<string>()
    for (const file of candidate.files as unknown[]) {
      // 产物路径还要各平台都能落盘（P3-06）：网页能写、Windows 写不出的路径在这里就拒
      if (!record(file) || !codecPathSafe(file.path) || !isPortablePath(file.path) || paths.has(file.path) || isSecureUiPath(file.path)
        || !file.path.startsWith(manifest.kind === 'datapack' ? 'data/' : 'assets/')) invalid('翻译产物路径不合法、重名或与包类型不符')
      const path = file.path
      paths.add(path)
      if (('bytes' in file) === ('copyFrom' in file)) invalid('翻译产物须在字节与复制来源之间二选一')
      if ('bytes' in file) {
        if (!(file.bytes instanceof Uint8Array) || !(file.bytes.buffer instanceof ArrayBuffer)) invalid('翻译产物不是字节数组')
        within(file.bytes.byteLength)
        count(file.bytes.byteLength)
        files.push({ path, bytes: file.bytes.slice() })
      } else {
        if (typeof file.copyFrom !== 'string' || !directory.has(file.copyFrom)) invalid('翻译产物复制来源未获准')
        within(directory.get(file.copyFrom)!)
        count(directory.get(file.copyFrom)!)
        files.push({ path, copyFrom: file.copyFrom })
      }
    }
    packs.push({ manifest, files })
  }
  return packs
}

export async function prepareCodecOutput(
  value: unknown,
  directory: ReadonlyMap<string, number>,
  read: (path: string) => Promise<Uint8Array<ArrayBuffer>>,
  outputLimit: number,
  ensureActive: () => void,
): Promise<CodecOutput> {
  ensureActive()
  let used = 0
  const count = (size: number) => {
    if (size > outputLimit - used) throw new IsolationError('budget', '翻译累计输出超过预算', { metric: 'outputBytes', used: used + size })
    used += size
  }
  const drafts = validateDraft(value, directory, count)
  const packs: CodecOutput['packs'] = []
  for (const draft of drafts) {
    const hashes: Record<string, TaggedHash> = {}
    const files: CodecOutput['packs'][number]['files'] = []
    for (const file of draft.files) {
      ensureActive()
      const bytes = 'bytes' in file ? file.bytes : await read(file.copyFrom)
      ensureActive()
      if (draft.manifest.kind === 'datapack') {
        const parsed = parseDataFile(file.path, bytes)
        if (typeof parsed === 'string') invalid(`翻译数据条目不合法：${parsed}`)
      }
      hashes[file.path] = await sha256(bytes)
      ensureActive()
      files.push({ path: file.path, bytes })
    }
    const manifest = { ...draft.manifest, files: hashes }
    const parsed = parseManifest(manifest)
    if (!parsed.ok) invalid(`翻译产物清单不合法：${parsed.detail}`)
    if (parsed.manifest.kind === 'bundle') invalid('翻译产物不能是分发包')
    if ('entry' in manifest || parsed.manifest.caps.length || parsed.manifest.registers.length
      || parsed.manifest.writes.hooks.length || parsed.manifest.writes.intercepts.length || parsed.manifest.writes.isolateProvides.length) {
      invalid('翻译数据产物不能声明代码入口、能力或写边')
    }
    const bytes = new TextEncoder().encode(canonicalize(manifest))
    count(bytes.byteLength)
    ensureActive()
    files.push({ path: 'pack.json', bytes })
    packs.push({ manifest, files })
  }
  return { packs }
}
