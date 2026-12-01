// Growth 养成页 core:growth（Q113）：真实 DOM、键盘强化、余额与上限展示、旗标订阅刷新、返回与撤下清理。
import '../../src/shell/shell.css'
import '../../src/shell/growth.css'
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { growthScreen } from '../../src/core/growth/screen'
import { createGrowthLogic, defaultCap, defaultCost, tableFormula } from '../../src/core/growth/logic'
import type { GrowthItem, GrowthProfile, GrowthTable } from '../../src/core/growth/data'
import { createFlags } from '../../src/core/scriptplay/flags'
import { Navigator, ScreenSlot } from '../../src/core/platform/screens'
import { mountScreenHost } from '../../src/shell/screen-host'
import type { IrText, TextRun } from '../../src/shared/ir'
import { startKernel } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import { skinCoverage } from '../helpers/skin-coverage'
import { createSkinEngine } from '../../src/shell/skin-engine'

const nodes: HTMLElement[] = []
const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  for (const node of nodes.splice(0)) node.remove()
})
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

const table: GrowthTable = {
  levels: {
    1: { stats: { power: 10 } },
    2: { stats: { power: 13 }, cost: [{ item: 'demo:shard', count: 2 }] },
  },
}
const definitions: Record<string, GrowthItem> = { 'demo:shard': { name: { key: 'demo:shard-name' }, count: 'demo:shard' } }

function setup(options: { delayedText?: boolean; navigation?: boolean; awakening?: boolean; equipment?: boolean; skills?: boolean } = {}) {
  const flags = createFlags()
  const profiles = new Map<string, GrowthProfile>([['demo:hero', { table: 'demo:hero', level: 'demo:hero.level', ...(options.equipment ? { equipments: { 'demo:sword': 'demo:worn' } } : {}) }]])
  const notices: unknown[] = []
  const services = createGrowthLogic({
    units: () => [],
    skillUps: { ids: () => options.skills ? ['demo:strike'] : [], get: () => ({ target: 'demo:hero', skill: 'demo:strike', level: 'demo:skill-level', cap: 2, costs: { 1: [{ item: 'demo:shard', count: 2 }] } }) },
    equipments: { ids: () => options.equipment ? ['demo:sword'] : [], get: () => ({ name: '剑', count: 'demo:sword-count', stats: { power: 5 } }) },
    awakenings: { ids: () => options.awakening ? ['demo:first'] : [], get: () => ({ profile: 'demo:hero', tier: 1, table: 'demo:next', level: 'demo:next-level', flag: 'demo:awakened', cost: [{ item: 'demo:shard', count: 2 }] }) }, awakened: () => {},
    profiles: Object.assign(profiles, { ids: () => [...profiles.keys()] }),
    tables: new Map([['demo:hero', table], ['demo:next', { levels: { 1: { stats: { power: 30 } } } }]]),
    items: Object.assign(new Map(Object.entries(definitions)), { ids: () => Object.keys(definitions) }),
    flags: () => flags,
    owners: () => new Set(['demo']),
    formula: () => ({ name: 'table', impl: tableFormula }),
    resolveCap: defaultCap,
    resolveCost: defaultCost,
    enhanced: (payload) => notices.push(payload),
  })
  const pending: Array<(runs: readonly TextRun[]) => void> = []
  const warnings: string[] = []
  let enhanceCalls = 0
  const stats = { awaken: services.stats.awaken, read: services.stats.read, enhance: (target: string) => { enhanceCalls++; return services.stats.enhance(target) } }
  const entry = growthScreen({
    stats, items: services.items, skills: services.skills, equipments: services.equipments, equipmentOptions: () => options.equipment ? ['demo:sword'] : [],
    definitions: { get: (id) => definitions[id] },
    flags: () => flags,
    text: () => async (text: IrText): Promise<readonly TextRun[]> => {
      if (options.delayedText) return new Promise((resolve) => { pending.push(resolve) })
      return typeof text === 'object' && !Array.isArray(text) && 'key' in text ? [{ text: '碎片' }] : [{ text: String(text) }]
    },
    warn: (message) => warnings.push(message),
  })
  const area = document.createElement('div')
  document.body.append(area)
  nodes.push(area)
  const calls: string[] = []
  let navigator: Navigator | undefined
  let dispose: () => void
  if (options.navigation) {
    const screens = new ScreenSlot({ name: 'ui:screen@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' }, () => undefined)
    screens.registerBuiltin('core:home', { screen: 'core:home', render: (container) => { (container as HTMLElement).append('主页'); return () => {} } })
    screens.registerBuiltin('core:growth', entry)
    navigator = new Navigator(screens, () => {})
    const host = mountScreenHost({ navigator, resolve: (name) => screens.resolve(name), container: () => area, mounted: () => {}, failed: (error) => calls.push(`failed:${String(error)}`) }, { screen: 'core:home' })
    navigator.open('core:growth', { target: 'demo:hero' })
    dispose = () => host.dispose()
  } else {
    dispose = entry.render(area, { params: { target: 'demo:hero' }, navigate: () => {}, back: () => { calls.push('back'); return true } })
  }
  cleanups.push(dispose)
  return { area, flags, services, notices, warnings, pending, calls, navigator, dispose, enhanceCalls: () => enhanceCalls }
}

