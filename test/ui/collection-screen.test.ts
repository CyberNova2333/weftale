// Collection 的三个独立页面（Q114）：真实 DOM、键盘、图标、尺寸监听、订阅与迟到回调。
import '../../src/shell/shell.css'
import '../../src/shell/collection.css'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { galleryScreen, questsScreen, shopScreen } from '../../src/core/collection/screen'
import { builtinTracker, createCollectionLogic } from '../../src/core/collection/logic'
import { evaluateCondition } from '../../src/shared/conditions'
import { createFlags, type FlagsService } from '../../src/core/scriptplay/flags'
import type { IrText, TextRun } from '../../src/shared/ir'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import { skinCoverage } from '../helpers/skin-coverage'
import { createSkinEngine } from '../../src/shell/skin-engine'

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const nodes: HTMLElement[] = []
const disposers: Array<() => void> = []
let h: Harness | undefined
afterEach(async () => {
  for (const dispose of disposers.splice(0)) dispose()
  for (const node of nodes.splice(0)) node.remove()
  await h?.dispose()
  h = undefined
  vi.unstubAllGlobals()
})

function setup(kind: 'gallery' | 'quests' | 'shop', options: { delayedIcon?: boolean; delayedText?: boolean; questRewards?: readonly { flag: string; count: number }[] } = {}) {
  const flags = createFlags()
  flags.apply({ flag: 'demo:allow', op: 'set', value: true })
  const services = createCollectionLogic({
    entries: {
      ids: () => ['demo:memo', 'demo:other'],
      get: (id) => id === 'demo:memo' ? { title: '调查记录', description: { key: 'demo:memo' }, presentation: 'demo:memo-icon', unlocked: 'demo:memo.unlocked', when: { flag: 'demo:allow', op: 'eq', value: true } } : id === 'demo:other' ? { title: '后续', unlocked: 'demo:other.unlocked', when: { flag: 'demo:absent', op: 'set' } } : undefined,
    },
    quests: {
      ids: () => ['demo:quest'],
      get: (id) => id === 'demo:quest' ? {
        title: '完成调查',
        when: { flag: 'demo:allow', op: 'eq', value: true },
        state: 'demo:quest.state',
        tracking: 'demo:tracking',
        ...(options.questRewards === undefined ? {} : { rewards: options.questRewards }),
      } : undefined,
    },
    products: {
      ids: () => ['demo:supply'],
      get: (id) => id === 'demo:supply' ? { name: '补给包', price: [{ flag: 'demo:coins', count: 3 }], grant: 'demo:supplies', stock: 'demo:stock' } : undefined,
    },
    flags: () => flags,
    owners: () => new Set(['demo']),
    resolveCompletion: (input) => ({ eligible: evaluateCondition(input.when, flags) }),
    resolvePrice: (input) => ({ price: input.price }),
    completed: () => {},
    purchased: () => {},
    tracker: () => builtinTracker,
  })
  const calls: string[] = []
  let resolveIcon: ((value: { url: string; dispose(): void }) => void) | undefined
  let resolveText: ((value: readonly TextRun[]) => void) | undefined
  const deps = {
    layouts: () => ({ layout: ({ count }: { width: number; count: number }) => ({ columns: Math.min(2, Math.max(1, count)) }) }),
    presentations: { get: (id: string) => id === 'demo:memo-icon' ? { icon: 'assets/demo/image/memo.png' } : undefined },
    icon: (vpath: string) => options.delayedIcon ? new Promise<{ url: string; dispose(): void }>((resolve) => { resolveIcon = resolve }) : Promise.resolve({ url: `data:image/png;base64,${PIXEL}`, dispose: () => { calls.push(`icon-dispose:${vpath}`) } }),
    flags: () => flags,
    text: () => async (value: IrText): Promise<readonly TextRun[]> => options.delayedText ? new Promise((resolve) => { resolveText = resolve }) : [{ text: typeof value === 'object' && !Array.isArray(value) && 'key' in value ? '解析后的说明' : value as string }],
    warn: (message: string) => { calls.push(message) },
  }
  const host = document.createElement('div')
  host.style.width = '480px'
  document.body.append(host)
  nodes.push(host)
  const back = () => { calls.push('back'); return true }
  const dispose = kind === 'gallery' ? galleryScreen(deps, services.gallery).render(host, { params: {}, back }) : kind === 'quests' ? questsScreen(deps, services.quests).render(host, { params: {}, back }) : shopScreen(deps, services.shop).render(host, { params: {}, back })
  disposers.push(dispose)
  return { host, dispose, flags, calls, services, resolveIcon: () => resolveIcon, resolveText: () => resolveText }
}

