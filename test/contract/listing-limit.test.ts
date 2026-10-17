// 宿主列举的目录数上限（设计文稿附录 D Q79）：Tauri 来源把宿主的固定说法改抛 ListingLimitError，
// 装载器按 GUARD_BUDGET_EXCEEDED 拒绝；其他报错原样抛出。两端各跑一遍。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DIRECTORY_LIMIT_MESSAGE, ListingLimitError, type DirectorySource } from '../../src/shared/pack-source'
import { listHostFiles } from '../../src/host/tauri/pack-files'
import { directoryForm, PackError } from '../../src/core/kernel/packs/reader'
import { startKernel, type Harness } from '../helpers/kernel-harness'

let h: Harness | undefined
afterEach(async () => {
  vi.unstubAllGlobals()
  await h?.dispose()
  h = undefined
})

describe('宿主列举的目录数上限（附录 D Q79）', () => {
  it('Tauri 来源把宿主的目录数超限改抛 ListingLimitError，装载器按超出预算拒绝；其他报错原样抛出', async () => {
    // 宿主协议桥把路由报错原样作为字符串抛出
    let reply: unknown = DIRECTORY_LIMIT_MESSAGE
    vi.stubGlobal('__MR_HOST_INVOKE__', async (command: string) => {
      if (command === 'host.packs.files') throw reply
      throw new Error(`不应调用 ${command}`)
    })
    const source: DirectorySource = { list: () => listHostFiles('pending'), read: async () => new Uint8Array() }
    await expect(source.list()).rejects.toBeInstanceOf(ListingLimitError)
    const refused = await directoryForm.open(source).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(PackError)
    expect(refused).toMatchObject({ code: 'GUARD_BUDGET_EXCEEDED', message: DIRECTORY_LIMIT_MESSAGE })
    // 经装载器同样按超出预算拒绝
    h = await startKernel()
    expect(await h.control.load({ form: 'directory', source })).toEqual([{ status: 'rejected', code: 'GUARD_BUDGET_EXCEEDED' }])
    reply = '包目录发生变化'
    await expect(source.list()).rejects.toBe('包目录发生变化')
  })
})
