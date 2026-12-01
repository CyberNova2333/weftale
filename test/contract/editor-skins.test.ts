// SPDX-License-Identifier: AGPL-3.0-only
// Author 皮肤资源包工作区（bundle 导出读回、隔离实时预览与权限边界）双端契约测试（doc-v1.144.0）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as author from '../../src/core/author/index'
import type { AcquireOptions, AssetHandle } from '../../src/core/asset/index'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import { createSkinEngine } from '../../src/shell/skin-engine'
import type { PackPicker } from '../../src/shell/index'
import { canWriteOpfsPacks, createOpfsPack, listOpfsPacks } from '../../src/host/web/pack-writer'
import { toBytes, utf8Decode } from '../../src/shared/bytes'
import type { ScriptGraph } from '../../src/shared/ir'
import type { PackOutput } from '../../src/shared/pack-output'
import type { PackSourceRef } from '../../src/shared/pack-source'
import type { ImplSlot } from '../../src/shared/slots'
import type { SkinEntry } from '../../src/shared/skin'
import { bytesAccess, crc32, readZipDirectory, readZipEntry, writeZip } from '../../src/shared/zip'
import { LISTING_LIMIT, PACK_BYTES, PACK_FILE_BYTES } from '../../src/shared/pack-source'
import { sha256 } from '../../src/shared/hash'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { outputStore } from '../helpers/pack-writer'

const browser = typeof document !== 'undefined' && typeof OffscreenCanvas === 'function'
const wait = (assertion: () => void) => vi.waitFor(assertion, { timeout: 3500, interval: 25 })

function adler32(data: Uint8Array): number {
  let s1 = 1
  let s2 = 0
  for (const b of data) {
    s1 = (s1 + b) % 65521
    s2 = (s2 + s1) % 65521
  }
  return ((s2 << 16) | s1) >>> 0
}

/** 构造自包含纯色 RGBA PNG 夹具，不引入任何外部素材。 */
function solidPng(width: number, height: number, rgba: readonly [number, number, number, number]): Uint8Array {
  const rowLen = 1 + width * 4
  const raw = new Uint8Array(rowLen * height)
  for (let y = 0; y < height; y++) {
    const base = y * rowLen
    raw[base] = 0
    for (let x = 0; x < width; x++) raw.set(rgba, base + 1 + x * 4)
  }
  const idat = new Uint8Array(2 + 5 + raw.length + 4)
  idat[0] = 0x78
  idat[1] = 0x01
  idat[2] = 0x01
  const iv = new DataView(idat.buffer)
  iv.setUint16(3, raw.length, true)
  iv.setUint16(5, (~raw.length) & 0xffff, true)
  idat.set(raw, 7)
  iv.setUint32(7 + raw.length, adler32(raw), false)

  const ihdr = new Uint8Array(13)
  const hv = new DataView(ihdr.buffer)
  hv.setUint32(0, width, false)
  hv.setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = 6

  const chunk = (tag: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const cv = new DataView(out.buffer)
    cv.setUint32(0, data.length, false)
    for (let i = 0; i < 4; i++) out[4 + i] = tag.charCodeAt(i)
    out.set(data, 8)
    cv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
    return out
  }
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = chunk('IHDR', ihdr)
  const c2 = chunk('IDAT', idat)
  const c3 = chunk('IEND', new Uint8Array())
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let at = 0
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const blobOf = (bytes: Uint8Array) => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Blob([copy], { type: 'image/png' })
}

const sourceOf = (out: PackOutput): PackSourceRef =>
  out.format === 'zip' ? { form: 'zip', source: bytesAccess(out.bytes) } : { form: 'directory', source: out.source }

const button = (el: Element, text: string) => [...el.querySelectorAll('button')].find(b => b.textContent === text)!
const field = (el: Element, label: string) => el.querySelector<HTMLInputElement | HTMLSelectElement>('[aria-label="' + label + '"]')!

const sampleGraph: ScriptGraph = {
  id: 'demo:skin-story',
  ir: '1.1',
  entry: 'start',
  nodes: { start: { body: [{ op: 'core:say', args: { text: '皮肤预览剧情' } }, { op: 'core:end' }] } },
  edges: [],
}

