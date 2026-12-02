// SPDX-License-Identifier: AGPL-3.0-only
// Author 皮肤资源包工作区面板（设计文稿 doc-v1.144.0）：
// - 可视化编辑 tokens / slices / controls / PNG 贴图；
// - 同源隔离 <iframe> 内独立挂载 createSkinEngine 实时预览（绝不污染主页面与安全关键 UI）；
// - 导出与读回标准 bundle 分发包（units/assets + units/data）。
import type { AuthorControl } from '../core/author/index'
import { isListSkinTarget, type SkinTheme, type SkinTokenMode, type SkinWorkspace } from '../core/author/skin-pack'
import { h } from '../shared/dom'
import type { PackFormat, PackIdentity } from '../shared/pack-output'
import { SKIN_ANCHORS, SKIN_STATES, SKIN_TOKEN_NAMES, type SkinAnchor, type SkinControl, type SkinSlice } from '../shared/skin'
import { SKIN_NAMES } from '../shared/skin-names'
import { button } from './editor-fields'
import { createSkinImport } from './editor-skin-import'
import type { PackPicker } from './index'
import { createSkinEngine, type SkinEngine } from './skin-engine'

const PREVIEW_BASE_CSS = `
:root {
  --bg-base: #edf2f8; --bg-surface: #ffffff; --card-bg: #f8fafd; --line: #d2dae5; --line-strong: #9cb0c6;
  --fg: #19212c; --fg-sub: #4f5f74; --fg-muted: #6b7d94; --accent: #0564dc; --accent-bg: #e6f2ff;
  --danger: #cf222e; --neutral: #6b7d94; --success: #1a7f37; --warning: #9a6700;
  --panel: #ffffff; --text: #19212c;
}
html.theme-dark {
  --bg-base: #0b1120; --bg-surface: #131c2e; --card-bg: #18233a; --line: #2b3954; --line-strong: #41557a;
  --fg: #eef3fb; --fg-sub: #b4c2d8; --fg-muted: #8ea0bd; --accent: #58a6ff; --accent-bg: rgba(56, 139, 253, 0.16);
  --panel: #131c2e; --text: #eef3fb;
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 12px; font: 13px/1.5 system-ui, sans-serif;
  background: var(--bg-base); color: var(--fg); display: grid; gap: 10px;
}
.preview-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; position: relative; min-height: 80px; }
[data-skin="dialog.panel"] { padding: 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); display: grid; gap: 8px; }
[data-skin="dialog.speaker"] { display: inline-block; padding: 2px 10px; border-radius: 4px; background: var(--accent); color: #fff; font-weight: 700; }
[data-skin="choice.panel"] { display: grid; gap: 6px; }
[data-skin="choice.option"], .btn {
  min-height: 44px; padding: 6px 14px; border: 1px solid var(--line-strong); border-radius: 6px;
  background: var(--bg-surface); color: var(--fg); font: inherit; cursor: pointer;
}
.btn.primary { background: linear-gradient(180deg, #2da44e 0%, #2c974b 100%); color: #fff; border-color: rgba(31,35,40,0.2); }
.adv-collection-card { padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg-surface); }
`

const PREVIEW_MARKUP = `
<div data-skin="home.frame" class="preview-row">
  <article data-skin="home.chapter" class="adv-collection-card">示例章节卡</article>
  <button type="button" class="btn" data-skin="home.button.enter"><span data-skin-icon=""></span>进入本章</button>
  <button type="button" class="btn" data-skin="explore.button.items">道具</button>
  <button type="button" class="btn primary" data-skin="growth.button.enhance">强化</button>
  <article data-skin="collection.card.shop" class="adv-collection-card">示例商店卡</article>
</div>
<div data-skin="dialog.panel">
  <div data-skin="dialog.head"><span data-skin="dialog.speaker">说话人</span></div>
  <p data-skin="dialog.text">隔离预览实时呈现 tokens / slices / controls。</p>
  <div data-skin="dialog.toolbar" class="preview-row">
    <button type="button" class="btn" data-skin="dialog.tool.auto">AUTO</button>
  </div>
</div>
<div data-skin="choice.panel">
  <button type="button" class="btn" data-skin="choice.option">分支选项示例</button>
</div>
`

const ANCHOR_LABELS: Readonly<Record<SkinAnchor, string>> = {
  'top-left': '左上', top: '正上', 'top-right': '右上',
  left: '正左', center: '正中', right: '正右',
  'bottom-left': '左下', bottom: '正下', 'bottom-right': '右下',
}

const optNumber = (input: HTMLInputElement): number | undefined => {
  const s = input.value.trim()
  return s === '' ? undefined : Number(s)
}

const optString = (input: HTMLInputElement | HTMLSelectElement): string | undefined => {
  const s = input.value.trim()
  return s === '' ? undefined : s
}

