// 伤害实现的同步提交边界：真实 ImplSlot 变更、输入隔离和随机交接（Q119）。
import { describe, expect, it } from 'vitest'
import { ImplSlot } from '../../src/shared/slots'
import { createDamageResolver, readDamageOutput, type DamagePipeline } from '../../src/core/battle/damage'
import type { FormulaInput, FormulaOutput } from '../../src/core/battle/mechanisms'
import { ENCOUNTER, lookup } from '../helpers/battle-pack'
import { setupState, unitOf, type PackState } from '../../src/core/battle/pack/state'
import { resolveAttack, type Attack } from '../../src/core/battle/pack/strike'
import { defaultFormula } from '../../src/core/battle/pack/defaults'
import type { Engine, Slots } from '../../src/core/battle/pack/engine'
import { searchAi } from '../../src/core/battle/pack/ai'

const input = (): FormulaInput => ({ frame: { data: { hp: 10 }, random: { algorithm: 'mulberry32', state: 7 } }, action: { kind: 'immediate', action: {} }, actor: 'a', targets: ['b'] })
const output = (amount = 3): FormulaOutput => ({ events: [{ type: 'damage', target: 'b', amount }] })
function setup(impl: DamagePipeline = { resolve: () => output() }, hook?: (i: FormulaInput, next: (i: FormulaInput) => FormulaOutput) => unknown) {
  let resolver: ReturnType<typeof createDamageResolver> | undefined
  const slot = new ImplSlot<DamagePipeline>({ name: 'battle:damage-pipeline@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' }, () => undefined, () => resolver?.changed())
  resolver = createDamageResolver(() => slot.current(), hook ?? ((i, next) => next(i)))
  slot.registerBuiltin('builtin', impl)
  slot.registerBuiltin('other', { resolve: () => output(8) })
  return { slot, resolver }
}

