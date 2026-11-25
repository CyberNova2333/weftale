// C5 AUTO（Q111）：合法候选、只读推演、随机交接与非法选择回滚。
import { describe, expect, it } from 'vitest'
import { ENCOUNTER, lookup } from '../helpers/battle-pack'
import { autoOptions, decideAuto } from '../../src/core/battle/pack/auto'
import { AUTO, checkPicks, type AiInput, type Engine, type Slots } from '../../src/core/battle/pack/engine'
import { setupBattle, createPipeline, type PackDeps } from '../../src/core/battle/pack/policy'
import { dispatch, readSpec } from '../../src/core/battle/runtime'
import { searchAi } from '../../src/core/battle/pack/ai'
import type { PackState } from '../../src/core/battle/pack/state'

const slots: Slots = { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }
function fixture(ai?: PackDeps['ai']) {
  const deps: PackDeps = { lookup: lookup(), slots, ai: ai ?? ((i, impl) => impl(i)), defaultAi: searchAi }
  const spec = setupBattle({ ...ENCOUNTER, enemies: [{ unit: 'test:slime', cell: 4 }], allyControl: 'auto' }, 43, deps)
  const state = spec.data as unknown as PackState
  state.hand = [{ owner: 'a0', card: 0 }, { owner: 'a1', card: 0 }, { owner: 'a2', card: 0 }]
  return { deps, spec, state }
}

