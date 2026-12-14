// 原创标量边界及受限适配器拒绝域；期望常量独立给出，不由被测函数反算。
import { describe, expect, it } from 'vitest'
import { calculateBinary32Basic, type Binary32ScalarInput } from '../../src/core/battle/pack/binary32-scalar'
import { binary32Basic } from '../../src/core/battle/pack/binary32-basic'
import { basicDamageInput } from '../helpers/binary32-basic'

const base: Binary32ScalarInput = {
  atk: 273, def: 1, hp: 107, defDivisor: 2, baseMin: 64, theoreticalMin: 32,
  max: 4096, variance: [1, 1], cardCoefficient: 1,
}
const bits = (number: number) => {
  const view = new DataView(new ArrayBuffer(4))
  view.setFloat32(0, number, true)
  return view.getUint32(0, true)
}
const fromBits = (word: number) => {
  const view = new DataView(new ArrayBuffer(4))
  view.setUint32(0, word, true)
  return view.getFloat32(0, true)
}

describe('单精度基础伤害的分步计算', () => {
  it('分开记录请求伤害、实际扣血和各个浮点阶段', () => {
    const trace = calculateBinary32Basic(base, [0])
    expect(trace).toMatchObject({
      atk32: 273, def32: 1, defMultiplier: 0.5, penalty: 0.5, raw: 272.5,
      base: 272.5, lower: 32, r: 0, width: 0, upper: 1,
      varied: 272.5, ordinary: 272.5, damage: 272.5, branch: 'ordinary', sampleCount: 1,
      requested: 273, applied: 107, hpAfter: 0,
    })
    expect(trace.samples).toEqual([{ word: 0, word32: 0, unit: 0, draw: 0, factor: 1 }])
  })

  it('负 raw 先由基础下限提升，不提前把合法攻防输入拒绝', () => {
    const trace = calculateBinary32Basic({ ...base, atk: 0, def: 100 }, [0])
    expect(trace).toMatchObject({ raw: -50, base: 64, ordinary: 64, requested: 64, applied: 64, hpAfter: 43 })
  })

  it.each([
    { coefficient: fromBits(0x3dff_ffff), branch: 'low-tail', sampleCount: 2 },
    { coefficient: 0.125, branch: 'ordinary', sampleCount: 1 },
    { coefficient: fromBits(0x3e00_0001), branch: 'ordinary', sampleCount: 1 },
  ])('低尾阈值相邻单精度值：$coefficient', row => {
    const trace = calculateBinary32Basic({ ...base, atk: 256, def: 0, cardCoefficient: row.coefficient }, [0, 0])
    expect(trace.branch).toBe(row.branch)
    expect(trace.sampleCount).toBe(row.sampleCount)
    expect(trace.requested).toBe(32)
    expect(trace.samples).toHaveLength(row.sampleCount)
  })

  it('先走上限截断；恰好上限不标记为截断分支', () => {
    const capped = calculateBinary32Basic({ ...base, atk: 1000, def: 0, max: 128 }, [0])
    expect(capped).toMatchObject({ ordinary: 1000, damage: 128, branch: 'cap', sampleCount: 1, requested: 128 })
    const equal = calculateBinary32Basic({ ...base, atk: 128, def: 0, max: 128 }, [0])
    expect(equal).toMatchObject({ damage: 128, branch: 'ordinary', sampleCount: 1 })
  })

  it('低尾仅一次替换整个结果，第二次仍可为零', () => {
    const trace = calculateBinary32Basic({ ...base, atk: 256, def: 0, variance: [0, 2], cardCoefficient: 0.0625 }, [0xffff_ffff, 0xffff_ffff])
    expect(trace).toMatchObject({ ordinary: 0, branch: 'low-tail', sampleCount: 2, damage: 0, requested: 0, applied: 0, hpAfter: 107 })
    expect(trace.samples.map(s => s.factor)).toEqual([0, 0])
  })

  it('uint32 最高段先量化为 binary32，可形成归一化端点 1', () => {
    const below = calculateBinary32Basic({ ...base, variance: [0.75, 1.25] }, [0xffff_ff7f])
    const edge = calculateBinary32Basic({ ...base, variance: [0.75, 1.25] }, [0xffff_ff80])
    const highest = calculateBinary32Basic({ ...base, variance: [0.75, 1.25] }, [0xffff_ffff])
    expect(bits(below.samples[0]!.unit)).toBe(0x3f7f_ffff)
    expect(edge.samples[0]).toMatchObject({ word32: 4294967296, unit: 1, draw: 0.5, factor: 0.75 })
    expect(highest.samples[0]).toMatchObject({ word32: 4294967296, unit: 1, draw: 0.5, factor: 0.75 })
  })

  it('中点样本按实际分步舍入，微小半宽不会被直接替换成 factor 1', () => {
    const r = 3 * 2 ** -26
    const trace = calculateBinary32Basic({ ...base, atk: 16777216, def: 0, max: 16777216, variance: [1 - r, 1 + r] }, [0x8000_0000])
    expect(bits(trace.samples[0]!.factor)).toBe(0x3f7f_ffff)
    expect(trace.requested).toBe(16777215)
  })

  it('位置倍率支持缺省、一等效、连续单精度舍入及分支联动', () => {
    expect(calculateBinary32Basic({ ...base, positionMultiplier: 1 }, [0])).toEqual(calculateBinary32Basic(base, [0]))
    // 连续单精度舍入：先算 f32(varied * 1.25) 再乘 f32(1.08) 得 121.5（取整 122），合并系数会落到 121.49999（121）。
    const sequential = calculateBinary32Basic({
      atk: 90, def: 0, hp: 1000, defDivisor: 2, baseMin: 64, theoreticalMin: 32,
      max: 9999999, variance: [0.95, 1.05], cardCoefficient: 1.25, positionMultiplier: 1.08,
    }, [0x8000_0000])
    expect(bits(sequential.ordinary)).toBe(0x42f3_0000)
    expect(sequential).toMatchObject({ ordinary: 121.5, damage: 121.5, branch: 'ordinary', sampleCount: 1, requested: 122, applied: 122 })

    const capped = calculateBinary32Basic({ ...base, atk: 120, def: 0, max: 135, positionMultiplier: 1.16 }, [0])
    expect(capped).toMatchObject({ ordinary: 139.1999969482422, damage: 135, branch: 'cap', sampleCount: 1, requested: 135 })

    const lowTail = calculateBinary32Basic({
      ...base, atk: 64, def: 0, variance: [0.95, 1.05], cardCoefficient: 0.45, positionMultiplier: 1.08,
    }, [0x8000_0000, 0x0000_0000])
    expect(lowTail).toMatchObject({ branch: 'low-tail', sampleCount: 2, requested: 34, applied: 34 })
  })

  it('最终整数上界、非法位置倍率及不足随机样本都明确拒绝', () => {
    expect(() => calculateBinary32Basic({ ...base, max: 2147483647 }, [0])).toThrow()
    expect(() => calculateBinary32Basic({ ...base, cardCoefficient: 0 }, [0])).toThrow()
    expect(() => calculateBinary32Basic({ ...base, positionMultiplier: 0.99 }, [0])).toThrow()
    expect(() => calculateBinary32Basic({ ...base, positionMultiplier: 0 }, [0])).toThrow()
    expect(() => calculateBinary32Basic({ ...base, positionMultiplier: -1 }, [0])).toThrow()
    expect(() => calculateBinary32Basic({ ...base, positionMultiplier: 100.01 }, [0])).toThrow()
    expect(() => calculateBinary32Basic({ ...base, positionMultiplier: Number.NaN }, [0])).toThrow()
    expect(() => calculateBinary32Basic({ ...base, positionMultiplier: Number.POSITIVE_INFINITY }, [0])).toThrow()
    expect(() => calculateBinary32Basic(base, [-1])).toThrow()
    expect(() => calculateBinary32Basic(base, [4294967296])).toThrow()
    expect(() => calculateBinary32Basic(base, [NaN])).toThrow()
  })
})

