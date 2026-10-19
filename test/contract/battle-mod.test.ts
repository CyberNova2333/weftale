// Battle 纵切片的 Mod 验收（附录 D Q96）与 trusted 写边的审计（Q98）：两端各跑一遍；夹具全部自造。
// 合成 Mod 以 replace 换掉 battle:resolve-formula（trusted，Q95）：装载走裁决、guard:report 记生效与摘除；
// 同一遭遇与行动序列下装上、卸下各自可重放；Mod 交回不合格事件时整次回滚。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { ENCOUNTER, RULESET, UNITS } from '../helpers/battle-pack'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { BattleHost, BattleState, DiscPolicy } from '../../src/core/battle/index'
import type { PackState } from '../../src/core/battle/pack/state'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const builtin = (files: Record<string, Uint8Array>) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const keys = newKeyPair()
const json = (value: unknown) => JSON.stringify({ value })

/** 内置战斗包要的数据：单位、规则表与阵形（遭遇直接交给 setup）。 */
async function dataPack() {
  const files: Record<string, string> = { 'data/battle/rulesets/test/rules.json': json(RULESET), 'data/battle/formations/test/wedge.json': json({ cells: { 4: { atk: 0.1, def: 0.1 } } }) }
  for (const [id, unit] of Object.entries(UNITS)) files[`data/battle/units/test/${id.split(':')[1]}.json`] = json(unit)
  return makeUnit({ ...baseManifest, id: 'demo.battle-data', kind: 'datapack', ir: '^1' }, files)
}

const formulaMod = async (id: string, body: string) => makeUnit({
  ...baseManifest, id, kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['battle@1'],
  writes: { hooks: [{ slot: 'battle:resolve-formula', phase: 'replace' }], intercepts: [], isolateProvides: [] },
}, { 'code/index.js': `export function apply(ctx) { ctx['battle:resolve-formula'].hook('replace', ${body}) }` }, await keys)

async function setup() {
  h = await startKernel({ battle: true })
  expect(status(await h.control.load(builtin(await dataPack())))).toEqual(['loaded:datapack'])
  const host = h.root.get('battle:host') as BattleHost
  const state = h.root.get('battle:state') as BattleState
  const policy = (h.root.get('battle:disc-policy@1') as { current(): { impl: DiscPolicy } }).current().impl
  /** 同一遭遇、同一种子、同一组出卡：返回这一回合各次伤害。 */
  const turn = async () => {
    await host.start(policy.setup!(ENCOUNTER, 42))
    try {
      await host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })
      const data = (state.snapshot() as unknown as { frame: { data: PackState } }).frame.data
      return data.log.filter((l) => l.t === 'damage').map((l) => (l as { amount: number }).amount)
    } finally {
      await host.stop()
    }
  }
  return { h, host, state, policy, turn }
}

describe('Mod 换伤害公式（Q96 验收）', () => {
  it('装载走裁决（trusted 目标）、生效与摘除记入 guard:report；装上与卸下各自可重放', async () => {
    const t = await setup()
    const baseline = await t.turn()
    expect(baseline.length).toBeGreaterThan(3)
    expect(await t.turn()).toEqual(baseline)

    const mod = await formulaMod('demo.double', '(input) => ({ events: input.targets.map((target) => ({ type: "damage", target, amount: 777 })) })')
    expect(status(await t.h.control.load(builtin(mod)))).toEqual(['loaded:mod'])
    // 未签名清单外发布者：裁决请求里逐条列出要写的 trusted 目标
    expect(t.h.decisions.at(-1)!.request.consent?.trustedTargets).toEqual(['battle:resolve-formula'])
    const modded = await t.turn()
    expect(modded.every((n) => n === 777)).toBe(true)
    expect(await t.turn()).toEqual(modded)
    expect(t.h.control.report().filter((r) => r.code.startsWith('AUDIT_'))).toEqual([
      expect.objectContaining({ unitId: 'demo.double', code: 'AUDIT_TRUSTED_WRITE_ON', target: 'battle:resolve-formula' }),
    ])

    await t.h.control.unload('demo.double')
    expect(t.h.control.report().filter((r) => r.code.startsWith('AUDIT_')).map((r) => r.code)).toEqual(['AUDIT_TRUSTED_WRITE_ON', 'AUDIT_TRUSTED_WRITE_OFF'])
    expect(await t.turn()).toEqual(baseline)
  })

  it('Mod 交回不合格的事件（候选之外的目标）：整次行动回滚，状态与随机状态都不动', async () => {
    const t = await setup()
    const mod = await formulaMod('demo.bad', '() => ({ events: [{ type: "damage", target: "nobody", amount: 1 }] })')
    expect(status(await t.h.control.load(builtin(mod)))).toEqual(['loaded:mod'])
    await t.host.start(t.policy.setup!(ENCOUNTER, 42))
    const before = t.state.snapshot()
    await expect(t.host.dispatch({ kind: 'turn', actions: [0, 1, 2].map((hand) => ({ hand, target: 'e0' })) })).rejects.toThrow('不在本次目标里')
    expect(t.state.snapshot()).toEqual(before)
    await t.host.stop()
  })
})

describe('trusted 写边的审计（Q98）', () => {
  it('hook 自己撤销时记摘除；public 目标的 hook 不记', async () => {
    h = await startKernel({ battle: true })
    const mod = await makeUnit({
      ...baseManifest, id: 'demo.temp', kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['battle@1', 'sample@2'],
      writes: { hooks: [{ slot: 'battle:resolve-targeting', phase: 'before' }, { slot: 'sample:resolve-value', phase: 'before' }], intercepts: [], isolateProvides: [] },
    }, { 'code/index.js': `export function apply(ctx) {
  const off = ctx['battle:resolve-targeting'].hook('before', (x) => x)
  ctx['sample:resolve-value'].hook('before', (x) => x)
  off()
}` }, await keys)
    expect(status(await h.control.load(builtin(mod)))).toEqual(['loaded:mod'])
    const audit = h.control.report().filter((r) => r.code.startsWith('AUDIT_'))
    expect(audit.map((r) => [r.code, r.target])).toEqual([['AUDIT_TRUSTED_WRITE_ON', 'battle:resolve-targeting'], ['AUDIT_TRUSTED_WRITE_OFF', 'battle:resolve-targeting']])
    await h.control.unload('demo.temp')
    expect(h.control.report().filter((r) => r.code.startsWith('AUDIT_'))).toHaveLength(2)
  })
})
