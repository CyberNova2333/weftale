// Explore 地图界面（Q112）：真实 DOM、键盘、导航保留、库存与迟到资源清理；另以真实根插件读取图片纹理。
import '../../src/shell/shell.css'
import '../../src/shell/explore.css'
import { afterEach, describe, expect, it } from 'vitest'
import { userEvent } from 'vitest/browser'
import { exploreScreen } from '../../src/core/explore/screen'
import { createExploreLogic, defaultHotspot, findPath } from '../../src/core/explore/logic'
import { createFlags } from '../../src/core/scriptplay/flags'
import { Navigator, ScreenSlot } from '../../src/core/platform/screens'
import { mountScreenHost } from '../../src/shell/screen-host'
import type { IrText, TextRun } from '../../src/shared/ir'
import { startKernel } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import { skinCoverage } from '../helpers/skin-coverage'
import { createSkinEngine } from '../../src/shell/skin-engine'

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const nodes: HTMLElement[] = []
const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  for (const node of nodes.splice(0)) node.remove()
})
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function setup(options: { navigation?: boolean; delayedText?: boolean; delayedIcon?: boolean } = {}) {
  const map = {
    start: 'entry',
    nodes: {
      entry: { presentation: 'demo:room', hotspots: [
        { id: 'switch', action: { type: 'flags', ops: [{ flag: 'demo:open', op: 'set', value: true }] } },
        { id: 'locked', when: { flag: 'demo:open', op: 'eq', value: true }, action: { type: 'inspect', text: '已经开启' } },
        { id: 'move', action: { type: 'move', node: 'end' } },
        { id: 'story', action: { type: 'script', chapter: 'demo:chapter' } },
      ] },
      end: { presentation: 'demo:end', hotspots: [{ id: 'read', action: { type: 'inspect', text: '新的地点' } }] },
    },
  } as const
  const presentations = {
    'demo:room': { background: 'assets/demo/image/room.png', hotspots: Object.fromEntries(map.nodes.entry.hotspots.map((entry, index) => [entry.id, { x: index * 0.2, y: 0.1, width: 0.15, height: 0.2, label: entry.id }])) },
    'demo:end': { background: 'assets/demo/image/end.png', hotspots: { read: { x: 0.2, y: 0.2, width: 0.3, height: 0.3, label: '调查' } } },
    'demo:note-icon': { icon: 'assets/demo/image/note.png' },
  } as const
  const definitions = {
    'demo:note': { name: '笔记', description: { key: 'demo:description' }, icon: 'demo:note-icon' },
    'demo:key': { name: '钥匙', consumable: true, action: { type: 'inspect', text: '使用了一次' } },
  } as const
  const flags = createFlags()
  const events: string[] = []
  const services = createExploreLogic({
    maps: { get: (id) => id === 'demo:map' ? map : undefined },
    presentations: { get: (id) => presentations[id as keyof typeof presentations] },
    items: { get: (id) => definitions[id as keyof typeof definitions] },
    flags: () => flags,
    resolveHotspot: (input) => defaultHotspot(input, () => flags),
    resolveTrigger: (input) => ({ action: input.action }),
    pathfinder: () => ({ find: findPath }),
    hotspotEntered: (event) => events.push(`hotspot:${event.hotspot}`),
    itemUsed: (event) => events.push(`item:${event.item}:${event.remaining}`),
  })
  services.items.grant('demo:note')
  services.items.grant('demo:key', 2)
  const calls: string[] = []
  const scene = { bg: async (asset: string | null) => void calls.push(`bg:${asset}`), dispose: () => void calls.push('dispose') }
  let resolveIcon: ((value: { url: string; dispose(): void }) => void) | undefined
  let resolveText: ((runs: readonly TextRun[]) => void) | undefined
  let textTarget: HTMLElement | undefined
  const deps = {
    logic: services.map,
    maps: { get: (id: string) => id === 'demo:map' ? map : undefined },
    presentations: { get: (id: string) => presentations[id as keyof typeof presentations] },
    inventory: services.items,
    definitions: { get: (id: string) => definitions[id as keyof typeof definitions] },
    scenes: () => ({ create: () => scene }),
    icon: (vpath: string) => options.delayedIcon ? new Promise<{ url: string; dispose(): void }>((resolve) => { resolveIcon = resolve }) : Promise.resolve({ url: `data:image/png;base64,${PIXEL}`, dispose: () => void calls.push(`icon-dispose:${vpath}`) }),
    text: () => async (text: IrText): Promise<readonly TextRun[]> => {
      if (options.delayedText) return new Promise((resolve) => { resolveText = resolve })
      return typeof text === 'object' && !Array.isArray(text) && 'key' in text ? [{ text: '解析后的说明' }] : [{ text: typeof text === 'string' ? text : text.map((run) => run.text).join('') }]
    },
    warn: (message: string) => calls.push(`warn:${message}`),
  }
  const area = document.createElement('div')
  const storyArea = document.createElement('div')
  document.body.append(area, storyArea)
  nodes.push(area, storyArea)
  let navigator: Navigator | undefined
  let dispose: () => void
  if (options.navigation) {
    const screens = new ScreenSlot({ name: 'ui:screen@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' }, () => undefined)
    screens.registerBuiltin('core:home', { screen: 'core:home', render: (container) => { (container as HTMLElement).append('主页'); return () => {} } })
    screens.registerBuiltin('core:explore', exploreScreen(deps))
    screens.registerBuiltin('core:story', { screen: 'core:story', render: (container, { params }) => {
      ;(container as HTMLElement).append(`剧情 ${String(params.chapter)}`)
      calls.push(`story:${String(params.chapter)}`)
      return () => calls.push('story-dispose')
    } })
    navigator = new Navigator(screens, () => {})
    const host = mountScreenHost({ navigator, resolve: (name) => screens.resolve(name), container: (name) => name === 'core:story' ? storyArea : area, mounted: () => {}, failed: (error) => calls.push(`failed:${String(error)}`) }, { screen: 'core:home' })
    navigator.open('core:story', { chapter: 'demo:origin' })
    navigator.open('core:explore', { map: 'demo:map' })
    dispose = () => host.dispose()
  } else {
    const entry = exploreScreen(deps)
    dispose = entry.render(area, { params: { map: 'demo:map' }, navigate: (name, params) => calls.push(`navigate:${name}:${String(params?.chapter)}`), back: () => { calls.push('back'); return true } })
  }
  cleanups.push(dispose)
  return { area, storyArea, dispose, calls, events, services, flags, navigator, resolveIcon: () => resolveIcon, resolveText: () => resolveText, textTarget: () => textTarget }
}

