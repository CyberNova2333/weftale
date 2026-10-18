import { describe, expect, it } from 'vitest'
import { nextRandom } from '../../src/shared/random'
import { nextRandom as scriptRandom } from '../../src/core/scriptplay/vm'

function sequence(seed: number, length: number) {
  let state = seed
  return Array.from({ length }, () => {
    const result = nextRandom(state)
    state = result.state
    return result
  })
}

describe('可恢复的 mulberry32 随机状态', () => {
  it.each([
    {
      seed: 0,
      states: [1831565813, 3663131626, 1199730143, 3031295956],
      values: [1144304738, 1416247, 958946056, 627933444],
    },
    {
      seed: 1,
      states: [1831565814, 3663131627, 1199730144, 3031295957],
      values: [2693262067, 11749833, 2265367787, 4213581821],
    },
    {
      seed: 0xffffffff,
      states: [1831565812, 3663131625, 1199730142, 3031295955],
      values: [3850105811, 813802916, 3073704848, 4054706436],
    },
  ])('种子 $seed 保持已有 ScriptPlay 序列与无符号回绕', ({ seed, states, values }) => {
    const results = sequence(seed, states.length)
    expect(results.map((result) => result.state)).toEqual(states)
    expect(results.map((result) => result.value * 4294967296)).toEqual(values)
  })

  it('序列化当前状态后可从同一抽取位置恢复', () => {
    const uninterrupted = sequence(42, 12)
    const restored = JSON.parse(JSON.stringify({ state: uninterrupted[4]!.state })) as { state: number }
    expect(sequence(restored.state, 7)).toEqual(uninterrupted.slice(5))
    expect(sequence(restored.state, 7)).toEqual(uninterrupted.slice(5))
  })

  it('交错使用不同状态不会共享或消耗隐式随机流', () => {
    const first = nextRandom(1)
    sequence(0xffffffff, 100)
    const repeated = nextRandom(1)
    expect(repeated).toEqual(first)
    expect(repeated).not.toBe(first)
    expect(nextRandom(first.state)).toEqual(sequence(1, 2)[1])
  })

  it('ScriptPlay 保留原有导出并使用共享实现', () => {
    expect(scriptRandom).toBe(nextRandom)
  })
})
