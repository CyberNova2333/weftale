// 界面实现位与导航栈（设计文稿附录 D Q74，doc-v1.64.0）：不起 Kernel，直接驱动。
import { describe, expect, it } from 'vitest'
import { Navigator, ScreenDefaults, ScreenSlot, validateScreenDefault, type ScreenDefault, type ScreenEntry } from '../../src/core/platform/screens'
import { Registry } from '../../src/shared/registry'

const decl = { name: 'ui:screen@1', policy: 'public' as const, cardinality: 'multi' as const, onUnload: 'vacant' as const }
const entry = (screen: string, tag = screen): ScreenEntry & { tag: string } => ({ screen, tag, render: () => () => {} })

/** 模拟插件经服务代理登记：给实现位挂一个最小的调用方上下文。 */
function asPlugin(slot: ScreenSlot) {
  const disposers: Array<() => void> = []
  ;(slot as unknown as { ctx: unknown }).ctx = { effect: (execute: () => () => void) => { const d = execute(); disposers.push(d); return d } }
  return { unload: () => disposers.splice(0).forEach((d) => d()) }
}

describe('ui:screen@1：注册＋选择（L5）', () => {
  it('插件条目不自动替换内置条目；用户选择后才生效；卸载即回落内置', () => {
    const slot = new ScreenSlot(decl, () => undefined)
    slot.registerBuiltin('core:home', entry('core:home', '内置主页'))
    const plugin = asPlugin(slot)
    slot.register('demo:home', entry('core:home', '插件主页'))
    expect((slot.resolve('core:home')!.impl as unknown as { tag: string }).tag).toBe('内置主页')
    expect(slot.candidates('core:home')).toEqual([{ name: 'core:home', builtin: true, declared: false }, { name: 'demo:home', builtin: false, declared: false }])
    slot.choose('core:home', 'demo:home')
    expect(slot.resolve('core:home')!.name).toBe('demo:home')
    plugin.unload()
    expect(slot.resolve('core:home')!.name).toBe('core:home')
    expect(() => slot.choose('core:home', 'demo:home')).toThrow()
  })
  it('没有内置条目的新界面取最早登记的条目；条目形状不对即拒绝', () => {
    const slot = new ScreenSlot(decl, () => undefined)
    asPlugin(slot)
    slot.register('demo:formation-a', entry('demo:formation', 'A'))
    slot.register('demo:formation-b', entry('demo:formation', 'B'))
    expect(slot.resolve('demo:formation')!.name).toBe('demo:formation-a')
    expect(slot.resolve('demo:unknown')).toBeUndefined()
    expect(() => slot.register('demo:bad', { screen: '主页', render: () => () => {} })).toThrow()
    expect(() => slot.register('demo:bad2', { screen: 'demo:x' } as never)).toThrow()
    expect(() => slot.choose('demo:formation', 'demo:formation-zz')).toThrow()
  })
})

describe('选择的长期保存与控制面（Q88、TBD 6 ①）', () => {
  it('启动时设回的选择可指向尚未登记的实现：登记即生效，卸载即回落、选择仍在，再装载即恢复', () => {
    const slot = new ScreenSlot(decl, () => undefined)
    slot.registerBuiltin('core:home', entry('core:home'))
    slot.restore('core:home', 'demo:home')
    expect(slot.resolve('core:home')!.name).toBe('core:home')
    const first = asPlugin(slot)
    slot.register('demo:home', entry('core:home'))
    expect(slot.resolve('core:home')!.name).toBe('demo:home')
    first.unload()
    expect([slot.resolve('core:home')!.name, slot.picked('core:home')]).toEqual(['core:home', 'demo:home'])
    expect(slot.candidates('core:home').some((c) => c.name === slot.picked('core:home'))).toBe(false)
    asPlugin(slot)
    slot.register('demo:home', entry('core:home'))
    expect(slot.resolve('core:home')!.name).toBe('demo:home')
    expect(() => slot.restore('主页', 'demo:home')).toThrow()
    expect(() => slot.restore('core:home', 'Demo Home')).toThrow()
  })
  it('经服务代理调用 choose／restore 交给装载器核对（单元一律拒绝）；外壳持直接引用不经核对', () => {
    const requests: unknown[] = []
    const slot = new ScreenSlot(decl, () => ({ authorize: (_caller, request) => { requests.push(request); throw new Error('单元不得代用户选择') } }))
    slot.registerBuiltin('core:home', entry('core:home'))
    slot.choose('core:home', 'core:home')
    asPlugin(slot)
    expect(() => slot.choose('core:home', undefined)).toThrow('单元不得代用户选择')
    expect(() => slot.restore('core:home', 'demo:home')).toThrow('单元不得代用户选择')
    expect(requests).toEqual([{ kind: 'select', slot: 'ui:screen@1' }, { kind: 'select', slot: 'ui:screen@1' }])
    expect(slot.picked('core:home')).toBe('core:home')
  })
})