const button = (area: HTMLElement, text: string) => [...area.querySelectorAll('button')].find((b) => b.textContent === text)!

describe('Growth 养成页', () => {
  it('显示等级、属性、下一级消耗与余额；键盘按下强化只调一次并播报结果', async () => {
    const t = setup()
    await tick()
    expect(t.area.querySelector('.adv-growth-target')!.textContent).toBe('demo:hero')
    expect(t.area.querySelector('.adv-growth-level')!.textContent).toBe('等级 1 / 2（觉醒 0）')
    expect(t.area.querySelector('.adv-growth-stats')!.textContent).toBe('power10')
    expect(t.area.querySelector('.adv-growth-cost')!.textContent).toBe('碎片 需要 2，持有 0')
    expect(t.area.querySelector('.adv-growth-owned')!.textContent).toContain('还没有素材')
    const status = t.area.querySelector('.adv-growth-status')!
    expect(status.getAttribute('aria-live')).toBe('polite')

    const enhance = button(t.area, '强化')
    enhance.focus()
    await userEvent.keyboard('{Enter}')
    expect(t.enhanceCalls()).toBe(1)
    expect(status.getAttribute('role')).toBe('alert')
    expect(status.textContent).toContain('素材不足')
    expect(t.flags.snapshot()).toEqual({})

    t.services.items.grant('demo:shard', 3)
    await tick()
    expect(t.area.querySelector('.adv-growth-cost')!.textContent).toBe('碎片 需要 2，持有 3')
    expect(t.area.querySelector('.adv-growth-owned')!.textContent).toBe('持有素材碎片 × 3')
    enhance.focus()
    await userEvent.keyboard('{Enter}')
    expect(t.enhanceCalls()).toBe(2)
    expect(status.getAttribute('role')).toBe('status')
    expect(status.textContent).toBe('强化成功：等级 1 → 2')
    expect(t.notices).toHaveLength(1)
    expect(t.area.querySelector('.adv-growth-level')!.textContent).toBe('等级 2 / 2（觉醒 0）')
    expect(t.area.querySelector('.adv-growth-next')!.textContent).toBe('已达等级上限。')
    expect(enhance.disabled).toBe(true)
    expect(t.flags.snapshot()).toEqual({ 'demo:shard': 1, 'demo:hero.level': 2 })
  })

  it('读取失败时禁用强化并显示错误；旗标恢复正常后自动重画', async () => {
    const t = setup()
    t.flags.apply({ flag: 'demo:hero.level', op: 'set', value: 'bad' })
    await tick()
    const status = t.area.querySelector('.adv-growth-status')!
    expect(status.getAttribute('role')).toBe('alert')
    expect(status.textContent).toContain('正整数')
    expect(button(t.area, '强化').disabled).toBe(true)
    t.flags.apply({ flag: 'demo:hero.level', op: 'set', value: 1 })
    await tick()
    expect(status.textContent).toBe('')
    expect(button(t.area, '强化').disabled).toBe(false)
  })

  it('撤下后退订旗标、移除页面；迟到的文本解析不写入已撤下的页面', async () => {
    const t = setup({ delayedText: true })
    const label = t.area.querySelector('.adv-growth-item-name')!
    expect(label.textContent).toBe('demo:shard-name')
    t.dispose()
    expect(t.area.querySelector('.adv-growth')).toBeNull()
    for (const resolve of t.pending.splice(0)) resolve([{ text: '迟到的名字' }])
    await tick()
    expect(label.textContent).toBe('demo:shard-name')
    t.services.items.grant('demo:shard')
    await tick()
    expect(t.area.childElementCount).toBe(0)
    expect(t.warnings).toEqual([])
  })

  it('参数只收 target；返回只退栈，不清等级或素材', async () => {
    const entry = growthScreen({ stats: { awaken: () => { throw new Error('不该调用') }, read: () => { throw new Error('不该调用') }, enhance: () => { throw new Error('不该调用') } }, items: { list: () => [], balance: () => 0, grant: () => 0 }, definitions: { get: () => undefined }, flags: () => undefined, text: () => undefined, warn: () => {} })
    const host = document.createElement('div')
    expect(() => entry.render(host, { params: {}, navigate: () => {}, back: () => true })).toThrow('target')
    expect(() => entry.render(host, { params: { target: 'demo:hero', extra: 1 }, navigate: () => {}, back: () => true })).toThrow('不认识的参数')
    expect(host.childElementCount).toBe(0)

    const t = setup({ navigation: true })
    t.services.items.grant('demo:shard', 2)
    await tick()
    expect(t.navigator!.current()?.name).toBe('core:growth')
    await userEvent.click(button(t.area, '强化'))
    await userEvent.click(button(t.area, '返回'))
    expect(t.navigator!.current()?.name).toBe('core:home')
    expect(t.area.textContent).toBe('主页')
    expect(t.flags.snapshot()).toEqual({ 'demo:shard': 0, 'demo:hero.level': 2 })
    expect(t.calls).toEqual([])
  })
})