describe('AUTO 候选与选择', () => {
  it('候选经既有整组校验；多格逐格进入候选，空过仍使用 PASS', () => {
    const t = fixture()
    const options = autoOptions(t.state)
    expect(options.length).toBeGreaterThan(0)
    for (const option of options) expect(() => checkPicks(t.state, option.picks)).not.toThrow()
    const multi = setupBattle({ ...ENCOUNTER, enemies: [{ unit: 'test:slime', cell: 4, cells: [1, 4] }], allyControl: 'auto' }, 43, t.deps).data as unknown as PackState
    multi.hand = [{ owner: 'a0', card: 0 }, { owner: 'a1', card: 0 }, { owner: 'a2', card: 0 }]
    const cells = new Set(autoOptions(multi).flatMap((plan) => plan.picks.flatMap((pick) => 'targetCell' in pick && pick.targetCell !== undefined ? [pick.targetCell] : [])))
    expect([...cells].sort()).toEqual([1, 4])
    t.state.hand = []
    expect(autoOptions(t.state)).toEqual([{ picks: [{ pass: true }] }])
  })

  it('默认搜索与 AI 随机交接不直接改动选择前状态', () => {
    const t = fixture()
    const engine: Engine = { state: t.state, random: t.spec.seed, expected: false, slots, ai: (i, impl) => impl(i), defaultAi: searchAi }
    const before = structuredClone(t.state)
    expect(decideAuto(engine)).toHaveLength(3)
    expect(engine.state).toEqual(before)
    expect(engine.random).toBe(t.spec.seed)
    const custom: Engine = { ...engine, ai: (input) => {
      expect(input.side).toBe('ally')
      return { action: input.options[0]!, random: { algorithm: 'mulberry32', state: 123 } }
    } }
    expect(decideAuto(custom)).toEqual(autoOptions(t.state)[0]!.picks)
    expect(custom.random).toBe(123)
    expect(custom.state).toEqual(before)
  })

  it('非法候选与非法随机状态整次回滚；AUTO 标记不能用于人工遭遇', () => {
    for (const ai of [
      () => ({ action: { picks: [{ hand: 99, target: 'e0' }] } }),
      (input: AiInput) => ({ action: input.options[0]!, random: { algorithm: 'mulberry32', state: -1 } }),
    ] as PackDeps['ai'][]) {
      const t = fixture(ai)
      const runtime = readSpec(t.spec)
      const before = structuredClone(runtime)
      expect(() => dispatch(runtime, { kind: 'turn', actions: [AUTO] }, createPipeline(t.deps))).toThrow()
      expect(runtime).toEqual(before)
    }
    const t = fixture()
    const { allyControl: _enabled, ...manual } = structuredClone(t.state)
    expect(() => checkPicks(manual, [AUTO])).toThrow('未启用')
  })

  it('多卡牌与多目标（含接力与重复牌）完整枚举不截断，去重剪枝与逐项基准保持一致且满足严格先后平局决胜', () => {
    // 1. 大候选空间（15 张手牌 + 单敌方 + 一名满接力槽单位）：不设隐藏上限且性能可控
    const bigDeps: PackDeps = { lookup: lookup(), slots, ai: (i, impl) => impl(i), defaultAi: searchAi }
    const bigSpec = setupBattle({ ...ENCOUNTER, enemies: [{ unit: 'test:slime', cell: 4 }], allyControl: 'auto' }, 43, bigDeps)
    const bigState = bigSpec.data as unknown as PackState
    bigState.units.find((u) => u.id === 'a0')!.gauge = bigState.ruleset.relayGauge
    bigState.hand = [
      { owner: 'a0', card: 0 }, { owner: 'a0', card: 1 }, { owner: 'a0', card: 2 }, { owner: 'a0', card: 3 }, { owner: 'a0', card: 4 },
      { owner: 'a1', card: 0 }, { owner: 'a1', card: 1 }, { owner: 'a1', card: 2 }, { owner: 'a1', card: 3 }, { owner: 'a1', card: 4 },
      { owner: 'a2', card: 0 }, { owner: 'a2', card: 1 }, { owner: 'a2', card: 2 }, { owner: 'a2', card: 3 }, { owner: 'a2', card: 4 },
    ]
    const startedAt = performance.now()
    const bigOptions = autoOptions(bigState)
    const bigChosen = decideAuto({ state: bigState, random: bigSpec.seed, expected: false, slots, ai: (i, impl) => impl(i), defaultAi: searchAi })
    const elapsedMs = performance.now() - startedAt
    expect(bigOptions.length).toBe(8190)
    expect(bigChosen).toHaveLength(3)
    expect(() => checkPicks(bigState, bigChosen)).not.toThrow()
    expect(elapsedMs).toBeLessThan(5000)

    // 2. 含完全重复卡牌与接力的候选空间：searchAi（canonical 去重 + postPlayerCache）与两两无去重全比对选出完全相同的最早选项
    const dupDeps: PackDeps = { lookup: lookup(), slots, ai: (i, impl) => impl(i), defaultAi: searchAi }
    const dupSpec = setupBattle({ ...ENCOUNTER, enemies: [{ unit: 'test:slime', cell: 4 }], allyControl: 'auto' }, 43, dupDeps)
    const dupState = dupSpec.data as unknown as PackState
    dupState.units.find((u) => u.id === 'a0')!.gauge = dupState.ruleset.relayGauge
    // 故意让后排出现与前排相同卡面，并验证最先出现的等价候选在平局时胜出
    dupState.hand = [
      { owner: 'a0', card: 0 },
      { owner: 'a1', card: 0 },
      { owner: 'a0', card: 0 },
      { owner: 'a2', card: 0 },
    ]
    const allOptions = autoOptions(dupState)
    let searchInput: AiInput | undefined
    const fullChosen = decideAuto({
      state: dupState,
      random: dupSpec.seed,
      expected: false,
      slots,
      ai: (input, impl) => {
        if (!searchInput && input.side === 'ally') searchInput = input
        return impl(input)
      },
      defaultAi: searchAi,
    })
    if (!searchInput || searchInput.side !== 'ally') throw new Error('expected ally')
    // 不去重逐对比较（Strict >：只有严格更高分才替换，保证同分保留最前选项）
    let naiveBest = allOptions[0]!
    for (let i = 1; i < allOptions.length; i++) {
      const winner = searchAi({ ...searchInput, options: [naiveBest, allOptions[i]!] }) as { action: { picks: typeof fullChosen } }
      naiveBest = winner.action as typeof naiveBest
    }
    expect(fullChosen).toEqual(naiveBest.picks)
  })
})
