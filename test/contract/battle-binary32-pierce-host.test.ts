// 原创混编贯通遭遇交给真实战斗宿主，核验横纵多目标扣血、AUTO 重播、回合内击倒改打及事务回滚。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { BASIC_RULESET } from '../helpers/binary32-basic'
import { setupBattle } from '../../src/core/battle/pack/policy'
import { searchAi } from '../../src/core/battle/pack/ai'
import { AUTO } from '../../src/core/battle/pack/engine'
import type { PackState } from '../../src/core/battle/pack/state'
import type { EncounterData, Ruleset, UnitData } from '../../src/core/battle/pack/data'
import type { BattleHost, BattleState, DamagePipeline } from '../../src/core/battle/index'
import type { ImplSlot } from '../../src/shared/slots'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

function nextWordState(before: number) {
  const state = (before + 0x6d2b79f5) >>> 0
  let t = Math.imul(state ^ (state >>> 15), 1 | state)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return { state, word: (t ^ (t >>> 14)) >>> 0 }
}

function f32(n: number) {
  const view = new DataView(new ArrayBuffer(4))
  view.setFloat32(0, n, true)
  return view.getFloat32(0, true)
}

function expectedAmount(atk: number, def: number, kind: 'gather' | 'pierce', cardCoeff: number, posMult: number, cursor: number): { amount: number; next: number } {
  const s1 = nextWordState(cursor)
  const r = f32((1.05 - 0.95) / 2)
  const w = f32(2 * r)
  const up = f32(1 + r)
  const factor = (wd: number) => f32(up - f32(f32(f32(wd) * 2 ** -32) * w))
  const raw = f32(f32(atk) - f32(f32(def) * f32(1 / 2)))
  const base = Math.max(64, raw)
  const varied = f32(base * factor(s1.word))
  const cardOrd = f32(varied * f32(cardCoeff))
  const ord = kind === 'pierce' && f32(posMult) > 1 ? f32(cardOrd * f32(posMult)) : cardOrd
  let dmg = ord
  let cursorAfter = s1.state
  if (dmg < 32) {
    const s2 = nextWordState(cursorAfter)
    cursorAfter = s2.state
    dmg = f32(32 * factor(s2.word))
  }
  const fl = Math.floor(dmg)
  return { amount: dmg - fl >= 0.5 ? fl + 1 : fl, next: cursorAfter }
}

async function setup(options: { automatic?: boolean; midTurnKo?: boolean; fullRoster?: boolean } = {}) {
  h = await startKernel({ battle: true })
  const rules: Ruleset = {
    ...structuredClone(BASIC_RULESET),
    deal: { ...BASIC_RULESET.deal, hand: 3 },
    cardBase: { ...BASIC_RULESET.cardBase, pierce: [0.65, 0.95, 0.95, 1.25] },
    piercePosition: [1, 1.08, 1.16],
    damage: { ...BASIC_RULESET.damage, defDivisor: 2, baseMin: 64, theoreticalMin: 32, max: 9999999, variance: [0.95, 1.05] },
  }
  const definitions: Record<string, UnitData> = {}
  const alliesCount = options.fullRoster ? 5 : 2
  const enemiesCount = options.fullRoster ? 9 : options.automatic ? 2 : 4
  const allyCells = [0, 1, 2, 4, 8]
  const enemyCells = options.midTurnKo ? [0, 1, 4, 7] : options.automatic ? [0, 1] : [0, 1, 2, 3, 4, 5, 6, 7, 8]

  for (let i = 0; i < alliesCount; i++) {
    const id = `test:pierce-ally-${i}`
    definitions[id] = {
      name: `测试甲${i}`, element: 'none', role: 'balanced', hp: 30000,
      atk: 301 + 40 * i, def: 10 + 4 * i, initialMp: 0,
      cards: [
        { kind: 'pierce', direction: 'row' },
        { kind: 'pierce', direction: 'column' },
        { kind: 'gather' },
        { kind: 'pierce', direction: 'row' },
        { kind: 'pierce', direction: 'column' },
      ],
    }
  }
  for (let i = 0; i < enemiesCount; i++) {
    const id = `test:pierce-enemy-${i}`
    definitions[id] = {
      name: `测试乙${i}`, element: 'none', role: 'balanced',
      hp: options.midTurnKo && (i === 0 || i === 1) ? 100 : 30000,
      atk: 91 + 10 * i, def: 6 * i, initialMp: 0,
      cards: [
        { kind: 'pierce', direction: i % 2 === 0 ? 'row' : 'column' },
        { kind: 'gather' },
        { kind: 'pierce', direction: 'row' },
        { kind: 'gather' },
        { kind: 'pierce', direction: 'column' },
      ],
    }
  }
  const encounter: EncounterData = {
    ruleset: 'test:pierce-rules',
    allies: Array.from({ length: alliesCount }, (_, i) => ({ unit: `test:pierce-ally-${i}`, cell: allyCells[i]! })),
    enemies: Array.from({ length: enemiesCount }, (_, i) => ({ unit: `test:pierce-enemy-${i}`, cell: enemyCells[i]! })),
    ...(options.automatic ? { allyControl: 'auto' } : {}),
  }
  const host = h.root.get('battle:host') as BattleHost
  const state = h.root.get('battle:state') as BattleState
  const slot = h.root.get('battle:damage-pipeline@1') as ImplSlot<DamagePipeline>
  const snapshot = () => {
    const value = state.snapshot()
    if (!('frame' in value)) throw new Error('测试预期已有战斗')
    return value
  }
  const read = () => snapshot().frame.data as unknown as PackState
  const start = (adjust?: (data: PackState) => void) => {
    const spec = setupBattle(encounter, 29, {
      lookup: { unit: id => definitions[id], ruleset: () => rules, formation: () => undefined },
      slots: { turnOrder: (i, f) => f(i), targeting: (i, f) => f(i), formula: (i, f) => f(i) },
      ai: (i, f) => f(i), defaultAi: searchAi,
    })
    adjust?.(spec.data as unknown as PackState)
    return host.start(spec)
  }
  return { host, state, slot, snapshot, read, start, rules }
}