describe('伤害实现提交边界', () => {
  it('内置实现与原公式路径在各类攻击、多格、屏障及真实／期望模式下保持一致', () => {
    const kinds = new Set<string>()
    const t = setup({ resolve: (i) => {
      kinds.add((i.frame.data as unknown as PackState).current!.kind)
      return defaultFormula(i, i.expected)
    } })
    const slots: Slots = { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) }
    for (const expected of [false, true]) for (const kind of ['gather', 'pierce', 'build', 'finisher', 'avatar'] as const) {
      const original = setupState({ ...ENCOUNTER, enemies: [{ unit: 'test:slime', cell: 4, cells: [1, 4, 5] }] }, lookup())
      original.units = original.units.map(unit => ({ ...unit, hp: 1_000_000, maxHp: 1_000_000 }))
      unitOf(original, 'e0')!.statuses.push({ effect: 'enhance', key: 'counter', value: 0.5, chance: 1, by: 'enemy', expires: 99 }, { effect: 'enhance', key: 'barrier', value: 100, by: 'enemy', expires: 99 })
      unitOf(original, 'a1')!.statuses.push({ effect: 'enhance', key: 'chase', value: 0.5, chance: 1, by: 'ally', expires: 99 })
      const engine = (custom: boolean): Engine => ({ state: structuredClone(original), random: 7, expected, slots: custom ? { ...slots, damage: t.resolver.resolve } : slots, ai: (i, f) => f(i), defaultAi: searchAi })
      const base = engine(false), selected = engine(true)
      const attack = (e: Engine): Attack => ({ actor: unitOf(e.state, 'a0')!, kind, direction: 'column', target: 'e0', targetCell: 4, position: 0, combo: 0, chain: -1, relayDamage: 0, leadGather: false })
      resolveAttack(base, attack(base))
      t.resolver.dispatch(() => resolveAttack(selected, attack(selected)))
      expect(selected.state).toEqual(base.state)
      expect(selected.random).toBe(base.random)
      if (expected) {
        expect(selected.state.log.some(e => e.t === 'formula')).toBe(false)
        expect(selected.random).toBe(7)
      } else {
        expect(selected.state.log.some(e => e.t === 'formula')).toBe(true)
      }
    }
    expect([...kinds].sort()).toEqual(['avatar', 'build', 'chase', 'counter', 'finisher', 'gather', 'pierce'])
  })
  it('同一次提交固定选择；无关登记不打断；下一次提交重新读取选择', () => {
    const t = setup()
    t.resolver.dispatch(() => {
      expect(t.resolver.resolve(input(), false)).toMatchObject({ source: { kind: 'implementation', name: 'builtin' } })
      t.slot.registerBuiltin('unused', { resolve: () => output(12) })
      expect(t.resolver.resolve(input(), true).output).toEqual(output())
    })
    t.slot.select('other')
    expect(t.resolver.dispatch(() => t.resolver.resolve(input(), false).output)).toEqual(output(8))
    expect(() => t.resolver.resolve(input(), false)).toThrow('提交期间')
  })

  it('检测切走又切回、首次计算之后至最终提交之前的切换；失败不泄漏旧提交引用', () => {
    const t = setup()
    expect(() => t.resolver.dispatch(() => {
      t.resolver.resolve(input(), false)
      t.slot.select('other')
      t.slot.select('builtin')
    })).toThrow('发生变更')
    expect(t.resolver.dispatch(() => t.resolver.resolve(input(), false).output)).toEqual(output())
    expect(() => t.resolver.dispatch(() => t.resolver.dispatch(() => undefined))).toThrow('重入')
  })

  it('实现本身和返回值读取期间的变更都拒绝', () => {
    const t = setup({ resolve: () => {
      t.slot.select('other')
      t.slot.select('builtin')
      return output()
    } })
    expect(() => t.resolver.dispatch(() => t.resolver.resolve(input(), false))).toThrow('发生变更')
    const u = setup({ resolve: () => ({ get events() { u.slot.select('other'); return [] } }) })
    expect(() => u.resolver.dispatch(() => u.resolver.resolve(input(), false))).toThrow('发生变更')
  })

  it('实现收到深冻结副本和调用方的模式；保留原目标并复制输出', () => {
    const original = input()
    const returned = { events: [{ type: 'damage', target: 'b', amount: 3 }] }
    const t = setup({ resolve: (i) => {
      expect(i.expected).toBe(true)
      expect(i.frame.data.hp).toBe(20)
      expect(Object.isFrozen(i.frame.data)).toBe(true)
      expect(Object.isFrozen(i.targets)).toBe(true)
      return returned
    } }, (i, next) => { (i.frame.data as { hp: number }).hp = 20; return next(i) })
    const result = t.resolver.dispatch(() => t.resolver.resolve(original, true))
    returned.events[0]!.amount = 99
    expect(result.output).toEqual(output())
    expect(original.frame.data.hp).toBe(10)
    const bad = setup({ resolve: (i) => ({ events: [{ type: 'damage', target: i.targets[0], amount: 1 }] }) }, (i, next) => next({ ...i, targets: ['outside'] }))
    expect(() => bad.resolver.dispatch(() => bad.resolver.resolve(input(), false))).toThrow('不在本次目标')
  })

  it('replace 完全接管；坏实现与推演随机不能被 after 修补', () => {
    const replaced = setup({ resolve: () => { throw new Error('不应执行') } }, () => output(9))
    expect(replaced.resolver.dispatch(() => replaced.resolver.resolve(input(), false))).toEqual({ output: output(9), source: { kind: 'replace' } })
    const bad = setup({ resolve: () => ({ events: [], random: { algorithm: 'mulberry32', state: 7 } }) }, (i, next) => { next(i); return output() })
    expect(() => bad.resolver.dispatch(() => bad.resolver.resolve(input(), true))).toThrow('不得交回随机')
    const after = setup(undefined, (i, next) => ({ ...next(i), random: i.frame.random }))
    expect(() => after.resolver.dispatch(() => after.resolver.resolve(input(), true))).toThrow('不得交回随机')
    expect(after.resolver.dispatch(() => after.resolver.resolve(input(), false).output.random?.state)).toBe(7)
  })

  it('缺方法、抛错与异步返回明确失败；空事件合法', () => {
    for (const impl of [{}, { resolve: () => Promise.resolve(output()) }, { resolve: () => { throw new Error('主动失败') } }]) {
      const t = setup(impl as unknown as DamagePipeline)
      expect(() => t.resolver.dispatch(() => t.resolver.resolve(input(), false))).toThrow()
    }
    expect(readDamageOutput(input(), { events: [] }, true)).toEqual({ events: [] })
  })

  it('非法事件、空洞、不可克隆或嵌套异步值拒绝；通用有限数与事件次序保持', () => {
    const bad = [
      { events: Array(1) }, { events: [{ type: 'damage', tags: Array(1) }] },
      { events: [{ type: 'damage', target: 'outside', amount: 1 }] },
      { events: [{ type: 'damage', amount: Infinity }] }, { events: [{ type: 'damage', tags: ['a', 'a'] }] },
      { events: [], random: { algorithm: 'mulberry32', state: -1 } }, { events: [], extra: () => {} },
      { events: [], extra: Promise.resolve(1) },
    ]
    for (const value of bad) expect(() => readDamageOutput(input(), value, false)).toThrow()
    expect(() => readDamageOutput(input(), { events: [], random: undefined }, true)).toThrow('不得交回随机')
    const events = [{ type: 'note' }, { type: 'damage', target: 'b', amount: -1.5 }, { type: 'damage', target: 'b', amount: 2.7 }]
    expect(readDamageOutput(input(), { events }, false).events).toEqual(events)
  })
})
