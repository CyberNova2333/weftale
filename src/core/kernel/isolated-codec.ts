import workerSource from './codec-worker.js?raw'
import { IsolationError, runIsolatedProtocol, type IsolationBudget } from './isolated-realm'
import { canonicalize, type JsonValue } from '../../shared/jcs'
import { isSafeRelativePath, isSecureUiPath } from '../../shared/paths'

interface CodecFile { path: string; size: number }
interface CodecOptions { path: string; format: string; rule: JsonValue; files: CodecFile[] }
type OutputFile = { path: string; bytes: Uint8Array<ArrayBuffer> } | { path: string; copyFrom: string }
export interface CodecOutput { packs: Array<{ manifest: Record<string, JsonValue>; files: OutputFile[] }> }

function invalid(message: string): never { throw new IsolationError('worker', message) }
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const pathSafe = (path: unknown): path is string => typeof path === 'string' && isSafeRelativePath(path) && !/^[a-z][a-z0-9+.-]*:/i.test(path)
const jsonCopy = (value: unknown): JsonValue => JSON.parse(canonicalize(value)) as JsonValue

export async function runIsolatedCodec(options: {
  source: string
  options: CodecOptions
  read(path: string): Promise<Uint8Array>
  budget?: IsolationBudget
  signal?: AbortSignal
}): Promise<CodecOutput> {
  const directory = new Map<string, number>()
  for (const file of options.options.files) {
    if (!pathSafe(file.path) || !Number.isSafeInteger(file.size) || file.size < 0 || directory.has(file.path)) invalid('翻译输入目录不合法或含有重名项')
    directory.set(file.path, file.size)
  }
  const request: CodecOptions = {
    path: options.options.path, format: options.options.format, rule: jsonCopy(options.options.rule),
    files: [...directory].map(([path, size]) => ({ path, size })),
  }
  if (!directory.has(request.path) || typeof request.format !== 'string' || !request.format.trim()) invalid('翻译入口不在获准目录内或格式名为空')
  const read = options.read
  const requests = new Set<number>()
  let consumed = 0
  return runIsolatedProtocol<CodecOutput>({
    source: workerSource, payload: { source: options.source, options: request }, budget: options.budget, signal: options.signal,
    async receive(value, channel) {
      if (!record(value)) invalid('翻译器消息不合法')
      if (value.kind === 'read') {
        if (!Number.isSafeInteger(value.id) || (value.id as number) < 1 || requests.has(value.id as number)
          || typeof value.path !== 'string' || !directory.has(value.path)) invalid('翻译器请求了未获准的输入或重复请求编号')
        requests.add(value.id as number)
        const path = value.path as string
        const size = directory.get(path)!
        if (size > channel.budget.inputBytes - consumed) throw new IsolationError('budget', '翻译累计输入超过预算')
        consumed += size
        const bytes = await read(path)
        if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer) || bytes.byteLength !== size) invalid('翻译输入内容长度与获准目录不一致')
        const copied = bytes.slice()
        channel.send({ kind: 'file', id: value.id, bytes: copied }, [copied.buffer])
        return
      }
      if (value.kind === 'failed') invalid(`隔离翻译执行失败：${typeof value.message === 'string' ? value.message.slice(0, 256) : '未知错误'}`)
      if (value.kind !== 'result') invalid('翻译器返回了未知消息')
      channel.finish(validateOutput(value.value, directory, channel.budget.outputBytes))
    },
  })
}

function validateOutput(value: unknown, directory: ReadonlyMap<string, number>, limit: number): CodecOutput {
  if (!record(value) || !Array.isArray(value.packs)) invalid('翻译器结果缺少 packs 数组')
  let used = 0
  const count = (size: number) => {
    if (size > limit - used) throw new IsolationError('budget', '翻译累计输出超过预算')
    used += size
  }
  const packs: CodecOutput['packs'] = []
  for (const candidate of value.packs as unknown[]) {
    if (!record(candidate) || !record(candidate.manifest) || !Array.isArray(candidate.files)) invalid('翻译产物缺少清单或文件数组')
    const manifest = jsonCopy(candidate.manifest) as Record<string, JsonValue>
    if (manifest.kind !== 'datapack' && manifest.kind !== 'resourcepack') invalid('翻译产物只能是数据包或资源包')
    count(new TextEncoder().encode(canonicalize(manifest)).byteLength)
    const files: OutputFile[] = []
    const paths = new Set<string>()
    for (const file of candidate.files as unknown[]) {
      if (!record(file) || !pathSafe(file.path) || paths.has(file.path) || isSecureUiPath(file.path)
        || !file.path.startsWith(manifest.kind === 'datapack' ? 'data/' : 'assets/')) invalid('翻译产物路径不合法、重名或与包类型不符')
      const path = file.path as string
      paths.add(path)
      count(new TextEncoder().encode(path).byteLength)
      if (('bytes' in file) === ('copyFrom' in file)) invalid('翻译产物须在字节与复制来源之间二选一')
      if ('bytes' in file) {
        if (!(file.bytes instanceof Uint8Array) || !(file.bytes.buffer instanceof ArrayBuffer)) invalid('翻译产物不是字节数组')
        const bytes = file.bytes as Uint8Array<ArrayBuffer>
        count(bytes.byteLength)
        files.push({ path, bytes: bytes.slice() })
      } else {
        if (typeof file.copyFrom !== 'string' || !directory.has(file.copyFrom)) invalid('翻译产物复制来源未获准')
        count(directory.get(file.copyFrom as string)!)
        files.push({ path, copyFrom: file.copyFrom as string })
      }
    }
    packs.push({ manifest, files })
  }
  return { packs }
}
