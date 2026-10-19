// 内置战斗包的状态图标（附录 D Q99、Q100）：不带字，由 tools/gen-battle-status-icons.mjs 画成 PNG 放进内置资源包 framework.battle，
// 每种增益、减益、异常与强化状态各一张（附加异常、某异常无效再按异常种类各一张），文件名与 src/core/battle/pack/effects.ts 的词表一致。
import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AILMENTS, ENHANCE_KINDS, IMMUNIZABLE, INFLICTABLE, STATS, isBuffStat, isDebuffStat } from '../../src/core/battle/pack/effects'
import { statusIcon } from '../../src/core/battle/pack/status'

describe('状态图标（Q99、Q100：不带字，内置资源包提供）', () => {
  it('19 种增益、16 种减益、14 种异常、40 种强化状态（附加异常 10 种、某异常无效 12 种另算）各有一张，名字与词表一致', () => {
    const files = readdirSync('builtin/framework.battle/assets/framework/image/battle/status').sort()
    const enhance = ENHANCE_KINDS.filter((k) => k !== 'inflict' && k !== 'immune')
    const expected = [
      ...STATS.filter(isBuffStat).map((k) => `buff-${k}.png`),
      ...STATS.filter(isDebuffStat).map((k) => `debuff-${k}.png`),
      ...AILMENTS.map((k) => `ailment-${k}.png`),
      ...enhance.map((k) => `enhance-${k}.png`),
      ...INFLICTABLE.map((a) => `enhance-inflict-${a}.png`),
      ...IMMUNIZABLE.map((a) => `enhance-immune-${a}.png`),
    ].sort()
    expect(STATS.filter(isBuffStat)).toHaveLength(19)
    expect(STATS.filter(isDebuffStat)).toHaveLength(16)
    expect(AILMENTS).toHaveLength(14)
    expect(enhance).toHaveLength(40)
    expect(files).toEqual(expected)
  })
  it('界面取图标的路径与文件名对得上', () => {
    const dir = 'assets/framework/image/battle/status/'
    expect(statusIcon({ effect: 'enhance', key: 'immune', ailment: 'poison' })).toBe(`${dir}enhance-immune-poison.png`)
    expect(statusIcon({ effect: 'enhance', key: 'counter' })).toBe(`${dir}enhance-counter.png`)
    expect(statusIcon({ effect: 'debuff', key: 'def' })).toBe(`${dir}debuff-def.png`)
  })
})
