// 宿主列举的目录数上限（设计文稿附录 D Q79）：Tauri 宿主到第 100,001 个目录即以固定说法报错，
// 前端来源改抛 ListingLimitError；装载器按 GUARD_BUDGET_EXCEEDED 拒绝，翻译作业明确报超限。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DIRECTORY_LIMIT_MESSAGE, LISTING_LIMIT, ListingLimitError } from '../../src/shared/pack-source'
import { openHostPack } from '../../src/host/tauri/pack-source'
import { directoryForm, PackError } from '../../src/core/kernel/packs/reader'

const ROOT = resolve(import.meta.dirname, '../..')
afterEach(() => vi.unstubAllGlobals())

describe('宿主列举的目录数上限（附录 D Q79）', () => {
  it('前端识别的说法与 Rust 宿主逐字相同，数值与文件数上限相同', () => {
    const rust = readFileSync(resolve(ROOT, 'src-tauri/src/limits.rs'), 'utf8')
    expect(rust).toContain(`pub const DIRECTORY_LIMIT: &str = "${DIRECTORY_LIMIT_MESSAGE}";`)
    expect(rust).toMatch(/pub const DIR_COUNT: usize = 100_000;/)
    expect(DIRECTORY_LIMIT_MESSAGE).toContain(LISTING_LIMIT.toLocaleString('en-US'))
  })

  it('Tauri 来源把宿主的目录数超限改抛 ListingLimitError，装载器按超出预算拒绝；其他报错原样抛出', async () => {
    // 宿主协议桥把路由报错原样作为字符串抛出
    let reply: unknown = DIRECTORY_LIMIT_MESSAGE
    vi.stubGlobal('__MR_HOST_INVOKE__', async (command: string) => {
      if (command === 'host.packs.files') throw reply
      throw new Error(`不应调用 ${command}`)
    })
    const ref = await openHostPack({ handle: 'pending', form: 'directory', name: 'demo' })
    if (ref.form !== 'directory') throw new Error('形态不符')
    await expect(ref.source.list()).rejects.toBeInstanceOf(ListingLimitError)
    const refused = await directoryForm.open(ref.source).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(PackError)
    expect(refused).toMatchObject({ code: 'GUARD_BUDGET_EXCEEDED', message: DIRECTORY_LIMIT_MESSAGE })
    reply = '包目录发生变化'
    await expect(ref.source.list()).rejects.toBe('包目录发生变化')
  })
})