describe('Explore 界面交互', () => {
  it('热区是有标签的真实按钮；键盘触发移动，条件拒绝不执行', async () => {
    const t = setup()
    const button = t.area.querySelector<HTMLButtonElement>('[data-hotspot="locked"]')!
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('aria-label')).toBe('locked')
    expect(button.style.width).toBe('15%')
    await userEvent.click(button)
    expect(t.area.querySelector('.adv-explore-info')?.textContent).toContain('目前不可用')
    await userEvent.click(t.area.querySelector<HTMLButtonElement>('[data-hotspot="switch"]')!)
    await userEvent.click(t.area.querySelector<HTMLButtonElement>('[data-hotspot="locked"]')!)
    expect(t.area.querySelector('.adv-explore-info')?.textContent).toBe('已经开启')
    const move = t.area.querySelector<HTMLButtonElement>('[data-hotspot="move"]')!
    move.focus()
    await userEvent.keyboard('{Enter}')
    expect(t.services.map.snapshot()?.node).toBe('end')
    expect(t.calls.filter((call) => call.startsWith('bg:'))).toEqual(['bg:assets/demo/image/room.png', 'bg:assets/demo/image/end.png'])
    t.dispose()
    expect(t.calls).toContain('dispose')
  })

  it('地图之上的剧情保留地图会话，返回后仍可操作，离开地图才撤下场景', async () => {
    const t = setup({ navigation: true })
    expect(t.navigator?.current()?.name).toBe('core:explore')
    await userEvent.click(t.area.querySelector<HTMLButtonElement>('[data-hotspot="story"]')!)
    expect(t.navigator?.current()?.name).toBe('core:story')
    expect(t.storyArea.textContent).toContain('demo:chapter')
    expect(t.services.map.snapshot()).toEqual({ map: 'demo:map', node: 'entry' })
    expect(t.calls).not.toContain('dispose')
    t.navigator!.back()
    expect(t.navigator?.current()?.name).toBe('core:explore')
    expect(t.calls).toContain('story-dispose')
    expect(t.calls).not.toContain('dispose')
    const leave = [...t.area.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '离开地图')!
    await userEvent.click(leave)
    expect(t.navigator?.current()?.name).toBe('core:story')
    expect(t.storyArea.textContent).toContain('demo:origin')
    expect(t.calls).toContain('dispose')
  })

  it('消耗品只扣一次，默认道具经国际化服务显示说明；撤下时释放图标', async () => {
    const t = setup()
    const bag = [...t.area.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '道具')!
    await userEvent.click(bag)
    await tick()
    const note = t.area.querySelector<HTMLButtonElement>('[data-item="demo:note"]')!
    expect(note.textContent).toContain('笔记')
    expect(note.querySelector('img')?.src).toContain('data:image/png')
    await userEvent.click(note)
    await tick()
    expect(t.area.querySelector('.adv-explore-info')?.textContent).toBe('解析后的说明')
    await userEvent.click(t.area.querySelector<HTMLButtonElement>('[data-item="demo:key"]')!)
    expect(t.services.items.list()).toEqual([{ item: 'demo:note', count: 1 }, { item: 'demo:key', count: 1 }])
    expect(t.events).toEqual(['item:demo:note:1', 'item:demo:key:1'])
    t.dispose()
    expect(t.calls).toContain('icon-dispose:assets/demo/image/note.png')
  })

  it('迟到的图标在撤下后立即释放，迟到的文本不改写已离开的旧热区', async () => {
    const t = setup({ delayedIcon: true, delayedText: true })
    const bag = [...t.area.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '道具')!
    bag.click()
    const old = t.area.querySelector<HTMLElement>('[data-hotspot="move"] .adv-explore-hotspot-label')!
    t.area.querySelector<HTMLButtonElement>('[data-hotspot="move"]')!.click()
    t.resolveText()!([{ text: '旧热区的迟到文本' }])
    await tick()
    expect(old.textContent).toBe('move')
    expect(old.isConnected).toBe(false)
    t.dispose()
    t.resolveIcon()!({ url: `data:image/png;base64,${PIXEL}`, dispose: () => t.calls.push('late-icon-dispose') })
    await tick()
    expect(t.calls).toContain('late-icon-dispose')
    expect(t.area.querySelector('.adv-explore')).toBeNull()
  })

  it('在已打开的地图界面上叠加挂载另一张地图再撤下，恢复外层地图会话', () => {
    const t = setup()
    expect(t.services.map.snapshot()).toEqual({ map: 'demo:map', node: 'entry' })
    t.area.querySelector<HTMLButtonElement>('[data-hotspot="move"]')!.click()
    expect(t.services.map.snapshot()).toEqual({ map: 'demo:map', node: 'end' })

    const roomMap = { start: 'entry', nodes: { entry: { presentation: 'demo:room' } } } as const
    const innerHost = document.createElement('div')
    document.body.append(innerHost)
    nodes.push(innerHost)
    const failingEntry = exploreScreen({
      logic: t.services.map,
      maps: { get: (id: string) => id === 'demo:map' ? roomMap : undefined },
      presentations: { get: (id: string) => id === 'demo:room' ? { background: 'assets/demo/image/room.png' } : undefined },
      inventory: t.services.items,
      definitions: { get: () => undefined },
      scenes: () => undefined,
      warn: () => {},
    })
    expect(() => failingEntry.render(innerHost, { params: { map: 'demo:map', at: 'entry' }, navigate: () => {}, back: () => true })).toThrow('独立场景服务不可用')
    expect(t.services.map.snapshot()).toEqual({ map: 'demo:map', node: 'end' })

    const innerEntry = exploreScreen({
      logic: t.services.map,
      maps: { get: (id: string) => id === 'demo:map' ? roomMap : undefined },
      presentations: { get: (id: string) => id === 'demo:room' ? { background: 'assets/demo/image/room.png' } : undefined },
      inventory: t.services.items,
      definitions: { get: () => undefined },
      scenes: () => ({ create: () => ({ bg: async () => {}, dispose: () => {} }) }),
      warn: () => {},
    })
    const disposeInner = innerEntry.render(innerHost, { params: { map: 'demo:map', at: 'entry' }, navigate: () => {}, back: () => true })
    expect(t.services.map.snapshot()).toEqual({ map: 'demo:map', node: 'entry' })
    disposeInner()
    expect(t.services.map.snapshot()).toEqual({ map: 'demo:map', node: 'end' })
    t.dispose()
    expect(t.services.map.snapshot()).toBeUndefined()
  })
})

