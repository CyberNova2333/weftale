// 皮肤文件的校验（设计文稿附录 D Q74，doc-v1.64.0）。
import { describe, expect, it } from 'vitest'
import { isSkinName, parseSlices, parseTokens, skinFallbacks, validateSkinEntry } from '../../src/shared/skin'

describe('tokens.json', () => {
  it('只收白名单内的变量与颜色写法；可能注入样式的值一律拒绝', () => {
    const r = parseTokens({
      accent: '#6c5ce7', 'bg-surface': 'rgba(20, 26, 38, 0.97)', fg: ' #fff ',
      'font-shell': 'serif', mystery: '#000',
      danger: 'url(javascript:1)', warning: 'var(--accent)', line: 'red; } body { display: none',
      success: 'rgb(300, 0, 0)',
    })
    expect(r.value).toEqual({ accent: '#6c5ce7', 'bg-surface': 'rgba(20, 26, 38, 0.97)', fg: '#fff' })
    expect(r.rejected.map((x) => x.slice(0, x.indexOf('：')))).toEqual(['font-shell', 'mystery', 'danger', 'warning', 'line', 'success'])
    expect(parseTokens([]).rejected).toEqual(['tokens.json 须为对象'])
  })
})

describe('slices.json 与皮肤名', () => {
  it('皮肤名写作 <界面>.<控件>[:<状态>]，逐级回退到最上一级', () => {
    expect(isSkinName('dialog.tool.auto:active')).toBe(true)
    expect(isSkinName('dialog')).toBe(false)
    expect(isSkinName('dialog.tool:glow')).toBe(false)
    expect(isSkinName('Dialog.Tool')).toBe(false)
    expect(skinFallbacks('dialog.tool.auto:active')).toEqual(['dialog.tool.auto:active', 'dialog.tool.auto', 'dialog.tool'])
    expect(skinFallbacks('dialog.panel')).toEqual(['dialog.panel'])
    expect(skinFallbacks('不合法')).toEqual([])
  })
  it('逐项校验：图片须在 skin 目录下、切片为 4 个整数、repeat 只取两种', () => {
    const r = parseSlices({
      'dialog.panel': { image: 'assets/demo/skin/panel.png', slice: [24, 24, 24, 24] },
      'dialog.tool:hover': { image: 'assets/demo/skin/tool-hover.png', slice: [8, 8, 8, 8], repeat: 'round' },
      'dialog.text': { image: 'assets/demo/image/x.png', slice: [1, 1, 1, 1] },
      'choice.option': { image: 'assets/demo/skin/o.png', slice: [1, 2, 3] },
      'history.frame': { image: 'assets/demo/skin/f.png', slice: [1, 1, 1, 1], repeat: 'space' },
      'settings.close': { image: 'assets/demo/skin/c.png', slice: [1, 1, 1, 1], extra: true },
      bad: { image: 'assets/demo/skin/b.png', slice: [1, 1, 1, 1] },
    })
    expect(Object.keys(r.value)).toEqual(['dialog.panel', 'dialog.tool:hover'])
    expect(r.value['dialog.panel']).toEqual({ image: 'assets/demo/skin/panel.png', slice: [24, 24, 24, 24], repeat: 'stretch' })
    expect(r.rejected).toHaveLength(5)
  })
})

describe('ui:skins 条目', () => {
  it('名称 1–64 字；tokens 与 slices 至少一项，须为 skin 目录下的 .json；不认识的字段拒绝', () => {
    expect(validateSkinEntry({ name: '夜色', tokens: 'assets/demo/skin/tokens.json' })).toBeUndefined()
    expect(validateSkinEntry({ name: '夜色', slices: 'assets/demo/skin/slices.json' })).toBeUndefined()
    expect(validateSkinEntry({ name: '夜色' })).toBeDefined()
    expect(validateSkinEntry({ name: '', tokens: 'assets/demo/skin/tokens.json' })).toBeDefined()
    expect(validateSkinEntry({ name: '夜色', tokens: 'assets/demo/image/tokens.json' })).toBeDefined()
    expect(validateSkinEntry({ name: '夜色', tokens: 'assets/demo/skin/tokens.png' })).toBeDefined()
    expect(validateSkinEntry({ name: '夜色', tokens: 'assets/demo/skin/tokens.json', css: 'x' })).toBeDefined()
  })
})
