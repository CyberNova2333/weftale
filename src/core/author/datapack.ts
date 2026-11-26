// SPDX-License-Identifier: AGPL-3.0-only
import type { EditorDoc } from './doc'
import { checkIrCompatibility } from './doc'
import { irBudgetProblem, type FlagOp, type ScriptGraph } from '../../shared/ir'
import { isPortablePath } from '../../shared/paths'
import { RESERVED_NAMESPACES, SEMVER, STABLE_ID } from '../../shared/pack-identity'
import { checkPublisherName } from '../../shared/names'
import { sha256 } from '../../shared/hash'
import { canonicalize } from '../../shared/jcs'
import { PACK_FILE_BYTES, type DirectorySource } from '../../shared/pack-source'
import type { HostBackend } from '../../shared/host-types'
import { writePackDirectory } from '../../shared/pack-output'
import { writeZip } from '../../shared/zip'

export interface DatapackOptions {
  id: string
  version: string
  name: string
  publisher: string
  chapter: { id: string; title: string; entry: string }
  flagNamespaces?: string[]
}
export type DatapackFormat = 'zip' | 'directory'
export type DatapackOutput =
  | { format: 'zip'; filename: string; bytes: Uint8Array<ArrayBuffer>; storedAs?: string }
  | { format: 'directory'; source: DirectorySource }

const namespace = /^[a-z0-9][a-z0-9_.-]{0,63}$/
const text = new TextEncoder()

function entryPath(registry: 'graphs' | 'chapters', id: string) {
  const split = id.indexOf(':')
  const ns = id.slice(0, split)
  const local = id.slice(split + 1)
  const path = 'data/script/' + registry + '/' + ns + '/' + local + '.json'
  if (split < 1 || !namespace.test(ns) || RESERVED_NAMESPACES.includes(ns) || !local || /[\s#]/u.test(local)
    || local.length > 256 || local.split('/').some(part => !part || part.startsWith('.')) || !isPortablePath(path)
    || /[\uD800-\uDFFF]/u.test(path) || path.split('/').some(part => text.encode(part).length > 255)) {
    throw new Error((registry === 'graphs' ? '剧图' : '章节') + ' ID 无法写成标准数据路径：' + id)
  }
  return path
}

function jsonFile(value: unknown) {
  const bytes = text.encode(canonicalize(value))
  if (bytes.length > PACK_FILE_BYTES) throw new Error('数据包文件超过单文件大小上限。')
  return bytes
}

export async function exportDatapack(doc: EditorDoc, options: DatapackOptions, format: DatapackFormat, host?: HostBackend): Promise<DatapackOutput> {
  if (format !== 'zip' && format !== 'directory') throw new Error('请选择 ZIP 或目录。')
  const draft = doc.snapshot()
  if (!draft) throw new Error('尚未载入剧本。')
  checkIrCompatibility(draft.ir)
  const validation = doc.validate()
  if (!validation.ok) throw new Error(String(draft.id ?? '当前剧图') + ' · ' + validation.detail)
  const graph = draft as unknown as ScriptGraph
  const { id, name, version, publisher, chapter, flagNamespaces = [] } = options
  if (typeof id !== 'string' || !STABLE_ID.test(id)) throw new Error('包 ID 无效，请填写稳定 ID。')
  if (typeof version !== 'string' || !SEMVER.test(version)) throw new Error('包版本需要符合语义化版本，例如 1.0.0。')
  const filename = id + '-' + version + '.zip'
  if (!isPortablePath(filename) || text.encode(filename).length > 255) throw new Error('包 ID 和版本组合后无法用作 ZIP 文件名。')
  if (typeof name !== 'string' || !name.trim()) throw new Error('请填写包名称。')
  if (typeof publisher !== 'string' || !checkPublisherName(publisher).ok) throw new Error('发布者名称未通过校验。')
  if (!chapter || typeof chapter.id !== 'string') throw new Error('请填写章节 ID。')
  if (typeof chapter.title !== 'string' || !chapter.title.trim()) throw new Error('请填写章节标题。')
  if (chapter.entry !== graph.id) throw new Error('章节 ' + chapter.id + ' 的入口 ' + chapter.entry + ' 未指向本次导出的剧图 ' + graph.id)
  const graphPath = entryPath('graphs', graph.id)
  const chapterPath = entryPath('chapters', chapter.id)
  const chapterValue = { title: chapter.title, entry: chapter.entry }
  const budget = irBudgetProblem(chapterValue)
  if (budget) throw new Error('章节 ' + chapter.id + ' · ' + budget)
  if (!Array.isArray(flagNamespaces)) throw new Error('旗标命名空间须为列表。')
  const declared = new Set(flagNamespaces)
  if (declared.size !== flagNamespaces.length || flagNamespaces.some(ns => typeof ns !== 'string' || !namespace.test(ns) || RESERVED_NAMESPACES.includes(ns))) {
    throw new Error('旗标命名空间无效、重复或由框架保留。')
  }
  for (const edge of graph.edges) {
    const split = edge.to.indexOf('#')
    if (split >= 0 && (edge.to.slice(0, split) !== graph.id || !Object.hasOwn(graph.nodes, edge.to.slice(split + 1)))) {
      throw new Error(graph.id + '#' + edge.from + ' 的连线 ' + (edge.id ?? '') + ' 的目标未包含在本包：' + edge.to)
    }
  }
  for (const [nodeId, node] of Object.entries(graph.nodes)) {
    for (const [i, instruction] of node.body.entries()) {
      if (instruction.op !== 'core:set') continue
      for (const { flag } of instruction.args!.ops as FlagOp[]) {
        if (!declared.has(flag.split(':')[0]!)) throw new Error(graph.id + '#' + nodeId + ' 第 ' + (i + 1) + ' 条写入的旗标未声明命名空间：' + flag)
      }
    }
  }

  const files: Record<string, Uint8Array> = {
    [graphPath]: jsonFile({ value: graph }), [chapterPath]: jsonFile({ value: chapterValue }),
  }
  const hashes = await Promise.all(Object.entries(files).map(async ([path, bytes]) => [path, await sha256(bytes)]))
  files['pack.json'] = jsonFile({ format: 1, kind: 'datapack', id, version, name, publisher, ir: '^' + graph.ir.split('.')[0],
    ...(declared.size ? { flagNamespaces: [...declared] } : {}), files: Object.fromEntries(hashes) })
  if (format === 'zip') {
    const bytes = writeZip(files)
    const storedAs = await host?.storePackZip?.(bytes)
    return { format, bytes, filename, storedAs }
  }
  if (!host?.createPack) throw new Error('当前宿主不支持目录写出，可导出 ZIP。')
  return { format, source: await writePackDirectory(await host.createPack(), files) }
}
