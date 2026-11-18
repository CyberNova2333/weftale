// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 产物写出的公共状态机（设计文稿附录 D Q48，doc-v1.35.0）：两端宿主共用。
// 写入按调用顺序串行；任一步失败即清理本次暂存，提交或取消之后不再接受写入；提交后取消不删除已发布的产物。
import type { PackWriter } from '../../shared/host-types'
import { isPortablePath } from '../../shared/paths'
import { LISTING_LIMIT, PACK_BYTES, PACK_FILE_BYTES } from '../../shared/pack-source'

/** 只接受各平台都能落盘的包内相对路径：不能越出、不能是 URL 或盘符路径（P3-06，两端同一规则）。 */
export function checkOutputPath(path: string): void {
  if (!isPortablePath(path)) throw new Error('产物路径必须是各平台都能落盘的包内相对路径')
}

export function managedPackWriter(driver: PackWriter): PackWriter {
  let state: 'open' | 'committed' | 'failed' | 'aborted' = 'open'
  let tail: Promise<unknown> = Promise.resolve()
  let fileCount = 0
  let totalBytes = 0
  const enqueue = <Result>(action: () => Promise<Result>): Promise<Result> => {
    const result = tail.then(action)
    tail = result.catch(() => {})
    return result
  }
  const abort = async () => {
    if (state === 'committed' || state === 'aborted') return
    state = 'failed'
    await driver.abort()
    state = 'aborted'
  }
  const write = async <Result>(action: () => Promise<Result>): Promise<Result> => {
    if (state !== 'open') throw new Error('产物写出已结束，不能继续写入或提交')
    try { return await action() } catch (error) {
      try { await abort() } catch (cleanup) { throw new AggregateError([error, cleanup], '产物写出失败，暂存清理也未成功') }
      throw error
    }
  }
  return {
    put(path, bytes) {
      // 调用方可能在提交/取消后仍持有大块输入；先拒绝已结束的写出，避免无意义地
      // 复制整块字节并把它挂在 promise 队列上（队列的正常串行语义不变）。
      if (state !== 'open') return Promise.reject(new Error('产物写出已结束，不能继续写入或提交'))
      const rejectWrite = (error: unknown) => enqueue(() => write(async () => { throw error }))
      try { checkOutputPath(path) } catch (error) { return rejectWrite(error) }
      if (bytes.byteLength > PACK_FILE_BYTES) return rejectWrite(new Error('产物单个文件超出上限'))
      if (fileCount >= LISTING_LIMIT || totalBytes > PACK_BYTES - bytes.byteLength) return rejectWrite(new Error('产物总量或文件数超出上限'))
      fileCount++
      totalBytes += bytes.byteLength
      // 分配由 ArrayBuffer 支持的快照，既隔离调用方后续对输入的修改，
      // 也满足 FileSystemWritableFileStream.write 更严格的 ArrayBufferView 类型。
      const snapshot = new Uint8Array(bytes.byteLength)
      snapshot.set(bytes)
      return enqueue(() => write(async () => {
        await driver.put(path, snapshot)
      }))
    },
    commit: () => enqueue(() => write(async () => {
      const source = await driver.commit()
      state = 'committed'
      return source
    })),
    abort: () => enqueue(abort),
  }
}
