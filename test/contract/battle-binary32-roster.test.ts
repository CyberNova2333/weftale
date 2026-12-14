// 多单位编成仍按每击一个核心格计算；数据与参考值均为原创最小夹具。
import { describe, expect, it } from 'vitest'
import { binary32Basic } from '../../src/core/battle/pack/binary32-basic'
import { basicDamageInput } from '../helpers/binary32-basic'
import type { Ruleset } from '../../src/core/battle/pack/data'

type Fixture = ReturnType<typeof basicDamageInput>
function bind(t: Fixture, actor: string, target: string) {
  const unit = t.state.units.find(u => u.id === target)!
  Object.assign(t.input, { actor, targets: [target] })
  Object.assign(t.state.current!, {
    actor, target, targetCell: undefined, hitCells: { [target]: [unit.cell] },
    rolls: { targets: { [target]: { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 } }, linear: {} },
  })
}
function rosterInput(allies = 2, enemies = 3): Fixture {
  const t = basicDamageInput()
  const [a, e] = t.state.units
  t.state.units = [
    ...Array.from({ length: allies }, (_, index) => ({ ...structuredClone(a!), id: `ally-${index}`, cell: index, cells: [index], atk: 201 + index * 100, def: 11 + index * 10 })),
    ...Array.from({ length: enemies }, (_, index) => ({ ...structuredClone(e!), id: `enemy-${index}`, cell: index, cells: [index], atk: 81 + index * 20, def: 1 + index * 20 })),
  ]
  bind(t, `ally-${allies - 1}`, `enemy-${enemies - 1}`)
  return t
}

