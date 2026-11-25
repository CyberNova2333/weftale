// 战斗界面 core:battle（附录 D Q96、Q97）：用真实的内置战斗包状态机驱动，舞台用假场景记录调用；只在网页端跑。
// 覆盖：独立场景上台、手牌与出击、目标切换、打到分出胜负后结算与「继续」、Esc 开关菜单、接力按钮、皮肤名覆盖；
// S2（Q99）：名牌上的状态图标与剩余回合角标、点名牌看状态明细、全员被控时「跳过」、撤下时释放图标。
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
import type { EncounterData } from '../../src/core/battle/pack/data'
import type { Status } from '../../src/core/battle/pack/effects'

/** 1×1 的透明 PNG：给假的图标依赖用，免得发出网络请求。 */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

const nodes: HTMLElement[] = []
afterEach(() => { for (const n of nodes.splice(0)) n.remove() })

function setup(seed = 11, prepare?: (state: PackState) => void, dispatchError?: Error, encounter: EncounterData = ENCOUNTER, autoOutcome?: 'lose' | 'complete') {
  const deps: PackDeps = { lookup: lookup(), slots: { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }, ai: (i, impl) => impl(i), defaultAi: searchAi }
  const spec = setupBattle(encounter, seed, deps)
  prepare?.(spec.data as unknown as PackState)
  let rt: BattleRuntime = readSpec(spec)
  const pipeline = createPipeline(deps)
  const calls: string[] = []
  const dispatches: unknown[] = []
  let settled = 0
  const scene = { bg: async (a: string | null) => void calls.push(`bg ${a}`), cast: async (c: Record<string, unknown>) => void calls.push(`cast ${c.action} ${c.id}`), dispose: () => void calls.push('dispose') }
  const host = document.createElement('div')
  host.style.width = '900px'
  document.body.append(host)
  nodes.push(host)
  let backs = 0
  const screen = battleScreen({
    host: {
      dispatch: async (action) => {
        dispatches.push(structuredClone(action))
        if (dispatchError) throw dispatchError
        if (autoOutcome) {
          const data = structuredClone(rt.frame.data) as unknown as PackState
          data.outcome = autoOutcome
          rt = { ...rt, frame: { ...rt.frame, data: data as never, result: { outcome: autoOutcome, turns: data.turn } } }
        } else rt = dispatch(rt, action as never, pipeline).runtime
      },
      settle: async () => { const r = settle(rt); rt = r.runtime; settled++; return r.result },
    },
    state: { snapshot: () => snapshot(rt) },
    scenes: () => ({ create: () => scene }),
    delay: async () => {},
    warn: (m) => void calls.push(`warn ${m}`),
    icon: async (vpath) => { calls.push(`icon ${vpath}`); return { url: PIXEL, dispose: () => void calls.push(`release ${vpath}`) } },
  })
  const dispose = screen.render(host, { params: { encounter: 'test:fight' }, navigate: (n) => void calls.push(`navigate ${n}`), back: () => { backs++; return true } })
  const state = () => rt.frame.data as unknown as PackState
  return { host, calls, dispatches, dispose, state, backs: () => backs, settled: () => settled }
}

const idle = () => new Promise((r) => setTimeout(r, 0))
async function playTurn(host: HTMLElement) {
  for (let i = 0; i < 3; i++) host.querySelector<HTMLButtonElement>('.adv-battle-card:not([disabled])')!.click()
  host.querySelector<HTMLButtonElement>('.adv-battle-go')!.click()
  for (let i = 0; i < 20 && host.querySelector<HTMLButtonElement>('.adv-battle-go')!.disabled && !host.querySelector('.adv-battle-result') && host.querySelectorAll('.adv-battle-slot.empty').length !== 3; i++) await idle()
  await idle()
}

