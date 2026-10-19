// 战斗界面 core:battle（附录 D Q96、Q97）：用真实的内置战斗包状态机驱动，舞台用假场景记录调用；只在网页端跑。
// 覆盖：独立场景上台、手牌与出击、目标切换、打到分出胜负后结算与「继续」、Esc 开关菜单、接力按钮、皮肤名覆盖。
import '../../src/shell/shell.css'
import '../../src/shell/battle.css'
import { afterEach, describe, expect, it } from 'vitest'
import { ENCOUNTER, lookup } from '../helpers/battle-pack'
import { skinCoverage } from '../helpers/skin-coverage'
import { battleScreen, placement } from '../../src/core/battle/pack/screen'
import { searchAi } from '../../src/core/battle/pack/ai'
import { createPipeline, setupBattle, type PackDeps } from '../../src/core/battle/pack/policy'
import { dispatch, readSpec, settle, snapshot, type BattleRuntime } from '../../src/core/battle/runtime'
import type { PackState } from '../../src/core/battle/pack/state'

const nodes: HTMLElement[] = []
afterEach(() => { for (const n of nodes.splice(0)) n.remove() })

function setup(seed = 11, prepare?: (state: PackState) => void) {
  const deps: PackDeps = { lookup: lookup(), slots: { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }, ai: (i, impl) => impl(i), defaultAi: searchAi }
  const spec = setupBattle(ENCOUNTER, seed, deps)
  prepare?.(spec.data as unknown as PackState)
  let rt: BattleRuntime = readSpec(spec)
  const pipeline = createPipeline(deps)
  const calls: string[] = []
  let settled = 0
  const scene = { bg: async (a: string | null) => void calls.push(`bg ${a}`), cast: async (c: Record<string, unknown>) => void calls.push(`cast ${c.action} ${c.id}`), dispose: () => void calls.push('dispose') }
  const host = document.createElement('div')
  host.style.width = '900px'
  document.body.append(host)
  nodes.push(host)
  let backs = 0
  const screen = battleScreen({
    host: {
      dispatch: async (action) => { rt = dispatch(rt, action as never, pipeline).runtime },
      settle: async () => { const r = settle(rt); rt = r.runtime; settled++; return r.result },
    },
    state: { snapshot: () => snapshot(rt) },
    scenes: () => ({ create: () => scene }),
    delay: async () => {},
    warn: (m) => void calls.push(`warn ${m}`),
  })
  const dispose = screen.render(host, { params: { encounter: 'test:fight' }, navigate: (n) => void calls.push(`navigate ${n}`), back: () => { backs++; return true } })
  const state = () => rt.frame.data as unknown as PackState
  return { host, calls, dispose, state, backs: () => backs, settled: () => settled }
}

const idle = () => new Promise((r) => setTimeout(r, 0))
async function playTurn(host: HTMLElement) {
  for (let i = 0; i < 3; i++) host.querySelector<HTMLButtonElement>('.mr-battle-card:not([disabled])')!.click()
  host.querySelector<HTMLButtonElement>('.mr-battle-go')!.click()
  for (let i = 0; i < 20 && host.querySelector<HTMLButtonElement>('.mr-battle-go')!.disabled && !host.querySelector('.mr-battle-result') && host.querySelectorAll('.mr-battle-slot.empty').length !== 3; i++) await idle()
  await idle()
}

