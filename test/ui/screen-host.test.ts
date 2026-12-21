// 界面容器（设计文稿附录 D Q74、Q84、Q89、Q96）：以栈底界面打开；压栈时被盖住的界面只隐藏、退栈时才撤下；
// 栈顶的生效条目变了即重挂；画不出来即退栈。只在网页端跑。
import { afterEach, describe, expect, it } from 'vitest'
import { Navigator, ScreenSlot, type ScreenEntry } from '../../src/core/platform/screens'
import { mountScreenHost } from '../../src/shell/screen-host'

const decl = { name: 'ui:screen@1', policy: 'public' as const, cardinality: 'multi' as const, onUnload: 'vacant' as const }
const nodes: HTMLElement[] = []
afterEach(() => { for (const n of nodes.splice(0)) n.remove() })

/** 容器里显示着的那一层的文字（被盖住的层隐藏着）。 */
const visible = (area: HTMLElement) => [...area.children].filter((c) => !(c as HTMLElement).hidden).map((c) => c.textContent).join('|')

function setup() {
  const slot = new ScreenSlot(decl, () => undefined)
  const log: string[] = []
  const entry = (screen: string, tag: string): ScreenEntry => ({
    screen,
    render(container, { params }) {
      log.push(`render ${tag} ${JSON.stringify(params)}`)
      ;(container as HTMLElement).append(Object.assign(document.createElement('p'), { textContent: tag }))
      return () => log.push(`dispose ${tag}`)
    },
  })
  slot.registerBuiltin('core:home', entry('core:home', 'home'))
  slot.registerBuiltin('core:settings', entry('core:settings', 'settings'))
  slot.registerBuiltin('core:battle', entry('core:battle', 'battle'))
  slot.registerBuiltin('core:story', { screen: 'core:story', render(_c, { params }) { if (!('chapter' in params)) throw new Error('参数不对'); log.push('render story'); return () => log.push('dispose story') } })
  const navigator = new Navigator(slot, () => {})
  const area = document.createElement('div')
  const story = document.createElement('div')
  document.body.append(area, story)
  nodes.push(area, story)
  const failures: string[] = []
  const mounted: string[] = []
  const host = mountScreenHost({
    navigator,
    resolve: (s) => slot.resolve(s),
    container: (s) => (s === 'core:story' ? story : area),
    mounted: (state) => void mounted.push(state.name),
    failed: (error) => void failures.push(String(error)),
  }, { screen: 'core:home' })
  return { slot, navigator, host, log, area, story, failures, mounted, entry }
}

