// Q111 连续遭遇契约：真实指令注册、数据装载、Battle 宿主与导航；两场 AUTO 之间核验续接。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import { RULESET, UNITS } from '../helpers/battle-pack'
import type { BattleHost, BattleState } from '../../src/core/battle/index'
import { AUTO } from '../../src/core/battle/pack/engine'
import type { PackState } from '../../src/core/battle/pack/state'
import type { BattleResult } from '../../src/core/battle/runtime'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('会话内连续遭遇契约', () => {
  it('真实 battle:sequence 跑完两步；第二场的 HP／MP 来自上一场结果', async () => {
    h = await startKernel({ battle: true, scriptplay: true })
    const host = h.root.get('battle:host') as BattleHost
    const view = h.root.get('battle:state') as BattleState
    const slot = h.root.get('script:command-set@1') as { get(name: string): { commands: Record<string, (args: Record<string, unknown>, vm: unknown) => Promise<void>> } | undefined }
    const commands = slot.get('battle')?.commands
    expect(commands && Object.keys(commands).sort()).toEqual(['encounter', 'sequence'])
    const ember = { ...UNITS['test:ember']!, cards: Array.from({ length: 5 }, () => ({ kind: 'gather' as const })) }
    const slime = { ...UNITS['test:slime']!, hp: 300_000 }
    const encounter = {
      ruleset: 'test:rules',
      allies: [{ unit: 'test:ember', cell: 4 }],
      enemies: [{ unit: 'test:slime', cell: 4 }],
      allyControl: 'auto',
      turnLimit: 1,
    }
    const files = await makeUnit({ ...baseManifest, id: 'demo.sequence', kind: 'datapack', ir: '^1' }, {
      'data/battle/rulesets/test/rules.json': JSON.stringify({ value: RULESET }),
      'data/battle/units/test/ember.json': JSON.stringify({ value: ember }),
      'data/battle/units/test/slime.json': JSON.stringify({ value: slime }),
      'data/battle/encounters/demo/one.json': JSON.stringify({ value: { data: encounter } }),
      'data/battle/encounters/demo/two.json': JSON.stringify({ value: { data: encounter } }),
      'data/battle/sequences/demo/chain.json': JSON.stringify({ value: { data: {
        steps: [{ encounter: 'demo:one' }, { encounter: 'demo:two' }], carry: 'unit', participation: 'none',
      } } }),
    })
    const loaded = await h.control.load({ form: 'builtin', source: { files } })
    expect(h.events.filter((event) => event.type === 'rejected')).toEqual([])
    expect(loaded.map((unit) => unit.status)).toEqual(['loaded'])
    const nav = h.root.get('ui:navigator') as { open(name: string): void; back(): boolean }
    const flags: string[] = []
    const vm = { signal: new AbortController().signal, flags: { apply: (op: { value: string }) => flags.push(op.value) } }
    if (!commands) throw new Error('测试缺少 battle 指令集')
    nav.open('core:story')
    const run = commands.sequence!({ sequence: 'demo:chain', result: 'demo:result' }, vm)
    let firstResult: BattleResult | undefined
    for (let step = 0; step < 2; step++) {
      for (let i = 0; i < 50 && view.snapshot().status !== 'active'; i++) await tick()
      expect(view.snapshot().status).toBe('active')
      if (step === 1) {
        const state = (view.snapshot() as { frame: { data: unknown } }).frame.data as PackState
        const carried = (firstResult!.continuation as { units: { hp: number; mp10: number }[] }).units[0]!
        expect(unit(state, 'a0').hp).toBe(carried.hp)
        expect(unit(state, 'a0').mp10).toBe(carried.mp10)
        expect(carried.mp10).toBeGreaterThan(0)
      }
      await host.dispatch({ kind: 'turn', actions: [AUTO] })
      const result = await host.settle()
      if (step === 0) firstResult = result
      nav.back()
    }
    await run
    expect(flags).toEqual(['lose'])
    expect(view.snapshot()).toEqual({ status: 'idle' })
  })
})

function unit(state: PackState, id: string) {
  const found = state.units.find((entry) => entry.id === id)
  if (!found) throw new Error(`测试缺少 ${id}`)
  return found
}