describe('Growth 养成页经真实根插件登记', () => {
  it('core:growth 由 Growth 登记进 ui:screen@1，读取真实数据包与旗标', async () => {
    const h = await startKernel({ growth: true })
    cleanups.push(() => void h.dispose())
    const files = await makeUnit({ ...baseManifest, id: 'demo.growth-ui', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
      'data/growth/profiles/demo/hero.json': JSON.stringify({ value: { table: 'demo:hero', level: 'demo:hero.level' } }),
      'data/growth/tables/demo/hero.json': JSON.stringify({ value: table }),
      'data/growth/items/demo/shard.json': JSON.stringify({ value: { name: '碎片', count: 'demo:shard' } }),
    })
    expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
    const screens = h.root.get('ui:screen@1') as { resolve(name: string): { name: string; impl: { render(container: unknown, options: unknown): () => void } } | undefined }
    const resolved = screens.resolve('core:growth')
    expect(resolved?.name).toBe('core:growth')
    const entry = resolved!.impl
    const host = document.createElement('div')
    document.body.append(host)
    nodes.push(host)
    const dispose = entry.render(host, { params: { target: 'demo:hero' }, navigate: () => {}, back: () => true })
    cleanups.unshift(dispose)
    expect(host.querySelector('.adv-growth-level')!.textContent).toBe('等级 1 / 2（觉醒 0）')
    ;(h.root.get('growth:items') as { grant(item: string, count?: number): number }).grant('demo:shard', 2)
    await tick()
    await userEvent.click([...host.querySelectorAll('button')].find((b) => b.textContent === '强化')!)
    expect(host.querySelector('.adv-growth-level')!.textContent).toBe('等级 2 / 2（觉醒 0）')
    expect((h.root.get('state:flags') as { get(name: string): unknown }).get('demo:hero.level')).toBe(2)
  })
})

it('键盘觉醒换表，返回保留旧阶等级与觉醒旗标', async () => {
  const t = setup({ awakening: true })
  expect(button(t.area, '觉醒').disabled).toBe(true)
  t.services.items.grant('demo:shard', 4)
  await userEvent.click(button(t.area, '强化'))
  button(t.area, '觉醒').focus()
  await userEvent.keyboard('{Enter}')
  expect(t.area.querySelector('.adv-growth-level')!.textContent).toBe('等级 1 / 1（觉醒 1）')
  expect(t.flags.get('demo:hero.level')).toBe(2)
  expect(t.flags.has('demo:next-level')).toBe(false)
  expect(t.area.querySelector('[aria-live]')!.textContent).toContain('觉醒成功')
  expect(button(t.area, '觉醒').disabled).toBe(true)
})

it('装备区键盘穿戴、订阅刷新与卸下，不扣持有数量', async () => {
  const t = setup({ equipment: true })
  t.services.equipments.grant('demo:sword')
  await tick()
  button(t.area, '装备').focus()
  await userEvent.keyboard('{Enter}')
  expect(t.area.querySelector('.adv-growth-stats')!.textContent).toBe('power15')
  expect(t.flags.get('demo:sword-count')).toBe(1)
  expect(t.area.querySelector('[aria-live]')!.textContent).toContain('装备成功')
  await userEvent.click(button(t.area, '卸下'))
  expect(t.area.querySelector('.adv-growth-stats')!.textContent).toBe('power10')
  t.dispose()
  t.services.equipments.equip('demo:hero', 'demo:sword')
  await tick()
  expect(t.area.childElementCount).toBe(0)
})

