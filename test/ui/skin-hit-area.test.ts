// 交互控件的透明补足区（设计文稿附录 D Q88，doc-v1.78.0）：外观照皮肤写的尺寸，可点区域补到 44×44，排版尺寸不变。只在网页端跑。
import { afterEach, describe, expect, it } from 'vitest'
import { HIT_AREA, HIT_HOST, MIN_HIT_PX } from '../../src/shared/skin-style'

const nodes: Element[] = []
afterEach(() => {
  for (const n of nodes.splice(0)) n.remove()
})

const declare = (d: Readonly<Record<string, string>>) => Object.entries(d).map(([k, v]) => `${k}: ${v};`).join(' ')
/** 照皮肤引擎的套用方式挂规则：零优先级的宿主样式，加上补足区伪元素。 */
const hitRules = (name: string) => `:where([data-skin="${name}"]) { ${declare(HIT_HOST)} } [data-skin="${name}"]::after { ${declare(HIT_AREA)} }`

function mount(css: string) {
  const sheet = document.createElement('style')
  sheet.textContent = `${hitRules('demo.tool.small')} ${css}`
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

  it('带补足区的卡片不挡卡片里的按钮；向外补出的部分仍盖得住旁边未定位的内容', () => {
    // 章节卡片（列表项，自身带补足区）里有「进入本章」按钮：点按钮落在按钮上，不被卡片的伪元素截走
    const sheet = document.createElement('style')
    sheet.textContent = `${hitRules('demo.card')} ${hitRules('demo.card.button')} ${hitRules('demo.tool.tiny')}`
    const host = document.createElement('div')
    host.style.cssText = 'position: fixed; left: 10px; top: 200px; width: 300px;'
    const card = document.createElement('article')
    card.dataset.skin = 'demo.card'
    card.style.cssText = 'display: block; padding: 16px; background: #eee;'
    const button = document.createElement('button')
    button.dataset.skin = 'demo.card.button'
    button.style.cssText = 'width: 120px; height: 40px;'
    card.append(button)
    // 未定位的说明文字紧挨着 20×20 的小控件
    const row = document.createElement('div')
    const tiny = document.createElement('button')
    tiny.dataset.skin = 'demo.tool.tiny'
    tiny.style.cssText = 'width: 20px; height: 20px; padding: 0; border: 0; vertical-align: top;'
    const text = document.createElement('span')
    text.textContent = '说明文字'
    text.style.cssText = 'display: inline-block; height: 20px; margin-left: 4px;'
    row.append(tiny, text)
    host.append(card, row)
    document.head.append(sheet)
    document.body.append(host)
    nodes.push(sheet, host)
    const b = button.getBoundingClientRect()
    expect(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)).toBe(button)
    const c = card.getBoundingClientRect()
    expect(document.elementFromPoint(c.right - 8, c.top + 8)).toBe(card)
    const t = tiny.getBoundingClientRect()
    // 小控件右边 8 px 处是说明文字，仍在补足区内：点在小控件上
    expect(document.elementFromPoint(t.right + 8, t.top + t.height / 2)).toBe(tiny)
  })
})
