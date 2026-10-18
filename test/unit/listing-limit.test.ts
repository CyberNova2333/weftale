// 宿主列举的目录数上限（设计文稿附录 D Q79）：Tauri 宿主到第 100,001 个目录即以固定说法报错，前端按原样识别。
// 识别与拒绝的契约用例在 test/contract/listing-limit.test.ts；这里核对两边的说法逐字一致。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DIRECTORY_LIMIT_MESSAGE, LISTING_LIMIT, PACK_BYTES, PACK_FILE_BYTES, PACK_PATH_SEGMENTS } from '../../src/shared/pack-source'

const ROOT = resolve(import.meta.dirname, '../..')

describe('宿主列举的目录数上限（附录 D Q79）', () => {
  it('前端识别的说法与 Rust 宿主逐字相同，数值与文件数上限相同', () => {
    const rust = readFileSync(resolve(ROOT, 'src-tauri/src/limits.rs'), 'utf8')
    expect(rust).toContain(`pub const DIRECTORY_LIMIT: &str = "${DIRECTORY_LIMIT_MESSAGE}";`)
    expect(rust).toMatch(/pub const DIR_COUNT: usize = 100_000;/)
    expect(DIRECTORY_LIMIT_MESSAGE).toContain(LISTING_LIMIT.toLocaleString('en-US'))
  })
  it('路径段数、单文件与单包上限两端相同（TBD 7、TBD 15、Q80）', () => {
    const rust = readFileSync(resolve(ROOT, 'src-tauri/src/limits.rs'), 'utf8')
    expect(rust).toContain(`pub const PATH_SEGMENTS: usize = ${PACK_PATH_SEGMENTS};`)
    expect(PACK_FILE_BYTES).toBe(256 * 1024 * 1024)
    expect(PACK_BYTES).toBe(1024 * 1024 * 1024)
    expect(rust).toContain('pub const FILE_BYTES: u64 = 256 * 1024 * 1024;')
    expect(rust).toContain('pub const PACK_BYTES: u64 = 1024 * 1024 * 1024;')
  })
})
