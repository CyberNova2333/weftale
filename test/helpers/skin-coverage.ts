// 内置界面的皮肤名覆盖（设计文稿附录 D Q85）：带交互或带边框背景的元素都须有登记过的皮肤名；
// 用到的皮肤名都须登记在 src/shared/skin-names.ts。在浏览器里对已画好的界面根节点调用。
import { SKIN_NAMES } from '../../src/shared/skin-names'

const INTERACTIVE_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'])
const INTERACTIVE_ROLES = new Set(['button', 'switch', 'radio', 'checkbox', 'tab', 'option', 'slider'])

const describe = (el: Element) => {
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24)
  const cls = el.getAttribute('class')
  return `${el.tagName.toLowerCase()}${cls ? `.${cls.trim().split(/\s+/).join('.')}` : ''}${text ? `「${text}」` : ''}`
}

const transparent = (color: string) => color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color)

function needsName(el: HTMLElement): boolean {
  if (el.getClientRects().length === 0) return false // 没有渲染出来（hidden、display: none）
  if (el.tagName === 'OPTION') return false // 原生下拉的选项不成框，随所在下拉
  if (INTERACTIVE_TAGS.has(el.tagName)) return true
  const role = el.getAttribute('role')
  if (role && INTERACTIVE_ROLES.has(role)) return true
  if (el.hasAttribute('tabindex') && el.tabIndex >= 0) return true
  const style = getComputedStyle(el)
  const bordered = ['Top', 'Right', 'Bottom', 'Left'].some((side) =>
    parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 && style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== 'none')
  return bordered || !transparent(style.backgroundColor) || style.backgroundImage !== 'none'
}

/** exclude：暂不核对的子树（选择器），只用于尚待设计定名的部分，须注明原因。 */
export function skinCoverage(root: Element, exclude?: string): { missing: string[]; unknown: string[] } {
  const missing: string[] = []
  const unknown = new Set<string>()
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (!(el instanceof HTMLElement)) continue
    if (exclude && el.closest(exclude)) continue
    const name = el.dataset.skin
    if (name !== undefined) {
      if (!SKIN_NAMES.has(name)) unknown.add(name)
      continue
    }
    if (needsName(el)) missing.push(describe(el))
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-skin-thumb]')) if (!SKIN_NAMES.has(el.dataset.skinThumb!)) unknown.add(el.dataset.skinThumb!)
  return { missing, unknown: [...unknown] }
}
