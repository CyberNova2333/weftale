// 三个机制插槽的输出校验（附录 D Q94）：顺序必须是排列、目标必须是候选子集、事件字段合规；不合格即抛错。
import { describe, expect, it } from 'vitest'
import { MechanismSlot } from '../../src/shared/slots'
import { RulePipeline } from '../../src/shared/rule-pipeline'
import { nextRandom } from '../../src/shared/random'
import { dispatch, readSpec, statusOf, type BattleAction, type BattleData, type BattleFrame } from '../../src/core/battle/runtime'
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

  it('输入的可行动单位须非空、无重复：空输入不能让空顺序蒙混过关', () => {
    expect(() => readTurnOrder({ frame, units: [] }, { order: [] })).toThrow('须非空')
    expect(() => readTurnOrder({ frame, units: ['a', 'a'] }, { order: ['a', 'a'] })).toThrow('TurnOrderInput.units 不得重复')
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

// Q94 的验收：合成盘策略的规则项依次调三个插槽、整份校验输出、按顺序消费事件；任何一处不合格都整次回滚（Q93 原子提交）。
describe('盘策略规则项经三个插槽推进一次行动', () => {
  type Hp = Record<string, number>
  const slot = <I, O>(name: string) => new MechanismSlot<I, O>({ name, policy: 'trusted' }, () => undefined)
  const turnOrder = slot<TurnOrderInput, unknown>('battle:resolve-turn-order')
  const targeting = slot<TargetingInput, unknown>('battle:resolve-targeting')
  const formula = slot<FormulaInput, unknown>('battle:resolve-formula')
  interface Impls {
    order?: (input: TurnOrderInput) => unknown
    targets?: (input: TargetingInput) => unknown
    events?: (input: FormulaInput) => unknown
  }
  const seen: FormulaInput[] = []

  /** 我方 a、b 依次攻击敌方 e；公式默认打两下（同一目标按顺序叠加），消耗一次随机数并交回新状态。 */
  function policy(impls: Impls = {}): RulePipeline<BattleFrame, BattleAction, BattleData> {
    const p = new RulePipeline<BattleFrame, BattleAction, BattleData>(['validate', 'resolve', 'settle'])
    p.register({
      id: 'resolve-round',
      phase: 'resolve',
      run: ({ state, action }) => {
        let random = state.random
        const hp: Hp = { ...(state.data.hp as Hp) }
        const now = (): BattleFrame => ({ ...state, data: { ...state.data, hp: { ...hp } }, random })
        const orderIn: TurnOrderInput = { frame: now(), units: ['a', 'b'] }
        const order = readTurnOrder(orderIn, turnOrder.run(orderIn, impls.order ?? ((i) => ({ order: [...i.units] }))))
        if (order.random) random = order.random
        for (const actor of order.order) {
          const targetIn: TargetingInput = { frame: now(), action, actor, candidates: Object.keys(hp).filter((id) => id.startsWith('e') && hp[id]! > 0) }
          const chosen = readTargets(targetIn, targeting.run(targetIn, impls.targets ?? ((i) => ({ targets: i.candidates.slice(0, 1) }))))
          // 空目标由规则项决定：这条合成规则整次拒绝
          if (chosen.targets.length === 0) throw new Error(`${actor} 没有合法目标`)
          const formulaIn: FormulaInput = { frame: now(), action, actor, targets: chosen.targets }
          seen.push(formulaIn)
          const out = readEvents(formulaIn, formula.run(formulaIn, impls.events ?? ((i) => {
            const roll = nextRandom(i.frame.random.state)
            const t = i.targets[0]!
            return { events: [{ type: 'damage', target: t, amount: 1 }, { type: 'damage', target: t, amount: 2 }], random: { algorithm: 'mulberry32', state: roll.state } }
          })))
          if (out.random) random = out.random
          for (const event of out.events) if (event.type === 'damage' && event.target) hp[event.target] = hp[event.target]! - (event.amount ?? 0)
        }
        return { state: { ...state, data: { ...state.data, hp }, random } }
      },
    })
    return p
  }
  const start = () => readSpec({ seed: 42, data: { hp: { a: 5, b: 5, e: 10 } } })
  const untouched = { data: { hp: { a: 5, b: 5, e: 10 } }, random: { algorithm: 'mulberry32', state: 42 } }

  it('事件按出现顺序叠加到同一目标；调用前的状态不被改写', () => {
    seen.length = 0
    const before = start()
    const next = dispatch(before, { kind: 'immediate', action: { skill: 'hit' } }, policy())
    expect(next.runtime.frame.data.hp).toEqual({ a: 5, b: 5, e: 4 })
    expect(before.frame).toEqual(untouched)
    expect(seen).toHaveLength(2)
    expect(Object.isFrozen(before.frame)).toBe(true)
  })

  it('交回随机状态即推进一次，没交回就不动', () => {
    const advanced = dispatch(start(), { kind: 'immediate', action: {} }, policy()).runtime.frame.random.state
    expect(advanced).toBe(nextRandom(nextRandom(42).state).state)
    const still = dispatch(start(), { kind: 'immediate', action: {} }, policy({ events: (i) => ({ events: [{ type: 'damage', target: i.targets[0], amount: 1 }] }) })).runtime
    expect(still.frame.random.state).toBe(42)
    expect(still.frame.data.hp).toEqual({ a: 5, b: 5, e: 8 })
  })

  it('顺序里混进外来标识：整次回滚', () => {
    const before = start()
    expect(() => dispatch(before, { kind: 'immediate', action: {} }, policy({ order: () => ({ order: ['a', 'z'] }) }))).toThrow('外来单位')
    expect(before.frame).toEqual(untouched)
    expect(statusOf(before)).toBe('active')
  })

  it('目标为空由规则项拒绝、候选之外的目标与外来事件目标都整次回滚', () => {
    const before = start()
    expect(() => dispatch(before, { kind: 'immediate', action: {} }, policy({ targets: () => ({ targets: [] }) }))).toThrow('没有合法目标')
    expect(() => dispatch(before, { kind: 'immediate', action: {} }, policy({ targets: () => ({ targets: ['b'] }) }))).toThrow('候选之外')
    expect(() => dispatch(before, { kind: 'immediate', action: {} }, policy({ events: () => ({ events: [{ type: 'damage', target: 'a', amount: 3 }] }) }))).toThrow('不在本次目标里')
    expect(before.frame).toEqual(untouched)
  })
})
