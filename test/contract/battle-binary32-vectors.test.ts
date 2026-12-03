// 同一组原创数值向量在 Node、网页与真实原生 WebView 中逐步核对。
import { describe, expect, it } from 'vitest'
import { calculateBinary32Basic } from '../../src/core/battle/pack/binary32-scalar'
import { BINARY32_VECTORS } from '../helpers/binary32-vectors'

const hex32 = (value: number) => {
  const view = new DataView(new ArrayBuffer(4))
  view.setFloat32(0, value, true)
  return '0x' + view.getUint32(0, true).toString(16).padStart(8, '0')
}

describe('单精度基础伤害的独立固定向量', () => {
  it.each(BINARY32_VECTORS)('$id：逐步位模式、分支、取样数、请求量与 HP', row => {
    const input = row.input
    const trace = calculateBinary32Basic({
      atk: input.atk, def: input.def, hp: row.hpBefore, defDivisor: input.defDivisor,
      baseMin: input.baseMin, theoreticalMin: input.baseMin / 2, max: input.max,
      variance: [input.lo, input.hi], cardCoefficient: input.gatherCoefficient,
    }, row.mode === 'expected' ? [0x8000_0000, 0x8000_0000] : row.words.map(word => Number(word)))
    const first = trace.samples[0]!
    const second = trace.samples[1]
    const stages: Record<string, number | null> = {
      atk32: trace.atk32, def32: trace.def32, defMultiplier: trace.defMultiplier,
      penalty: trace.penalty, raw: trace.raw, baseMin32: input.baseMin, base: trace.base,
      max32: input.max, lower: trace.lower, radius: trace.r, gather32: trace.cardCoefficient32,
      width: trace.width, onePlusRadius: trace.upper,
      word32: first.word32, unit: first.unit, draw: first.draw, factor: first.factor,
      varied: trace.varied, ordinary: trace.ordinary,
      secondWord32: second?.word32 ?? null, secondUnit: second?.unit ?? null,
      secondDraw: second?.draw ?? null, secondFactor: second?.factor ?? null,
      replacement: trace.branch === 'low-tail' ? trace.damage : null, result: trace.damage,
    }
    for (const [stage, expected] of Object.entries(row.expected.stages)) {
      const actual = stages[stage]
      if (expected === null) expect(actual, stage).toBeNull()
      else {
        expect(typeof actual, stage).toBe('number')
        expect(hex32(actual as number), stage).toBe(expected)
      }
    }
    expect(trace.branch).toBe(row.expected.branch)
    expect(trace.sampleCount).toBe(row.expected.samplesEvaluated)
    expect(trace.samples).toHaveLength(row.expected.samplesEvaluated)
    expect(trace.requested).toBe(row.expected.integer)
    expect(trace.applied).toBe(row.expected.appliedHP)
    expect(trace.hpAfter).toBe(row.expected.hpAfter)
  })
})
