// SPDX-License-Identifier: AGPL-3.0-only
import { IR_CURRENT } from '../../shared/contract'
import { isNamespacedId } from '../../shared/ir'
import { isLanguageTag } from '../../shared/language-tag'
import { isPortablePath, isSecureUiPath } from '../../shared/paths'
import { canonicalize } from '../../shared/jcs'
import { sha256 } from '../../shared/hash'
import { toBytes, utf8Decode } from '../../shared/bytes'
import type { HostBackend } from '../../shared/host-types'
import { packFilename, publishPack, type PackFormat, type PackIdentity } from '../../shared/pack-output'
import { PACK_FILE_BYTES, type PackReader } from '../../shared/pack-source'

export function checkTextKey(key: string) {
  if (!isNamespacedId(key)) throw new Error('文本键需要采用「命名空间:键名」，不能含空白或 #。')
  const pos = key.indexOf(':')
  const ns = key.slice(0, pos)
  if (!isPortablePath(ns) || isSecureUiPath('assets/' + ns + '/')) throw new Error('此命名空间不能用于语言资源包：' + ns)
  return { ns, name: key.slice(pos + 1) }
}

function tablePath(ns: string, tag: string) {
  if (!isLanguageTag(tag) || tag.length + '.json'.length > 255) throw new Error('语言标签无效，例如 zh、zh-Hans 或 en。')
  const path = 'assets/' + ns + '/lang/' + tag + '.json'
  if (!isPortablePath(path)) throw new Error('语言表无法跨平台写出：' + path)
  return path
}

interface Table {
  tag: string
  ns: string
  values: Map<string, string>
  blob: Blob
}

/** 表与剧图分别编辑。播放和导出各取一份文件快照，写出期间的编辑只影响下一次导出。 */
export function createLanguageWorkspace(currentHost?: () => HostBackend | undefined) {
  return editableTables(new Map(), currentHost)
}

function editableTables(tables: Map<string, Table>, currentHost?: () => HostBackend | undefined) {
  function files() { return new Map([...tables].map(([path, table]) => [path, table.blob])) }
  return {
    files,
    entries() {
      return [...tables.values()].flatMap(t => [...t.values].map(([name, value]) => ({ key: t.ns + ':' + name, tag: t.tag, value })))
    },
    update(key: string, tag: string, value: string | undefined) {
      const { ns, name } = checkTextKey(key)
      const path = tablePath(ns, tag)
      const index = path.toLowerCase()
      if (!tables.has(path) && [...tables.keys()].some(other => other.toLowerCase() === index)) throw new Error('同一张语言表的标签大小写须一致：' + tag)
      const values = new Map(tables.get(path)?.values)
      if (value === undefined) {
        if (!values.delete(name)) throw new Error('找不到这条译文。')
      } else {
        if (typeof value !== 'string') throw new Error('译文必须是文本。')
        values.set(name, value)
      }
      if (values.size === 0) { tables.delete(path); return }
      const blob = new Blob([canonicalize(Object.fromEntries(values))], { type: 'application/json' })
      if (blob.size > PACK_FILE_BYTES) throw new Error('语言表超过单文件预算：' + path)
      tables.set(path, { ns, tag, values, blob })
    },
    async publish(identity: PackIdentity, format: PackFormat) {
      const filename = packFilename(identity)
      const host = currentHost?.()
      if (!tables.size) throw new Error('请先保存至少一条译文。')
      const content: Record<string, Uint8Array> = {}, hashes: Record<string, string> = {}
      for (const [path, blob] of files()) {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        hashes[path] = await sha256(bytes)
        content[path] = bytes
      }
      const { id, name, version, publisher } = identity
      const manifest = { format: 1, kind: 'resourcepack', ir: '^' + IR_CURRENT, id, name, version, publisher, files: hashes }
      return publishPack({ 'pack.json': toBytes(canonicalize(manifest)), ...content }, filename, format, host)
    },
  }
}
export type LanguageWorkspace = ReturnType<typeof createLanguageWorkspace>

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

function parseObject(bytes: Uint8Array, path: string) {
  try {
    const value: unknown = JSON.parse(utf8Decode(bytes))
    if (object(value)) return value
  } catch { /* 统一给出包内的文件位置。 */ }
  throw new Error('需要 UTF-8 编码的 JSON 对象：' + path)
}