const texSlicePath = 'assets/demo/skin/textures/panel.png'
const texFillPath = 'assets/demo/skin/textures/btn-bg.png'
const texIconPath = 'assets/demo/skin/textures/btn-icon.png'
const slicePng = solidPng(16, 16, [25, 45, 90, 255])
const fillPng = solidPng(12, 12, [12, 110, 70, 255])
const iconPng = solidPng(8, 8, [250, 200, 60, 255])

const hosts: Harness[] = []
const cleanup: Array<() => void> = []

afterEach(async () => {
  while (cleanup.length) cleanup.pop()!()
  while (hosts.length) await hosts.pop()!.dispose()
})

async function setupAuthor() {
  const store = outputStore()
  let control!: author.AuthorControl
  const harness = await startKernel({
    host: store.host,
    author: true,
    onAuthorControl: c => { control = c },
  })
  hosts.push(harness)
  harness.control && control.load(sampleGraph)
  return { store, control, harness }
}

async function setupRuntime() {
  const runtime = await startKernel({ asset: true })
  hosts.push(runtime)
  return runtime
}

async function populateSampleWorkspace(work: ReturnType<author.AuthorControl['createSkinWorkspace']>) {
  work.setMeta({ namespace: 'demo', skinKey: 'aurora', skinName: '极光主题' })
  work.setTokenMode('themed')
  work.setToken('accent', '#1e40af', 'light')
  work.setToken('accent', '#93c5fd', 'dark')
  await work.addTexture(blobOf(slicePng), texSlicePath)
  await work.addTexture(blobOf(fillPng), texFillPath)
  await work.addTexture(blobOf(iconPng), texIconPath)
  work.setSlice('dialog.panel', { image: texSlicePath, slice: [4, 4, 4, 4], repeat: 'stretch' })
  work.setControl('home.button.enter', {
    background: '#1d4ed8',
    color: '#ffffff',
    icon: texIconPath,
  })
  work.setControl('explore.button.items', {
    background: '#0f766e',
    color: '#ffffff',
    fill: { image: texFillPath, fit: 'cover' },
    position: {
      landscape: { anchor: 'bottom-right', x: -12, y: -8 },
      portrait: { anchor: 'top-left', x: 10, y: 12 },
    },
  })
  work.setControl('growth.button.enhance', {
    background: '#b45309',
    color: '#ffffff',
  })
  work.setControl('collection.card.shop', {
    background: '#fffbeb',
    borderColor: '#f59e0b',
  })
}

async function unzipRecord(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  const access = bytesAccess(bytes)
  const entries = await readZipDirectory(access, {
    archiveBytes: PACK_BYTES,
    fileCount: LISTING_LIMIT,
    fileBytes: PACK_FILE_BYTES,
    ratio: 100,
  })
  const out: Record<string, Uint8Array> = {}
  for (const entry of entries) out[entry.path] = await readZipEntry(access, entry)
  return out
}