describe('ui:screen-defaults：数据包声明（Q84、H-9 决策 A2）', () => {
  /** 与 Platform 相同的接法：registry 的层次只交给 ScreenDefaults。 */
  function setup() {
    let registry: Registry<ScreenDefault> | undefined
    const defaults = new ScreenDefaults((id) => registry?.get(id))
    registry = new Registry<ScreenDefault>({ name: 'ui:screen-defaults', policy: 'public' }, () => undefined, { validate: validateScreenDefault, layers: defaults.layers })
    ;(registry as unknown as { ctx: unknown }).ctx = {}
    const slot = new ScreenSlot(decl, () => undefined, (screen) => defaults.declared(screen))
    slot.registerBuiltin('core:home', entry('core:home', '内置主页'))
    slot.registerBuiltin('demo:lobby', entry('demo:lobby', '内置大厅'))
    const plugin = asPlugin(slot)
    slot.register('demo:home-a', entry('core:home', 'A'))
    slot.register('demo:home-b', entry('core:home', 'B'))
    slot.register('demo:lobby-a', entry('demo:lobby', '大厅 A'))
    slot.register('demo:lobby-b', entry('demo:lobby', '大厅 B'))
    return { registry, slot, plugin }
  }
  it('非 core:* 界面按最后装载的声明为准，卸载即还原；用户选择优先于声明', () => {
    const { registry, slot } = setup()
    expect(slot.resolve('demo:lobby')!.name).toBe('demo:lobby')
    registry.mountLayer('demo.pack-a', [{ id: 'demo:lobby', value: { screen: 'demo:lobby', impl: 'demo:lobby-a' } }])
    expect(slot.resolve('demo:lobby')!.name).toBe('demo:lobby-a')
    registry.mountLayer('demo.pack-b', [{ id: 'other:lobby', value: { screen: 'demo:lobby', impl: 'demo:lobby-b' } }])
    expect(slot.resolve('demo:lobby')!.name).toBe('demo:lobby-b')
    expect(slot.candidates('demo:lobby').filter((c) => c.declared).map((c) => c.name)).toEqual(['demo:lobby-b'])
    slot.choose('demo:lobby', 'demo:lobby')
    expect(slot.resolve('demo:lobby')!.name).toBe('demo:lobby')
    slot.choose('demo:lobby', undefined)
    registry.removeLayer('demo.pack-b')
    expect(slot.resolve('demo:lobby')!.name).toBe('demo:lobby-a')
    registry.removeLayer('demo.pack-a')
    expect(slot.resolve('demo:lobby')!.name).toBe('demo:lobby')
  })
  it('core:* 内置界面忽略外部 ui:screen-defaults 静默替换，仅用户显式 choose 生效', () => {
    const { registry, slot } = setup()
    registry.mountLayer('demo.pack-a', [{ id: 'demo:home', value: { screen: 'core:home', impl: 'demo:home-a' } }])
    expect(slot.resolve('core:home')).toMatchObject({ name: 'core:home', builtin: true })
    expect(slot.candidates('core:home').filter((c) => c.declared)).toEqual([])
    slot.choose('core:home', 'demo:home-a')
    expect(slot.resolve('core:home')).toMatchObject({ name: 'demo:home-a', builtin: false })
    slot.choose('core:home', undefined)
    expect(slot.resolve('core:home')).toMatchObject({ name: 'core:home', builtin: true })
  })
  it('所声明的实现未登记或已卸载即回落内置；条目形状不对即拒绝', () => {
    const { registry, slot, plugin } = setup()
    registry.mountLayer('demo.pack', [{ id: 'demo:lobby', value: { screen: 'demo:lobby', impl: 'demo:missing' } }])
    expect(slot.resolve('demo:lobby')!.name).toBe('demo:lobby')
    registry.removeLayer('demo.pack')
    registry.mountLayer('demo.pack', [{ id: 'demo:lobby', value: { screen: 'demo:lobby', impl: 'demo:lobby-a' } }])
    plugin.unload()
    expect(slot.resolve('demo:lobby')!.name).toBe('demo:lobby')
    for (const bad of [{ screen: 'core:home' }, { screen: '主页', impl: 'demo:a' }, { screen: 'core:home', impl: 'demo:a', extra: 1 }, { screen: 'core:home', impl: 'Demo A' }]) {
      expect(validateScreenDefault(bad)).toBeDefined()
    }
    expect(() => registry.mountLayer('demo.bad', [{ id: 'demo:x', value: { screen: 'core:home' } }])).toThrow()
  })
})

describe('ui:navigator：导航栈', () => {
  it('open 压栈、back 弹栈，栈底不再回退；每次变化发通知；参数按值复制并冻结；未登记的界面报错', () => {
    const slot = new ScreenSlot(decl, () => undefined)
    slot.registerBuiltin('core:home', entry('core:home'))
    slot.registerBuiltin('core:story', entry('core:story'))
    const events: Array<{ from?: string; to: string }> = []
    const nav = new Navigator(slot, (p) => void events.push(p))
    const seen: Array<string | undefined> = []
    nav.subscribe((s) => void seen.push(s?.name))
    nav.open('core:home')
    const params = { chapter: 'demo:c1', nested: { a: 1 } }
    nav.open('core:story', params)
    params.nested.a = 2
    expect(nav.current()).toEqual({ name: 'core:story', params: { chapter: 'demo:c1', nested: { a: 1 } } })
    expect(Object.isFrozen(nav.current()!.params.nested)).toBe(true)
    expect(nav.back()).toBe(true)
    expect(nav.back()).toBe(false)
    expect(events).toEqual([{ to: 'core:home' }, { from: 'core:home', to: 'core:story' }, { from: 'core:story', to: 'core:home' }])
    expect(seen).toEqual(['core:home', 'core:story', 'core:home'])
    expect(() => nav.open('demo:nowhere')).toThrow('没有登记界面')
    expect(() => nav.open('core:story', { f: () => 1 })).toThrow('结构化克隆')
    expect(nav.current()!.name).toBe('core:home')
  })
})
