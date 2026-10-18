// 交互控件的透明补足区（设计文稿附录 D Q88，doc-v1.78.0）：外观照皮肤写的尺寸，可点区域补到 44×44，排版尺寸不变。只在网页端跑。
import { afterEach, describe, expect, it } from 'vitest'
import { HIT_AREA, MIN_HIT_PX } from '../../src/shared/skin-style'

const nodes: Element[] = []
afterEach(() => {
  for (const n of nodes.splice(0)) n.remove()
})

/** 照皮肤引擎的套用方式挂一条规则：零优先级的 position: relative，加上补足区伪元素。 */
function mount(css: string) {
  const sheet = document.createElement('style')
  const hit = Object.entries(HIT_AREA).map(([k, v]) => `${k}: ${v};`).join(' ')
  sheet.textContent = `:where([data-skin="demo.tool.small"]) { position: relative; } [data-skin="demo.tool.small"]::after { ${hit} } ${css}`
  const host = document.createElement('div')
  host.style.cssText = 'position: fixed; left: 100px; top: 100px; display: flex; gap: 40px;'
  const small = document.createElement('button')
  small.dataset.skin = 'demo.tool.small'
  small.style.cssText = 'width: 28px; height: 28px; padding: 0; border: 0;'
  const next = document.createElement('button')
  next.style.cssText = 'width: 28px; height: 28px; padding: 0; border: 0;'
  host.append(small, next)
  document.head.append(sheet)
  document.body.append(host)
  nodes.push(sheet, host)
  return { small, next }
}

describe('交互控件的透明补足区', () => {
  it('28×28 的控件：排版尺寸不变，四周补足到 44×44 都点在控件上，补足区外点不到', () => {
    const { small } = mount('')
    const box = small.getBoundingClientRect()
    expect([box.width, box.height]).toEqual([28, 28])
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    const edge = MIN_HIT_PX / 2 - 1
    for (const [x, y] of [[cx - edge, cy], [cx + edge, cy], [cx, cy - edge], [cx, cy + edge]] as const) {
      expect(document.elementFromPoint(x, y)).toBe(small)
    }
    expect(document.elementFromPoint(cx + MIN_HIT_PX / 2 + 2, cy)).not.toBe(small)
  })
  it('内置样式已把控件定位的，零优先级的 position: relative 不覆盖它', () => {
    const { small } = mount('[data-skin="demo.tool.small"] { position: absolute; }')
    expect(getComputedStyle(small).position).toBe('absolute')
  })
  it('控件本身已大于 44 时补足区与控件重合，不向外扩', () => {
    const { small } = mount('[data-skin="demo.tool.small"] { width: 80px !important; height: 60px !important; }')
    const box = small.getBoundingClientRect()
    const after = getComputedStyle(small, '::after')
    expect([after.width, after.height]).toEqual([`${box.width}px`, `${box.height}px`])
  })
})