describe('Explore 真实根插件与资源', () => {
  it('真实内核、独立 Stage 场景与 Asset 纹理协同加载，移动后撤下画面', async () => {
    const h = await startKernel({ explore: true })
    const host = document.createElement('div')
    document.body.append(host)
    nodes.push(host)
    try {
      const data = await makeUnit({ ...baseManifest, id: 'demo.explore-ui', kind: 'datapack', ir: '^1' }, {
        'data/explore/maps/demo/real.json': JSON.stringify({ value: { start: 'entry', nodes: {
          entry: { presentation: 'demo:room', hotspots: [{ id: 'move', action: { type: 'move', node: 'end' } }] },
          end: { presentation: 'demo:end' },
        } } }),
        'data/explore/presentations/demo/room.json': JSON.stringify({ value: { background: 'assets/demo/image/room.png', hotspots: { move: { x: 0.1, y: 0.1, width: 0.3, height: 0.3, label: '移动' } } } }),
        'data/explore/presentations/demo/end.json': JSON.stringify({ value: { background: 'assets/demo/image/end.png' } }),
      })
      const resources = await makeUnit({ ...baseManifest, id: 'demo.explore-art', kind: 'resourcepack', ir: '^1' }, {
        'assets/demo/image/room.png': Uint8Array.from(atob(PIXEL), (char) => char.charCodeAt(0)),
        'assets/demo/image/end.png': Uint8Array.from(atob(PIXEL), (char) => char.charCodeAt(0)),
      })
      const dataOutcome = await h.control.load({ form: 'builtin', source: { files: data } })
      const resourceOutcome = await h.control.load({ form: 'builtin', source: { files: resources } })
      expect(dataOutcome, JSON.stringify(dataOutcome)).toMatchObject([{ status: 'loaded' }])
      expect(resourceOutcome, JSON.stringify(resourceOutcome)).toMatchObject([{ status: 'loaded' }])
      const entry = (h.root.get('ui:screen@1') as { get(name: string): ReturnType<typeof exploreScreen> | undefined }).get('core:explore')
      expect(entry).toBeDefined()
      const dispose = entry!.render(host, { params: { map: 'demo:real' }, navigate: () => {}, back: () => true })
      for (let index = 0; index < 20 && !host.querySelector('canvas'); index++) await tick()
      expect(host.querySelector('canvas')).not.toBeNull()
      host.querySelector<HTMLButtonElement>('[data-hotspot="move"]')!.click()
      await tick()
      expect((h.root.get('map:logic') as ReturnType<typeof createExploreLogic>['map']).snapshot()?.node).toBe('end')
      expect(host.querySelector('.adv-explore-info')?.textContent).toBe('')
      dispose()
      expect(host.querySelector('canvas')).toBeNull()
      expect(host.querySelector('.adv-explore')).toBeNull()
    } finally {
      await h.dispose()
    }
  })

  it('初始态与展开道具栏（含空态）全皮肤名覆盖，并支持皮肤引擎换皮与撤回且热区忽略定位', async () => {
    const t = setup()
    t.area.style.cssText = 'width: 800px; height: 600px; position: relative;'
    expect(skinCoverage(t.area)).toEqual({ missing: [], unknown: [] })

    const itemsButton = t.area.querySelector<HTMLButtonElement>('[data-skin="explore.button.items"]')!
    await userEvent.click(itemsButton)
    expect(skinCoverage(t.area)).toEqual({ missing: [], unknown: [] })

    // 清空两个一次性消耗品后查看空态同样满足覆盖要求（保留一个或独立空会话检验空态）
    const emptyLogic = createExploreLogic({
      maps: { get: (id) => id === 'demo:empty' ? { start: 'only', nodes: { only: { presentation: 'demo:p' } } } : undefined },
      presentations: { get: (id) => id === 'demo:p' ? { background: 'assets/demo/image/room.png' } : undefined },
      items: { get: () => undefined },
      flags: () => createFlags(),
      resolveHotspot: defaultHotspot,
      resolveTrigger: (input) => ({ action: input.action }),
      pathfinder: () => ({ find: findPath }),
    })
    const emptyArea = document.createElement('div')
    document.body.append(emptyArea)
    nodes.push(emptyArea)
    const disposeEmpty = exploreScreen({
      logic: emptyLogic.map,
      maps: { get: (id) => id === 'demo:empty' ? { start: 'only', nodes: { only: { presentation: 'demo:p' } } } : undefined },
      presentations: { get: (id) => id === 'demo:p' ? { background: 'assets/demo/image/room.png' } : undefined },
      inventory: emptyLogic.items,
      definitions: { get: () => undefined },
      scenes: () => ({ create: () => ({ bg: async () => {}, dispose: () => {} }) }),
      icon: async () => undefined,
      text: () => undefined,
      warn: () => {},
    }).render(emptyArea, { params: { map: 'demo:empty' }, navigate: () => {}, back: () => true })
    cleanups.push(disposeEmpty)
    await userEvent.click(emptyArea.querySelector<HTMLButtonElement>('[data-skin="explore.button.items"]')!)
    expect(emptyArea.querySelector('.adv-explore-empty')).not.toBeNull()
    expect(skinCoverage(emptyArea)).toEqual({ missing: [], unknown: [] })

    const hotspot = t.area.querySelector<HTMLButtonElement>('[data-hotspot="switch"]')!
    await expect.poll(() => ['rgb(255, 255, 255)', 'rgb(248, 250, 253)'].includes(getComputedStyle(itemsButton).backgroundColor)).toBe(true)
    const builtinBtnBg = 'rgb(255, 255, 255)'
    const builtinHotspotBg = getComputedStyle(hotspot).backgroundColor
    const controlsJson = {
      'explore.button.items': { background: '#112233', radius: 12, position: { landscape: { anchor: 'top-left', x: 8, y: 12 }, portrait: { anchor: 'top-left', x: 8, y: 12 } } },
      'explore.hotspot': { background: '#445566', position: { landscape: { anchor: 'top-left', x: 5, y: 5 } } },
    }
    const engine = createSkinEngine({
      entries: () => [{ name: '探索皮肤', controls: 'assets/demo/skin/controls.json' }],
      async acquire(vpath) { return { value: vpath.endsWith('controls.json') ? controlsJson : {} } },
      release() {},
      degrade() {},
    })
    cleanups.push(() => engine.dispose())
    await engine.apply('探索皮肤')
    await expect.poll(() => getComputedStyle(itemsButton).backgroundColor).toBe('rgb(17, 34, 51)')
    expect(getComputedStyle(itemsButton).borderTopLeftRadius).toBe('12px')
    expect(itemsButton.style.position).toBe('absolute')
    expect(getComputedStyle(hotspot).backgroundColor).toBe('rgb(68, 85, 102)')
    expect([hotspot.style.left, hotspot.style.top, hotspot.style.position]).toEqual(['0%', '10%', ''])

    await engine.apply(undefined)
    await expect.poll(() => [builtinBtnBg, 'rgb(248, 250, 253)'].includes(getComputedStyle(itemsButton).backgroundColor)).toBe(true)
    expect(document.querySelector('style[data-adv-skin]')).toBeNull()
    expect(itemsButton.style.position).toBe('')
    expect(getComputedStyle(hotspot).backgroundColor).toBe(builtinHotspotBg)
    expect([hotspot.style.left, hotspot.style.top]).toEqual(['0%', '10%'])
  })
})
