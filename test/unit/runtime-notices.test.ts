// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { verifyRuntimeNotices } from '../../build/runtime-notices.ts'

const pinned = readFileSync(new URL('../../public/licenses/runtime-dependencies.txt', import.meta.url), 'utf8')
const pixi = { name: 'pixi.js', version: '8.22.0', text: readFileSync(new URL('../../node_modules/pixi.js/LICENSE', import.meta.url), 'utf8') }
const cordis = { name: 'cordis', version: '4.0.0-rc.11' }

describe('随实际发行代码交付第三方许可', () => {
  it('比对包内原文，缺少原文的包比对固定上游文件', () => {
    expect(() => verifyRuntimeNotices([pixi, cordis], pinned)).not.toThrow()
    expect(() => verifyRuntimeNotices([pixi], pinned.replace('Mathew Groves', ''))).toThrow('原文不符')
    expect(() => verifyRuntimeNotices([cordis], pinned.replace('2021-present Shigma', 'Shigma'))).toThrow('原文不符')
  })
  it('拒绝未知版本和缺失的构建清单', () => {
    expect(() => verifyRuntimeNotices([{ ...pixi, version: '0.0.0' }], pinned)).toThrow('缺少')
    expect(() => verifyRuntimeNotices([], pinned)).toThrow('未报告')
  })
})
