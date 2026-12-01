// 皮肤引擎（设计文稿附录 D Q74、Q85、Q87、Q88）：设计变量、九宫格、控件属性与位置的套用与撤回。只在网页端跑。
import { afterEach, describe, expect, it } from 'vitest'
import { createSkinEngine, type SkinEngine } from '../../src/shell/skin-engine'
import type { SkinEntry } from '../../src/shared/skin'

const nodes: Element[] = []
let engine: SkinEngine | undefined
afterEach(() => {
  engine?.dispose()
  engine = undefined
  for (const n of nodes.splice(0)) n.remove()
})

function bitmap(): Promise<ImageBitmap> {
  const canvas = new OffscreenCanvas(12, 12)
  const g = canvas.getContext('2d')!
  g.fillStyle = '#336699'
  g.fillRect(0, 0, 12, 12)
  return createImageBitmap(canvas)
}

const FILES: Record<string, unknown> = {
  'assets/demo/skin/tokens.json': { accent: '#123456', 'not-a-token': '#000' },
  'assets/demo/skin/slices.json': { 'home.frame': { image: 'assets/demo/skin/frame.png', slice: [4, 4, 4, 4] } },
  'assets/demo/skin/controls.json': {
    'home.button': { color: '#ffffff' },
    'home.button.save': { background: '#00ff00', position: { landscape: { anchor: 'top-left', x: 10, y: 20 }, portrait: { anchor: 'top-left', x: 10, y: 20 } } },
    'home.button.save:hover': { background: '#0000ff' },
    'home.chapter': { position: { landscape: { anchor: 'top-left', x: 5, y: 5 } }, radius: 6 },
    'home.title': { opacity: 2 },
  },
}

function setup(entries: SkinEntry[] = [{ name: '测试皮肤', tokens: 'assets/demo/skin/tokens.json', slices: 'assets/demo/skin/slices.json', controls: 'assets/demo/skin/controls.json' }]) {
  const host = document.createElement('div')
  host.style.cssText = 'width: 400px; height: 300px;'
  host.innerHTML = '<div data-skin="home.frame" style="width: 300px; height: 200px"><button data-skin="home.button.save" style="width: 80px; height: 30px">存</button><article data-skin="home.chapter" style="height: 40px">章</article><h1 data-skin="home.title">标题</h1></div>'
  document.body.append(host)
  nodes.push(host)
  const notes: string[] = []
  const released: unknown[] = []
  engine = createSkinEngine({
    entries: () => entries,
    async acquire(vpath, as) {
      if (as === 'texture') return { value: await bitmap() }
      if (!(vpath in FILES)) throw new Error(`没有：${vpath}`)
      return { value: FILES[vpath] }
    },
    release: (h) => void released.push(h),
    degrade: (note) => void notes.push(note),
  })
  const q = (name: string) => host.querySelector<HTMLElement>(`[data-skin="${name}"]`)!
  return { engine, notes, released, q }
}