describe('Collection 页面交互', () => {
  it('图鉴支持键盘解锁、真实图标、布局重算与撤下清理', async () => {
    let callback: (() => void) | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(run: () => void) { callback = run }
      observe() {}
      disconnect() { t.calls.push('observer-dispose') }
    })
    const t = setup('gallery')
    const button = t.host.querySelector<HTMLButtonElement>('[data-unlock="demo:memo"]')!
    button.focus()
    await userEvent.keyboard('{Enter}')
    expect(t.services.gallery.list()[0]?.unlocked).toBe(true)
    expect(t.host.querySelector<HTMLButtonElement>('[data-unlock="demo:memo"]')!.disabled).toBe(true)
    expect(t.host.querySelector<HTMLImageElement>('img')?.src).toContain('data:image/png')
    await tick()
    expect(t.host.textContent).toContain('解析后的说明')
    expect(t.host.querySelector('.adv-collection-grid')?.getAttribute('style')).toContain('repeat(2')
    callback!()
    t.dispose()
    expect(t.calls).toContain('icon-dispose:assets/demo/image/memo.png')
    expect(t.calls).toContain('observer-dispose')
    expect(t.host.querySelector('.adv-collection')).toBeNull()
  })

  it('任务依次完成、领取与追踪，按钮按状态更新且只执行一次', async () => {
    const t = setup('quests')
    const complete = t.host.querySelector<HTMLButtonElement>('[data-complete="demo:quest"]')!
    await userEvent.click(complete)
    expect(t.services.quests.read('demo:quest').state).toBe('completed')
    expect(t.host.querySelector<HTMLButtonElement>('[data-complete="demo:quest"]')!.disabled).toBe(true)
    const claim = t.host.querySelector<HTMLButtonElement>('[data-claim="demo:quest"]')!
    await userEvent.click(claim)
    expect(t.services.quests.read('demo:quest').state).toBe('claimed')
    expect(t.host.querySelector<HTMLButtonElement>('[data-claim="demo:quest"]')!.disabled).toBe(true)
    const track = t.host.querySelector<HTMLButtonElement>('[data-track="demo:quest"]')!
    await userEvent.click(track)
    expect(t.flags.get('demo:tracking')).toBe('demo:quest')
    expect(t.host.querySelector<HTMLButtonElement>('[data-track="demo:quest"]')!.disabled).toBe(true)
    expect(t.host.textContent).toContain('已领取')
  })

  it('购买一件后更新货币、余量和交付；再次购买失败不写任何字段', async () => {
    const t = setup('shop')
    t.flags.apply({ flag: 'demo:coins', op: 'set', value: 5 })
    t.flags.apply({ flag: 'demo:stock', op: 'set', value: 2 })
    await tick()
    await userEvent.click(t.host.querySelector<HTMLButtonElement>('[data-purchase="demo:supply"]')!)
    expect(t.flags.snapshot()).toMatchObject({ 'demo:coins': 2, 'demo:stock': 1, 'demo:supplies': 1 })
    const before = t.flags.snapshot()
    await userEvent.click(t.host.querySelector<HTMLButtonElement>('[data-purchase="demo:supply"]')!)
    expect(t.flags.snapshot()).toEqual(before)
    expect(t.host.querySelector('.adv-collection-status')?.getAttribute('role')).toBe('alert')
    expect(t.host.textContent).toContain('货币不足')
  })

  it('迟到图标在撤下时释放，迟到文本不写入已移除的标题', async () => {
    const t = setup('gallery', { delayedIcon: true, delayedText: true })
    const heading = t.host.querySelector<HTMLElement>('h3')!
    t.dispose()
    t.resolveIcon()!({ url: `data:image/png;base64,${PIXEL}`, dispose: () => { t.calls.push('late-icon-dispose') } })
    t.resolveText()!([{ text: '迟到文本' }])
    await tick()
    expect(t.calls).toContain('late-icon-dispose')
    expect(heading.textContent).toBe('调查记录')
    expect(heading.isConnected).toBe(false)
  })
})