type Fixture = ReturnType<typeof basicDamageInput>
type RejectCase = [string, (t: Fixture) => void]
const rejectCases: RejectCase[] = [
  ['其他状态格式', t => Object.assign(t.state, { format: 2 })],
  ['重复单位标识', t => t.state.units.push(structuredClone(t.state.units[0]!))],
  ['多格单位', t => Object.assign(t.state.units[1]!, { cells: [3, 4] })],
  ['逐格防御', t => Object.assign(t.state.units[1]!, { cellDef: { '4': 1 } })],
  ['空卡组', t => Object.assign(t.state.units[0]!, { cards: [] })],
  ['不足五卡', t => Object.assign(t.state.units[0]!, { cards: [{ kind: 'gather' }] })],
  ['其他卡型', t => Object.assign(t.state.units[0]!.cards[0]!, { kind: 'build' })],
  ['聚能卡方向', t => Object.assign(t.state.units[0]!.cards[0]!, { direction: 'row' })],
  ['其他属性', t => Object.assign(t.state.units[0]!, { element: 'fire' })],
  ['特殊攻击', t => Object.assign(t.state.units[0]!, { finisher: { coefficient: 1, range: 'single', effects: [] } })],
  ['技能', t => t.state.units[0]!.skills.push({ id: 'x', cooldown: 1, target: 'self', effects: [], remaining: 0 })],
  ['被动', t => Object.assign(t.state.units[0]!, { passives: [{}] })],
  ['状态', t => Object.assign(t.state.units[0]!, { statuses: [{}] })],
  ['卡加成', t => Object.assign(t.state.units[0]!, { cardBonus: { gather: 0.1 } })],
  ['接力加伤', t => Object.assign(t.state.units[0]!, { relayDamage: 0.1 })],
  ['接力效果', t => Object.assign(t.state.units[0]!, { relayEffects: [{}] })],
  ['蓄势', t => { t.state.units[0]!.stacks = 1 }],
  ['非整数攻', t => Object.assign(t.state.units[0]!, { atk: 1.5 })],
  ['负防', t => Object.assign(t.state.units[1]!, { def: -1 })],
  ['非整数 HP', t => { t.state.units[1]!.hp = 1.5 }],
  ['HP 高于上限', t => { t.state.units[1]!.hp = t.state.units[1]!.maxHp + 1 }],
  ['不足三张发牌', t => Object.assign(t.state.ruleset.deal, { hand: 2 })],
  ['未选组合的稀疏聚能系数', t => { const gather = new Array(4); gather[0] = 1; Object.assign(t.state.ruleset.cardBase, { gather }) }],
  ['当前组合以外的非法聚能系数', t => Object.assign(t.state.ruleset.cardBase, { gather: [1, 1, 1, NaN] })],
  ['非中性属性倍率', t => Object.assign(t.state.ruleset.element, { none: 1.1 })],
  ['非中性卡场景修正', t => Object.assign(t.state.ruleset, { modifiers: { damage: { card: 1.1 } } })],
  ['状态 cap 排除零', t => Object.assign(t.state.ruleset.status, { cap: [0.1, 1] })],
  ['卡弱化范围排除一', t => Object.assign(t.state.ruleset.status, { cardWeak: [1.1, 2] })],
  ['属性弱化范围排除一', t => Object.assign(t.state.ruleset.status, { elementWeak: [0, 0.9] })],
  ['通用范围排除一', t => Object.assign(t.state.ruleset.status, { general: [1.1, 2] })],
  ['非法除数', t => Object.assign(t.state.ruleset.damage, { defDivisor: 0 })],
  ['非精确下限', t => Object.assign(t.state.ruleset.damage, { baseMin: 16777217 })],
  ['错误理论下限', t => Object.assign(t.state.ruleset.damage, { theoreticalMin: 31 })],
  ['上限量化越过 int32', t => Object.assign(t.state.ruleset.damage, { max: 2147483647 })],
  ['求和舍入后伪对称', t => Object.assign(t.state.ruleset.damage, { variance: [0.9, 1.1] })],
  ['缺 current', t => { delete t.state.current }],
  ['current actor 不一致', t => Object.assign(t.state.current!, { actor: 'e0' })],
  ['非普通攻击', t => Object.assign(t.state.current!, { kind: 'counter' })],
  ['非法位置', t => Object.assign(t.state.current!, { position: 3 })],
  ['非法连击', t => Object.assign(t.state.current!, { combo: 4 })],
  ['特殊攻击链', t => Object.assign(t.state.current!, { chain: 0 })],
  ['本击接力加伤', t => Object.assign(t.state.current!, { relayDamage: 1 })],
  ['附加系数', t => Object.assign(t.state.current!, { coefficient: 1 })],
  ['附加方向', t => Object.assign(t.state.current!, { direction: 'row' })],
  ['附加范围', t => Object.assign(t.state.current!, { range: 'single' })],
  ['非对方目标', t => Object.assign(t.input, { targets: ['a0'] })],
  ['重复目标', t => Object.assign(t.input, { targets: ['e0', 'e0'] })],
  ['目标格不一致', t => Object.assign(t.state.current!, { targetCell: 3 })],
  ['命中格不一致', t => Object.assign(t.state.current!, { hitCells: { e0: [3] } })],
  ['缺判定记录', t => Object.assign(t.state.current!, { rolls: undefined })],
  ['非中性暴击判定', t => Object.assign(t.state.current!.rolls!.targets.e0!, { crit: 1 })],
  ['线性判定', t => Object.assign(t.state.current!.rolls!, { linear: { 'a0#0': 1 } })],
  ['逐格判定', t => Object.assign(t.state.current!.rolls!, { cells: { 'e0:4': { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 } } })],
  ['其他随机算法', t => Object.assign(t.input.frame.random, { algorithm: 'other' })],
  ['随机状态负数', t => Object.assign(t.input.frame.random, { state: -1 })],
]