describe('战斗界面', () => {
  it('打开即在独立场景里摆背景与立绘；手牌 5 张；默认目标是第一个敌方单位；控件都有皮肤名', () => {
    const t = setup()
    const shows = t.calls.filter((c) => c.startsWith('cast show'))
    expect(t.calls.filter((c) => c.startsWith('bg'))).toEqual([])
    // 测试夹具的单位没有立绘、遭遇没有背景：舞台不上图，名牌照常（立绘缺失时画字头占位）
    expect(shows).toEqual([])
    expect(t.host.querySelectorAll('.mr-battle-card')).toHaveLength(5)
    expect(t.host.querySelector('.mr-battle-unit.enemy.active')?.getAttribute('data-unit')).toBe('e0')
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
  })
  it('选满 3 张才能出击；点已选的一张即撤回；点敌方名牌改目标', () => {
    const t = setup()
    const go = t.host.querySelector<HTMLButtonElement>('.mr-battle-go')!
    t.host.querySelector<HTMLButtonElement>('.mr-battle-card')!.click()
    expect(go.disabled).toBe(true)
    t.host.querySelector<HTMLButtonElement>('.mr-battle-slot-card')!.click()
    expect(t.host.querySelectorAll('.mr-battle-slot.empty')).toHaveLength(3)
    t.host.querySelector<HTMLButtonElement>('.mr-battle-unit[data-unit="e2"]')!.click()
    expect(t.host.querySelector('.mr-battle-unit.enemy.active')?.getAttribute('data-unit')).toBe('e2')
    for (let i = 0; i < 3; i++) t.host.querySelector<HTMLButtonElement>('.mr-battle-card:not([disabled])')!.click()
    expect(go.disabled).toBe(false)
    expect(t.host.querySelector('.mr-battle-picked')!.textContent).toContain('→ 暗影')
  })
  it('出击后回合推进；打到分出胜负：结算一次、回合数与画面一致；「继续」退栈', async () => {
    const t = setup()
    await playTurn(t.host)
    expect(t.state().turn).toBe(2)
    expect(t.host.querySelector('.mr-battle-info')!.textContent).toContain('第 2 回合')
    for (let i = 0; i < 40 && !t.host.querySelector('.mr-battle-result'); i++) await playTurn(t.host)
    const result = t.host.querySelector('.mr-battle-result')!
    expect(result).not.toBeNull()
    expect(t.settled()).toBe(1)
    expect(result.textContent).toContain(`用了 ${t.state().turn} 回合`)
    expect(t.host.querySelector('.mr-battle-info')!.textContent).toContain(`第 ${t.state().turn} 回合`)
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
    result.querySelector<HTMLButtonElement>('[data-skin="battle.button.continue"]')!.click()
    expect(t.backs()).toBe(1)
  })
  it('Esc 开关战斗菜单、不退出；菜单里「设置」经导航打开；结算画面上 Esc 等于「继续」', async () => {
    const t = setup()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(t.host.querySelectorAll('.mr-battle-menu')).toHaveLength(1)
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
    const settings = [...t.host.querySelectorAll<HTMLButtonElement>('.mr-battle-menu button')].find((b) => b.textContent === '设置')!
    settings.click()
    expect(t.calls).toContain('navigate core:settings')
    expect(t.host.querySelectorAll('.mr-battle-menu')).toHaveLength(0)
    expect(t.backs()).toBe(0)
    for (let i = 0; i < 40 && !t.host.querySelector('.mr-battle-result'); i++) await playTurn(t.host)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(t.backs()).toBe(1)
  })
  it('原主接力槽满时已选的那张出现接力按钮，点按依次换接力对象', () => {
    // 开局前把第一张手牌原主的接力槽填满
    const t = setup(11, (s) => { s.units.find((u) => u.id === s.hand[0]!.owner)!.gauge = s.ruleset.relayGauge })
    t.host.querySelector<HTMLButtonElement>('.mr-battle-card')!.click()
    const relay = t.host.querySelector<HTMLButtonElement>('.mr-battle-relay')
    expect(relay).not.toBeNull()
    relay!.click()
    expect(t.host.querySelector('.mr-battle-relay')!.textContent).toMatch(/^接力 → /)
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
  })
  it('撤下即关掉舞台场景、移除返回键监听', () => {
    const t = setup()
    t.dispose()
    expect(t.calls).toContain('dispose')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(t.backs()).toBe(0)
  })
  it('站位：我方在左、敌方在右；后排在上方且更小', () => {
    const a = placement({ side: 'ally', cell: 2 })
    const b = placement({ side: 'ally', cell: 8 })
    const e = placement({ side: 'enemy', cell: 0 })
    expect(a.x).toBeLessThan(0.5)
    expect(e.x).toBeGreaterThan(0.5)
    expect(a.y).toBeLessThan(b.y)
    expect(a.scale).toBeLessThan(b.scale)
  })
})
