// 已形成 binary32 值的整数化与 HP 应用；预期值为独立整数边界，不调用待测函数生成。
import { describe, expect, it } from 'vitest'
import { roundAndApplyDamage } from '../../src/core/battle/pack/damage-stages'

function value(bits: number): number {
  const bytes = new DataView(new ArrayBuffer(4))
  bytes.setUint32(0, bits, true)
  return bytes.getFloat32(0, true)
}

const cases = [
  [0x00000000, 17, 0, 0, 17],
  [0x80000000, 17, 0, 0, 17],
  [0x00000001, 17, 0, 0, 17],
  [0x007fffff, 17, 0, 0, 17],
  [0x00800000, 17, 0, 0, 17],
  [0x3effffff, 17, 0, 0, 17],
  [0x3f000000, 17, 1, 1, 16],
  [0x3f000001, 17, 1, 1, 16],
  [0x3fbfffff, 17, 1, 1, 16],
  [0x3fc00000, 17, 2, 2, 15],
  [0x3fc00001, 17, 2, 2, 15],
  [0x43883fff, 273, 272, 272, 1],
  [0x43884000, 273, 273, 273, 0],
  [0x43884001, 273, 273, 273, 0],
  [0x43884000, 107, 273, 107, 0],
  [0x43884000, 0, 273, 0, 0],
  [0x4affffff, 0x7fffffff, 8388608, 8388608, 2139095039],
  [0x4b000001, 0x7fffffff, 8388609, 8388609, 2139095038],
  [0x4b7fffff, 0x7fffffff, 16777215, 16777215, 2130706432],
  [0x4b800000, 0x7fffffff, 16777216, 16777216, 2130706431],
  [0x4effffff, 0x7fffffff, 2147483520, 2147483520, 127],
] as const

describe('伤害整数化与直接 HP 子链', () => {
  it.each(cases)('位模式 %i 与 HP %i 产生独立边界预期', (bits, hp, requested, applied, hpAfter) => {
    expect(roundAndApplyDamage(value(bits), hp)).toEqual({ requested, applied, hpAfter })
  })

  it('不把任意双精度输入悄悄近似成单精度', () => {
    for (const damage of [0.1, 0.5 - Number.EPSILON, 272.5 + Number.EPSILON * 512, 2 ** 24 + 1]) {
      expect(() => roundAndApplyDamage(damage, 1000)).toThrow('binary32')
    }
  })

  it('负值、非有限值与超过 int32 的请求值明确拒绝', () => {
    for (const damage of [-value(1), -1, NaN, Infinity, -Infinity, value(0x4f000000), value(0x7f7fffff)]) {
      expect(() => roundAndApplyDamage(damage, 1000)).toThrow()
    }
  })

  it('HP 必须在非负 int32 整数域内', () => {
    for (const hp of [-1, 0.5, NaN, Infinity, 0x80000000]) {
      expect(() => roundAndApplyDamage(1, hp)).toThrow('HP')
    }
  })

  it('整数零输出规范为正零', () => {
    const result = roundAndApplyDamage(-0, -0)
    expect(result).toEqual({ requested: 0, applied: 0, hpAfter: 0 })
    for (const number of Object.values(result)) expect(Object.is(number, -0)).toBe(false)
  })
})