describe('单精度基础伤害的输入域与随机交接', () => {
  it.each(rejectCases)('明确拒绝：%s', (_label, change) => {
    const t = basicDamageInput()
    change(t)
    expect(() => binary32Basic.resolve(t.input)).toThrow()
  })

  it('真实公式仅交回使用后的状态，不改变输入', () => {
    const { input } = basicDamageInput()
    const before = structuredClone(input)
    expect(binary32Basic.resolve(input)).toEqual({
      events: [{ type: 'damage', target: 'e0', amount: 273 }],
      random: { algorithm: 'mulberry32', state: 1831565830 },
    })
    expect(input).toEqual(before)
  })

  it('低尾实际交回两次推进；expected 使用中点并完全省略 random', () => {
    for (const expected of [false, true]) {
      const { input, state } = basicDamageInput(expected)
      Object.assign(state.ruleset.cardBase, { gather: [0, 0, 0, 0] })
      Object.assign(state.current!, { expected: !expected })
      const output = binary32Basic.resolve(input)
      expect(output.events).toEqual([{ type: 'damage', target: 'e0', amount: 32 }])
      if (expected) expect(Object.hasOwn(output, 'random')).toBe(false)
      else expect(output.random).toEqual({ algorithm: 'mulberry32', state: 3663131643 })
    }
  })

  it('expected 采用完整中点步骤，微小半宽不会简化为无浮动', () => {
    const { input, state } = basicDamageInput(true)
    const r = 3 * 2 ** -26
    Object.assign(state.units[0]!, { atk: 16777216 })
    Object.assign(state.units[1]!, { def: 0 })
    Object.assign(state.ruleset.damage, { max: 16777216, variance: [1 - r, 1 + r] })
    const output = binary32Basic.resolve(input)
    expect(output.events).toEqual([{ type: 'damage', target: 'e0', amount: 16777215 }])
    expect(Object.hasOwn(output, 'random')).toBe(false)
  })

  it('合法空目标不取样，但仍检查基础域与贯通规则数值', () => {
    const { input, state } = basicDamageInput()
    Object.assign(input, { targets: [] })
    Reflect.deleteProperty(state.current!, 'hitCells')
    Reflect.deleteProperty(state.current!, 'rolls')
    expect(binary32Basic.resolve(input)).toEqual({ events: [] })
    Object.assign(state.ruleset.damage, { baseMin: 0 })
    expect(() => binary32Basic.resolve(input)).toThrow()

    for (const bad of [
      (t: Fixture) => Object.assign(t.state.ruleset, { piercePosition: [0.99, 1.08, 1.16] }),
      (t: Fixture) => Object.assign(t.state.ruleset, { piercePosition: [1, 100.1, 1.16] }),
      (t: Fixture) => { const p = new Array(4); p[0] = 0.65; Object.assign(t.state.ruleset.cardBase, { pierce: p }) },
      (t: Fixture) => Object.assign(t.state.ruleset.cardBase, { pierce: [0.65, -0.1, 0.95, 1.25] }),
      (t: Fixture) => Object.assign(t.state.current!, { direction: 'slash' }),
      (t: Fixture) => Reflect.deleteProperty(t.state.current!, 'direction'),
    ]) {
      const t = basicDamageInput()
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'row' })
      Object.assign(t.state.current!, { kind: 'pierce', direction: 'row', position: 0 })
      Object.assign(t.input, { targets: [] })
      Reflect.deleteProperty(t.state.current!, 'hitCells')
      Reflect.deleteProperty(t.state.current!, 'rolls')
      expect(binary32Basic.resolve(t.input)).toEqual({ events: [] })
      bad(t)
      expect(() => binary32Basic.resolve(t.input)).toThrow('binary32-basic')
    }
  })

  it.each([
    ['单位含斜向贯通卡', (t: Fixture) => { Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'slash' }) }],
    ['单位含反斜向贯通卡', (t: Fixture) => { Object.assign(t.state.units[1]!.cards[0]!, { kind: 'pierce', direction: 'backslash' }) }],
    ['单位贯通卡缺方向', (t: Fixture) => {
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce' })
      Reflect.deleteProperty(t.state.units[0]!.cards[0]!, 'direction')
    }],
    ['当前斜向贯通', (t: Fixture) => {
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'row' })
      Object.assign(t.state.current!, { kind: 'pierce', direction: 'slash' })
    }],
    ['带开战被动编成出现旁观贯通卡', (t: Fixture) => {
      Object.assign(t.state.units[0]!, { passives: [{ id: 'p', trigger: 'battle-start', effects: [{ effect: 'enhance', kind: 'crit', to: 'self', value: 1, turns: 1 }] }] })
      Object.assign(t.state.units[1]!.cards[2]!, { kind: 'pierce', direction: 'column' })
    }],
    ['带效果状态编成使用贯通', (t: Fixture) => {
      Object.assign(t.state.units[1]!, { statuses: [{ effect: 'enhance', key: 'crit-guard', value: 1, by: 'enemy', origin: 'passive', expires: 2, times: 1 }] })
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'row' })
      Object.assign(t.state.current!, { kind: 'pierce', direction: 'row' })
    }],
    ['贯通漏掉同线存活目标', (t: Fixture) => {
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'row' })
      t.state.units.push({ ...structuredClone(t.state.units[1]!), id: 'e1', cell: 5, cells: [5] })
      Object.assign(t.state.current!, { kind: 'pierce', direction: 'row' })
    }],
    ['贯通夹带异线目标', (t: Fixture) => {
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'row' })
      t.state.units.push({ ...structuredClone(t.state.units[1]!), id: 'e1', cell: 0, cells: [0] })
      Object.assign(t.input, { targets: ['e1', 'e0'] })
      Object.assign(t.state.current!, {
        kind: 'pierce', direction: 'row',
        hitCells: { e1: [0], e0: [4] },
        rolls: { linear: {}, targets: { e1: { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 }, e0: { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 } } },
      })
    }],
    ['贯通夹带同线已倒下目标', (t: Fixture) => {
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'row' })
      t.state.units.push({ ...structuredClone(t.state.units[1]!), id: 'e1', cell: 5, cells: [5], hp: 0 })
      Object.assign(t.input, { targets: ['e0', 'e1'] })
      Object.assign(t.state.current!, {
        kind: 'pierce', direction: 'row',
        hitCells: { e0: [4], e1: [5] },
        rolls: { linear: {}, targets: { e0: { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 }, e1: { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 } } },
      })
    }],
    ['贯通目标未按核心格升序排列', (t: Fixture) => {
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'column' })
      t.state.units.push({ ...structuredClone(t.state.units[1]!), id: 'e1', cell: 7, cells: [7] })
      Object.assign(t.input, { targets: ['e1', 'e0'] })
      Object.assign(t.state.current!, {
        kind: 'pierce', direction: 'column',
        hitCells: { e1: [7], e0: [4] },
        rolls: { linear: {}, targets: { e1: { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 }, e0: { crit: 0, ignoreDef: 0, variable: 0, ignoreCut: 0 } } },
      })
    }],
    ['贯通主目标已倒下', (t: Fixture) => {
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'row' })
      t.state.units[1]!.hp = 0
      Object.assign(t.state.current!, { kind: 'pierce', direction: 'row' })
    }],
    ['贯通非零判定或预取浮动字', (t: Fixture) => {
      Object.assign(t.state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'row' })
      Object.assign(t.state.current!, { kind: 'pierce', direction: 'row' })
      Object.assign(t.state.current!.rolls!, { varianceWord: 1 })
    }],
  ])('贯通域外明确拒绝：%s', (_label, change) => {
    const t = basicDamageInput()
    change(t)
    expect(() => binary32Basic.resolve(t.input)).toThrow('binary32-basic')
  })
})
