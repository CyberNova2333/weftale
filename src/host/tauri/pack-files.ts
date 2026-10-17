// 目录形态外部包的文件表（设计文稿附录 D Q27、Q79）：经 host.packs.files 路由，前端只传宿主发出的句柄。
import { DIRECTORY_LIMIT_MESSAGE, ListingLimitError, type PackFile } from '../../shared/pack-source'
import { invoke } from './ipc'

/** 宿主报目录数超限（Q79）即改抛 ListingLimitError，由装载器与翻译作业按超限处理；其他报错原样抛出。 */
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
