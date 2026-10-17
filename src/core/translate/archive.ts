// translate:archive 的主页面侧（设计文稿 §10.4 ①③、附录 D Q52，doc-v1.36.1）：
// 把 ZIP 输入展开为目录来源。解析在隔离环境里的 acgcore WASM 中完成，主页面只按偏移读字节、搬运字节；
// 会话超出墙钟预算或被取消即销毁隔离环境，之后的读取一律失败。
import workerSource from './archive-worker.js?raw'
import wasmBase64 from 'virtual:acgcore-wasm'
import { runIsolatedProtocol, WORKER_READY_MS, type IsolationBudget } from '../../shared/isolated-realm'
import { fromBase64 } from '../../shared/bytes'
import { CD_ENTRY_MAX, type RandomAccess } from '../../shared/zip'
import type { DirectorySource, PackFile } from '../../shared/pack-source'

/** 中央目录结尾的最大搜索范围（与 acgcore 的 TAIL_LEN 一致）。 */
const TAIL_LEN = 22 + 0xffff

interface Entry {
  path: string
  size: number
  compressedSize: number
  method: number
  crc32: number
  localHeaderOffset: number
}

export interface ArchiveSession {
  readonly source: DirectorySource
  /** 结束会话并销毁隔离环境；重复调用无效果。 */
  close(): void
  /** 会话结束（正常关闭兑现，超预算、取消或隔离失败时拒绝）。 */
  readonly ended: Promise<void>
}

type Channel = { send(value: unknown, transfer?: Transferable[]): void; finish(value: undefined): void }

export async function openZipArchive(input: RandomAccess, options: { budget?: IsolationBudget; signal?: AbortSignal } = {}): Promise<ArchiveSession> {
  const wasm = fromBase64(wasmBase64)
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>()
  let sequence = 0
  let channel: Channel | undefined
  let failure: unknown
  let markReady!: () => void
  let markBroken!: (error: unknown) => void
  const ready = new Promise<void>((resolve, reject) => { markReady = resolve; markBroken = reject })

  const ended = runIsolatedProtocol<undefined>({
    source: workerSource, payload: { kind: 'file', bytes: wasm }, transfer: [wasm.buffer as ArrayBuffer],
    // Worker 装好 WASM 即发 ready；到期未就绪按不可用结束（P1-09）
    firstMessageMs: WORKER_READY_MS,
    ...(options.budget ? { budget: options.budget } : {}), ...(options.signal ? { signal: options.signal } : {}),
    receive(value, ch) {
      const packet = value as { kind?: string; id?: number; value?: unknown; bytes?: unknown; message?: unknown }
      if (packet?.kind === 'ready') {
        channel = ch
        markReady()
        return
      }
      if (packet?.kind === 'broken') throw new Error(`解压模块无法启动：${String(packet.message).slice(0, 256)}`)
      const waiter = typeof packet?.id === 'number' ? pending.get(packet.id) : undefined
      if (!waiter) throw new Error('解压会话收到无法对应的回复')
      pending.delete(packet.id!)
      if (packet.kind === 'reply') waiter.resolve(packet.value)
      else if (packet.kind === 'file' && packet.bytes instanceof Uint8Array) waiter.resolve(packet.bytes)
      else waiter.reject(new Error(typeof packet.message === 'string' ? packet.message.slice(0, 256) : '解压失败'))
    },
  })
  ended.then(undefined, (error) => {
    failure = error
    markBroken(error)
  }).finally(() => {
    for (const waiter of pending.values()) waiter.reject(failure ?? new Error('解压会话已结束'))
    pending.clear()
    channel = undefined
  })

  const request = <T>(message: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> => {
    if (!channel) return Promise.reject(failure ?? new Error('解压会话已结束'))
    const id = ++sequence
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      channel!.send({ ...message, id }, transfer)
    })
  }
  const copy = (bytes: Uint8Array) => bytes.slice()
  const close = () => channel?.finish(undefined)

  try {
    await ready
    const size = input.size
    const tailLength = Math.min(size, TAIL_LEN)
    const tail = copy(await input.read(size - tailLength, tailLength))
    const located = await request<{ cdOffset: number; cdSize: number; total: number }>({ kind: 'locate', size, tail }, [tail.buffer])
    // 中央目录长度须与条目数相符，否则不先读进来（漏洞审计报告 P1-08）
    if (located.cdSize > located.total * CD_ENTRY_MAX) throw new Error('中央目录长度与条目数不符')
    const cd = copy(await input.read(located.cdOffset, located.cdSize))
    const list = await request<Entry[]>({ kind: 'directory', size, total: located.total, cd }, [cd.buffer])
    const entries = new Map(list.map((e) => [e.path, e]))
    const files: PackFile[] = list.map((e) => ({ path: e.path, size: e.size }))
    const source: DirectorySource = {
      list: async () => files.map((f) => ({ ...f })),
      async read(path) {
        const e = entries.get(path)
        if (!e) throw new Error(`归档中没有该文件：${path}`)
        const lfh = copy(await input.read(e.localHeaderOffset, 30))
        const offset = await request<number>({ kind: 'offset', size, offset: e.localHeaderOffset, compressed: e.compressedSize, lfh }, [lfh.buffer])
        const data = copy(await input.read(offset, e.compressedSize))
        return request<Uint8Array>({ kind: 'file', method: e.method, expected: e.size, crc32: e.crc32, bytes: data }, [data.buffer])
      },
    }
    return { source, close, ended: ended.then(() => undefined) }
  } catch (error) {
    close()
    throw error
  }
}
