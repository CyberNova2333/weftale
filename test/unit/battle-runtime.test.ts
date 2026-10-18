// Battle 运行载荷与状态机（附录 D Q71、Q93）：合成盘策略验证框架边界，不冒充默认玩法。
import { describe, expect, it } from 'vitest'
import { RulePipeline } from '../../src/shared/rule-pipeline'
import { nextRandom } from '../../src/shared/random'
import {
  dispatch,
  readAction,
  readSpec,
  settle,
  snapshot,
  statusOf,
  type BattleAction,
  type BattleData,
  type BattleFrame,
} from '../../src/core/battle/runtime'

/** 合成盘策略：resolve 阶段消耗一次随机数并累加进度；validate 阶段整组里出现 `reject` 就整组失败；hp 归零时给出结果。 */
function pipeline(options: { rejectWholeTurn?: boolean } = {}): RulePipeline<BattleFrame, BattleAction, BattleData> {
  const p = new RulePipeline<BattleFrame, BattleAction, BattleData>(['validate', 'resolve', 'settle'])
  p.register({
    id: 'validate-turn',
    phase: 'validate',
    run: ({ action }) => {
      if (options.rejectWholeTurn && action.kind === 'turn' && action.actions.some((one) => one.reject === true)) {
        throw new Error('整组不合法')
      }
    },
  })
  p.register({
    id: 'resolve-step',
    phase: 'resolve',
    run: ({ state, action }) => {
      const steps = action.kind === 'turn' ? action.actions : [action.action]
      const roll = nextRandom(state.random.state)
      const hp = Number(state.data.hp ?? 0) - steps.length
      return { state: { ...state, data: { ...state.data, hp }, random: { algorithm: 'mulberry32' as const, state: roll.state } } }
    },
  })
  p.register({
    id: 'settle-hp',
    phase: 'settle',
    run: ({ state }) => (Number(state.data.hp ?? 0) <= 0 ? { state: { ...state, result: { hp: state.data.hp } } } : undefined),
  })
  return p
}

describe('Battle 运行载荷', () => {
  it('种子与随机状态是 0～4294967295 的整数，缺失或越界即拒绝', () => {
    expect(() => readSpec({ data: {} })).toThrow('seed')
    expect(() => readSpec({ seed: -1, data: {} })).toThrow('seed')
    expect(() => readSpec({ seed: 1.5, data: {} })).toThrow('seed')
    expect(() => readSpec({ seed: 2 ** 32, data: {} })).toThrow('seed')
    expect(() => readSpec({ seed: 1, data: [] })).toThrow('data')
    expect(readSpec({ seed: 0, data: { hp: 3 } }).frame).toEqual({ data: { hp: 3 }, random: { algorithm: 'mulberry32', state: 0 } })
  })

  it('行动只收两种封装，整回合必须非空且逐项是对象', () => {
    expect(readAction({ kind: 'immediate', action: { a: 1 } })).toEqual({ kind: 'immediate', action: { a: 1 } })
    expect(readAction({ kind: 'turn', actions: [{ a: 1 }, { b: 2 }] })).toEqual({ kind: 'turn', actions: [{ a: 1 }, { b: 2 }] })
    expect(() => readAction({ kind: 'turn', actions: [] })).toThrow('非空')
    expect(() => readAction({ kind: 'turn', actions: [1] })).toThrow('必须是对象')
    expect(() => readAction({ kind: 'other' })).toThrow('immediate 或 turn')
  })

  it('规则报错时战斗状态、随机状态与结果都不动（原子回滚）', () => {
    const p = pipeline({ rejectWholeTurn: true })
    const before = readSpec({ seed: 7, data: { hp: 5 } })
    const action: BattleAction = { kind: 'turn', actions: [{ ok: true }, { reject: true }] }
    expect(() => dispatch(before, action, p)).toThrow('整组不合法')
    expect(before.frame).toEqual({ data: { hp: 5 }, random: { algorithm: 'mulberry32', state: 7 } })
    expect(statusOf(before)).toBe('active')
  })

  it('规则返回的随机状态越界时同样整次拒绝', () => {
    const p = new RulePipeline<BattleFrame, BattleAction, BattleData>(['validate', 'resolve', 'settle'])
    p.register({ id: 'bad', phase: 'resolve', run: ({ state }) => ({ state: { ...state, random: { algorithm: 'mulberry32' as const, state: 2 ** 32 } } }) })
    const before = readSpec({ seed: 1, data: {} })
    expect(() => dispatch(before, { kind: 'immediate', action: {} }, p)).toThrow('random.state')
    expect(statusOf(before)).toBe('active')
  })

  it('即时与整回合分派都推进一次随机状态；终局后拒绝新行动', () => {
    const p = pipeline()
    let rt = readSpec({ seed: 3, data: { hp: 3 } })
    const one = dispatch(rt, { kind: 'immediate', action: { skill: 'a' } }, p)
    expect(one.action).toEqual({ kind: 'immediate', action: { skill: 'a' } })
    expect(one.runtime.frame.data.hp).toBe(2)
    expect(one.runtime.frame.random.state).not.toBe(3)
    rt = one.runtime
    const group = dispatch(rt, { kind: 'turn', actions: [{}, {}] }, p)
    expect(group.runtime.frame.data.hp).toBe(0)
    expect(statusOf(group.runtime)).toBe('ended')
    expect(() => dispatch(group.runtime, { kind: 'immediate', action: {} }, p)).toThrow('终局')
    expect(() => settle(rt)).toThrow('尚未进入终局')
  })

  it('首次结算给出同值副本并只发一次，重复结算返回独立副本', () => {
    const p = pipeline()
    let rt = readSpec({ seed: 9, data: { hp: 1 } })
    rt = dispatch(rt, { kind: 'immediate', action: {} }, p).runtime
    expect(statusOf(rt)).toBe('ended')
    const first = settle(rt)
    expect(first.first).toBe(true)
    expect(first.result).toEqual({ hp: 0 })
    expect(Object.isFrozen(first.result)).toBe(true)
    const again = settle(first.runtime)
    expect(again.first).toBe(false)
    expect(again.result).toEqual(first.result)
    expect(again.result).not.toBe(first.result)
    expect(statusOf(again.runtime)).toBe('settled')
    expect(() => dispatch(again.runtime, { kind: 'immediate', action: {} }, p)).toThrow('已结算')
  })

  it('同初始状态与行动序列可重放；快照是独立副本', () => {
    const p = pipeline()
    const run = () => {
      let rt = readSpec({ seed: 11, data: { hp: 4 } })
      rt = dispatch(rt, { kind: 'turn', actions: [{}, {}] }, p).runtime
      rt = dispatch(rt, { kind: 'immediate', action: {} }, p).runtime
      return snapshot(rt)
    }
    const a = run()
    const b = run()
    expect(a).toEqual(b)
    expect(a).not.toBe(b)
    expect(Object.isFrozen(a)).toBe(true)
    if (a.status === 'idle') throw new Error('不应为空')
    expect(Object.isFrozen(a.frame.data)).toBe(true)
  })

  it('快照在未开始时是 idle，stop 后回到 idle 由根插件负责', () => {
    expect(snapshot(undefined)).toEqual({ status: 'idle' })
    expect(Object.isFrozen(snapshot(undefined))).toBe(true)
  })
})