export interface ParsedLanguageTable {
  readonly ns: string
  readonly tag: string
  readonly path: string
  readonly values: Map<string, string>
  readonly keys: readonly string[]
  readonly blob: Blob
}

/** 校验并解析单个多语言 JSON 表，供独立语言包与整项目读回共用。 */
export function parseLanguageTableBytes(path: string, bytes: Uint8Array): ParsedLanguageTable {
  const [, ns, tag] = /^assets\/([^/]+)\/lang\/([^/]+)\.json$/u.exec(path) ?? []
  if (!ns || !tag || tablePath(ns, tag) !== path) throw new Error('语言表路径无效：' + path)
  const values = new Map<string, string>()
  const keys: string[] = []
  for (const [name, value] of Object.entries(parseObject(bytes, path))) {
    const key = ns + ':' + name
    checkTextKey(key)
    if (typeof value !== 'string') throw new Error('译文必须是文本：' + path + ' · ' + key)
    values.set(name, value)
    keys.push(key)
  }
  if (!values.size) throw new Error('语言表为空：' + path)
  return { ns, tag, path, values, keys, blob: new Blob([bytes.slice()], { type: 'application/json' }) }
}

/** 根据已校验的语言表条目创建可编辑的多语言工作区。 */
export function createLanguageWorkspaceFromTables(
  entries: readonly ParsedLanguageTable[],
  currentHost?: () => HostBackend | undefined,
): LanguageWorkspace {
  const tables = new Map<string, Table>()
  const seen = new Set<string>()
  for (const item of entries) {
    const lower = item.path.toLowerCase()
    if (seen.has(lower)) throw new Error('语言表路径重名：' + item.path)
    seen.add(lower)
    tables.set(item.path, { ns: item.ns, tag: item.tag, values: new Map(item.values), blob: item.blob })
  }
  return editableTables(tables, currentHost)
}

/** 在独立工作区读完整包。直到外壳确认替换，旧表与源包均不参与写入。 */
export async function readLanguagePack(reader: PackReader, currentHost: () => HostBackend | undefined, signal?: AbortSignal) {
  const listed = await reader.files()
  const sizes = new Map(listed.map(file => [file.path, file.size]))
  async function read(path: string) {
    signal?.throwIfAborted()
    const size = sizes.get(path)
    if (size === undefined) throw new Error('语言包缺少文件：' + path)
    const bytes = await reader.read(path)
    signal?.throwIfAborted()
    if (bytes.byteLength !== size) throw new Error('文件长度在读取时发生变化：' + path)
    return bytes
  }
  const manifest = parseObject(await read('pack.json'), 'pack.json')
  const { format, kind, ir, id, name, version, publisher, files, ...extra } = manifest
  if (format !== 1 || kind !== 'resourcepack' || ir !== '^' + IR_CURRENT || !object(files) || Object.keys(extra).length)
    throw new Error('只能读回本工作区导出的纯语言资源包，请检查 pack.json 的类型、版本和字段。')
  if (typeof id !== 'string' || typeof name !== 'string' || typeof version !== 'string' || typeof publisher !== 'string')
    throw new Error('pack.json 缺少有效的语言包身份字段。')
  const identity = { id, name, version, publisher }
  packFilename(identity)
  const paths = Object.keys(files)
  if (!paths.length || listed.length !== paths.length + 1) throw new Error('语言包清单与实际文件集合不一致。')

  const entries: ParsedLanguageTable[] = []
  const keys = new Set<string>(), tags = new Set<string>(), seen = new Set<string>()
  for (const path of paths) {
    if (seen.has(path.toLowerCase())) throw new Error('语言表路径重名：' + path)
    seen.add(path.toLowerCase())
    const bytes = await read(path)
    if (files[path] !== await sha256(bytes)) throw new Error('语言表摘要与清单不符：' + path)
    const parsed = parseLanguageTableBytes(path, bytes)
    for (const k of parsed.keys) keys.add(k)
    tags.add(parsed.tag)
    entries.push(parsed)
  }
  signal?.throwIfAborted()
  return { identity, languages: [...tags].sort(), keyCount: keys.size, workspace: createLanguageWorkspaceFromTables(entries, currentHost) }
}