export function createSkinPanel(control: AuthorControl, picker?: PackPicker) {
  let workspace = control.createSkinWorkspace()

  const input = (labelText: string, value = '', placeholder = '') => {
    const el = h('input', { 'aria-label': labelText, placeholder })
    if (value) el.value = value
    return el
  }
  const numInput = (labelText: string, placeholder = '') =>
    h('input', { type: 'number', step: 'any', 'aria-label': labelText, placeholder })
  const field = (title: string, target: HTMLElement) => h('label', { class: 'editor-field' }, title, target)
  const makeSelect = (labelText: string, options: ReadonlyArray<readonly [string, string]>) => {
    const sel = h('select', { 'aria-label': labelText })
    for (const [val, text] of options) sel.append(h('option', { value: val }, text))
    return sel
  }

  // 包身份与皮肤登记
  const bundleId = input('皮肤包 ID', 'demo.skin-bundle', 'demo.skin-bundle')
  const bundleName = input('皮肤包名称', '自定义皮肤包', '例如 夜间主题包')
  const bundleVersion = input('皮肤包版本', '1.0.0', '1.0.0')
  const bundlePublisher = input('皮肤包发布者', 'Studio', '展示给玩家的署名')
  const metaNs = input('皮肤命名空间', 'demo', 'demo')
  const metaKey = input('皮肤键名', 'custom', 'custom')
  const metaName = input('皮肤显示名', '自定义皮肤', '玩家看到的皮肤名称')
  const applyMetaBtn = button('更新皮肤登记', () => attempt(() => {
    workspace.setMeta({
      namespace: metaNs.value.trim(),
      skinKey: metaKey.value.trim(),
      skinName: metaName.value.trim(),
    })
    if (!texPath.value.trim() || texPath.value.startsWith('assets/')) {
      const filePart = texPath.value.split('/').at(-1) || 'panel.png'
      texPath.value = `assets/${metaNs.value.trim()}/skin/textures/${filePart}`
    }
    status.textContent = `已更新皮肤登记：${metaNs.value.trim()}:${metaKey.value.trim()}（${metaName.value.trim()}）。`
    void refreshPreview()
  }))

  // 设计变量（tokens.json）
  const tokenMode = makeSelect('变量模式', [['flat', '统一平表（两套主题共用）'], ['themed', '浅深分主题（light / dark）']])
  const tokenTheme = makeSelect('变量主题', [['light', '浅色 light'], ['dark', '深色 dark']])
  const tokenName = makeSelect('设计变量名', SKIN_TOKEN_NAMES.map(n => [n, n] as const))
  const tokenColor = input('变量颜色', '#1e40af', '#rrggbb 或 rgba(...)')
  const tokenPicker = h('input', { type: 'color', 'aria-label': '拾色器', value: '#1e40af' })
  tokenPicker.addEventListener('input', () => { tokenColor.value = tokenPicker.value })
  const savedTokens = h('select', { 'aria-label': '已设变量' })
  const saveTokenBtn = button('保存变量', () => attempt(() => {
    const theme = (tokenTheme.value as SkinTheme) || 'light'
    const normalized = workspace.setToken(tokenName.value, tokenColor.value, theme)
    tokenColor.value = normalized
    importer?.clear()
    refreshLists()
    status.textContent = `已保存变量 ${tokenName.value} = ${normalized}。`
    void refreshPreview()
  }))
  const removeTokenBtn = button('移除变量', () => attempt(() => {
    const theme = (tokenTheme.value as SkinTheme) || 'light'
    if (!workspace.removeToken(tokenName.value, theme)) {
      status.textContent = '未找到该设计变量。'
      return
    }
    importer?.clear()
    refreshLists()
    status.textContent = `已移除变量 ${tokenName.value}。`
    void refreshPreview()
  }))

  // 贴图 PNG
  const texFile = h('input', { type: 'file', accept: '.png,image/png', 'aria-label': '选择皮肤贴图 PNG' })
  const texPath = input('贴图路径', 'assets/demo/skin/textures/panel.png', 'assets/demo/skin/textures/panel.png')
  const savedTextures = h('select', { 'aria-label': '已加入贴图' })
  const texPreviewImg = h('img', { alt: '皮肤贴图缩略图', hidden: true })
  let texThumbUrl: string | undefined
  const revokeThumb = () => {
    if (texThumbUrl) { URL.revokeObjectURL(texThumbUrl); texThumbUrl = undefined }
    texPreviewImg.hidden = true
    texPreviewImg.removeAttribute('src')
  }
  const removeTexBtn = button('移除贴图', () => attempt(() => {
    const target = savedTextures.value
    if (!target) return
    workspace.removeTexture(target)
    importer?.clear()
    refreshLists()
    status.textContent = `已移除贴图：${target}`
    void refreshPreview()
  }))

  // 九宫格切片（slices.json）
  const skinTargetOptions = [...SKIN_NAMES.keys()].map(n => [n, n] as const)
  const stateOptions: ReadonlyArray<readonly [string, string]> = [['', '默认（无状态）'], ...SKIN_STATES.map(s => [s, `:${s}`] as const)]
  const sliceSkin = makeSelect('九宫格皮肤名', skinTargetOptions)
  const sliceState = makeSelect('九宫格状态', stateOptions)
  const sliceTex = makeSelect('九宫格贴图', [['', '（请选择工作区贴图）']])
  const sliceTop = numInput('切分上', '4'); sliceTop.value = '4'
  const sliceRight = numInput('切分右', '4'); sliceRight.value = '4'
  const sliceBottom = numInput('切分下', '4'); sliceBottom.value = '4'
  const sliceLeft = numInput('切分左', '4'); sliceLeft.value = '4'
  const sliceRepeat = makeSelect('九宫格平铺', [['stretch', '拉伸 stretch'], ['round', '整数平铺 round']])
  const savedSlices = h('select', { 'aria-label': '已设九宫格' })

  const targetSkinKey = (name: string, state: string) => (state ? `${name}:${state}` : name)
  const saveSliceBtn = button('保存九宫格', () => attempt(() => {
    const key = targetSkinKey(sliceSkin.value, sliceState.value)
    workspace.setSlice(key, {
      image: sliceTex.value,
      slice: [Number(sliceTop.value), Number(sliceRight.value), Number(sliceBottom.value), Number(sliceLeft.value)],
      repeat: sliceRepeat.value as 'stretch' | 'round',
    })
    importer?.clear()
    refreshLists()
    status.textContent = `已保存九宫格：${key}`
    void refreshPreview()
  }))
  const removeSliceBtn = button('移除九宫格', () => attempt(() => {
    const key = targetSkinKey(sliceSkin.value, sliceState.value)
    if (!workspace.removeSlice(key)) { status.textContent = '未找到对应九宫格。'; return }
    importer?.clear()
    refreshLists()
    status.textContent = `已移除九宫格：${key}`
    void refreshPreview()
  }))

  // 控件级样式与定位（controls.json）
  const ctrlSkin = makeSelect('控件皮肤名', skinTargetOptions)
  const ctrlState = makeSelect('控件状态', stateOptions)
  const ctrlBg = input('控件背景色', '', '#rrggbb 或 rgba(...)')
  const ctrlBorderColor = input('控件边框色', '', '#rrggbb')
  const ctrlColor = input('控件文字色', '', '#rrggbb')
  const ctrlWidth = numInput('控件宽(px)', '留空不改')
  const ctrlHeight = numInput('控件高(px)', '留空不改')
  const ctrlBorderW = numInput('控件边框宽(px)', '0–16')
  const ctrlRadius = numInput('控件圆角(px)', '0–64')
  const ctrlPadding = numInput('控件内边距(px)', '0–64')
  const ctrlFontSize = numInput('控件字号(px)', '12–48')
  const ctrlFontWeight = makeSelect('控件字重', [['', '默认'], ['400', '常规 400'], ['700', '粗体 700']])
  const ctrlAlign = makeSelect('控件对齐', [['', '默认'], ['left', '左对齐'], ['center', '居中'], ['right', '右对齐']])
  const ctrlOpacity = numInput('控件不透明度', '0–1（交互≥0.6）')
  const ctrlLayer = numInput('控件层级', '0–9')
  const ctrlFillTex = makeSelect('底图贴图', [['', '不使用整张底图']])
  const ctrlFillFit = makeSelect('底图适配', [['cover', '覆盖 cover'], ['contain', '包含 contain'], ['stretch', '拉伸 stretch']])
  const anchorOptions: ReadonlyArray<readonly [string, string]> = [
    ['', '不使用锚点定位'],
    ...SKIN_ANCHORS.map(a => [a, ANCHOR_LABELS[a]] as const),
  ]
  const ctrlFillAnchor = makeSelect('底图锚点', anchorOptions)
  const ctrlIconTex = makeSelect('图标贴图', [['', '不替换图标']])
  const ctrlLandAnchor = makeSelect('横屏锚点', anchorOptions)
  const ctrlLandX = numInput('横屏 X', '-512…512')
  const ctrlLandY = numInput('横屏 Y', '-512…512')
  const ctrlPortAnchor = makeSelect('竖屏锚点', anchorOptions)
  const ctrlPortX = numInput('竖屏 X', '-512…512')
  const ctrlPortY = numInput('竖屏 Y', '-512…512')
  const listPosHint = h('p', { class: 'editor-skin-hint', hidden: true }, '列表项与热区不支持 position 定位（Q87），仅开放样式与材质属性。')
  const savedControls = h('select', { 'aria-label': '已设控件样式' })

  function syncListPositionDisabled() {
    const isList = isListSkinTarget(ctrlSkin.value)
    listPosHint.hidden = !isList
    for (const el of [ctrlLandAnchor, ctrlLandX, ctrlLandY, ctrlPortAnchor, ctrlPortX, ctrlPortY]) {
      el.disabled = isList
      if (isList) el.value = ''
    }
  }
  ctrlSkin.addEventListener('change', syncListPositionDisabled)

  const saveCtrlBtn = button('保存控件样式', () => attempt(() => {
    const key = targetSkinKey(ctrlSkin.value, ctrlState.value)
    const raw: Record<string, unknown> = {}
    const bg = optString(ctrlBg); if (bg !== undefined) raw.background = bg
    const bc = optString(ctrlBorderColor); if (bc !== undefined) raw.borderColor = bc
    const fg = optString(ctrlColor); if (fg !== undefined) raw.color = fg
    const w = optNumber(ctrlWidth); if (w !== undefined) raw.width = w
    const ht = optNumber(ctrlHeight); if (ht !== undefined) raw.height = ht
    const bw = optNumber(ctrlBorderW); if (bw !== undefined) raw.borderWidth = bw
    const rd = optNumber(ctrlRadius); if (rd !== undefined) raw.radius = rd
    const pd = optNumber(ctrlPadding); if (pd !== undefined) raw.padding = pd
    const fs = optNumber(ctrlFontSize); if (fs !== undefined) raw.fontSize = fs
    if (ctrlFontWeight.value) raw.fontWeight = Number(ctrlFontWeight.value)
    if (ctrlAlign.value) raw.textAlign = ctrlAlign.value
    const op = optNumber(ctrlOpacity); if (op !== undefined) raw.opacity = op
    const ly = optNumber(ctrlLayer); if (ly !== undefined) raw.layer = ly
    if (ctrlFillTex.value) {
      raw.fill = {
        image: ctrlFillTex.value,
        fit: ctrlFillFit.value as 'cover' | 'contain' | 'stretch',
        ...(ctrlFillAnchor.value ? { anchor: ctrlFillAnchor.value } : {}),
      }
    }
    if (ctrlIconTex.value) raw.icon = ctrlIconTex.value

    const pos: Record<string, unknown> = {}
    if (!ctrlLandAnchor.disabled && ctrlLandAnchor.value) {
      pos.landscape = { anchor: ctrlLandAnchor.value, x: Number(ctrlLandX.value || 0), y: Number(ctrlLandY.value || 0) }
    }
    if (!ctrlPortAnchor.disabled && ctrlPortAnchor.value) {
      pos.portrait = { anchor: ctrlPortAnchor.value, x: Number(ctrlPortX.value || 0), y: Number(ctrlPortY.value || 0) }
    }
    if (Object.keys(pos).length) raw.position = pos

    workspace.setControl(key, raw)
    importer?.clear()
    refreshLists()
    status.textContent = `已保存控件样式：${key}`
    void refreshPreview()
  }))

  const removeCtrlBtn = button('移除控件样式', () => attempt(() => {
    const key = targetSkinKey(ctrlSkin.value, ctrlState.value)
    if (!workspace.removeControl(key)) { status.textContent = '未找到该控件样式。'; return }
    importer?.clear()
    refreshLists()
    status.textContent = `已移除控件样式：${key}`
    void refreshPreview()
  }))

  // 同源隔离实时预览（<iframe> + 独立 createSkinEngine）
  let previewDark = false
  let previewLandscape = true
  let previewSkinEnabled = true
  let previewEngine: SkinEngine | undefined
  let previewDocRef: Document | undefined
  let previewResizeCleanup: (() => void) | undefined
  let previewGen = 0

  const themeToggleBtn = button('深色预览', () => {
    previewDark = !previewDark
    themeToggleBtn.textContent = previewDark ? '浅色预览' : '深色预览'
    void refreshPreview()
  })
  const orientToggleBtn = button('竖屏预览', () => {
    previewLandscape = !previewLandscape
    orientToggleBtn.textContent = previewLandscape ? '竖屏预览' : '横屏预览'
    previewFrame.style.width = previewLandscape ? '640px' : '360px'
    previewFrame.style.height = previewLandscape ? '360px' : '540px'
    void previewFrame.offsetWidth
    void refreshPreview()
  })
  const builtinPreviewBtn = button('恢复预览内置样式', () => {
    previewSkinEnabled = !previewSkinEnabled
    builtinPreviewBtn.textContent = previewSkinEnabled ? '恢复预览内置样式' : '启用皮肤预览'
    void refreshPreview()
  })
  const previewFrame = h('iframe', { class: 'editor-skin-preview-frame', title: '皮肤实时预览' })
  previewFrame.style.width = '640px'
  previewFrame.style.height = '360px'
  const previewScroll = h('div', { class: 'editor-skin-preview-scroll' }, previewFrame)
  const previewMeta = h('p', { class: 'editor-skin-hint' }, '独立同源 iframe 实时预览（不污染编辑器主页面与安全关键界面）')

  function disposePreview() {
    previewGen++
    previewResizeCleanup?.()
    previewResizeCleanup = undefined
    previewEngine?.dispose()
    previewEngine = undefined
    previewDocRef = undefined
  }

  function ensurePreviewEngine(): SkinEngine | undefined {
    const pdoc = previewFrame.contentDocument
    if (!pdoc) return undefined
    if (previewDocRef === pdoc && previewEngine) return previewEngine
    if (!pdoc.head || !pdoc.body) {
      pdoc.open()
      pdoc.write(`<!doctype html><html><head><meta charset="utf-8"><style>${PREVIEW_BASE_CSS}</style></head><body>${PREVIEW_MARKUP}</body></html>`)
      pdoc.close()
    } else if (!pdoc.body.querySelector('[data-skin="dialog.panel"]')) {
      const styleEl = pdoc.createElement('style')
      styleEl.textContent = PREVIEW_BASE_CSS
      pdoc.head.replaceChildren(styleEl)
      pdoc.body.innerHTML = PREVIEW_MARKUP
    }
    previewResizeCleanup?.()
    previewResizeCleanup = undefined
    previewEngine?.dispose()
    previewDocRef = pdoc
    previewEngine = createSkinEngine({
      document: pdoc,
      entries: () => [workspace.previewData().skinEntry],
      async acquire(vpath, as) {
        const data = workspace.previewData()
        if (as === 'json') {
          if (vpath === data.skinEntry.tokens) return { value: data.tokensJson ?? {} }
          if (vpath === data.skinEntry.slices) return { value: data.slicesJson ?? {} }
          if (vpath === data.skinEntry.controls) return { value: data.controlsJson ?? {} }
          throw new Error('预览缺少文件：' + vpath)
        }
        const tex = data.textures.get(vpath)
        if (!tex) throw new Error('预览缺少贴图：' + vpath)
        return { value: await createImageBitmap(tex.blob) }
      },
      release(handle) {
        const val = handle.value as { close?: () => void } | undefined
        if (val && typeof val.close === 'function') val.close()
      },
      degrade(note) {
        status.textContent = note
      },
    })
    const pwin = pdoc.defaultView
    if (pwin) {
      const onResize = () => {
        if (active && element.open) previewEngine?.place()
      }
      pwin.addEventListener('resize', onResize)
      previewResizeCleanup = () => pwin.removeEventListener('resize', onResize)
    }
    return previewEngine
  }

  async function refreshPreview() {
    if (!active || !element.open || !previewFrame.isConnected) {
      disposePreview()
      return
    }
    const mine = ++previewGen
    const engine = ensurePreviewEngine()
    const pdoc = previewFrame.contentDocument
    if (!engine || !pdoc) return
    pdoc.documentElement.classList.toggle('theme-dark', previewDark)
    const data = workspace.previewData()
    const hasRules = Boolean(data.tokensJson || data.slicesJson || data.controlsJson)
    if (!previewSkinEnabled || !hasRules) {
      await engine.apply(undefined)
      return
    }
    await engine.apply(data.skinEntry.name)
    if (mine === previewGen) engine.place()
  }

  previewFrame.addEventListener('load', () => {
    previewDocRef = undefined
    void refreshPreview()
  })

  // 导出与读回
  const zipBtn = button('导出皮肤包 ZIP', () => { void publish('zip') })
  const dirBtn = button('导出皮肤包目录', () => { void publish('directory') })
  const download = h('a', { hidden: true })
  const status = h('output', { 'aria-live': 'polite' })
  let downloadUrl: string | undefined
  let loading = false
  let writing = false
  let active = true
  let opGen = 0

  function releaseDownload() {
    if (downloadUrl) { URL.revokeObjectURL(downloadUrl); downloadUrl = undefined }
    download.hidden = true
    download.removeAttribute('href')
  }

  function attempt(fn: () => void) {
    try { fn() }
    catch (error) { status.textContent = error instanceof Error ? error.message : String(error) }
  }

  function fillSavedTokenForm() {
    const raw = savedTokens.value
    if (!raw) return
    const [themePart, key] = raw.split(':') as [SkinTheme, string]
    const snap = workspace.snapshot()
    const val = themePart === 'dark' ? snap.tokens.dark[key] : snap.tokens.light[key]
    if (!val) return
    if (snap.tokenMode === 'themed') tokenTheme.value = themePart
    tokenName.value = key
    tokenColor.value = val
    if (/^#[0-9a-f]{6}$/iu.test(val)) tokenPicker.value = val
  }
  savedTokens.addEventListener('change', fillSavedTokenForm)

  function fillSavedSliceForm() {
    const key = savedSlices.value
    if (!key) return
    const slice = workspace.snapshot().slices[key]
    if (!slice) return
    const [base, st = ''] = key.split(':')
    sliceSkin.value = base!
    sliceState.value = st
    sliceTex.value = slice.image
    sliceTop.value = String(slice.slice[0])
    sliceRight.value = String(slice.slice[1])
    sliceBottom.value = String(slice.slice[2])
    sliceLeft.value = String(slice.slice[3])
    sliceRepeat.value = slice.repeat
  }
  savedSlices.addEventListener('change', fillSavedSliceForm)

  function fillSavedControlForm() {
    const key = savedControls.value
    if (!key) return
    const ctrl = workspace.snapshot().controls[key]
    if (!ctrl) return
    const [base, st = ''] = key.split(':')
    ctrlSkin.value = base!
    ctrlState.value = st
    syncListPositionDisabled()
    ctrlBg.value = ctrl.background ?? ''
    ctrlBorderColor.value = ctrl.borderColor ?? ''
    ctrlColor.value = ctrl.color ?? ''
    ctrlWidth.value = ctrl.width !== undefined ? String(ctrl.width) : ''
    ctrlHeight.value = ctrl.height !== undefined ? String(ctrl.height) : ''
    ctrlBorderW.value = ctrl.borderWidth !== undefined ? String(ctrl.borderWidth) : ''
    ctrlRadius.value = ctrl.radius !== undefined ? String(ctrl.radius[0]) : ''
    ctrlPadding.value = ctrl.padding !== undefined ? String(ctrl.padding[0]) : ''
    ctrlFontSize.value = ctrl.fontSize !== undefined ? String(ctrl.fontSize) : ''
    ctrlFontWeight.value = ctrl.fontWeight !== undefined ? String(ctrl.fontWeight) : ''
    ctrlAlign.value = ctrl.textAlign ?? ''
    ctrlOpacity.value = ctrl.opacity !== undefined ? String(ctrl.opacity) : ''
    ctrlLayer.value = ctrl.layer !== undefined ? String(ctrl.layer) : ''
    ctrlFillTex.value = ctrl.fill?.image ?? ''
    ctrlFillFit.value = ctrl.fill?.fit ?? 'cover'
    ctrlFillAnchor.value = ctrl.fill?.anchor ?? ''
    ctrlIconTex.value = ctrl.icon ?? ''
    if (!isListSkinTarget(base!)) {
      ctrlLandAnchor.value = ctrl.position?.landscape?.anchor ?? ''
      ctrlLandX.value = ctrl.position?.landscape ? String(ctrl.position.landscape.x) : ''
      ctrlLandY.value = ctrl.position?.landscape ? String(ctrl.position.landscape.y) : ''
      ctrlPortAnchor.value = ctrl.position?.portrait?.anchor ?? ''
      ctrlPortX.value = ctrl.position?.portrait ? String(ctrl.position.portrait.x) : ''
      ctrlPortY.value = ctrl.position?.portrait ? String(ctrl.position.portrait.y) : ''
    }
  }
  savedControls.addEventListener('change', fillSavedControlForm)

  function showSelectedTex() {
    revokeThumb()
    const path = savedTextures.value
    const tex = workspace.snapshot().textures.find(t => t.path === path)
    if (!tex || !active) return
    texThumbUrl = URL.createObjectURL(tex.blob)
    texPreviewImg.src = texThumbUrl
    texPreviewImg.hidden = false
  }
  savedTextures.addEventListener('change', showSelectedTex)

  function updateButtons() {
    const snap = workspace.snapshot()
    const hasOutput = Boolean(Object.keys(snap.tokens.light).length || Object.keys(snap.tokens.dark).length
      || Object.keys(snap.slices).length || Object.keys(snap.controls).length)
    tokenTheme.disabled = snap.tokenMode === 'flat'
    removeTexBtn.disabled = loading || writing || !savedTextures.value
    zipBtn.disabled = dirBtn.disabled = loading || writing || !hasOutput
  }

  function refreshLists() {
    const snap = workspace.snapshot()
    metaNs.value = snap.meta.namespace
    metaKey.value = snap.meta.skinKey
    metaName.value = snap.meta.skinName
    tokenMode.value = snap.tokenMode

    const tokenOpts: HTMLElement[] = [h('option', { value: '' }, '选择已设变量')]
    if (snap.tokenMode === 'flat') {
      for (const [k, v] of Object.entries(snap.tokens.light)) {
        tokenOpts.push(h('option', { value: `light:${k}` }, `${k} = ${v}`))
      }
    } else {
      for (const [k, v] of Object.entries(snap.tokens.light)) {
        tokenOpts.push(h('option', { value: `light:${k}` }, `light · ${k} = ${v}`))
      }
      for (const [k, v] of Object.entries(snap.tokens.dark)) {
        tokenOpts.push(h('option', { value: `dark:${k}` }, `dark · ${k} = ${v}`))
      }
    }
    savedTokens.replaceChildren(...tokenOpts)

    const prevTex = savedTextures.value
    const texOpts = snap.textures.map(t => h('option', { value: t.path }, `${t.path} (${t.width}×${t.height})`))
    savedTextures.replaceChildren(h('option', { value: '' }, '选择贴图'), ...texOpts)
    if (snap.textures.some(t => t.path === prevTex)) savedTextures.value = prevTex
    else if (snap.textures[0]) savedTextures.value = snap.textures[0].path
    showSelectedTex()

    const prevSliceTex = sliceTex.value
    const prevFillTex = ctrlFillTex.value
    const prevIconTex = ctrlIconTex.value
    const buildTexChoices = (emptyText: string) => [
      h('option', { value: '' }, emptyText),
      ...snap.textures.map(t => h('option', { value: t.path }, t.path)),
    ]
    sliceTex.replaceChildren(...buildTexChoices('（请选择工作区贴图）'))
    ctrlFillTex.replaceChildren(...buildTexChoices('不使用整张底图'))
    ctrlIconTex.replaceChildren(...buildTexChoices('不替换图标'))
    if (snap.textures.some(t => t.path === prevSliceTex)) sliceTex.value = prevSliceTex
    else if (snap.textures[0]) sliceTex.value = snap.textures[0].path
    if (snap.textures.some(t => t.path === prevFillTex)) ctrlFillTex.value = prevFillTex
    if (snap.textures.some(t => t.path === prevIconTex)) ctrlIconTex.value = prevIconTex

    savedSlices.replaceChildren(
      h('option', { value: '' }, '选择已设九宫格'),
      ...Object.entries(snap.slices).map(([k, s]) => h('option', { value: k }, `${k} → ${s.image}`)),
    )
    savedControls.replaceChildren(
      h('option', { value: '' }, '选择已设控件'),
      ...Object.keys(snap.controls).map(k => h('option', { value: k }, k)),
    )
    syncListPositionDisabled()
    updateButtons()
  }

  tokenMode.addEventListener('change', () => {
    workspace.setTokenMode(tokenMode.value as SkinTokenMode)
    refreshLists()
    void refreshPreview()
  })

  texFile.onchange = async () => {
    const selected = texFile.files?.[0]
    if (!selected) return
    const targetPath = texPath.value.trim() || `assets/${workspace.snapshot().meta.namespace}/skin/textures/${selected.name}`
    texPath.value = targetPath
    const token = ++opGen
    loading = true
    updateButtons()
    try {
      const entry = await workspace.addTexture(selected, targetPath)
      if (token !== opGen || !active) return
      importer?.clear()
      refreshLists()
      savedTextures.value = entry.path
      showSelectedTex()
      updateButtons()
      status.textContent = `已加入贴图 ${entry.path}（${entry.width}×${entry.height}）。`
      void refreshPreview()
    } catch (error) {
      if (token === opGen) status.textContent = error instanceof Error ? error.message : String(error)
    } finally {
      if (token === opGen) { texFile.value = ''; loading = false; updateButtons() }
    }
  }

  async function publish(format: PackFormat) {
    if (loading || writing) return
    const token = ++opGen
    writing = true
    updateButtons()
    try {
      const output = await workspace.publish({
        id: bundleId.value.trim(),
        name: bundleName.value.trim(),
        version: bundleVersion.value.trim(),
        publisher: bundlePublisher.value.trim(),
      }, format)
      if (token !== opGen || !active) return
      if (output.format === 'zip') {
        releaseDownload()
        downloadUrl = URL.createObjectURL(new Blob([output.bytes], { type: 'application/zip' }))
        download.href = downloadUrl
        download.download = output.filename
        download.textContent = '下载 ' + output.filename
        download.hidden = false
        status.textContent = output.storedAs ? `皮肤包 ZIP 已写入已保存的包：${output.storedAs}` : '皮肤包 ZIP 已就绪。'
      } else {
        status.textContent = '皮肤包目录已写入已保存的包。'
      }
    } catch (error) {
      if (token === opGen) status.textContent = error instanceof Error ? error.message : String(error)
    } finally {
      writing = false
      updateButtons()
    }
  }

  const importer = picker && createSkinImport(picker, control, () => workspace.hasEntries(), pack => {
    workspace = pack.workspace
    bundleId.value = pack.identity.id
    bundleName.value = pack.identity.name
    bundleVersion.value = pack.identity.version
    bundlePublisher.value = pack.identity.publisher
    opGen++
    releaseDownload()
    refreshLists()
    status.textContent = ''
    void refreshPreview()
  })

  for (const el of [bundleId, bundleName, bundleVersion, bundlePublisher]) {
    el.addEventListener('input', () => importer?.clear())
  }

  const metaSection = h('fieldset', { class: 'editor-skin-group' },
    h('legend', {}, '包身份与皮肤登记（导出 standard bundle）'),
    h('div', { class: 'editor-export-fields' },
      field('包 ID', bundleId), field('包名称', bundleName), field('包版本', bundleVersion), field('发布者', bundlePublisher),
      field('命名空间', metaNs), field('皮肤键名', metaKey), field('皮肤名称', metaName)),
    h('div', { class: 'editor-actions' }, applyMetaBtn))

  const tokenSection = h('fieldset', { class: 'editor-skin-group' },
    h('legend', {}, '设计变量（tokens.json）'),
    h('div', { class: 'editor-export-fields' },
      field('模式', tokenMode), field('主题', tokenTheme), field('变量名', tokenName),
      field('颜色', tokenColor), field('拾色器', tokenPicker), field('已设变量', savedTokens)),
    h('div', { class: 'editor-actions' }, saveTokenBtn, removeTokenBtn))

  const textureSection = h('fieldset', { class: 'editor-skin-group' },
    h('legend', {}, '贴图 PNG（assets/<ns>/skin/）'),
    h('div', { class: 'editor-export-fields' },
      field('选择 PNG', texFile), field('贴图路径', texPath), field('已加入贴图', savedTextures)),
    h('div', { class: 'editor-actions' }, removeTexBtn),
    texPreviewImg)

  const sliceSection = h('fieldset', { class: 'editor-skin-group' },
    h('legend', {}, '九宫格切片（slices.json）'),
    h('div', { class: 'editor-export-fields' },
      field('皮肤名', sliceSkin), field('状态', sliceState), field('贴图', sliceTex),
      field('切分上', sliceTop), field('切分右', sliceRight), field('切分下', sliceBottom), field('切分左', sliceLeft),
      field('平铺', sliceRepeat), field('已设九宫格', savedSlices)),
    h('div', { class: 'editor-actions' }, saveSliceBtn, removeSliceBtn))

  const controlSection = h('fieldset', { class: 'editor-skin-group' },
    h('legend', {}, '控件级样式与定位（controls.json）'),
    h('div', { class: 'editor-export-fields' },
      field('控件皮肤名', ctrlSkin), field('控件状态', ctrlState),
      field('背景色', ctrlBg), field('边框色', ctrlBorderColor), field('文字色', ctrlColor),
      field('宽(px)', ctrlWidth), field('高(px)', ctrlHeight), field('边框宽(px)', ctrlBorderW),
      field('圆角(px)', ctrlRadius), field('内边距(px)', ctrlPadding), field('字号(px)', ctrlFontSize),
      field('字重', ctrlFontWeight), field('对齐', ctrlAlign), field('不透明度', ctrlOpacity), field('层级', ctrlLayer),
      field('底图贴图', ctrlFillTex), field('底图适配', ctrlFillFit), field('底图锚点', ctrlFillAnchor),
      field('图标贴图', ctrlIconTex),
      field('横屏锚点', ctrlLandAnchor), field('横屏 X', ctrlLandX), field('横屏 Y', ctrlLandY),
      field('竖屏锚点', ctrlPortAnchor), field('竖屏 X', ctrlPortX), field('竖屏 Y', ctrlPortY),
      field('已设控件', savedControls)),
    listPosHint,
    h('div', { class: 'editor-actions' }, saveCtrlBtn, removeCtrlBtn))

  const previewSection = h('section', { class: 'editor-skin-preview' },
    h('div', { class: 'editor-actions' }, themeToggleBtn, orientToggleBtn, builtinPreviewBtn),
    previewMeta,
    previewScroll)

  const element = h('details', { class: 'editor-skins' },
    h('summary', {}, '皮肤资源包工作区（控件级换皮）'),
    importer?.element,
    metaSection,
    tokenSection,
    textureSection,
    sliceSection,
    controlSection,
    previewSection,
    h('div', { class: 'editor-actions' }, zipBtn, dirBtn, download),
    status)

  element.addEventListener('toggle', () => {
    if (element.open) void refreshPreview()
    else disposePreview()
  })

  refreshLists()
  return {
    element,
    workspace: () => workspace,
    replaceWorkspace(next: SkinWorkspace | undefined, identity?: PackIdentity) {
      workspace = next ?? control.createSkinWorkspace()
      if (identity) {
        bundleId.value = identity.id
        bundleName.value = identity.name
        bundleVersion.value = identity.version
        bundlePublisher.value = identity.publisher
      }
      opGen++
      importer?.clear()
      releaseDownload()
      refreshLists()
      status.textContent = ''
      void refreshPreview()
    },
    releaseDownload,
    setActive(value: boolean) {
      if (active === value) return
      active = value
      if (!value) {
        opGen++
        loading = false
        importer?.clear()
        releaseDownload()
        revokeThumb()
        disposePreview()
      } else {
        showSelectedTex()
        if (element.open) void refreshPreview()
      }
      updateButtons()
    },
  }
}
