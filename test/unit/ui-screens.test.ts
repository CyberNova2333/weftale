// 界面实现位与导航栈（设计文稿附录 D Q74，doc-v1.64.0）：不起 Kernel，直接驱动。
import { describe, expect, it } from 'vitest'
import { Navigator, ScreenSlot, type ScreenEntry } from '../../src/core/platform/screens'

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
    expect(slot.candidates('core:home')).toEqual([{ name: 'core:home', builtin: true }, { name: 'demo:home', builtin: false }])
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