describe('皮肤引擎', () => {
  it('设计变量、九宫格、控件属性按 Q87 叠加套上；不合格的项逐项记降级、其余照常', async () => {
    const t = setup()
    const builtin = document.createElement('style')
    builtin.textContent = '[data-skin="home.frame"] { background-color: rgb(1, 2, 3); }'
    document.head.append(builtin)
    nodes.push(builtin)
    await t.engine.apply('测试皮肤')
    expect(t.engine.current()).toBe('测试皮肤')
    expect(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()).toBe('#123456')
    const save = getComputedStyle(t.q('home.button.save'))
    expect([save.backgroundColor, save.color]).toEqual(['rgb(0, 255, 0)', 'rgb(255, 255, 255)'])
    expect(getComputedStyle(t.q('home.frame')).borderImageSource).toMatch(/^url\("blob:/)
    // 九宫格叠在内置底色上，不把底色清成透明（半透明贴图随深浅主题变化）
    expect(getComputedStyle(t.q('home.frame')).backgroundColor).toBe('rgb(1, 2, 3)')
    const selectors = [...document.querySelector<HTMLStyleElement>('style[data-adv-skin]')!.sheet!.cssRules].map((r) => (r as CSSStyleRule).selectorText)
    expect(selectors).toContain('[data-skin="home.button.save"]:hover')
    expect(t.notes.some((n) => n.includes('not-a-token'))).toBe(true)
    expect(t.notes.some((n) => n.includes('home.title.opacity'))).toBe(true)
    expect(t.released.length).toBeGreaterThan(0)
  })
  it('位置：锚点＋偏移相对所在容器；列表项不接受位置（Q87）', async () => {
    const t = setup()
    await t.engine.apply('测试皮肤')
    const save = t.q('home.button.save')
    expect([save.style.position, save.style.left, save.style.top]).toEqual(['absolute', '10px', '20px'])
    expect(t.q('home.chapter').style.position).toBe('')
    expect(getComputedStyle(t.q('home.chapter')).borderTopLeftRadius).toBe('6px')
  })
  it('交互控件带透明补足区（Q88）', async () => {
    const t = setup()
    await t.engine.apply('测试皮肤')
    const save = t.q('home.button.save')
    const after = getComputedStyle(save, '::after')
    // 宽按内边距盒取 max(100%, 44px)：76px（80 减两侧边框），按钮自身的边框区本来就可点；高 30 补到 44
    expect([after.position, after.width, after.height]).toEqual(['absolute', `${save.clientWidth}px`, '44px'])
  })
  it('撤下即全部撤回；找不到的名字记降级并回到内置样式', async () => {
    const t = setup()
    await t.engine.apply('测试皮肤')
    await t.engine.apply(undefined)
    expect(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()).toBe('')
    expect(document.querySelector('style[data-adv-skin]')).toBeNull()
    expect(t.q('home.button.save').style.position).toBe('')
    await t.engine.apply('不存在')
    expect([t.engine.current(), t.notes.at(-1)]).toEqual([undefined, '没有名为「不存在」的皮肤，回到内置样式'])
  })
  it('设计变量可分浅深主题（Q90）：随外壳的深浅切换取对应的一套，只写了一种的另一种保持内置', async () => {
    FILES['assets/demo/skin/themed.json'] = { light: { accent: '#111111' }, dark: { accent: '#222222', fg: '#eeeeee' }, extra: {} }
    const t = setup([{ name: '分主题', tokens: 'assets/demo/skin/themed.json' }])
    await t.engine.apply('分主题')
    const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    const fg = () => getComputedStyle(document.documentElement).getPropertyValue('--fg').trim()
    expect([accent(), fg()]).toEqual(['#111111', ''])
    document.documentElement.classList.add('theme-dark')
    try {
      expect([accent(), fg()]).toEqual(['#222222', '#eeeeee'])
    } finally {
      document.documentElement.classList.remove('theme-dark')
    }
    expect(t.notes).toEqual(['皮肤「分主题」tokens.json：extra：分主题写法的顶层只收 light、dark'])
  })
  it('皮肤文件读不到：记降级、回到内置样式', async () => {
    const t = setup([{ name: '坏皮肤', controls: 'assets/demo/skin/missing.json' }])
    await t.engine.apply('坏皮肤')
    expect(t.engine.current()).toBeUndefined()
    expect(t.notes.at(-1)).toContain('未能读取')
  })

  it('并发 apply 时先发后至的旧皮肤仅撤销自身多余 blob URL，绝不误杀新皮肤正在使用的 URL', async () => {
    const host = document.createElement('div')
    host.style.cssText = 'width: 400px; height: 300px;'
    host.innerHTML = '<div data-skin="home.frame" style="width: 300px; height: 200px"></div>'
    document.body.append(host)
    nodes.push(host)

    let releaseSlow!: () => void
    const slowGate = new Promise<void>((r) => { releaseSlow = r })
    const entries: SkinEntry[] = [
      { name: '慢皮肤', slices: 'assets/demo/skin/slow-slices.json' },
      { name: '快皮肤', slices: 'assets/demo/skin/fast-slices.json' },
    ]
    const jsonFiles: Record<string, unknown> = {
      'assets/demo/skin/slow-slices.json': { 'home.frame': { image: 'assets/demo/skin/slow.png', slice: [4, 4, 4, 4] } },
      'assets/demo/skin/fast-slices.json': { 'home.frame': { image: 'assets/demo/skin/fast.png', slice: [4, 4, 4, 4] } },
    }
    const created: string[] = []
    const revoked: string[] = []
    const origCreate = URL.createObjectURL.bind(URL)
    const origRevoke = URL.revokeObjectURL.bind(URL)
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      const u = origCreate(blob)
      created.push(u)
      return u
    }
    URL.revokeObjectURL = (u: string) => {
      revoked.push(u)
      origRevoke(u)
    }

    try {
      engine = createSkinEngine({
        entries: () => entries,
        async acquire(vpath, as) {
          if (as === 'json') return { value: jsonFiles[vpath] }
          if (vpath === 'assets/demo/skin/slow.png') await slowGate
          return { value: await bitmap() }
        },
        release() {},
        degrade() {},
      })
      const first = engine.apply('慢皮肤')
      await Promise.resolve()
      await engine.apply('快皮肤')
      const liveBorder = getComputedStyle(host.querySelector('[data-skin="home.frame"]')!).borderImageSource
      const liveUrl = /url\("([^"]+)"\)/.exec(liveBorder)?.[1]
      expect(liveUrl).toBeTruthy()
      releaseSlow()
      await first
      expect(engine.current()).toBe('快皮肤')
      expect(revoked).not.toContain(liveUrl)
      engine.dispose()
      expect(revoked).toContain(liveUrl)
      expect(created.length).toBeGreaterThanOrEqual(1)
    } finally {
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
    }
  })

  it('controls.json 的纯色背景能够覆盖高权重渐变按钮，并在撤下皮肤后恢复原渐变', async () => {
    const t = setup([{ name: '纯色覆写', controls: 'assets/demo/skin/controls.json' }])
    const save = t.q('home.button.save')
    save.className = 'btn primary'
    const builtin = document.createElement('style')
    builtin.textContent = [
      '.btn.primary { background: linear-gradient(180deg, #2da44e 0%, #2c974b 100%); color: #ffffff; }',
      'html.theme-dark .btn.primary { background: linear-gradient(180deg, #238636 0%, #2ea043 100%); }',
    ].join('\n')
    document.head.append(builtin)
    nodes.push(builtin)
    expect(getComputedStyle(save).backgroundImage).toContain('linear-gradient')

    await t.engine.apply('纯色覆写')
    expect(getComputedStyle(save).backgroundColor).toBe('rgb(0, 255, 0)')
    expect(getComputedStyle(save).backgroundImage).toBe('none')

    document.documentElement.classList.add('theme-dark')
    try {
      expect(getComputedStyle(save).backgroundColor).toBe('rgb(0, 255, 0)')
      expect(getComputedStyle(save).backgroundImage).toBe('none')
    } finally {
      document.documentElement.classList.remove('theme-dark')
    }

    await t.engine.apply(undefined)
    expect(getComputedStyle(save).backgroundImage).toContain('linear-gradient')
  })
})
