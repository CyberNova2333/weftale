// Tauri 端外部包来源（设计文稿附录 D Q27、TBD 17）：应用数据目录 packs/ 扫描 + 桌面端原生文件选择器。
// 宿主只发不透明句柄，这里把句柄包装成装载器的 DirectorySource／ZipSource；前端从不传路径。
import type { DirectorySource, PackFile, ZipSource } from '../../core/kernel/packs/reader'
import type { FileSourceInfo } from '../../shared/source-info'
import { fromBase64 } from '../../shared/bytes'
import { invoke } from './ipc'
import type { PackPicker } from '../../shell/index'

export interface HostPackRef {
  handle: string
  form: 'directory' | 'zip'
  name: string
}

/** 交给 KernelControl.load 的来源。 */
export interface PackSourceRef {
  form: 'directory' | 'zip'
  source: DirectorySource | ZipSource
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
      list: () => invoke<PackFile[]>('host.packs.files', { handle }),
      read: async (path) => fromBase64(await invoke<string>('host.packs.read', { handle, path })),
    }
    return { form: 'directory', source }
  }
  const info = await invoke<{ size: number; archive: FileSourceInfo }>('host.packs.archive', { handle })
  const source: ZipSource = {
    size: info.size,
    read: async (offset, length) => fromBase64(await invoke<string>('host.packs.range', { handle, offset, length })),
    sourceInfo: async () => ({ archive: info.archive }),
  }
  return { form: 'zip', source }
}
