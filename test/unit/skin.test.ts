// 皮肤文件的校验（设计文稿附录 D Q74，doc-v1.64.0）。
import { describe, expect, it } from 'vitest'
import { isSkinName, parseControls, parseSlices, parseThemedTokens, parseTokens, resolveControl, skinFallbacks, validateSkinEntry } from '../../src/shared/skin'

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
  it('分主题写法（Q90）：平表两种主题都用；{ light, dark } 分别给出，顶层其余键逐项拒绝', () => {
    expect(parseThemedTokens({ accent: '#111' }).value).toEqual({ light: { accent: '#111' }, dark: { accent: '#111' } })
    const r = parseThemedTokens({ dark: { accent: '#222', mystery: '#000' }, accent: '#333' })
    expect(r.value).toEqual({ light: {}, dark: { accent: '#222' } })
    expect(r.rejected).toEqual(['dark.mystery：不在可换皮的变量清单内', 'accent：分主题写法的顶层只收 light、dark'])
    expect(parseThemedTokens({ light: 'x' }).rejected).toEqual(['light.tokens.json 须为对象'])
  })
})

describe('slices.json 与皮肤名', () => {
  it('皮肤名写作 <界面>.<控件>[:<状态>]，逐级回退到最上一级', () => {
    expect(isSkinName('dialog.tool.auto:active')).toBe(true)
    expect(isSkinName('dialog')).toBe(false)
    expect(isSkinName('dialog.tool:glow')).toBe(false)
    expect(isSkinName('Dialog.Tool')).toBe(false)
    expect(skinFallbacks('dialog.tool.auto:active')).toEqual(['dialog.tool.auto:active', 'dialog.tool:active', 'dialog.tool.auto', 'dialog.tool'])
    expect(skinFallbacks('dialog.panel')).toEqual(['dialog.panel'])
    expect(skinFallbacks('不合法')).toEqual([])
  })
  it('实例段在最后一段：带状态的各级先于不带状态的，同级里实例名先于同类名（Q87）', () => {
    expect(skinFallbacks('settings.range.track.bgm:disabled')).toEqual([
      'settings.range.track.bgm:disabled', 'settings.range.track:disabled', 'settings.range:disabled',
      'settings.range.track.bgm', 'settings.range.track', 'settings.range',
    ])
    expect(skinFallbacks('settings.range.track.bgm')).toEqual(['settings.range.track.bgm', 'settings.range.track', 'settings.range'])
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
    // Q85：controls 也可单独成立
    expect(validateSkinEntry({ name: '夜色', controls: 'assets/demo/skin/controls.json' })).toBeUndefined()
    expect(validateSkinEntry({ name: '夜色', controls: 'assets/demo/image/controls.json' })).toBeDefined()
  })
})

describe('controls.json（Q85）', () => {
  it('五组属性按取值范围收下；数或四个数的圆角、内边距都展开成四个数', () => {
    const r = parseControls({
      'dialog.tool.auto': {
        position: { landscape: { anchor: 'bottom-right', x: -24, y: -8 }, portrait: { anchor: 'top', x: 0, y: 12 } },
        width: 96, height: 48,
        fill: { image: 'assets/demo/skin/auto.png', fit: 'contain', anchor: 'center' },
        icon: 'assets/demo/skin/auto-icon.png',
        background: '#102030', borderColor: 'rgba(1, 2, 3, 0.5)', color: '#fff',
        borderWidth: 2, radius: [8, 8, 0, 0], padding: 6,
        fontSize: 16, fontWeight: 700, textAlign: 'center',
        shadow: { x: 0, y: 2, blur: 8, color: '#00000080' },
        opacity: 0.9, layer: 3,
      },
      'dialog.tool.auto:active': { background: '#204060' },
    })
    expect(r.rejected).toEqual([])
    expect(r.value['dialog.tool.auto']!.radius).toEqual([8, 8, 0, 0])
    expect(r.value['dialog.tool.auto']!.padding).toEqual([6, 6, 6, 6])
    expect(r.value['dialog.tool.auto']!.position).toEqual({ landscape: { anchor: 'bottom-right', x: -24, y: -8 }, portrait: { anchor: 'top', x: 0, y: 12 } })
    expect(r.value['dialog.tool.auto:active']).toEqual({ background: '#204060' })
  })
  it('表外属性与不合格的取值逐项拒绝，同一皮肤名的其余属性照常生效', () => {
    const r = parseControls({
      'dialog.panel': {
        background: 'url(x)', color: '#123', width: 0, fontSize: 60, layer: 1.5, cursor: 'pointer',
        position: { landscape: { anchor: 'middle', x: 0, y: 0 } }, shadow: { x: 40, y: 0, blur: 1, color: '#000' },
        fill: { image: 'https://example.invalid/a.png', fit: 'cover' }, opacity: 2, radius: [1, 2, 3],
      },
      '主页': { color: '#000' },
      'dialog.text': 'red',
    })
    expect(r.value['dialog.panel']).toEqual({ color: '#123' })
    expect(r.rejected).toHaveLength(12)
    expect(r.rejected.some((x) => x.startsWith('dialog.panel.cursor：'))).toBe(true)
    expect(parseControls([]).rejected).toEqual(['controls.json 须为对象'])
  })
  it('原型链上的属性名不算可调属性', () => {
    expect(parseControls(JSON.parse('{ "dialog.panel": { "constructor": 1, "toString": 2 } }')).rejected).toHaveLength(2)
  })
})

describe('controls.json 的逐级叠加（Q87）', () => {
  const { value } = parseControls({
    'settings.range.track': { color: '#111', height: 8, position: { landscape: { anchor: 'top', x: 0, y: 0 } } },
    'settings.range.track.bgm': { color: '#222', position: { portrait: { anchor: 'bottom', x: 0, y: -4 } } },
    'settings.range.track:disabled': { opacity: 0.5, color: '#333' },
    'settings.range.track.bgm:disabled': { height: 6 },
  })
  it('越具体的覆盖它写到的属性，没写的沿用上一级；横竖屏位置各算一项', () => {
    expect(resolveControl(value, 'settings.range.track.bgm')).toEqual({
      color: '#222', height: 8,
      position: { landscape: { anchor: 'top', x: 0, y: 0 }, portrait: { anchor: 'bottom', x: 0, y: -4 } },
    })
  })
  it('带状态的各级盖在不带状态的各级之上：同类名的状态项对每个实例都生效', () => {
    expect(resolveControl(value, 'settings.range.track.bgm:disabled')).toMatchObject({ color: '#333', opacity: 0.5, height: 6 })
    expect(resolveControl(value, 'settings.range.track.se:disabled')).toMatchObject({ color: '#333', opacity: 0.5, height: 8 })
  })
  it('一级都没写或皮肤名不合法即 undefined', () => {
    expect(resolveControl(value, 'dialog.tool.auto')).toBeUndefined()
    expect(resolveControl(value, '不合法')).toBeUndefined()
  })
})
