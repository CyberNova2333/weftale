// Asset 的内置条目（设计文稿 §19.3、附录 D Q35，doc-v1.24.0）：
// 精确路径解析器 exact、经 Kernel 读包的 pack 获取器、bytes／text／json 三个解码器。
import type { Decoder, Fetcher, Resolver } from './pipeline'

/** ① 精确路径匹配（Q35）：每个提供该路径的资源包是一个候选，后挂者在前。 */
export const exactResolver: Resolver = {
  resolve: (q) => q.layers.filter((l) => l.has(q.vpath)).map((l) => ({ scheme: 'pack', unit: l.unit, version: l.version, path: q.vpath })),
  list: (prefix, layers) => layers.flatMap((l) => l.files().filter((p) => p.startsWith(prefix))),
}

interface UnitFiles {
  read(unitId: string, path: string): Promise<Uint8Array>
}

/**
 * ② pack:（§19.3「包读取归 Kernel」）：经 kernel:unit-files 读取，Kernel 每次读取复核 sha256。
 * 候选来源记下的版本与当前装载的不一致即拒绝，免得新内容挂在旧缓存键下（§19.6 静默错位）。
 */
export function packFetcher(files: () => UnitFiles | undefined, versionOf: (unitId: string) => string | undefined): Fetcher {
  return {
    async fetch(source) {
      if (versionOf(source.unit) !== source.version) throw new Error(`资源包 ${source.unit} 已不是 ${source.version}`)
      const service = files()
      if (!service) throw new Error('kernel:unit-files 不可用')
      return service.read(source.unit, source.path)
    },
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

/** ④ 内置解码器：按交付形态同名登记。 */
export const BUILTIN_DECODERS: Readonly<Record<'bytes' | 'text' | 'json', Decoder>> = {
  bytes: { version: '1', decode: (bytes) => bytes },
  text: { version: '1', decode: (bytes) => utf8.decode(bytes) },
  json: { version: '1', decode: (bytes) => JSON.parse(utf8.decode(bytes)) as unknown },
}
