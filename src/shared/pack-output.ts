// SPDX-License-Identifier: AGPL-3.0-only
import type { PackWriter } from './host-types'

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
