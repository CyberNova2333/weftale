// 三个机制插槽的输出校验（附录 D Q94）：顺序必须是排列、目标必须是候选子集、事件字段合规；不合格即抛错。
import { describe, expect, it } from 'vitest'
import { readSpec } from '../../src/core/battle/runtime'
import { readEvents, readTargets, readTurnOrder, type FormulaInput, type TargetingInput, type TurnOrderInput } from '../../src/core/battle/mechanisms'

const frame = readSpec({ seed: 3, data: { hp: 5 } }).frame
const units = ['a', 'b', 'c']

describe('battle:resolve-turn-order 校验', () => {
  const input: TurnOrderInput = { frame, units }

  it('接受一组排列；不交随机状态就不推进', () => {
    expect(readTurnOrder(input, { order: ['c', 'a', 'b'] })).toEqual({ order: ['c', 'a', 'b'] })
  })

  it('拒绝缺项、重复、外来单位与空顺序', () => {
    expect(() => readTurnOrder(input, { order: ['a', 'b'] })).toThrow('单位数相同')
    expect(() => readTurnOrder(input, { order: ['a', 'a', 'b'] })).toThrow('不得重复')
    expect(() => readTurnOrder(input, { order: ['a', 'b', 'x'] })).toThrow('外来单位')
    expect(() => readTurnOrder(input, { order: [] })).toThrow('单位数相同')
  })

  it('交回的随机状态按 32 位整数校验，算法只认 mulberry32', () => {
    expect(readTurnOrder(input, { order: ['a', 'b', 'c'], random: { algorithm: 'mulberry32', state: 9 } }).random).toEqual({ algorithm: 'mulberry32', state: 9 })
    expect(() => readTurnOrder(input, { order: ['a', 'b', 'c'], random: { algorithm: 'xorshift', state: 9 } })).toThrow('mulberry32')
    expect(() => readTurnOrder(input, { order: ['a', 'b', 'c'], random: { algorithm: 'mulberry32', state: 2 ** 32 } })).toThrow('random.state')
  })
})

describe('battle:resolve-targeting 校验', () => {
  const input: TargetingInput = { frame, action: { kind: 'immediate', action: {} }, actor: 'a', candidates: ['x', 'y'] }

  it('接受候选子集，也接受空目标（由规则决定是否拒绝）', () => {
    expect(readTargets(input, { targets: ['y'] })).toEqual({ targets: ['y'] })
    expect(readTargets(input, { targets: [] })).toEqual({ targets: [] })
  })

  it('拒绝候选之外的目标与重复项', () => {
    expect(() => readTargets(input, { targets: ['z'] })).toThrow('候选之外')
    expect(() => readTargets(input, { targets: ['x', 'x'] })).toThrow('不得重复')
  })
})

describe('battle:resolve-formula 校验', () => {
  const input: FormulaInput = { frame, action: { kind: 'turn', actions: [{}] }, actor: 'a', targets: ['x'] }

  it('接受带目标、数值与标记的事件，顺序保持原样', () => {
    const out = readEvents(input, { events: [{ type: 'damage', target: 'x', amount: 12, tags: ['crit'] }, { type: 'mark' }] })
    expect(out.events.map((e) => e.type)).toEqual(['damage', 'mark'])
    expect(out.events[0]).toEqual({ type: 'damage', target: 'x', amount: 12, tags: ['crit'] })
    expect(Object.isFrozen(out.events)).toBe(true)
  })

  it('拒绝外来目标、非有限数值、空 type 与重复标记', () => {
    expect(() => readEvents(input, { events: [{ type: 'damage', target: 'y' }] })).toThrow('不在本次目标里')
    expect(() => readEvents(input, { events: [{ type: 'damage', amount: Number.NaN }] })).toThrow('有限数')
    expect(() => readEvents(input, { events: [{ type: '' }] })).toThrow('非空字符串')
    expect(() => readEvents(input, { events: [{ type: 'damage', tags: ['a', 'a'] }] })).toThrow('不得重复')
  })

  it('不交回随机状态表示这次没消耗随机数', () => {
    expect(readEvents(input, { events: [] }).random).toBeUndefined()
  })
})
