// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// translate:archive 的主页面侧（设计文稿 §10.4 ①③、附录 D Q52，doc-v1.36.1）：
// 把 ZIP 输入展开为目录来源。解析在隔离环境里的 acgcore WASM 中完成，主页面只按偏移读字节、搬运字节；
// 会话超出墙钟预算或被取消即销毁隔离环境，之后的读取一律失败。
// 上限（附录 D Q79、Q81，doc-v1.71.0）：中央目录 ≤ 64 MiB，超出不先读入；每次读取先按「读入字节与解出字节取大者」
// 扣作业输入预算、再读，单个条目解压后与压缩后都 ≤ 256 MiB；超出即以错误结束会话。读取逐个进行，同一时刻只有
// 一个条目的字节在途；排队等待的读取至多 64 个，超出即拒绝该次读取。
import workerSource from './archive-worker.js?raw'
import wasmBase64 from 'virtual:acgcore-wasm'
import { IsolationError, runIsolatedProtocol, TRANSLATE_BUDGET, WORKER_READY_MS, type IsolationBudget } from '../../shared/isolated-realm'
import { fromBase64 } from '../../shared/bytes'
import { CD_ENTRY_MAX, type RandomAccess } from '../../shared/zip'
import type { DirectorySource, PackFile } from '../../shared/pack-source'

/** 中央目录结尾的最大搜索范围（与 acgcore 的 TAIL_LEN 一致）。 */
const TAIL_LEN = 22 + 0xffff
/** 本地文件头的定长部分；每次读取都先读这 30 字节。 */
const LFH_LEN = 30
/** 中央目录的长度上限（Q79）。 */
export const ARCHIVE_DIRECTORY_MAX = 64 * 1024 * 1024
/** 单个条目解压后与压缩后的上限（Q79、Q81，与 TBD 15 单元包的单文件上限相同）。 */
export const ARCHIVE_ENTRY_MAX = 256 * 1024 * 1024
/** 排队等待的读取个数上限（Q81，与翻译器同时发出的读请求上限相同）。 */
export const ARCHIVE_QUEUE_MAX = 64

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

type Channel = { send(value: unknown, transfer?: Transferable[]): void; finish(value: undefined): void; fail(error: unknown): void }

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
  /** 以错误结束会话：隔离环境随即销毁，等待中与之后的读取都以该错误失败。 */
  const end = (error: Error): never => {
    channel?.fail(error)
    throw error
  }
  const inputLimit = (options.budget ?? TRANSLATE_BUDGET).inputBytes
  let charged = 0
  let queue: Promise<unknown> = Promise.resolve()
  let queued = 0

  try {
    await ready
    const size = input.size
    const tailLength = Math.min(size, TAIL_LEN)
    const tail = copy(await input.read(size - tailLength, tailLength))
    const located = await request<{ cdOffset: number; cdSize: number; total: number }>({ kind: 'locate', size, tail }, [tail.buffer])
    // 中央目录长度须与条目数相符（漏洞审计报告 P1-08），且不超过 64 MiB（Q79），否则不先读进来
    if (located.cdSize > located.total * CD_ENTRY_MAX) throw new Error('中央目录长度与条目数不符')
    if (located.cdSize > ARCHIVE_DIRECTORY_MAX) throw new Error('中央目录超出上限（64 MiB）')
    const cd = copy(await input.read(located.cdOffset, located.cdSize))
    const list = await request<Entry[]>({ kind: 'directory', size, total: located.total, cd }, [cd.buffer])
    const entries = new Map(list.map((e) => [e.path, e]))
    const files: PackFile[] = list.map((e) => ({ path: e.path, size: e.size }))
    const source: DirectorySource = {
      list: async () => files.map((f) => ({ ...f })),
      read(path) {
        const e = entries.get(path)
        if (!e) return Promise.reject(new Error(`归档中没有该文件：${path}`))
        if (queued >= ARCHIVE_QUEUE_MAX) return Promise.reject(new Error(`同时排队的归档读取过多（${ARCHIVE_QUEUE_MAX}）`))
        queued++
        const run = queue.then(async () => {
          if (!channel) throw failure ?? new Error('解压会话已结束')
          if (e.size > ARCHIVE_ENTRY_MAX) end(new IsolationError('budget', `归档条目解压后超出上限（256 MiB）：${path}`))
          if (e.compressedSize > ARCHIVE_ENTRY_MAX) end(new IsolationError('budget', `归档条目压缩后超出上限（256 MiB）：${path}`))
          // 读入（本地文件头与压缩数据）与解出取大者计费：压缩数据远大于声明解压量的条目也照读入量扣（Q81）
          const charge = Math.max(e.size, LFH_LEN + e.compressedSize)
          if (charge > inputLimit - charged) {
            end(new IsolationError('budget', '归档累计读入量超过作业输入预算', { metric: 'inputBytes', used: charged + charge }))
          }
          charged += charge
          const lfh = copy(await input.read(e.localHeaderOffset, LFH_LEN))
          const offset = await request<number>({ kind: 'offset', size, offset: e.localHeaderOffset, compressed: e.compressedSize, lfh }, [lfh.buffer])
          const data = copy(await input.read(offset, e.compressedSize))
          return request<Uint8Array>({ kind: 'file', method: e.method, expected: e.size, crc32: e.crc32, bytes: data }, [data.buffer])
        })
        queue = run.catch(() => undefined)
        void run.then(() => { queued-- }, () => { queued-- })
        return run
      },
    }
    return { source, close, ended: ended.then(() => undefined) }
  } catch (error) {
    // 打开失败：等隔离环境撤完再报错，调用方拿到错误时不留残余
    close()
    await ended.catch(() => undefined)
    throw error
  }
}
