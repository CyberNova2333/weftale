// SPDX-License-Identifier: AGPL-3.0-only
import { checkPublisherName } from './names'
import { STABLE_ID, SEMVER } from './pack-identity'
import { isPortablePath } from './paths'
import { writeZip } from './zip'
import type { DirectorySource } from './pack-source'
import type { HostBackend, PackWriter } from './host-types'

/** 所有文件落入同一暂存区；最后一次提交成功后产物才可见。 */
export async function writePackDirectory(writer: PackWriter, files: Readonly<Record<string, Uint8Array>>) {
  try {
    for (const [path, bytes] of Object.entries(files)) await writer.put(path, bytes)
    return await writer.commit()
  } catch (error) {
    try { await writer.abort() } catch (cleanup) {
      throw new AggregateError([error, cleanup], '目录写出中断，暂存清理也未成功。')
    }
    throw error
  }
}

export interface PackIdentity { id: string; version: string; publisher: string; name: string }
export type PackFormat = 'directory' | 'zip'
export type PackOutput =
  | { format: 'zip'; filename: string; bytes: Uint8Array<ArrayBuffer>; storedAs?: string }
  | { format: 'directory'; source: DirectorySource }

export function packFilename({ id, name, version, publisher }: PackIdentity): string {
  if (typeof id !== 'string' || !STABLE_ID.test(id)) throw new Error('包 ID 无效，请填写稳定 ID。')
  if (typeof version !== 'string' || !SEMVER.test(version)) throw new Error('包版本需要符合语义化版本，例如 1.0.0。')
  const filename = id + '-' + version + '.zip'
  if (!isPortablePath(filename) || new TextEncoder().encode(filename).length > 255) throw new Error('包 ID 和版本组合后无法用作 ZIP 文件名。')
  if (typeof name !== 'string' || !name.trim()) throw new Error('请填写包名称。')
  if (typeof publisher !== 'string' || !checkPublisherName(publisher).ok) throw new Error('发布者名称未通过校验。')
  return filename
}

export async function publishPack(files: Record<string, Uint8Array>, filename: string, format: PackFormat, host?: HostBackend): Promise<PackOutput> {
  if (format === 'zip') {
    const bytes = writeZip(files)
    const storedAs = await host?.storePackZip?.(bytes)
    return { format, bytes, filename, storedAs }
  }
  if (format !== 'directory') throw new Error('请选择 ZIP 或目录。')
  if (!host?.createPack) throw new Error('当前宿主不支持目录写出，可导出 ZIP。')
  return { format, source: await writePackDirectory(await host.createPack(), files) }
}