describe('皮肤资源包工作区（standard bundle、隔离预览、读回续改与边界）', () => {
  it('工作区导出 ZIP 与目录标准 bundle，均可由未改动的 Kernel 一次装载，并在网页端由 SkinEngine 套用与完全撤回', async () => {
    const { control } = await setupAuthor()
    const identity = { id: 'demo.aurora-skin', name: '极光皮肤分发包', version: '1.0.0', publisher: 'Studio' }
    const work = control.createSkinWorkspace()
    await populateSampleWorkspace(work)

    const zipOut = await work.publish(identity, 'zip')
    const dirOut = await work.publish(identity, 'directory')
    expect(zipOut.format).toBe('zip')
    expect(dirOut.format).toBe('directory')

    for (const out of [zipOut, dirOut]) {
      const runtime = await setupRuntime()
      const outcomes = await runtime.control.load(sourceOf(out))
      expect(outcomes.map(o => (o.status === 'loaded' ? `loaded:${o.kind}` : o.code))).toEqual([
        'loaded:resourcepack',
        'loaded:datapack',
      ])
      const registry = runtime.root.get('ui:skins') as { ids(): string[]; get(id: string): SkinEntry | undefined }
      expect(registry.ids()).toEqual(['demo:aurora'])
      expect(registry.get('demo:aurora')).toEqual({
        name: '极光主题',
        tokens: 'assets/demo/skin/tokens.json',
        slices: 'assets/demo/skin/slices.json',
        controls: 'assets/demo/skin/controls.json',
      })
      expect(runtime.control.registrySources('ui:skins', 'demo:aurora').map(s => s.id)).toEqual([`${identity.id}.data`])

      if (browser) {
        const hostBox = document.createElement('div')
        hostBox.innerHTML = `
          <div data-skin="dialog.panel">对话底板</div>
          <button type="button" data-skin="home.button.enter"><span data-skin-icon=""></span>进入</button>
          <button type="button" data-skin="explore.button.items">道具</button>
          <button type="button" class="btn primary" style="background: linear-gradient(180deg, #2da44e, #2c974b)" data-skin="growth.button.enhance">强化</button>
          <article data-skin="collection.card.shop">商店卡片</article>
        `
        document.body.append(hostBox)
        cleanup.push(() => { hostBox.remove(); document.documentElement.classList.remove('theme-dark') })

        const acquire = runtime.root.get('asset:acquire') as (vpath: string, opts: AcquireOptions) => Promise<AssetHandle>
        const release = runtime.root.get('asset:release') as (handle: AssetHandle) => void
        const notes: string[] = []
        const engine = createSkinEngine({
          entries: () => registry.ids().map(id => registry.get(id)!).filter(Boolean),
          acquire: (vpath, as) => acquire(vpath, { as }),
          release: handle => release(handle as AssetHandle),
          degrade: note => void notes.push(note),
        })
        cleanup.push(() => engine.dispose())

        document.documentElement.classList.remove('theme-dark')
        await engine.apply('极光主题')
        expect(notes).toEqual([])
        expect(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()).toBe('#1e40af')
        document.documentElement.classList.add('theme-dark')
        expect(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()).toBe('#93c5fd')
        document.documentElement.classList.remove('theme-dark')

        const panelEl = hostBox.querySelector('[data-skin="dialog.panel"]')!
        expect(getComputedStyle(panelEl).borderImageSource).toMatch(/^url\("blob:/)
        const enhanceBtn = hostBox.querySelector('[data-skin="growth.button.enhance"]')!
        expect(getComputedStyle(enhanceBtn).backgroundColor).toBe('rgb(180, 83, 9)')
        expect(getComputedStyle(enhanceBtn).backgroundImage).toBe('none')
        const shopCard = hostBox.querySelector('[data-skin="collection.card.shop"]')!
        expect(getComputedStyle(shopCard).backgroundColor).toBe('rgb(255, 251, 235)')
        const itemsBtn = hostBox.querySelector('[data-skin="explore.button.items"]')!
        expect(getComputedStyle(itemsBtn).backgroundImage).toMatch(/^url\("blob:/)

        await engine.apply(undefined)
        expect(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()).toBe('')
        expect(getComputedStyle(panelEl).borderImageSource).toBe('none')
        expect(getComputedStyle(enhanceBtn).backgroundImage).toContain('linear-gradient')
      }

      await runtime.control.unload(`${identity.id}.data`)
      await runtime.control.unload(`${identity.id}.assets`)
      expect(registry.ids()).toEqual([])
    }
  })

  it.skipIf(!browser)('工作台实时同源 iframe 预览：tokens/slices/controls、深浅与横竖屏切换、Q87 禁用、主页面零污染及折叠清理', async () => {
    const beforeAccent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    const beforeHeadSkinCount = document.head.querySelectorAll('style[data-adv-skin]').length

    const { control } = await setupAuthor()
    const panel = createEditorDraftPanel(control)
    document.body.append(panel)
    panel.setActive(true)
    cleanup.push(() => { panel.setActive(false); panel.remove() })

    const section = panel.querySelector<HTMLDetailsElement>('.editor-skins')!
    section.querySelector('summary')!.click()
    expect(section.open).toBe(true)

    const nsInput = field(section, '皮肤命名空间') as HTMLInputElement
    const keyInput = field(section, '皮肤键名') as HTMLInputElement
    const nameInput = field(section, '皮肤显示名') as HTMLInputElement
    nsInput.value = 'demo'
    keyInput.value = 'live'
    nameInput.value = '实时预览皮肤'
    button(section, '更新皮肤登记').click()

    // 配置深浅分主题 token
    const tokenModeSel = field(section, '变量模式') as HTMLSelectElement
    tokenModeSel.value = 'themed'
    tokenModeSel.dispatchEvent(new Event('change'))
    const themeSel = field(section, '变量主题') as HTMLSelectElement
    const tokenNameSel = field(section, '设计变量名') as HTMLSelectElement
    const tokenColorInput = field(section, '变量颜色') as HTMLInputElement
    themeSel.value = 'light'
    tokenNameSel.value = 'accent'
    tokenColorInput.value = '#1d4ed8'
    button(section, '保存变量').click()
    themeSel.value = 'dark'
    tokenColorInput.value = '#60a5fa'
    button(section, '保存变量').click()

    // 上传 2 张贴图（九宫格 + 图标）
    const texPathInput = field(section, '贴图路径') as HTMLInputElement
    const texFileInput = field(section, '选择皮肤贴图 PNG') as HTMLInputElement
    texPathInput.value = texSlicePath
    const dt1 = new DataTransfer()
    dt1.items.add(new File([slicePng.slice()], 'panel.png', { type: 'image/png' }))
    texFileInput.files = dt1.files
    texFileInput.dispatchEvent(new Event('change'))
    await wait(() => expect((field(section, '已加入贴图') as HTMLSelectElement).options.length).toBe(2))

    texPathInput.value = texIconPath
    const dt2 = new DataTransfer()
    dt2.items.add(new File([iconPng.slice()], 'icon.png', { type: 'image/png' }))
    texFileInput.files = dt2.files
    texFileInput.dispatchEvent(new Event('change'))
    await wait(() => expect((field(section, '已加入贴图') as HTMLSelectElement).options.length).toBe(3))

    // 配置 dialog.panel 九宫格
    ;(field(section, '九宫格皮肤名') as HTMLSelectElement).value = 'dialog.panel'
    ;(field(section, '九宫格贴图') as HTMLSelectElement).value = texSlicePath
    button(section, '保存九宫格').click()

    // 配置列表项样式并核验 Q87 禁用 position 定位与提示文案
    const ctrlSkinSel = field(section, '控件皮肤名') as HTMLSelectElement
    ctrlSkinSel.value = 'collection.card.shop'
    ctrlSkinSel.dispatchEvent(new Event('change'))
    expect((field(section, '横屏锚点') as HTMLSelectElement).disabled).toBe(true)
    expect((field(section, '竖屏锚点') as HTMLSelectElement).disabled).toBe(true)
    const hint = section.querySelector<HTMLElement>('.editor-skin-hint')!
    expect(hint.hidden).toBe(false)
    expect(hint.textContent).toContain('Q87')
    ;(field(section, '控件背景色') as HTMLInputElement).value = '#fef3c7'
    button(section, '保存控件样式').click()

    // 配置渐变主按钮纯色覆写（growth.button.enhance）、列表图标控件（home.button.enter）与定位控件（dialog.tool.auto）
    ctrlSkinSel.value = 'growth.button.enhance'
    ctrlSkinSel.dispatchEvent(new Event('change'))
    expect((field(section, '横屏锚点') as HTMLSelectElement).disabled).toBe(false)
    ;(field(section, '控件背景色') as HTMLInputElement).value = '#dc2626'
    button(section, '保存控件样式').click()

    ctrlSkinSel.value = 'home.button.enter'
    ctrlSkinSel.dispatchEvent(new Event('change'))
    expect((field(section, '横屏锚点') as HTMLSelectElement).disabled).toBe(true)
    ;(field(section, '控件背景色') as HTMLInputElement).value = '#0f172a'
    ;(field(section, '图标贴图') as HTMLSelectElement).value = texIconPath
    button(section, '保存控件样式').click()

    ctrlSkinSel.value = 'dialog.tool.auto'
    ctrlSkinSel.dispatchEvent(new Event('change'))
    expect((field(section, '横屏锚点') as HTMLSelectElement).disabled).toBe(false)
    ;(field(section, '控件背景色') as HTMLInputElement).value = '#0f766e'
    ;(field(section, '图标贴图') as HTMLSelectElement).value = ''
    ;(field(section, '横屏锚点') as HTMLSelectElement).value = 'bottom-right'
    ;(field(section, '横屏 X') as HTMLInputElement).value = '-10'
    ;(field(section, '横屏 Y') as HTMLInputElement).value = '-6'
    ;(field(section, '竖屏锚点') as HTMLSelectElement).value = 'top-left'
    ;(field(section, '竖屏 X') as HTMLInputElement).value = '14'
    ;(field(section, '竖屏 Y') as HTMLInputElement).value = '18'
    button(section, '保存控件样式').click()

    const iframe = section.querySelector<HTMLIFrameElement>('iframe.editor-skin-preview-frame')!
    await wait(() => {
      const pdoc = iframe.contentDocument
      const pwin = pdoc?.defaultView
      expect(pdoc?.head.querySelector('style[data-adv-skin="实时预览皮肤"]')).not.toBeNull()
      expect(pwin?.getComputedStyle(pdoc!.documentElement).getPropertyValue('--accent').trim()).toBe('#1d4ed8')
      expect(pwin?.getComputedStyle(pdoc!.querySelector('[data-skin="dialog.panel"]')!).borderImageSource).toMatch(/^url\("blob:/)
      expect(pwin?.getComputedStyle(pdoc!.querySelector('[data-skin="growth.button.enhance"]')!).backgroundColor).toBe('rgb(220, 38, 38)')
      expect(pwin?.getComputedStyle(pdoc!.querySelector('[data-skin="growth.button.enhance"]')!).backgroundImage).toBe('none')
      expect(pwin?.getComputedStyle(pdoc!.querySelector('[data-skin="collection.card.shop"]')!).backgroundColor).toBe('rgb(254, 243, 199)')
      expect(pwin?.getComputedStyle(pdoc!.querySelector('[data-skin="home.button.enter"] [data-skin-icon]')!).backgroundImage).toMatch(/^url\("blob:/)
      const toolBtn = pdoc!.querySelector<HTMLElement>('[data-skin="dialog.tool.auto"]')!
      expect(toolBtn.style.position).toBe('absolute')
      expect(Number.parseFloat(toolBtn.style.left)).toBeGreaterThan(200)
    })

    const pdoc = iframe.contentDocument!
    const pwin = pdoc.defaultView!
    const toolBtn = pdoc.querySelector<HTMLElement>('[data-skin="dialog.tool.auto"]')!

    // 切换深色与竖屏预览
    button(section, '深色预览').click()
    await wait(() => expect(pwin.getComputedStyle(pdoc.documentElement).getPropertyValue('--accent').trim()).toBe('#60a5fa'))
    button(section, '竖屏预览').click()
    await wait(() => {
      expect(iframe.style.width).toBe('360px')
      expect(toolBtn.style.left).toBe('14px')
      expect(toolBtn.style.top).toBe('18px')
    })

    // 临时恢复内置样式并再启用，同时断言主页面与 SUI 从未被皮肤污染
    button(section, '恢复预览内置样式').click()
    await wait(() => expect(pdoc.head.querySelector('style[data-adv-skin]')).toBeNull())
    expect(pwin.getComputedStyle(pdoc.querySelector('[data-skin="growth.button.enhance"]')!).backgroundImage).toContain('linear-gradient')
    button(section, '启用皮肤预览').click()
    await wait(() => expect(pdoc.head.querySelector('style[data-adv-skin]')).not.toBeNull())

    expect(document.head.querySelectorAll('style[data-adv-skin]')).toHaveLength(beforeHeadSkinCount)
    expect(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()).toBe(beforeAccent)

    // 折起工作区即卸载 iframe 内的预览引擎样式
    section.querySelector('summary')!.click()
    expect(section.open).toBe(false)
    await wait(() => expect(pdoc.head.querySelector('style[data-adv-skin]')).toBeNull())
  })

  it.skipIf(!browser)('跨会话 ZIP ↔ 目录读回预览、取消/过期选择、确认替换与独立复投导出', async () => {
    const { store, control } = await setupAuthor()
    const draft = control.saveDraft()
    const origIdentity = { id: 'demo.roundtrip', name: '跨会话皮肤包', version: '1.0.0', publisher: 'Studio' }
    const setupWork = control.createSkinWorkspace()
    await populateSampleWorkspace(setupWork)
    const zipArchive = await setupWork.publish(origIdentity, 'zip')
    if (zipArchive.format !== 'zip') throw new Error('expected zip')
    const originalZipBytes = zipArchive.bytes.slice()
    const zipRef = sourceOf(zipArchive)

    const pick = vi.fn<PackPicker['pick']>().mockResolvedValue({ label: origIdentity.name, ref: zipRef })
    const savedList = [{ label: '已存皮肤目录', open: async () => zipRef }]
    const panel = createEditorDraftPanel(control, undefined, { pick, list: async () => savedList })
    document.body.append(panel)
    panel.setActive(true)
    cleanup.push(() => { panel.setActive(false); panel.remove() })

    const section = panel.querySelector<HTMLDetailsElement>('.editor-skins')!
    section.querySelector('summary')!.click()
    const importArea = section.querySelector('.editor-skin-import')!
    const status = importArea.querySelector('[role="status"]')!

    // 先在当前工作区写一点未导出草稿，触发非空替换警告
    ;(field(section, '皮肤包 ID') as HTMLInputElement).value = 'demo.current'
    ;(field(section, '变量颜色') as HTMLInputElement).value = '#111827'
    button(section, '保存变量').click()

    // 1. 预览 ZIP 但取消读回，原工作区与剧本草稿不变
    button(importArea, '选择皮肤包 ZIP').click()
    await wait(() => expect(status.textContent).toContain('极光主题'))
    expect(status.textContent).toContain('确认后将替换当前皮肤工作区的全部内容')
    expect(button(importArea, '替换当前皮肤').hidden).toBe(false)
    button(importArea, '取消读回').click()
    expect((field(section, '皮肤包 ID') as HTMLInputElement).value).toBe('demo.current')
    expect((field(section, '已设变量') as HTMLSelectElement).options).toHaveLength(2)

    // 2. 过期异步选择被取消后不得覆盖状态
    let resolveLate!: (value: Awaited<ReturnType<PackPicker['pick']>>) => void
    pick.mockImplementationOnce(() => new Promise(resolve => { resolveLate = resolve }))
    button(importArea, '选择皮肤包 ZIP').click()
    button(importArea, '取消读回').click()
    resolveLate({ label: '延迟到达', ref: zipRef })
    await Promise.resolve()
    expect(status.textContent).toBe('已取消读回。')

    // 3. 浏览已保存目录 -> 预览 -> 确认替换 -> 修改一条变量并升版导出为目录
    button(importArea, '浏览已保存的皮肤包').click()
    await wait(() => expect(status.textContent).toContain('请选择要预览的皮肤分发包'))
    button(importArea, '预览所选皮肤包').click()
    await wait(() => expect(button(importArea, '替换当前皮肤').hidden).toBe(false))
    button(importArea, '替换当前皮肤').click()

    expect((field(section, '皮肤包 ID') as HTMLInputElement).value).toBe(origIdentity.id)
    expect((field(section, '已设控件样式') as HTMLSelectElement).options).toHaveLength(5)
    expect(control.saveDraft()).toBe(draft)

    ;(field(section, '皮肤包版本') as HTMLInputElement).value = '1.1.0'
    ;(field(section, '变量主题') as HTMLSelectElement).value = 'light'
    ;(field(section, '设计变量名') as HTMLSelectElement).value = 'accent'
    ;(field(section, '变量颜色') as HTMLInputElement).value = '#7c3aed'
    button(section, '保存变量').click()
    button(section, '导出皮肤包目录').click()
    await wait(() => expect(store.published).toHaveLength(1))

    // 原包字节完全保持 1.0.0，导出目录包含升级版 1.1.0，两份都能独立装载
    const origMap = await unzipRecord(originalZipBytes)
    expect(JSON.parse(utf8Decode(origMap['units/assets/assets/demo/skin/tokens.json']!)).light.accent).toBe('#1e40af')

    const runtimeA = await setupRuntime()
    await runtimeA.control.load(zipRef)
    const runtimeB = await setupRuntime()
    const editedOutcomes = await runtimeB.control.load({ form: 'directory', source: store.published[0]! })
    expect(editedOutcomes.every(o => o.status === 'loaded')).toBe(true)
    const acquireB = runtimeB.root.get('asset:acquire') as (vpath: string, opts: AcquireOptions) => Promise<AssetHandle>
    const releaseB = runtimeB.root.get('asset:release') as (handle: AssetHandle) => void
    const hTok = await acquireB('assets/demo/skin/tokens.json', { as: 'json' })
    expect((hTok.value as { light: { accent: string } }).light.accent).toBe('#7c3aed')
    releaseB(hTok)
  })

  it.skipIf(!browser)('异常 bundle 拒绝与工作区保护；OPFS 目录导出中断保留原包完整', async () => {
    const { control } = await setupAuthor()
    const draft = control.saveDraft()
    const identity = { id: 'demo.guard-pack', name: '受损对比包', version: '1.0.0', publisher: 'Studio' }
    const work = control.createSkinWorkspace()
    await populateSampleWorkspace(work)
    const validZip = await work.publish(identity, 'zip')
    if (validZip.format !== 'zip') throw new Error('expected zip')
    const baseFiles = await unzipRecord(validZip.bytes)

    const corruptZipRef: PackSourceRef = { form: 'zip', source: bytesAccess(validZip.bytes.slice(0, -12)) }
    const hashTamperFiles: Record<string, Uint8Array> = Object.fromEntries(Object.entries(baseFiles).map(([k, v]) => [k, v.slice()]))
    hashTamperFiles['units/assets/assets/demo/skin/tokens.json'] = toBytes('{"accent":"#000000"}')
    const suiFiles: Record<string, Uint8Array> = Object.fromEntries(Object.entries(baseFiles).map(([k, v]) => [k, v.slice()]))
    suiFiles['units/assets/assets/sui/skin/evil.png'] = solidPng(4, 4, [255, 0, 0, 255])
    const assetManifest = JSON.parse(utf8Decode(suiFiles['units/assets/pack.json']!)) as { files: Record<string, string> }
    assetManifest.files['assets/sui/skin/evil.png'] = await sha256(suiFiles['units/assets/assets/sui/skin/evil.png']!)
    suiFiles['units/assets/pack.json'] = toBytes(JSON.stringify(assetManifest))

    const refs: PackSourceRef[] = [
      corruptZipRef,
      { form: 'zip', source: bytesAccess(writeZip(hashTamperFiles)) },
      { form: 'zip', source: bytesAccess(writeZip(suiFiles)) },
    ]

    let idx = 0
    const pick = vi.fn<PackPicker['pick']>(async () => ({ label: '异常包', ref: refs[idx++]! }))
    const panel = createEditorDraftPanel(control, undefined, { pick })
    document.body.append(panel)
    panel.setActive(true)
    cleanup.push(() => { panel.setActive(false); panel.remove() })

    const section = panel.querySelector<HTMLDetailsElement>('.editor-skins')!
    section.querySelector('summary')!.click()
    ;(field(section, '变量颜色') as HTMLInputElement).value = '#059669'
    button(section, '保存变量').click()
    const savedBefore = (field(section, '已设变量') as HTMLSelectElement).options.length

    const importArea = section.querySelector('.editor-skin-import')!
    const status = importArea.querySelector('[role="status"]')!
    for (let i = 0; i < refs.length; i++) {
      button(importArea, '选择皮肤包 ZIP').click()
      await wait(() => expect(status.textContent).toContain('无法读回皮肤分发包'))
      expect((field(section, '已设变量') as HTMLSelectElement).options).toHaveLength(savedBefore)
      expect(control.saveDraft()).toBe(draft)
    }

    // AbortSignal 中断读回同样保护当前状态
    const ac = new AbortController()
    ac.abort()
    await expect(control.readSkinBundle({ form: 'zip', source: bytesAccess(validZip.bytes) }, ac.signal)).rejects.toThrow()
    expect(control.saveDraft()).toBe(draft)
  })

  it.skipIf(!canWriteOpfsPacks())('网页 OPFS 私有目录二次导出中断保留前一版皮肤包且不暴露半成品目录', async () => {
    const root = await navigator.storage.getDirectory()
    const homeName = 'skin-' + crypto.randomUUID()
    const home = await root.getDirectoryHandle(homeName, { create: true })
    let interrupt = false
    const backend = {
      ...testHost(),
      async createPack() {
        const writer = await createOpfsPack(home)
        return {
          ...writer,
          async put(target: string, data: Uint8Array) {
            await writer.put(target, data)
            if (interrupt && target.startsWith('units/data/')) throw new Error('模拟皮肤包目录写出中断')
          },
        }
      },
    }
    try {
      let control!: author.AuthorControl
      const harness = await startKernel({ host: backend, author: true, onAuthorControl: c => { control = c } })
      hosts.push(harness)
      control.load(sampleGraph)
      const draft = control.saveDraft()

      const work = control.createSkinWorkspace()
      await populateSampleWorkspace(work)
      const identity = { id: 'demo.opfs-skin', name: 'OPFS 皮肤', version: '1.0.0', publisher: 'Studio' }
      await work.publish(identity, 'directory')
      const before = await listOpfsPacks(home)
      expect(before).toHaveLength(1)
      const beforeTokens = await before[0]!.source.read('units/assets/assets/demo/skin/tokens.json')

      work.setToken('accent', '#991b1b', 'light')
      interrupt = true
      await expect(work.publish(identity, 'directory')).rejects.toThrow('中断')
      const after = await listOpfsPacks(await root.getDirectoryHandle(homeName))
      expect(after.map(p => p.name)).toEqual(before.map(p => p.name))
      expect(await after[0]!.source.read('units/assets/assets/demo/skin/tokens.json')).toEqual(beforeTokens)
      expect(control.saveDraft()).toBe(draft)
    } finally {
      await root.removeEntry(homeName, { recursive: true })
    }
  })

  it('KernelGuard 权限边界：扩展无法触及 createSkinWorkspace 与 readSkinBundle，也无法调用 closed 写接口', async () => {
    const { harness } = await setupAuthor()
    const probe = await makeUnit({
      ...baseManifest,
      id: 'demo.skin.boundary',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['author@1', 'sample@2'],
      budget: {},
      registers: [{ slot: 'sample:renderer@1', name: 'skin-probe' }],
    }, {
      'code/index.js': `
        export const inject = ['editor:doc', 'sample:renderer@1']
        export function apply(ctx) {
          const doc = ctx['editor:doc']
          ctx['sample:renderer@1'].register('skin-probe', {
            snapshotId: () => doc.snapshot().id,
            hasSkinWorkspace: () => 'createSkinWorkspace' in doc,
            hasReadSkinBundle: () => 'readSkinBundle' in doc,
            tryExport: () => doc.exportDatapack({ id: 'x', name: 'x', version: '1.0.0', publisher: 'x', chapterId: 'c', chapterTitle: 'c' }, 'zip'),
          })
        }
      `,
    }, await newKeyPair())
    expect(await harness.control.load({ form: 'builtin', source: { files: probe } })).toMatchObject([{ status: 'loaded' }])

    const registered = (harness.root.get('sample:renderer@1') as ImplSlot<{
      snapshotId(): string
      hasSkinWorkspace(): boolean
      hasReadSkinBundle(): boolean
      tryExport(): unknown
    }>).get('skin-probe')!

    expect(registered.snapshotId()).toBe(sampleGraph.id)
    expect(registered.hasSkinWorkspace()).toBe(false)
    expect(registered.hasReadSkinBundle()).toBe(false)
    expect(() => registered.tryExport()).toThrow()
  })
})