describe('界面容器', () => {
  it('压栈时被盖住的界面只隐藏不撤下，退栈时才撤下上层；栈底 back 返回 false', () => {
    const t = setup()
    expect(visible(t.area)).toBe('home')
    expect(t.host.atBottom()).toBe(true)
    t.navigator.open('core:settings')
    expect([visible(t.area), t.host.atBottom()]).toEqual(['settings', false])
    expect(t.area.children).toHaveLength(2)
    expect(t.navigator.back()).toBe(true)
    expect([visible(t.area), t.host.atBottom()]).toEqual(['home', true])
    expect(t.area.children).toHaveLength(1)
    expect(t.navigator.back()).toBe(false)
    expect(t.log).toEqual(['render home {}', 'render settings {}', 'dispose settings'])
    expect(t.mounted).toEqual(['core:home', 'core:settings', 'core:home'])
  })
  it('剧情上压战斗：剧情不撤下（剧本等在指令上），打完退栈回到剧情；回主页时剧情才撤下（Q96）', () => {
    const t = setup()
    t.navigator.open('core:story', { chapter: 'a' })
    t.navigator.open('core:battle', { encounter: 'demo:x' })
    expect(t.log).toEqual(['render home {}', 'render story', 'render battle {"encounter":"demo:x"}'])
    expect(visible(t.area)).toBe('battle')
    expect((t.story.firstElementChild as HTMLElement).hidden).toBe(true)
    t.navigator.back()
    expect(t.log.at(-1)).toBe('dispose battle')
    expect((t.story.firstElementChild as HTMLElement).hidden).toBe(false)
    expect(t.mounted).toEqual(['core:home', 'core:story', 'core:battle', 'core:story'])
    t.navigator.back()
    expect(t.log.slice(-1)).toEqual(['dispose story'])
    expect(visible(t.area)).toBe('home')
  })
  it('界面画不出来（如 core:story 参数不对）：提示并退栈，导航栈不变（Q89）', () => {
    const t = setup()
    t.navigator.open('core:story', { resume: 'x' })
    expect(t.failures).toEqual(['Error: 参数不对'])
    expect(t.navigator.current()?.name).toBe('core:home')
    expect(visible(t.area)).toBe('home')
    expect(t.story.children).toHaveLength(0)
    t.navigator.open('core:story', { chapter: 'a' })
    expect(t.log.at(-1)).toBe('render story')
    t.navigator.back()
    expect(t.log.slice(-1)).toEqual(['dispose story'])
    expect(t.log.filter((l) => l === 'render home {}')).toHaveLength(1)
  })
  it('生效条目变了（用户改选或单元装卸）：sync 即撤下旧条目、挂上新条目', () => {
    const t = setup()
    const disposers: Array<() => void> = []
    ;(t.slot as unknown as { ctx: unknown }).ctx = { effect: (run: () => () => void) => { const d = run(); disposers.push(d); return d } }
    t.slot.register('demo:home', t.entry('core:home', 'demo home'))
    t.slot.choose('core:home', 'demo:home')
    t.host.sync()
    expect(visible(t.area)).toBe('demo home')
    expect(t.area.children).toHaveLength(1)
    disposers.forEach((d) => d())
    t.host.sync()
    expect(visible(t.area)).toBe('home')
  })
  it('被盖住的界面的生效条目变了：退栈回到它时撤下重挂', () => {
    const t = setup()
    const disposers: Array<() => void> = []
    ;(t.slot as unknown as { ctx: unknown }).ctx = { effect: (run: () => () => void) => { const d = run(); disposers.push(d); return d } }
    t.navigator.open('core:settings')
    t.slot.register('demo:home', t.entry('core:home', 'demo home'))
    t.slot.choose('core:home', 'demo:home')
    t.host.sync()
    expect(visible(t.area)).toBe('settings')
    t.navigator.back()
    expect(visible(t.area)).toBe('demo home')
    expect(t.log.slice(-3)).toEqual(['dispose settings', 'dispose home', 'render demo home {}'])
  })
  it('H-9：非内置界面不得直接导航到 core:*，且卸载后或非栈顶层的 navigate／back 无效', () => {
    const t = setup()
    let customNav!: (name: string, params?: Record<string, unknown>) => void
    let customBack!: () => boolean
    ;(t.slot as unknown as { ctx: unknown }).ctx = { effect: (run: () => () => void) => run() }
    t.slot.register('demo:custom', {
      screen: 'demo:custom',
      render(container, { navigate, back }) {
        customNav = navigate
        customBack = back
        ;(container as HTMLElement).append('custom')
        return () => {}
      },
    })
    t.slot.register('demo:other', t.entry('demo:other', 'other'))

    t.navigator.open('demo:custom')
    expect(t.navigator.current()?.name).toBe('demo:custom')
    // 1. 非内置界面禁止直接导航到 core:* 特权界面
    expect(() => customNav('core:story', { chapter: 'demo:c1' })).toThrow('非内置界面不得直接导航到内置核心界面')
    expect(() => customNav('core:settings')).toThrow('非内置界面不得直接导航到内置核心界面')
    expect(t.navigator.current()?.name).toBe('demo:custom')

    // 2. 允许导航到非 core:* 界面；被盖住（非栈顶）后旧回调 navigate / back 静默失效
    customNav('demo:other')
    expect(t.navigator.current()?.name).toBe('demo:other')
    expect(customBack()).toBe(false)
    customNav('demo:custom')
    expect(t.navigator.current()?.name).toBe('demo:other')

    // 3. 退回 demo:custom 后可正常 back，卸载后再次调用 navigate / back 均无效
    expect(t.navigator.back()).toBe(true)
    expect(t.navigator.current()?.name).toBe('demo:custom')
    expect(customBack()).toBe(true)
    expect(t.navigator.current()?.name).toBe('core:home')
    expect(customBack()).toBe(false)
    customNav('demo:other')
    expect(t.navigator.current()?.name).toBe('core:home')
  })
})