describe('战斗界面', () => {
  it('公式诊断记录不展示给玩家，伤害与屏障表现继续播放', async () => {
    const t = setup(11, (s) => {
      for (const u of s.units) u.statuses.push({ effect: 'enhance', key: 'barrier', value: 100, by: u.side, expires: 9 })
    })
    const notices: string[] = []
    const observer = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) if (node.textContent) notices.push(node.textContent)
    })
    observer.observe(t.host, { childList: true, subtree: true })
    try { await playTurn(t.host) } finally { observer.disconnect() }
    expect(t.state().log.some(e => e.t === 'formula' && e.source.kind === 'implementation')).toBe(true)
    expect(t.state().log.some(e => e.t === 'damage' && (e.absorbed ?? 0) > 0)).toBe(true)
    expect(notices.some(text => text.includes('屏障'))).toBe(true)
    expect(notices.some(text => text.includes('builtin') || text.includes('battle:resolve-formula'))).toBe(false)
    expect(t.host.querySelector('.adv-battle-info')!.textContent).toContain('第 2 回合')
    t.dispose()
  })
  it('打开即在独立场景里摆背景与立绘；手牌 5 张；默认目标是第一个敌方单位；控件都有皮肤名', () => {
    const t = setup()
    const shows = t.calls.filter((c) => c.startsWith('cast show'))
    expect(t.calls.filter((c) => c.startsWith('bg'))).toEqual([])
    // 测试夹具的单位没有立绘、遭遇没有背景：舞台不上图，名牌照常（立绘缺失时画字头占位）
    expect(shows).toEqual([])
    expect(t.host.querySelectorAll('.adv-battle-card')).toHaveLength(5)
    expect(t.host.querySelector('.adv-battle-unit.enemy.active')?.getAttribute('data-unit')).toBe('e0')
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
  })
  it('选满 3 张才能出击；点已选的一张即撤回；点敌方名牌改目标', () => {
    const t = setup()
    const go = t.host.querySelector<HTMLButtonElement>('.adv-battle-go')!
    t.host.querySelector<HTMLButtonElement>('.adv-battle-card')!.click()
    expect(go.disabled).toBe(true)
    t.host.querySelector<HTMLButtonElement>('.adv-battle-slot-card')!.click()
    expect(t.host.querySelectorAll('.adv-battle-slot.empty')).toHaveLength(3)
    t.host.querySelector<HTMLButtonElement>('.adv-battle-unit[data-unit="e2"]')!.click()
    expect(t.host.querySelector('.adv-battle-unit.enemy.active')?.getAttribute('data-unit')).toBe('e2')
    for (let i = 0; i < 3; i++) t.host.querySelector<HTMLButtonElement>('.adv-battle-card:not([disabled])')!.click()
    expect(go.disabled).toBe(false)
    expect(t.host.querySelector('.adv-battle-picked')!.textContent).toContain('→ 暗影')
  })
  it('多格敌方重复点选逐格切换，目标格随整组行动提交', () => {
    const encounter: EncounterData = { ...ENCOUNTER, enemies: [{ unit: 'test:slime', cell: 4, cells: [4, 1, 5], cellDef: { '1': 0, '4': 2000, '5': 4000 } }] }
    const t = setup(11, undefined, undefined, encounter)
    const plate = t.host.querySelector<HTMLButtonElement>('.adv-battle-unit[data-unit="e0"]')!
    expect(plate.textContent).toContain('格 5')
    plate.click()
    expect(t.host.querySelector('.adv-battle-unit[data-unit="e0"]')!.textContent).toContain('格 6')
    plate.click()
    expect(t.host.querySelector('.adv-battle-unit[data-unit="e0"]')!.textContent).toContain('格 2')
    for (let i = 0; i < 3; i++) t.host.querySelector<HTMLButtonElement>('.adv-battle-card:not([disabled])')!.click()
    expect(t.host.querySelector('.adv-battle-picked')!.textContent).toContain('格 2')
    t.host.querySelector<HTMLButtonElement>('.adv-battle-go')!.click()
    const action = t.dispatches[0] as { actions: Array<{ targetCell?: number }> }
    expect(action.actions.map((pick) => pick.targetCell)).toEqual([1, 1, 1])
  })
  it('主动技能在单位栏显示；单体技能先选任意存活单位，不推进回合', async () => {
    const t = setup(11, (st) => {
      st.units.find((u) => u.id === 'a0')!.skills.push({
        id: 'mark', cooldown: 2, remaining: 0, target: 'target',
        effects: [{ effect: 'buff', stat: 'atk', value: 0.1, turns: 1, to: 'target' }],
      })
    })
    const skill = t.host.querySelector<HTMLButtonElement>('.adv-battle-skill')!
    expect(skill.textContent).toBe('mark')
    skill.click()
    expect(t.host.querySelector('.adv-battle-skill-picker')).not.toBeNull()
    expect(t.host.querySelectorAll('.adv-battle-skill-target')).toHaveLength(6)
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
    t.host.querySelector<HTMLButtonElement>('.adv-battle-skill-target[data-unit="a1"]')!.click()
    await idle()
    expect(t.state().turn).toBe(1)
    expect(t.state().units.find((u) => u.id === 'a0')!.skills[0]!.remaining).toBe(2)
    expect(t.state().units.find((u) => u.id === 'a1')!.statuses.some((s) => s.key === 'atk')).toBe(true)
    expect(t.host.querySelector('.adv-battle-skill-picker')).toBeNull()
  })
  it('即时技能被规则拒绝后保留错误提示，状态与手牌不推进', async () => {
    const t = setup(11, (st) => {
      st.units[0]!.skills.push({ id: 'guard', cooldown: 2, remaining: 0, target: 'self', effects: [{ effect: 'buff', stat: 'def', value: 0.1, turns: 1, to: 'self' }] })
    }, new Error('即时技能仍在冷却'))
    const before = structuredClone(t.state())
    t.host.querySelector<HTMLButtonElement>('.adv-battle-skill')!.click()
    await idle()
    expect(t.host.querySelector('.adv-battle-info')!.textContent).toContain('冷却')
    expect(t.state()).toEqual(before)
  })
  it('重抽即使得到相同手牌也清空旧选择，可以重新选满三张', async () => {
    const t = setup(11, (s) => {
      s.units[1]!.hp = s.units[2]!.hp = 0
      s.hand = Array.from({ length: 5 }, () => ({ owner: 'a0', card: 0 }))
      s.units[0]!.skills.push({ id: 'draw', cooldown: 2, remaining: 0, target: 'self', effects: [{ effect: 'support', kind: 'redraw', to: 'self', mode: 'kind', card: 'gather' }] })
    })
    const before = structuredClone(t.state().hand)
    for (let i = 0; i < 3; i++) t.host.querySelector<HTMLButtonElement>('.adv-battle-card:not([disabled])')!.click()
    expect(t.host.querySelector<HTMLButtonElement>('.adv-battle-go')!.disabled).toBe(false)
    t.host.querySelector<HTMLButtonElement>('.adv-battle-skill')!.click()
    await idle()
    expect(t.state().hand).toEqual(before)
    expect(t.host.querySelectorAll('.adv-battle-slot.empty')).toHaveLength(3)
    expect(t.host.querySelector<HTMLButtonElement>('.adv-battle-go')!.disabled).toBe(true)
    expect(t.state().units[0]!.skills[0]!.remaining).toBe(2)
    for (let i = 0; i < 3; i++) t.host.querySelector<HTMLButtonElement>('.adv-battle-card:not([disabled])')!.click()
    expect(t.host.querySelector<HTMLButtonElement>('.adv-battle-go')!.disabled).toBe(false)
  })
  it('无候选的重抽保留已选卡与冷却，并显示拒绝原因', async () => {
    const t = setup(11, (s) => {
      s.units = s.units.map((u) => ({ ...u, cards: Array.from({ length: 5 }, () => ({ kind: 'build' as const })) }))
      s.units[0]!.skills.push({ id: 'draw', cooldown: 2, remaining: 0, target: 'self', effects: [{ effect: 'support', kind: 'redraw', to: 'self', mode: 'kind', card: 'gather' }] })
    })
    t.host.querySelector<HTMLButtonElement>('.adv-battle-card')!.click()
    const before = structuredClone(t.state())
    t.host.querySelector<HTMLButtonElement>('.adv-battle-skill')!.click()
    await idle()
    expect(t.state()).toEqual(before)
    expect(t.host.querySelectorAll('.adv-battle-slot-card')).toHaveLength(1)
    expect(t.host.querySelector('.adv-battle-info')!.textContent).toContain('没有可用候选卡')
    expect(t.host.querySelector<HTMLButtonElement>('.adv-battle-skill')!.disabled).toBe(false)
  })
  it('冷却加速展示中文状态和图标，结算后技能按钮按加速结果更新', async () => {
    const t = setup(11, (s) => {
      s.units[0]!.skills.push({ id: 'guard', name: '守护', cooldown: 4, remaining: 4, target: 'self', effects: [] })
      s.units[0]!.statuses.push({ effect: 'enhance', key: 'cooldown-haste', chance: 1, value: 0, by: 'ally', expires: 9, origin: 'passive' })
    })
    await idle()
    expect(t.calls).toContain('icon assets/framework/image/battle/status/enhance-cooldown-haste.png')
    expect(t.host.querySelector('.adv-battle-status')?.getAttribute('title')).toContain('技能冷却加速')
    expect(t.host.querySelector('.adv-battle-skill')!.textContent).toBe('守护（冷却 4）')
    const notices: string[] = []
    const observer = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) if (node.textContent) notices.push(node.textContent)
    })
    observer.observe(t.host, { childList: true, subtree: true })
    try { await playTurn(t.host) } finally { observer.disconnect() }
    expect(t.host.querySelector('.adv-battle-skill')!.textContent).toBe('守护（冷却 2）')
    expect(notices.some((text) => text.includes('冷却加速 ×1'))).toBe(true)
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
  })
  it('出击后回合推进；打到分出胜负：结算一次、回合数与画面一致；「继续」退栈', async () => {
    const t = setup()
    await playTurn(t.host)
    expect(t.state().turn).toBe(2)
    expect(t.host.querySelector('.adv-battle-info')!.textContent).toContain('第 2 回合')
    for (let i = 0; i < 40 && !t.host.querySelector('.adv-battle-result'); i++) await playTurn(t.host)
    const result = t.host.querySelector('.adv-battle-result')!
    expect(result).not.toBeNull()
    expect(t.settled()).toBe(1)
    expect(result.textContent).toContain(`用了 ${t.state().turn} 回合`)
    expect(t.host.querySelector('.adv-battle-info')!.textContent).toContain(`第 ${t.state().turn} 回合`)
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
    result.querySelector<HTMLButtonElement>('[data-skin="battle.button.continue"]')!.click()
    expect(t.backs()).toBe(1)
  })
  it('限回合评价显示完成而不是胜败，并只结算一次（Q111）', async () => {
    const t = setup(11, undefined, undefined, { ...ENCOUNTER, turnLimit: 1, onTurnLimit: 'complete' })
    await playTurn(t.host)
    const result = t.host.querySelector('.adv-battle-result')!
    expect(result.textContent).toContain('完成')
    expect(result.textContent).not.toContain('败北')
    expect(result.classList.contains('complete')).toBe(true)
    expect(t.settled()).toBe(1)
  })
  it('AUTO 自动提交整组并完成限回合战斗；手工选卡禁用（Q111）', async () => {
    const t = setup(11, undefined, undefined, { ...ENCOUNTER, allyControl: 'auto', turnLimit: 1 }, 'lose')
    await idle()
    expect(t.dispatches).toEqual([{ kind: 'turn', actions: [{ auto: true }] }])
    expect(t.state().outcome).toBe('lose')
    expect(t.host.querySelector('.adv-battle-result')).not.toBeNull()
    expect(t.settled()).toBe(1)
    t.dispose()
  })
  it('AUTO 失败后停在错误信息，不形成自动重试循环', async () => {
    const t = setup(11, undefined, new Error('停止自动测试'), { ...ENCOUNTER, allyControl: 'auto' })
    for (let i = 0; i < 5; i++) await idle()
    expect(t.dispatches).toHaveLength(1)
    expect(t.host.querySelector('.adv-battle-info')!.textContent).toContain('停止自动测试')
  })
  it('Esc 开关战斗菜单、不退出；菜单里「设置」经导航打开；结算画面上 Esc 等于「继续」', async () => {
    const t = setup()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(t.host.querySelectorAll('.adv-battle-menu')).toHaveLength(1)
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
    const settings = [...t.host.querySelectorAll<HTMLButtonElement>('.adv-battle-menu button')].find((b) => b.textContent === '设置')!
    settings.click()
    expect(t.calls).toContain('navigate core:settings')
    expect(t.host.querySelectorAll('.adv-battle-menu')).toHaveLength(0)
    expect(t.backs()).toBe(0)
    for (let i = 0; i < 40 && !t.host.querySelector('.adv-battle-result'); i++) await playTurn(t.host)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(t.backs()).toBe(1)
  })
  it('原主接力槽满时已选的那张出现接力按钮，点按依次换接力对象', () => {
    // 开局前把第一张手牌原主的接力槽填满
    const t = setup(11, (s) => { s.units.find((u) => u.id === s.hand[0]!.owner)!.gauge = s.ruleset.relayGauge })
    t.host.querySelector<HTMLButtonElement>('.adv-battle-card')!.click()
    const relay = t.host.querySelector<HTMLButtonElement>('.adv-battle-relay')
    expect(relay).not.toBeNull()
    relay!.click()
    expect(t.host.querySelector('.adv-battle-relay')!.textContent).toMatch(/^接力 → /)
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
  })
  it('名牌上画状态图标（同种合成一个），角上是剩余回合；默认在明细里看当前目标，点我方名牌改看她', async () => {
    const put = (st: PackState, id: string, x: Pick<Status, 'effect' | 'key'> & Partial<Status>) => st.units.find((u) => u.id === id)!.statuses.push({ value: 0, by: 'ally', expires: 3, ...x })
    const t = setup(11, (st) => {
      put(st, 'e0', { effect: 'debuff', key: 'def', value: 0.15 })
      put(st, 'e0', { effect: 'debuff', key: 'def', value: 0.1, expires: 4 })
      put(st, 'e0', { effect: 'ailment', key: 'poison', value: 0.04, expires: 2 })
      put(st, 'a0', { effect: 'buff', key: 'atk', value: 0.2, expires: 2 })
    })
    await idle()
    const plate = t.host.querySelector('.adv-battle-unit[data-unit="e0"]')!
    const icons = [...plate.querySelectorAll('.adv-battle-status')]
    expect(icons.map((i) => i.className)).toEqual(['adv-battle-status debuff', 'adv-battle-status ailment'])
    expect(icons.map((i) => i.querySelector('.adv-battle-status-turns')!.textContent)).toEqual(['3', '1'])
    expect(icons[0]!.getAttribute('aria-label')).toBe('防御下降 15%；防御下降 10%（剩 3 回合）')
    expect(icons[0]!.querySelector('img')?.getAttribute('src')).toBe(PIXEL)
    expect(t.calls).toContain('icon assets/framework/image/battle/status/debuff-def.png')
    expect(t.calls).toContain('icon assets/framework/image/battle/status/ailment-poison.png')
    const detail = t.host.querySelector<HTMLElement>('.adv-battle-detail')!
    expect(detail.hidden).toBe(false)
    expect(detail.textContent).toContain('毒（每回合 4%）　剩 1 回合')
    t.host.querySelector<HTMLButtonElement>('.adv-battle-unit[data-unit="a0"]')!.click()
    expect(detail.textContent).toContain('攻击上升 20%　剩 1 回合')
    expect(skinCoverage(t.host)).toEqual({ missing: [], unknown: [] })
    t.dispose()
    expect(t.calls).toContain('release assets/framework/image/battle/status/debuff-def.png')
  })
  it('我方全员被控制、没有手牌时，「出击」换成「跳过」，点了直接进入下一回合', async () => {
    const t = setup(11, (st) => {
      for (const u of st.units) if (u.side === 'ally') u.statuses.push({ effect: 'ailment', key: 'stun', value: 0, by: 'enemy', expires: 99 })
      st.hand = []
    })
    const go = t.host.querySelector<HTMLButtonElement>('.adv-battle-go')!
    expect(go.textContent).toBe('跳过')
    expect(go.disabled).toBe(false)
    expect(t.host.querySelector('.adv-battle-info')!.textContent).toContain('无法行动')
    go.click()
    for (let i = 0; i < 20 && t.state().turn === 1; i++) await idle()
    await idle()
    expect(t.state().turn).toBe(2)
    expect(t.host.querySelector('.adv-battle-go')!.textContent).toBe('跳过')
  })
  it('撤下即关掉舞台场景、移除返回键监听', () => {
    const t = setup()
    t.dispose()
    expect(t.calls).toContain('dispose')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(t.backs()).toBe(0)
  })
  it('异步结算完成前保持操作按钮禁用，迟到的状态图标就地补绘而不冲掉演出标记或重开按钮', async () => {
    // 1. async settle() 等待期间，busy 必须维持，HUD／控制／手牌／队伍按钮不可用
    const deps: PackDeps = { lookup: lookup(), slots: { turnOrder: (i, impl) => impl(i), targeting: (i, impl) => impl(i), formula: (i, impl) => impl(i) }, ai: (i, impl) => impl(i), defaultAi: searchAi }
    const spec = setupBattle(ENCOUNTER, 11, deps)
    let rt: BattleRuntime = readSpec(spec)
    let settling = false
    let finishSettle!: (result: ReturnType<typeof settle>['result']) => void
    const host1 = document.createElement('div')
    host1.style.width = '900px'
    document.body.append(host1)
    nodes.push(host1)
    const dispose1 = battleScreen({
      host: {
        dispatch: async () => {
          const data = structuredClone(rt.frame.data) as unknown as PackState
          data.outcome = 'win'
          rt = { ...rt, frame: { ...rt.frame, data: data as never, result: { outcome: 'win', turns: data.turn } } }
        },
        settle: () => new Promise((resolve) => {
          settling = true
          finishSettle = resolve
        }),
      },
      state: { snapshot: () => snapshot(rt) },
      scenes: () => undefined,
      delay: async () => {},
      warn: () => {},
    }).render(host1, { params: { encounter: 'test:fight' }, navigate: () => {}, back: () => true })
    for (let i = 0; i < 3; i++) host1.querySelector<HTMLButtonElement>('.adv-battle-card:not([disabled])')!.click()
    host1.querySelector<HTMLButtonElement>('.adv-battle-go')!.click()
    for (let i = 0; i < 20 && !settling; i++) await idle()
    expect(settling).toBe(true)
    expect(host1.querySelector('.adv-battle-result')).toBeNull()
    for (const btn of host1.querySelectorAll<HTMLButtonElement>('.adv-battle-go, .adv-battle-picked button, .adv-battle-hand button, .adv-battle-team button, .adv-battle-hud .adv-battle-unit.enemy')) {
      expect(btn.disabled).toBe(true)
    }
    finishSettle({ outcome: 'win', turns: 1 })
    for (let i = 0; i < 20 && !host1.querySelector('.adv-battle-result'); i++) await idle()
    expect(host1.querySelector<HTMLButtonElement>('.adv-battle-result button')?.disabled).toBe(false)
    for (const btn of host1.querySelectorAll<HTMLButtonElement>('.adv-battle-hud button')) expect(btn.disabled).toBe(true)
    dispose1()

    // 2. 迟到图标就地修补 [data-vpath]；保留 .acting、弹窗与已禁用的 HUD 按钮；图标失败可恢复且撤下后不再告警
    const pendingIcons = new Map<string, { resolve: (v: { url: string; dispose(): void } | undefined) => void; reject: (err: unknown) => void }>()
    const iconAttempts = new Map<string, number>()
    const warns: string[] = []
    let disposedCount = 0
    const spec2 = setupBattle(ENCOUNTER, 11, deps)
    const state2 = spec2.data as unknown as PackState
    state2.units.find((u) => u.id === 'e0')!.statuses.push(
      { effect: 'debuff', key: 'def', value: 0.2, by: 'ally', expires: 3 },
      { effect: 'ailment', key: 'poison', value: 0.04, by: 'ally', expires: 3 },
    )
    const rt2 = readSpec(spec2)
    const host2 = document.createElement('div')
    host2.style.width = '900px'
    document.body.append(host2)
    nodes.push(host2)
    const dispose2 = battleScreen({
      host: { dispatch: async () => {}, settle: async () => settle(rt2).result },
      state: { snapshot: () => snapshot(rt2) },
      scenes: () => undefined,
      delay: async () => {},
      warn: (m) => void warns.push(m),
      icon: (vpath) => {
        iconAttempts.set(vpath, (iconAttempts.get(vpath) ?? 0) + 1)
        return new Promise((resolve, reject) => { pendingIcons.set(vpath, { resolve, reject }) })
      },
    }).render(host2, { params: { encounter: 'test:fight' }, navigate: () => {}, back: () => true })
    const defVpath = 'assets/framework/image/battle/status/debuff-def.png'
    const poisonVpath = 'assets/framework/image/battle/status/ailment-poison.png'
    const plate = host2.querySelector<HTMLButtonElement>('.adv-battle-unit[data-unit="e0"]')!
    expect(plate.querySelector(`.adv-battle-status[data-vpath="${defVpath}"] .adv-battle-status-icon`)).toBeNull()
    plate.classList.add('acting')
    plate.disabled = true
    const popup = document.createElement('span')
    popup.className = 'adv-battle-popup'
    popup.textContent = '123'
    plate.append(popup)

    pendingIcons.get(defVpath)!.resolve({ url: PIXEL, dispose: () => { disposedCount++ } })
    await idle()
    expect(host2.querySelector<HTMLButtonElement>('.adv-battle-unit[data-unit="e0"]')).toBe(plate)
    expect(plate.classList.contains('acting')).toBe(true)
    expect(plate.disabled).toBe(true)
    expect(plate.querySelector('.adv-battle-popup')?.textContent).toBe('123')
    expect(plate.querySelector(`.adv-battle-status[data-vpath="${defVpath}"] .adv-battle-status-icon`)?.getAttribute('src')).toBe(PIXEL)
    expect(host2.querySelector(`.adv-battle-detail-item[data-vpath="${defVpath}"] .adv-battle-status-icon`)?.getAttribute('src')).toBe(PIXEL)

    pendingIcons.get(poisonVpath)!.reject(new Error('临时读取失败'))
    await idle()
    expect(warns).toHaveLength(1)
    // 失败清出缓存后，刷新界面会再次尝试加载；但在界面撤下后的迟到拒绝不再告警
    host2.querySelector<HTMLButtonElement>('.adv-battle-unit[data-unit="a0"]')!.click()
    host2.querySelector<HTMLButtonElement>('.adv-battle-unit[data-unit="e0"]')!.click()
    expect(iconAttempts.get(poisonVpath)).toBe(2)
    dispose2()
    pendingIcons.get(poisonVpath)!.reject(new Error('撤下后迟到失败'))
    await idle()
    expect(warns).toHaveLength(1)
    expect(disposedCount).toBe(1)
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
