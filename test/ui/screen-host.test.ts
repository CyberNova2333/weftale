// 界面容器（设计文稿附录 D Q74、Q84、Q89）：以栈底界面打开；压栈、退栈即撤换；生效条目变了即重挂；画不出来即退栈。只在网页端跑。
import { afterEach, describe, expect, it } from 'vitest'
import { Navigator, ScreenSlot, type ScreenEntry } from '../../src/core/platform/screens'
import { mountScreenHost } from '../../src/shell/screen-host'

const decl = { name: 'ui:screen@1', policy: 'public' as const, cardinality: 'multi' as const, onUnload: 'vacant' as const }
const nodes: HTMLElement[] = []
afterEach(() => { for (const n of nodes.splice(0)) n.remove() })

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
  return { slot, navigator, host, log, area, failures, mounted, entry }
}

describe('界面容器', () => {
  it('以栈底界面打开；压栈换上新界面、退栈换回；栈底 back 返回 false', () => {
    const t = setup()
    expect(t.area.textContent).toBe('home')
    expect(t.host.atBottom()).toBe(true)
    t.navigator.open('core:settings')
    expect([t.area.textContent, t.host.atBottom()]).toEqual(['settings', false])
    expect(t.navigator.back()).toBe(true)
    expect([t.area.textContent, t.host.atBottom()]).toEqual(['home', true])
    expect(t.navigator.back()).toBe(false)
    expect(t.log).toEqual(['render home {}', 'dispose home', 'render settings {}', 'dispose settings', 'render home {}'])
    expect(t.mounted).toEqual(['core:home', 'core:settings', 'core:home'])
  })
  it('界面画不出来（如 core:story 参数不对）：提示并退栈，导航栈不变（Q89）', () => {
    const t = setup()
    t.navigator.open('core:story', { resume: 'x' })
    expect(t.failures).toEqual(['Error: 参数不对'])
    expect(t.navigator.current()?.name).toBe('core:home')
    expect(t.area.textContent).toBe('home')
    t.navigator.open('core:story', { chapter: 'a' })
    expect(t.log.at(-1)).toBe('render story')
    t.navigator.back()
    expect(t.log.slice(-2)).toEqual(['dispose story', 'render home {}'])
  })
  it('生效条目变了（用户改选或单元装卸）：sync 即撤下旧条目、挂上新条目', () => {
    const t = setup()
    const disposers: Array<() => void> = []
    ;(t.slot as unknown as { ctx: unknown }).ctx = { effect: (run: () => () => void) => { const d = run(); disposers.push(d); return d } }
    t.slot.register('demo:home', t.entry('core:home', 'demo home'))
    t.slot.choose('core:home', 'demo:home')
    t.host.sync()
    expect(t.area.textContent).toBe('demo home')
    disposers.forEach((d) => d())
    t.host.sync()
    expect(t.area.textContent).toBe('home')
  })
})