describe('单精度基础伤害的完整编成域', () => {
  it.each([
    { allies: 1, enemies: 1, amount: 201 }, { allies: 2, enemies: 3, amount: 281 },
    { allies: 3, enemies: 2, amount: 391 }, { allies: 5, enemies: 9, amount: 521 },
  ])('$allies 对 $enemies 可用，异侧同格合法且不要求运行时 ID 前缀', row => {
    const t = rosterInput(row.allies, row.enemies)
    const before = structuredClone(t.input)
    expect(binary32Basic.resolve(t.input)).toEqual({
      events: [{ type: 'damage', target: `enemy-${row.enemies - 1}`, amount: row.amount }],
      random: { algorithm: 'mulberry32', state: 1831565830 },
    })
    expect(t.input).toEqual(before)
  })

  it('数组重排不改变非首攻击方与目标的数值绑定，敌方出手也按实际身份', () => {
    const t = rosterInput()
    const before = binary32Basic.resolve(t.input)
    t.state.units.reverse()
    expect(binary32Basic.resolve(t.input)).toEqual(before)
    bind(t, 'enemy-2', 'ally-1')
    expect(binary32Basic.resolve(t.input).events).toEqual([{ type: 'damage', target: 'ally-1', amount: 111 }])
  })

  it('合法的倒下保留成员和自然 MP／接力槽不会使编成失效', () => {
    const t = rosterInput()
    t.state.units[0]!.hp = 0
    for (const unit of t.state.units) {
      unit.mp10 = unit.mpCap10
      unit.gauge = t.state.ruleset.relayGauge
    }
    expect(binary32Basic.resolve(t.input).events).toEqual([{ type: 'damage', target: 'enemy-2', amount: 281 }])
  })

  const invalid: Array<[string, (t: Fixture) => void]> = [
    ['没有我方', t => { t.state.units = t.state.units.filter(u => u.side === 'enemy') }],
    ['没有敌方', t => { t.state.units = t.state.units.filter(u => u.side === 'ally') }],
    ['六名我方', t => { for (let index = 2; index < 6; index++) t.state.units.push({ ...structuredClone(t.state.units[0]!), id: `ally-${index}`, cell: index, cells: [index] }) }],
    ['超过十四名成员', t => { while (t.state.units.length <= 14) t.state.units.push(structuredClone(t.state.units[0]!)) }],
    ['十名敌方无法占据九个互斥核心格', t => { for (let index = 3; index < 10; index++) t.state.units.push({ ...structuredClone(t.state.units[2]!), id: `enemy-${index}`, cell: index % 9, cells: [index % 9] }) }],
    ['跨侧重复身份', t => Object.assign(t.state.units[2]!, { id: 'ally-0' })],
    ['空身份', t => Object.assign(t.state.units[0]!, { id: '' })],
    ['同侧核心格重叠', t => Object.assign(t.state.units[0]!, { cell: 1, cells: [1] })],
    ['核心格之外', t => Object.assign(t.state.units[0]!, { cell: 9, cells: [9] })],
    ['稀疏成员列表', t => { Reflect.deleteProperty(t.state.units, 0) }],
    ['未知攻击方', t => Object.assign(t.input, { actor: 'missing' })],
    ['当前攻击方不一致', t => Object.assign(t.state.current!, { actor: 'ally-0' })],
    ['未知目标', t => Object.assign(t.input, { targets: ['missing'] })],
    ['同侧目标', t => bind(t, 'ally-1', 'ally-0')],
    ['多个不同目标', t => Object.assign(t.input, { targets: ['enemy-1', 'enemy-2'] })],
    ['当前目标不是实际目标', t => Object.assign(t.state.current!, { target: 'enemy-0' })],
    ['额外命中记录', t => Object.assign(t.state.current!.hitCells!, { 'enemy-0': [0] })],
    ['额外判定记录', t => Object.assign(t.state.current!.rolls!.targets, { 'enemy-0': { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 } })],
    ['旁观成员卡型域外', t => Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'slash' })],
    ['旁观成员具有效果', t => Object.assign(t.state.units[2]!, { statuses: [{}] })],
    ['旁观成员为多格', t => Object.assign(t.state.units[2]!, { cells: [0, 5] })],
    ['倒下成员非法攻防', t => Object.assign(t.state.units[0]!, { hp: 0, atk: 1.5 })],
    ['倒下成员仍计入占位', t => Object.assign(t.state.units[0]!, { hp: 0, cell: 1, cells: [1] })],
  ]
  it.each(invalid)('明确拒绝完整列表或绑定错误：%s', (_name, mutate) => {
    const t = rosterInput()
    mutate(t)
    expect(() => binary32Basic.resolve(t.input)).toThrow('binary32-basic')
  })

  it.each([false, true])('空目标模式 %s 不要求命中或判定，也不返回随机状态', expected => {
    const t = rosterInput()
    Object.assign(t.input, { expected, targets: [] })
    Object.assign(t.state.current!, { target: 'unused' })
    Reflect.deleteProperty(t.state.current!, 'hitCells')
    Reflect.deleteProperty(t.state.current!, 'rolls')
    const before = structuredClone(t.input)
    expect(binary32Basic.resolve(t.input)).toEqual({ events: [] })
    expect(t.input).toEqual(before)
    t.state.units[0]!.hp = -1
    expect(() => binary32Basic.resolve(t.input)).toThrow('binary32-basic')
  })

  const badParameters: Array<[string, (r: Ruleset) => void]> = [
    ['除数为零', r => Object.assign(r.damage, { defDivisor: 0 })],
    ['除数超界', r => Object.assign(r.damage, { defDivisor: 1001 })],
    ['非有限除数', r => Object.assign(r.damage, { defDivisor: Infinity })],
    ['基础下限为零', r => Object.assign(r.damage, { baseMin: 0 })],
    ['基础下限不为精确单精度整数', r => Object.assign(r.damage, { baseMin: 16777217 })],
    ['上限低于下限', r => Object.assign(r.damage, { max: 63 })],
    ['上限越过单精度 int32', r => Object.assign(r.damage, { max: 2147483647 })],
    ['非有限上限', r => Object.assign(r.damage, { max: NaN })],
    ['理论下限不一致', r => Object.assign(r.damage, { theoreticalMin: 31 })],
    ['伪对称浮动区间', r => Object.assign(r.damage, { variance: [0.9, 1.1] })],
    ['浮动区间越界', r => Object.assign(r.damage, { variance: [-1, 3] })],
    ['稀疏浮动区间', r => Object.assign(r.damage, { variance: new Array(2) })],
    ...[0, 1, 2, 3].map(index => [`第 ${index} 项聚能系数非法`, (r: Ruleset) => {
      const gather = [...r.cardBase.gather]; gather[index] = NaN
      Object.assign(r.cardBase, { gather })
    }] as [string, (r: Ruleset) => void]),
    ['稀疏聚能表', r => { const gather = new Array(4); gather[0] = 1; Object.assign(r.cardBase, { gather }) }],
  ]
  it.each(badParameters)('空与非空目标使用相同参数约束：%s', (_name, mutate) => {
    for (const empty of [false, true]) {
      const t = rosterInput()
      mutate(t.state.ruleset)
      if (empty) Object.assign(t.input, { targets: [] })
      expect(() => binary32Basic.resolve(t.input)).toThrow('binary32-basic')
    }
  })
})
