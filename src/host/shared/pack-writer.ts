// 产物写出的公共状态机（设计文稿附录 D Q48，doc-v1.35.0）：两端宿主共用。
// 写入按调用顺序串行；任一步失败即清理本次暂存，提交或取消之后不再接受写入；提交后取消不删除已发布的产物。
import type { PackWriter } from '../../shared/host-types'
import { isSafeRelativePath } from '../../shared/paths'

/** 只接受包内相对路径：不能越出、不能是 URL 或盘符路径。 */
export function checkOutputPath(path: string): void {
  if (!isSafeRelativePath(path) || /^[a-z][a-z0-9+.-]*:/i.test(path)) throw new Error('产物路径必须是包内相对路径')
}

export function managedPackWriter(driver: PackWriter): PackWriter {
  let state: 'open' | 'committed' | 'failed' | 'aborted' = 'open'
  let tail: Promise<unknown> = Promise.resolve()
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
      const snapshot = bytes.slice()
      return enqueue(() => write(async () => {
        checkOutputPath(path)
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
