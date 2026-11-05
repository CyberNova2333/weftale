import { expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import type { ExtraModules } from '../../src/core/extra/index'

interface FixtureState {
  mounts: Array<{ params: unknown }>
  disposals: number
}

const keys = newKeyPair()
const fixtureKey = '__weftaleExtraFixture'
const fixtureState = () => (globalThis as Record<string, unknown>)[fixtureKey] as FixtureState | undefined

async function loadModule(h: Harness, options: { id?: string; name?: string; mountBody?: string } = {}): Promise<FixtureState> {
  const id = options.id ?? 'demo.gameplay'
  const name = options.name ?? 'fixture'
  const mountBody = options.mountBody ?? `
    state.mounts.push({ params })
    container.textContent = 'mounted'
    return () => { state.disposals++; container.textContent = '' }
  `
  const files = await makeUnit({
    ...baseManifest, id, kind: 'plugin', entry: 'code/index.js', budget: {},
    registers: [{ slot: 'gameplay:module@1', name }],
  }, { 'code/index.js': `
    export const inject = ['gameplay:module@1']
    export function apply(ctx) {
      const state = globalThis.${fixtureKey} = { mounts: [], disposals: 0 }
      ctx['gameplay:module@1'].register(${JSON.stringify(name)}, {
        mount(container, params) { ${mountBody} },
      })
    }
  ` }, await keys)
  const outcomes = await h.control.load({ form: 'directory', source: sourceOf(files) })
  expect(outcomes).toHaveLength(1)
  expect(outcomes[0], JSON.stringify(outcomes)).toMatchObject({ status: 'loaded', id, kind: 'plugin' })
  const state = fixtureState()
  if (!state) throw new Error('外部插件没有运行')
  return state
}

function sourceOf(files: Record<string, Uint8Array>) {
  return {
    list: async () => Object.entries(files).map(([path, data]) => ({ path, size: data.byteLength })),
    read: async (path: string) => {
      if (!Object.hasOwn(files, path)) throw new Error('读取越界')
      return files[path]!.slice()
    },
  }
}

function fakeContainer() {
  const children: Array<{ removed: boolean; textContent?: string; remove(): void }> = []
  const container = {
    ownerDocument: {
      createElement: () => {
        const child = { removed: false, textContent: '', remove: () => { child.removed = true } }
        return child
      },
    },
    append(child: (typeof children)[number]) { children.push(child) },
  }
  return { container: container as unknown as HTMLElement, children }
}

async function withExtra(run: (h: Harness) => Promise<void>): Promise<void> {
  const h = await startKernel({ extra: true })
  try {
    await run(h)
  } finally {
    delete (globalThis as Record<string, unknown>)[fixtureKey]
    await h.dispose()
  }
}

it('外部插件可登记、接收参数副本并完整退出', async () => {
  await withExtra(async h => {
    const state = await loadModule(h)
    const modules = h.root.get('extra:modules') as ExtraModules
    const events: string[] = []
    h.root.on('extra:on-module-enter', event => events.push(`enter:${event.id}`))
    h.root.on('extra:on-module-exit', event => events.push(`exit:${event.id}`))
    expect(modules.list()).toEqual(['fixture'])
    const { container, children } = fakeContainer()
    const params = { score: 2 }
    modules.enter('fixture', container, params)
    expect(children).toHaveLength(1)
    expect(children[0]!.textContent).toBe('mounted')
    expect(state.mounts[0]?.params).toEqual(params)
    expect(state.mounts[0]?.params).not.toBe(params)
    params.score = 3
    expect((state.mounts[0]!.params as { score: number }).score).toBe(2)
    const names = modules.list()
    names.push('not-registered')
    expect(modules.list()).toEqual(['fixture'])
    modules.exit(container)
    modules.exit(container)
    expect(children[0]!.removed).toBe(true)
    expect(children[0]!.textContent).toBe('')
    expect(state.disposals).toBe(1)
    expect(events).toEqual(['enter:fixture', 'exit:fixture'])
  })
})

it('未知模块、重复进入与非 JSON 参数均不产生活动实例', async () => {
  await withExtra(async h => {
    const state = await loadModule(h)
    const modules = h.root.get('extra:modules') as ExtraModules
    const unknown = fakeContainer()
    expect(() => modules.enter('missing', unknown.container)).toThrow('没有已登记的玩法模块')
    expect(unknown.children).toHaveLength(0)
    const { container } = fakeContainer()
    expect(() => modules.enter('fixture', container, { callback: () => undefined })).toThrow()
    modules.exit(container)
    expect(state.disposals).toBe(0)
    modules.enter('fixture', container)
    expect(() => modules.enter('fixture', container)).toThrow('已有活动玩法模块')
    expect(state.mounts).toHaveLength(1)
    modules.exit(container)
    expect(state.disposals).toBe(1)
  })
})

it('机制改写可解析别名并留下装载与撤销审计', async () => {
  await withExtra(async h => {
    const state = await loadModule(h)
    const modules = h.root.get('extra:modules') as ExtraModules
    const audits = () => h.control.report().filter(entry => entry.code.startsWith('AUDIT_')).length
    const before = audits()
    const files = await makeUnit({
      ...baseManifest, id: 'demo.extra-alias', kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['extra@1'],
      writes: { hooks: [{ slot: 'extra:resolve-module', phase: 'replace' }], intercepts: [], isolateProvides: [] },
    }, { 'code/index.js': `
      export const inject = ['extra:resolve-module']
      export function apply(ctx) {
        ctx['extra:resolve-module'].hook('replace', input => input.id === 'alias' ? 'fixture' : input.id)
      }
    ` }, await keys)
    expect((await h.control.load({ form: 'directory', source: sourceOf(files) }))[0]).toMatchObject({ status: 'loaded', kind: 'mod' })
    expect(audits()).toBeGreaterThan(before)
    const { container, children } = fakeContainer()
    modules.enter('alias', container)
    expect(state.mounts).toHaveLength(1)
    const afterLoad = audits()
    await h.control.unload('demo.extra-alias')
    expect(audits()).toBeGreaterThan(afterLoad)
    expect(modules.list()).toEqual(['fixture'])
    expect(children[0]!.removed).toBe(false)
    modules.exit(container)
    expect(state.disposals).toBe(1)
  })
})

it('卸载模块会撤下活动实例且不重复撤销', async () => {
  await withExtra(async h => {
    const state = await loadModule(h)
    const modules = h.root.get('extra:modules') as ExtraModules
    const events: string[] = []
    h.root.on('extra:on-module-exit', event => events.push(event.id))
    const { container, children } = fakeContainer()
    modules.enter('fixture', container)
    await h.control.unload('demo.gameplay')
    expect(modules.list()).toEqual([])
    expect(state.disposals).toBe(1)
    expect(children[0]!.removed).toBe(true)
    expect(events).toEqual(['fixture'])
    modules.exit(container)
    expect(state.disposals).toBe(1)
  })
})

it('无效条目进入失败，撤销异常也不会留下活动实例', async () => {
  await withExtra(async h => {
    const state = await loadModule(h, { id: 'demo.invalid', name: 'invalid', mountBody: '' })
    const modules = h.root.get('extra:modules') as ExtraModules
    const invalid = fakeContainer()
    expect(() => modules.enter('invalid', invalid.container)).toThrow('必须同步返回撤销函数')
    expect(invalid.children).toHaveLength(0)
    expect(state.disposals).toBe(0)
    const failing = await loadModule(h, { id: 'demo.bad-exit', name: 'bad-exit', mountBody: `
      return () => { state.disposals++; throw new Error('退出失败') }
    ` })
    const active = fakeContainer()
    const exits: string[] = []
    h.root.on('extra:on-module-exit', event => exits.push(event.id))
    modules.enter('bad-exit', active.container)
    expect(() => modules.exit(active.container)).toThrow('退出失败')
    expect(failing.disposals).toBe(1)
    expect(active.children[0]!.removed).toBe(true)
    expect(exits).toEqual(['bad-exit'])
    modules.exit(active.container)
    expect(failing.disposals).toBe(1)
  })
})

it.skipIf(typeof document === 'undefined')('真实 DOM 容器只移除本次挂载内容', async () => {
  await withExtra(async h => {
    await loadModule(h)
    const modules = h.root.get('extra:modules') as ExtraModules
    const host = document.createElement('div')
    const existing = document.createElement('span')
    host.append(existing)
    document.body.append(host)
    try {
      modules.enter('fixture', host, { score: 1 })
      expect(host.childElementCount).toBe(2)
      expect(host.lastElementChild?.textContent).toBe('mounted')
      modules.exit(host)
      expect(host.childElementCount).toBe(1)
      expect(host.firstElementChild).toBe(existing)
    } finally {
      host.remove()
    }
  })
})

it('根插件撤销会清理所有活动容器', async () => {
  let state: FixtureState | undefined
  await withExtra(async h => {
    state = await loadModule(h)
    const modules = h.root.get('extra:modules') as ExtraModules
    const first = fakeContainer(), second = fakeContainer()
    modules.enter('fixture', first.container)
    modules.enter('fixture', second.container)
    expect(state.disposals).toBe(0)
  })
  expect(state!.disposals).toBe(2)
})