it('技能区键盘强化、余额不足播报与上限禁用', async () => {
  const t = setup({ skills: true })
  button(t.area, '强化技能').focus()
  await userEvent.keyboard('{Enter}')
  expect(t.area.querySelector('[aria-live]')!.textContent).toContain('素材不足')
  t.services.items.grant('demo:shard', 2)
  await tick()
  button(t.area, '强化技能').focus()
  await userEvent.keyboard('{Enter}')
  expect(t.flags.get('demo:skill-level')).toBe(2)
  expect(t.flags.get('demo:shard')).toBe(0)
  expect(button(t.area, '强化技能').disabled).toBe(true)
  expect(t.area.querySelector('[aria-live]')!.textContent).toContain('技能强化成功')
})

it('装备或技能消耗的道具余额旗标无效时仅在对应行提示读取失败，不崩坏页面与主角强化', async () => {
  const t = setup({ equipment: true, skills: true })
  t.flags.apply({ flag: 'demo:shard', op: 'set', value: -1 })
  t.flags.apply({ flag: 'demo:sword-count', op: 'set', value: 'bad-count' })
  await tick()
  expect(t.area.querySelector('.adv-growth-level')!.textContent).toBe('等级 1 / 2（觉醒 0）')
  expect(t.area.textContent).toContain('读取失败')
  expect(t.area.querySelectorAll('div[aria-label="技能强化"] li')[0]!.textContent).toContain('读取失败')
  expect(button(t.area, '强化').disabled).toBe(false)
})

it('全展开态与空素材态全皮肤名覆盖，并支持皮肤引擎换皮与撤回', async () => {
  const t = setup({ awakening: true, equipment: true, skills: true })
  await tick()
  expect(t.area.querySelector('.adv-growth-empty')).not.toBeNull()
  expect(skinCoverage(t.area)).toEqual({ missing: [], unknown: [] })

  t.services.items.grant('demo:shard', 3)
  t.services.equipments.grant('demo:sword', 1)
  await tick()
  expect(skinCoverage(t.area)).toEqual({ missing: [], unknown: [] })

  const enhanceBtn = t.area.querySelector<HTMLElement>('[data-skin="growth.button.enhance"]')!
  const nextBox = t.area.querySelector<HTMLElement>('[data-skin="growth.next"]')!
  const equipToggle = t.area.querySelector<HTMLElement>('[data-skin="growth.equipment.toggle"]')!
  const beforeEnhanceBg = getComputedStyle(enhanceBtn).backgroundColor
  const beforeEnhanceImage = getComputedStyle(enhanceBtn).backgroundImage
  const beforeNextBg = getComputedStyle(nextBox).backgroundColor
  const beforeNextBorder = getComputedStyle(nextBox).borderTopColor
  const beforeEquipBg = getComputedStyle(equipToggle).backgroundColor
  expect(beforeEnhanceImage).toContain('linear-gradient')

  const controlsJson = {
    'growth.button.enhance': { background: '#123456', radius: 10 },
    'growth.next': { background: '#224466', borderColor: '#335577' },
    'growth.equipment.toggle': { background: '#654321' },
  }
  const engine = createSkinEngine({
    entries: () => [{ name: '养成皮肤', controls: 'assets/demo/skin/controls.json' }],
    async acquire(vpath) { return { value: vpath.endsWith('controls.json') ? controlsJson : {} } },
    release() {},
    degrade() {},
  })
  cleanups.push(() => engine.dispose())
  await engine.apply('养成皮肤')
  await expect.poll(() => getComputedStyle(enhanceBtn).backgroundColor).toBe('rgb(18, 52, 86)')
  expect(getComputedStyle(enhanceBtn).backgroundImage).toBe('none')
  expect(getComputedStyle(enhanceBtn).borderTopLeftRadius).toBe('10px')
  expect(getComputedStyle(nextBox).backgroundColor).toBe('rgb(34, 68, 102)')
  expect(getComputedStyle(nextBox).borderTopColor).toBe('rgb(51, 85, 119)')
  await expect.poll(() => getComputedStyle(equipToggle).backgroundColor).toBe('rgb(101, 67, 33)')

  await engine.apply(undefined)
  await expect.poll(() => getComputedStyle(enhanceBtn).backgroundColor).toBe(beforeEnhanceBg)
  await expect.poll(() => getComputedStyle(enhanceBtn).backgroundImage).toContain('linear-gradient')
  expect(getComputedStyle(nextBox).backgroundColor).toBe(beforeNextBg)
  expect(getComputedStyle(nextBox).borderTopColor).toBe(beforeNextBorder)
  await expect.poll(() => [beforeEquipBg, 'rgb(248, 250, 253)'].includes(getComputedStyle(equipToggle).backgroundColor)).toBe(true)
  expect(document.querySelector('style[data-adv-skin]')).toBeNull()
})
