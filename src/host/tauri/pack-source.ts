// Tauri 端外部包来源（设计文稿附录 D Q27、TBD 17）：应用数据目录 packs/ 扫描 + 桌面端原生文件选择器。
// 宿主只发不透明句柄，这里把句柄包装成装载器的 DirectorySource／ZipSource；前端从不传路径。
import type { DirectorySource, PackFile, ZipSource } from '../../core/kernel/packs/reader'
import { DIRECTORY_LIMIT_MESSAGE, ListingLimitError } from '../../shared/pack-source'
import type { FileSourceInfo } from '../../shared/source-info'
import { fromBase64 } from '../../shared/bytes'
import { invoke } from './ipc'
import type { PackPicker } from '../../shell/index'

export interface HostPackRef {
  handle: string
  form: 'directory' | 'zip'
  name: string
}

/** 与宿主 host.packs.range 的单次上限一致（src-tauri/src/packs.rs 的 MAX_RANGE）。 */
export const RANGE_CHUNK = 64 * 1024 * 1024

/**
 * 按宿主的单次上限分段读取归档字节（漏洞审计报告 P1-08／P2-19）：此前超过 64 MiB 的中央目录或条目
 * 在网页端能读、在 Tauri 端被宿主拒绝，两端行为不一致。
 */
export async function readRange(
  range: (offset: number, length: number) => Promise<Uint8Array>, offset: number, length: number, chunk = RANGE_CHUNK,
): Promise<Uint8Array> {
  if (length <= chunk) return range(offset, length)
  const out = new Uint8Array(length)
  for (let at = 0; at < length; at += chunk) {
    const n = Math.min(chunk, length - at)
    const part = await range(offset + at, n)
    if (part.length !== n) throw new Error('归档读取长度与请求不符')
    out.set(part, at)
  }
  return out
}

/** 交给 KernelControl.load 的来源。 */
export interface PackSourceRef {
  form: 'directory' | 'zip'
  source: DirectorySource | ZipSource
}

/** 目录形态的文件表；宿主报目录数超限（Q79）即改抛 ListingLimitError，由装载器与翻译作业按超限处理。 */
export async function listHostFiles(handle: string): Promise<PackFile[]> {
  try {
    return await invoke<PackFile[]>('host.packs.files', { handle })
  } catch (error) {
    // 宿主协议桥把路由报错原样作为字符串抛出
    const text = typeof error === 'string' ? error : error instanceof Error ? error.message : undefined
    if (text === DIRECTORY_LIMIT_MESSAGE) throw new ListingLimitError(text)
    throw error
  }
}

/** 扫描应用数据目录下的 packs/。 */
export function listHostPacks(): Promise<HostPackRef[]> {
  return invoke<HostPackRef[]>('host.packs.list')
}

/** 原生文件选择器；用户取消返回 null，平台不支持时抛错。 */
export function pickHostPack(form: 'directory' | 'zip'): Promise<HostPackRef | null> {
  return invoke<HostPackRef | null>('host.packs.pick', { form })
}

/** 交给内置外壳的选包方式：原生选择器 + 应用数据目录 packs/ 扫描（附录 D Q27）。 */
export function tauriPackPicker(): PackPicker {
  return {
    async pick(form) {
      const ref = await pickHostPack(form)
      return ref ? { label: ref.name, ref: await openHostPack(ref) } : null
    },
    async list() {
      return (await listHostPacks()).map((ref) => ({ label: `${ref.name}（${ref.form === 'zip' ? 'ZIP' : '目录'}）`, open: () => openHostPack(ref) }))
    },
  }
}

export async function openHostPack(ref: HostPackRef): Promise<PackSourceRef> {
  const handle = ref.handle
  if (ref.form === 'directory') {
    const source: DirectorySource = {
      list: () => listHostFiles(handle),
      read: async (path) => fromBase64(await invoke<string>('host.packs.read', { handle, path })),
    }
    return { form: 'directory', source }
  }
  const info = await invoke<{ size: number; archive: FileSourceInfo }>('host.packs.archive', { handle })
  const source: ZipSource = {
    size: info.size,
    read: (offset, length) => readRange(async (o, n) => fromBase64(await invoke<string>('host.packs.range', { handle, offset: o, length: n })), offset, length),
    sourceInfo: async () => ({ archive: info.archive }),
  }
  return { form: 'zip', source }
}