describe('横纵贯通单精度伤害的真实宿主契约', () => {
  it.each([
    { automatic: false, fullRoster: false },
    { automatic: true, fullRoster: false },
    { automatic: false, fullRoster: true },
  ])('混编卡组真实宿主结算、共享游标逐目标对比与同种子重播（AUTO=$automatic, full=$fullRoster）', async row => {
    const t = await setup(row)
    t.slot.select('binary32-basic')
    const run = async () => {
      const frames = []
      await t.start(state => {
        if (!row.automatic) {
          // 固定三张不同位置与卡型：横贯通(pos=0)、纵贯通(pos=1)、聚能(pos=2)
          state.hand = [{ owner: 'a0', card: 0 }, { owner: 'a0', card: 1 }, { owner: 'a0', card: 2 }]
        }
      })
      for (let round = 0; round < 2; round++) {
        const before = t.read()
        const hp = new Map(before.units.map(u => [u.id, u.hp]))
        await t.host.dispatch(row.automatic
          ? { kind: 'turn', actions: [AUTO] }
          : { kind: 'turn', actions: [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }] })
        const after = t.read()
        const acts = after.log.filter(e => e.t === 'act')
        const formulas = after.log.filter(e => e.t === 'formula')
        expect(acts).toHaveLength(formulas.length)
        let dealt = 0
        for (let i = 0; i < formulas.length; i++) {
          const trace = formulas[i]!
          const act = acts[i]!
          expect(trace.source).toEqual({ kind: 'implementation', name: 'binary32-basic' })
          expect(trace.input.targets).toEqual(act.targets)
          const actor = before.units.find(u => u.id === trace.input.actor)!
          const targetCells = trace.input.targets.map(id => before.units.find(u => u.id === id)!.cell)
          expect([...targetCells].sort((a, b) => a - b)).toEqual(targetCells)
          if (act.kind === 'pierce') {
            expect(trace.input.targets.length).toBeGreaterThanOrEqual(1)
            expect(trace.input.targets.length).toBeLessThanOrEqual(3)
          }
          // 精确核对非 AUTO 首回合 3 个动作的随机流和扣血，其余敌方与 AUTO 同态对比。
          if (!row.automatic && round === 0 && i < 3) {
            const pos = i as 0 | 1 | 2
            const cardKind = pos === 2 ? 'gather' : 'pierce'
            // 首回合两张贯通卡与一张聚能卡同出：两张同型卡对应 combo=1，单聚能卡对应 combo=0。
            const coeff = cardKind === 'pierce' ? t.rules.cardBase.pierce[1]! : t.rules.cardBase.gather[0]!
            const mult = t.rules.piercePosition[pos]!
            let cursor = trace.random.before
            const expectedEvents = trace.input.targets.map(id => {
              const target = before.units.find(u => u.id === id)!
              const r = expectedAmount(actor.atk, target.def, cardKind, coeff, mult, cursor)
              cursor = r.next
              return { type: 'damage', target: id, amount: r.amount }
            })
            expect(trace.events).toEqual(expectedEvents)
            expect(trace.random.after).toBe(cursor)
          }
          for (const ev of trace.events) {
            if (ev.type !== 'damage' || !ev.target || ev.amount === undefined) continue
            const beforeHp = hp.get(ev.target)!
            const removed = Math.min(beforeHp, ev.amount)
            hp.set(ev.target, beforeHp - removed)
            if (actor.side === 'ally') dealt += removed
          }
        }
        expect(after.units.map(u => [u.id, u.hp])).toEqual(after.units.map(u => [u.id, hp.get(u.id)]))
        expect(after.stats.damage - before.stats.damage).toBe(dealt)
        frames.push({ state: after, random: t.snapshot().frame.random })
      }
      await t.host.stop()
      return frames
    }
    const first = await run()
    expect(await run()).toEqual(first)
  }, 30_000)

  it('首击横向贯通击倒首行双敌后，同回合次击纵向贯通自动改打现存最小格并跳过已倒下单位', async () => {
    const t = await setup({ midTurnKo: true })
    t.slot.select('binary32-basic')
    await t.start(state => {
      // e0(0, hp=100), e1(1, hp=100), e2(4, hp=30000), e3(7, hp=30000)
      state.hand = [{ owner: 'a0', card: 0 }, { owner: 'a0', card: 1 }, { owner: 'a0', card: 2 }]
    })
    await t.host.dispatch({
      kind: 'turn',
      actions: [
        { hand: 0, target: 'e0' },
        { hand: 1, target: 'e1' },
        { hand: 2, target: 'e2' },
      ],
    })
    const state = t.read()
    const allyTraces = state.log.filter(e => e.t === 'formula').filter(e => e.input.actor === 'a0')
    expect(allyTraces[0]!.input.targets).toEqual(['e0', 'e1'])
    // e1 已在首击倒下，第 1 列仅余 e2(4) 与 e3(7)。
    expect(allyTraces[1]!.input.targets).toEqual(['e2', 'e3'])
    expect(allyTraces[2]!.input.targets).toEqual(['e2'])
    expect(state.units.find(u => u.id === 'e0')!.hp).toBe(0)
    expect(state.units.find(u => u.id === 'e1')!.hp).toBe(0)
    // 确认第 2 击纵向确实对 e2、e3 各生成一条伤害事件且统计不含超额击杀。
    const koCount = allyTraces[0]!.events.length
    expect(koCount).toBe(2)
    expect(allyTraces[1]!.events).toHaveLength(2)
  })

  it('斜向贯通、非法位置倍率与带被动混入贯通卡在真实宿主中原子回滚', async () => {
    const t = await setup()
    t.slot.select('binary32-basic')
    let notices = 0
    h!.root.on('battle:on-action', () => { notices++ })
    h!.root.on('battle:on-turn', () => { notices++ })

    for (const mutate of [
      (state: PackState) => { Object.assign(state.units[0]!.cards[0]!, { kind: 'pierce', direction: 'slash' }) },
      (state: PackState) => { Object.assign(state.ruleset, { piercePosition: [0.99, 1.08, 1.16] }) },
      (state: PackState) => {
        Object.assign(state.units[1]!, {
          passives: [{
            id: 'p0', trigger: 'battle-start',
            effects: [{ effect: 'enhance', kind: 'crit', to: 'self', value: 1, turns: 1 }],
          }],
        })
      },
    ]) {
      await t.start(state => {
        state.hand = [{ owner: 'a0', card: 0 }, { owner: 'a0', card: 2 }, { owner: 'a1', card: 2 }]
        mutate(state)
      })
      const before = t.state.snapshot()
      await expect(t.host.dispatch({
        kind: 'turn',
        actions: [{ hand: 0, target: 'e0' }, { hand: 1, target: 'e0' }, { hand: 2, target: 'e0' }],
      })).rejects.toThrow('binary32-basic')
      expect(t.state.snapshot()).toEqual(before)
      await t.host.stop()
    }
    expect(notices).toBe(0)
  })
})