describe('Collection 真实根插件', () => {
  it('登记三个独立页面，图鉴图标经真实 Asset 取用并显示', async () => {
    h = await startKernel({ collection: true })
    const entry = (value: unknown) => JSON.stringify({ value })
    const data = await makeUnit({ ...baseManifest, id: 'demo.collection-ui', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
      'data/archive/entries/demo/memo.json': entry({ title: '调查记录', presentation: 'demo:memo-icon', unlocked: 'demo:memo.unlocked' }),
      'data/explore/presentations/demo/memo-icon.json': entry({ icon: 'assets/demo/image/memo.png' }),
    })
    const resources = await makeUnit({ ...baseManifest, id: 'demo.collection-art', kind: 'resourcepack', ir: '^1' }, { 'assets/demo/image/memo.png': Uint8Array.from(atob(PIXEL), (char) => char.charCodeAt(0)) })
    expect(await h.control.load({ form: 'builtin', source: { files: data } })).toMatchObject([{ status: 'loaded' }])
    expect(await h.control.load({ form: 'builtin', source: { files: resources } })).toMatchObject([{ status: 'loaded' }])
    const screens = h.root.get('ui:screen@1') as { names(): string[]; get(name: string): { render(container: unknown, options: { params: Record<string, unknown>; back(): boolean }): () => void } | undefined }
    expect(screens.names()).toEqual(expect.arrayContaining(['core:gallery', 'core:quests', 'core:shop']))
    const host = document.createElement('div')
    document.body.append(host)
    nodes.push(host)
    const dispose = screens.get('core:gallery')!.render(host, { params: {}, back: () => true })
    disposers.push(dispose)
    for (let index = 0; index < 20 && !host.querySelector('img')?.src.startsWith('blob:'); index++) await tick()
    expect(host.querySelector('img')?.src.startsWith('blob:')).toBe(true)
    dispose()
    expect(host.querySelector('.adv-collection')).toBeNull()
  })

  it('图鉴、任务与商店三视图（含空态）全皮肤名覆盖，并支持 Q87 逐级回退叠加与撤回', async () => {
    const gallery = setup('gallery')
    const quests = setup('quests')
    const shop = setup('shop')
    await tick()
    expect(skinCoverage(gallery.host)).toEqual({ missing: [], unknown: [] })
    expect(skinCoverage(quests.host)).toEqual({ missing: [], unknown: [] })
    expect(skinCoverage(shop.host)).toEqual({ missing: [], unknown: [] })

    const emptyServices = createCollectionLogic({
      entries: { ids: () => [], get: () => undefined },
      quests: { ids: () => [], get: () => undefined },
      products: { ids: () => [], get: () => undefined },
      flags: () => createFlags(),
      owners: () => new Set(),
      resolveCompletion: () => ({ eligible: false }),
      resolvePrice: (input) => ({ price: input.price }),
      completed: () => {},
      purchased: () => {},
      tracker: () => builtinTracker,
    })
    for (const kind of ['gallery', 'quests', 'shop'] as const) {
      const emptyHost = document.createElement('div')
      emptyHost.style.width = '480px'
      document.body.append(emptyHost)
      nodes.push(emptyHost)
      const emptyDeps = {
        layouts: () => ({ layout: () => ({ columns: 1 }) }),
        presentations: { get: () => undefined },
        icon: async () => undefined,
        flags: () => undefined,
        text: () => undefined,
        warn: () => {},
      }
      const stop = kind === 'gallery'
        ? galleryScreen(emptyDeps, emptyServices.gallery).render(emptyHost, { params: {}, back: () => true })
        : kind === 'quests'
          ? questsScreen(emptyDeps, emptyServices.quests).render(emptyHost, { params: {}, back: () => true })
          : shopScreen(emptyDeps, emptyServices.shop).render(emptyHost, { params: {}, back: () => true })
      disposers.push(stop)
      expect(emptyHost.querySelector('.adv-collection-empty')).not.toBeNull()
      expect(skinCoverage(emptyHost)).toEqual({ missing: [], unknown: [] })
    }

    const galleryCard = gallery.host.querySelector<HTMLElement>('[data-skin="collection.card.gallery"]')!
    const questsCard = quests.host.querySelector<HTMLElement>('[data-skin="collection.card.quests"]')!
    const shopCard = shop.host.querySelector<HTMLElement>('[data-skin="collection.card.shop"]')!
    const beforeGalleryBg = getComputedStyle(galleryCard).backgroundColor
    const beforeShopBg = getComputedStyle(shopCard).backgroundColor
    const beforeBorderWidth = getComputedStyle(shopCard).borderTopWidth

    const controlsJson = {
      'collection.card': { background: '#102030', borderWidth: 3 },
      'collection.card.shop': { background: '#405060' },
    }
    const engine = createSkinEngine({
      entries: () => [{ name: '集合皮肤', controls: 'assets/demo/skin/controls.json' }],
      async acquire(vpath) { return { value: vpath.endsWith('controls.json') ? controlsJson : {} } },
      release() {},
      degrade() {},
    })
    disposers.push(() => engine.dispose())
    await engine.apply('集合皮肤')
    expect(getComputedStyle(galleryCard).backgroundColor).toBe('rgb(16, 32, 48)')
    expect(getComputedStyle(questsCard).backgroundColor).toBe('rgb(16, 32, 48)')
    expect(getComputedStyle(shopCard).backgroundColor).toBe('rgb(64, 80, 96)')
    expect(getComputedStyle(galleryCard).borderTopWidth).toBe('3px')
    expect(getComputedStyle(shopCard).borderTopWidth).toBe('3px')

    await engine.apply(undefined)
    expect(getComputedStyle(galleryCard).backgroundColor).toBe(beforeGalleryBg)
    expect(getComputedStyle(shopCard).backgroundColor).toBe(beforeShopBg)
    expect(getComputedStyle(shopCard).borderTopWidth).toBe(beforeBorderWidth)
  })

  it('Q122 任务页：配置奖励展示、键盘领取防重复、刷新失败保留已领取提示、全皮肤与 Q87 覆盖', async () => {
    const plain = setup('quests')
    expect(plain.host.querySelector('[data-skin="collection.quests.rewards"]')).toBeNull()

    const rewards = [{ flag: 'demo:coins', count: 3 }, { flag: 'demo:supplies', count: 2 }] as const
    const withRewards = setup('quests', { questRewards: rewards })
    expect(withRewards.host.textContent).toContain('配置奖励')
    const rewardList = withRewards.host.querySelector<HTMLElement>('[data-skin="collection.quests.rewards"]')!
    expect(rewardList).not.toBeNull()
    expect(rewardList.textContent).toContain('demo:coins × 3')
    expect(rewardList.textContent).toContain('demo:supplies × 2')
    await tick()
    expect(skinCoverage(withRewards.host)).toEqual({ missing: [], unknown: [] })

    const beforePos = getComputedStyle(rewardList).position
    const engine = createSkinEngine({
      entries: () => [{ name: '任务奖励皮肤', controls: 'assets/demo/skin/controls.json' }],
      async acquire() {
        return {
          value: {
            'collection.quests.rewards': { background: '#112233', position: 'fixed', top: 40 },
          },
        }
      },
      release() {},
      degrade() {},
    })
    disposers.push(() => engine.dispose())
    await engine.apply('任务奖励皮肤')
    expect(getComputedStyle(rewardList).backgroundColor).toBe('rgb(17, 34, 51)')
    expect(getComputedStyle(rewardList).position).toBe(beforePos)
    await engine.apply(undefined)

    // 键盘完成＋领取
    withRewards.flags.apply({ flag: 'demo:coins', op: 'set', value: 2 })
    await tick()
    const completeBtn = withRewards.host.querySelector<HTMLButtonElement>('[data-complete="demo:quest"]')!
    completeBtn.focus()
    await userEvent.keyboard('{Enter}')
    await tick()
    const claimBtn = withRewards.host.querySelector<HTMLButtonElement>('[data-claim="demo:quest"]')!
    claimBtn.focus()
    await userEvent.keyboard('{Enter}')
    await tick()
    expect(withRewards.flags.get('demo:coins')).toBe(5)
    expect(withRewards.flags.get('demo:supplies')).toBe(2)
    expect(withRewards.flags.get('demo:quest.state')).toBe('claimed')
    expect(withRewards.host.querySelector<HTMLButtonElement>('[data-claim="demo:quest"]')!.disabled).toBe(true)
    expect(withRewards.host.querySelector('[data-skin="collection.status"]')?.textContent).toContain('已领取：demo:quest')

    // 重进页面不会自动再次领取
    const reopenHost = document.createElement('div')
    document.body.append(reopenHost)
    nodes.push(reopenHost)
    disposers.push(questsScreen({
      layouts: () => ({ layout: () => ({ columns: 1 }) }),
      presentations: { get: () => undefined },
      icon: async () => undefined,
      flags: () => withRewards.flags,
      text: () => undefined,
      warn: () => {},
    }, withRewards.services.quests).render(reopenHost, { params: {}, back: () => true }))
    expect(withRewards.flags.get('demo:coins')).toBe(5)
    expect(reopenHost.querySelector<HTMLButtonElement>('[data-claim="demo:quest"]')!.disabled).toBe(true)

    // 领取成功但视图刷新（包括订阅微任务重绘）抛错时，保留「已领取」并展示刷新错误
    const errFlags = createFlags()
    errFlags.apply({ flag: 'demo:allow', op: 'set', value: true })
    let failRefresh = false
    const errLogic = createCollectionLogic({
      entries: { ids: () => [], get: () => undefined },
      quests: {
        ids: () => ['demo:qerr'],
        get: (id) => id === 'demo:qerr' ? { title: '失败刷新验证', when: { flag: 'demo:allow', op: 'eq', value: true }, state: 'demo:qerr.state', rewards: [{ flag: 'demo:coins', count: 4 }] } : undefined,
      },
      products: { ids: () => [], get: () => undefined },
      flags: () => errFlags,
      owners: () => new Set(['demo']),
      resolveCompletion: (input) => ({ eligible: evaluateCondition(input.when, errFlags) }),
      resolvePrice: (input) => ({ price: input.price }),
      completed: () => {},
      purchased: () => {},
      tracker: () => builtinTracker,
    })
    errLogic.quests.complete('demo:qerr')
    const wrappedQuests = {
      list: () => {
        if (failRefresh) throw new Error('订阅列表刷新异常')
        return errLogic.quests.list()
      },
      read: (id: string) => errLogic.quests.read(id),
      complete: (id: string) => errLogic.quests.complete(id),
      claim: (id: string) => {
        const res = errLogic.quests.claim(id)
        failRefresh = true
        return res
      },
      track: (id: string) => errLogic.quests.track(id),
    }
    const errHost = document.createElement('div')
    document.body.append(errHost)
    nodes.push(errHost)
    disposers.push(questsScreen({
      layouts: () => ({ layout: () => ({ columns: 1 }) }),
      presentations: { get: () => undefined },
      icon: async () => undefined,
      flags: () => errFlags,
      text: () => undefined,
      warn: () => {},
    }, wrappedQuests).render(errHost, { params: {}, back: () => true }))
    await userEvent.click(errHost.querySelector<HTMLButtonElement>('[data-claim="demo:qerr"]')!)
    await tick()
    const statusEl = errHost.querySelector('[data-skin="collection.status"]')!
    expect(statusEl.getAttribute('role')).toBe('alert')
    expect(statusEl.textContent).toContain('已领取：demo:qerr')
    expect(statusEl.textContent).toContain('刷新视图失败：订阅列表刷新异常')
    expect(errFlags.get('demo:coins')).toBe(4)
  })

  it('H-18: 图鉴 ResizeObserver 仅就地更新网格列数，不销毁重建卡片 DOM 或重复拉取图标', async () => {
    let observerCb: ((entries: Array<{ contentRect: { width: number } }>) => void) | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries: Array<{ contentRect: { width: number } }>) => void) { observerCb = cb }
      observe() {}
      disconnect() {}
    })
    const flags = createFlags()
    flags.apply({ flag: 'demo:allow', op: 'set', value: true })
    const services = createCollectionLogic({
      entries: {
        ids: () => ['demo:a', 'demo:b', 'demo:c'],
        get: (id) => ({ title: id, presentation: 'demo:icon', unlocked: `${id}.unlocked` }),
      },
      quests: { ids: () => [], get: () => undefined },
      products: { ids: () => [], get: () => undefined },
      flags: () => flags,
      owners: () => new Set(['demo']),
      resolveCompletion: () => ({ eligible: false }),
      resolvePrice: (input) => ({ price: input.price }),
      completed: () => {},
      purchased: () => {},
      tracker: () => builtinTracker,
    })
    let iconFetches = 0
    const host = document.createElement('div')
    host.style.width = '600px'
    document.body.append(host)
    nodes.push(host)
    const dispose = galleryScreen({
      layouts: () => ({ layout: ({ width, count }) => ({ columns: Math.max(1, Math.min(count, Math.floor(width / 200))) }) }),
      presentations: { get: () => ({ icon: 'assets/demo/image/memo.png' }) },
      icon: async () => {
        iconFetches++
        return { url: `data:image/png;base64,${PIXEL}`, dispose: () => {} }
      },
      flags: () => flags,
      text: () => undefined,
      warn: () => {},
    }, services.gallery).render(host, { params: {}, back: () => true })
    disposers.push(dispose)
    await tick()

    const gridBefore = host.querySelector<HTMLElement>('.adv-collection-grid')!
    const cardsBefore = [...host.querySelectorAll('.adv-collection-card')]
    expect(cardsBefore).toHaveLength(3)
    expect(iconFetches).toBe(1)

    // 多次尺寸变化仅修改 gridTemplateColumns，保留原 DOM 节点且不重新请求图标
    observerCb!([{ contentRect: { width: 220 } }])
    expect(host.querySelector('.adv-collection-grid')).toBe(gridBefore)
    expect([...host.querySelectorAll('.adv-collection-card')]).toEqual(cardsBefore)
    expect(gridBefore.style.gridTemplateColumns).toContain('repeat(1')

    observerCb!([{ contentRect: { width: 650 } }])
    expect(host.querySelector('.adv-collection-grid')).toBe(gridBefore)
    expect([...host.querySelectorAll('.adv-collection-card')]).toEqual(cardsBefore)
    expect(gridBefore.style.gridTemplateColumns).toContain('repeat(3')
    expect(iconFetches).toBe(1)
  })
})
