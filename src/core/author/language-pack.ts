// SPDX-License-Identifier: AGPL-3.0-only
import { IR_CURRENT } from '../../shared/contract'
import { isNamespacedId } from '../../shared/ir'
import { isLanguageTag } from '../../shared/language-tag'
import { isPortablePath, isSecureUiPath } from '../../shared/paths'
import { canonicalize } from '../../shared/jcs'
import { sha256 } from '../../shared/hash'
import { toBytes } from '../../shared/bytes'
import type { HostBackend } from '../../shared/host-types'
import { packFilename, publishPack, type PackFormat, type PackIdentity } from '../../shared/pack-output'
import { PACK_FILE_BYTES } from '../../shared/pack-source'

export function checkTextKey(key: string) {
  if (!isNamespacedId(key)) throw new Error('文本键需要采用「命名空间:键名」，不能含空白或 #。')
  const pos = key.indexOf(':')
  const ns = key.slice(0, pos)
  if (!isPortablePath(ns) || isSecureUiPath('assets/' + ns + '/')) throw new Error('此命名空间不能用于语言资源包：' + ns)
  return { ns, name: key.slice(pos + 1) }
}

interface Table {
  tag: string
  ns: string
  values: Map<string, string>
  blob: Blob
}

/** 表与剧图分别编辑。播放和导出各取一份文件快照，写出期间的编辑只影响下一次导出。 */
export function createLanguageWorkspace(currentHost?: () => HostBackend | undefined) {
  const tables = new Map<string, Table>()
  function files() { return new Map([...tables].map(([path, table]) => [path, table.blob])) }
  return {
    files,
    entries() {
      return [...tables.values()].flatMap(t => [...t.values].map(([name, value]) => ({ key: t.ns + ':' + name, tag: t.tag, value })))
    },
    update(key: string, tag: string, value: string | undefined) {
      const { ns, name } = checkTextKey(key)
      if (!isLanguageTag(tag) || tag.length + '.json'.length > 255) throw new Error('语言标签无效，例如 zh、zh-Hans 或 en。')
      const path = 'assets/' + ns + '/lang/' + tag + '.json'
      if (!isPortablePath(path)) throw new Error('语言表无法跨平台写出：' + path)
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
