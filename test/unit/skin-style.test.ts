// 控件级皮肤的样式换算（设计文稿附录 D Q85、Q88）：交互控件的下限、位置夹回、只输出数值与已校验的值。
import { describe, expect, it } from 'vitest'
import { parseControls } from '../../src/shared/skin'
import { controlDeclarations, HIT_AREA, MIN_HIT_PX, placeControl, placementFor } from '../../src/shared/skin-style'

const control = (raw: unknown) => parseControls({ 'dialog.tool.auto': raw }).value['dialog.tool.auto']!
const url = (vpath: string) => (vpath === 'assets/demo/skin/a.png' ? 'blob:demo/1' : undefined)

describe('controlDeclarations', () => {
  it('按缩放换算尺寸与外观；圆角、内边距展开为四个值；阴影与层级照写', () => {
    const c = control({ width: 100, height: 40, borderWidth: 2, radius: [8, 8, 0, 0], padding: 4, fontSize: 20, fontWeight: 700, textAlign: 'center', shadow: { x: 0, y: 2, blur: 8, color: '#000' }, layer: 3, color: '#fff', background: '#123456', borderColor: 'rgb(1, 2, 3)' })
    expect(controlDeclarations(c, { interactive: false, scale: 0.5, url })).toEqual({
      width: '50px', height: '20px', 'border-width': '1px', 'border-style': 'solid', 'border-radius': '4px 4px 0px 0px', padding: '2px 2px 2px 2px',
      'font-size': '10px', 'font-weight': '700', 'text-align': 'center', 'box-shadow': '0px 1px 4px #000', 'z-index': '3',
      color: '#fff', 'background-color': '#123456', 'background-image': 'none', 'border-color': 'rgb(1, 2, 3)',
    })
  })
  it('交互控件：外观照皮肤写的尺寸，不撑大（可点区域另由 HIT_AREA 补足，Q88）；不透明度不低于 0.6，装饰元素可以完全透明', () => {
    const c = control({ width: 20, height: 20, opacity: 0.1 })
    expect(controlDeclarations(c, { interactive: true, scale: 1, url })).toEqual({ width: '20px', height: '20px', opacity: '0.6' })
    expect(controlDeclarations(control({ opacity: 0 }), { interactive: false, scale: 1, url })).toEqual({ opacity: '0' })
    expect([HIT_AREA.width, HIT_AREA.height]).toEqual([`max(100%, ${MIN_HIT_PX}px)`, `max(100%, ${MIN_HIT_PX}px)`])
  })
  it('整张底图只用皮肤引擎给的 blob: 地址；取不到即不套用', () => {
    expect(controlDeclarations(control({ fill: { image: 'assets/demo/skin/a.png', fit: 'stretch', anchor: 'bottom' } }), { interactive: false, scale: 1, url })).toEqual({
      'background-image': 'url("blob:demo/1")', 'background-size': '100% 100%', 'background-position': 'center bottom', 'background-repeat': 'no-repeat',
    })
    expect(controlDeclarations(control({ fill: { image: 'assets/demo/skin/missing.png', fit: 'cover' } }), { interactive: false, scale: 1, url })).toEqual({})
    expect(controlDeclarations(control({ fill: { image: 'assets/demo/skin/a.png', fit: 'cover' }, background: '#123456' }), { interactive: false, scale: 1, url })).toMatchObject({
      'background-color': '#123456',
      'background-image': 'url("blob:demo/1")',
    })
  })
})

describe('placeControl', () => {
  const container = { width: 400, height: 200 }
  const box = { width: 100, height: 50 }
  it('九个锚点加偏移（逻辑像素乘缩放）', () => {
    expect(placeControl({ anchor: 'top-left', x: 10, y: 20 }, container, box, 1)).toEqual({ left: 10, top: 20 })
    expect(placeControl({ anchor: 'center', x: 0, y: 0 }, container, box, 1)).toEqual({ left: 150, top: 75 })
    expect(placeControl({ anchor: 'bottom-right', x: -20, y: -10 }, container, box, 0.5)).toEqual({ left: 290, top: 145 })
  })
  it('越出容器即夹回；控件比容器还大时贴左上角', () => {
    expect(placeControl({ anchor: 'top-left', x: -512, y: 512 }, container, box, 1)).toEqual({ left: 0, top: 150 })
    expect(placeControl({ anchor: 'center', x: 0, y: 0 }, container, { width: 500, height: 300 }, 1)).toEqual({ left: 0, top: 0 })
  })
  it('按横竖屏取位置：只写了一种朝向时另一种不改', () => {
    const c = control({ position: { landscape: { anchor: 'top', x: 0, y: 4 } } })
    expect(placementFor(c, 'landscape')).toEqual({ anchor: 'top', x: 0, y: 4 })
    expect(placementFor(c, 'portrait')).toBeUndefined()
  })
})
