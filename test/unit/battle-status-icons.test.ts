// 内置战斗包的状态图标（附录 D Q99）：不带字，由 tools/gen-battle-status-icons.mjs 画成 PNG 放进内置资源包 framework.battle，
// 每种增益、减益与异常各一张，文件名 <effect>-<key>.png 与 src/core/battle/pack/effects.ts 的词表一致。
import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AILMENTS, STATS, isBuffStat, isDebuffStat } from '../../src/core/battle/pack/effects'

describe('状态图标（Q99：不带字，内置资源包提供）', () => {
  it('19 种增益、16 种减益、14 种异常各有一张，名字与词表一致', () => {
    const files = readdirSync('builtin/framework.battle/assets/framework/image/battle/status').sort()
    const expected = [
      ...STATS.filter(isBuffStat).map((k) => `buff-${k}.png`),
      ...STATS.filter(isDebuffStat).map((k) => `debuff-${k}.png`),
      ...AILMENTS.map((k) => `ailment-${k}.png`),
    ].sort()
    expect(STATS.filter(isBuffStat)).toHaveLength(19)
    expect(STATS.filter(isDebuffStat)).toHaveLength(16)
    expect(AILMENTS).toHaveLength(14)
    expect(files).toEqual(expected)
  })
})
