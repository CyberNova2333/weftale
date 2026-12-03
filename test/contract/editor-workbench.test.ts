import { afterEach, describe, expect, it } from 'vitest'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import type { AuthorControl } from '../../src/core/author/index'
import { startKernel, type Harness } from '../helpers/kernel-harness'

let harness: Harness
let mounted: ReturnType<typeof createEditorDraftPanel> | undefined
afterEach(async () => { mounted?.setActive(false); mounted?.remove(); mounted = undefined; await harness?.dispose() })
async function setup() {
  let control: AuthorControl | undefined
  harness = await startKernel({ author: true, scriptplay: true, onAuthorControl: value => { control = value } })
  if (!control) throw new Error('编辑器未取得控制面')
  const panel = createEditorDraftPanel(control)
  mounted = panel
  document.body.append(panel)
  const code = panel.querySelector<HTMLTextAreaElement>('.editor-source')!
  const area = panel.querySelector<HTMLFieldSetElement>('.editor-blocks')!
  return { panel, code, area, control, model: () => JSON.parse(code.value) }
}

function click(root: Element, name: string) {
  const btn = [...root.querySelectorAll('button')].find(b => b.textContent === name)
  if (!btn) throw new Error('未找到按钮 ' + name)
  btn.click()
}
function input(el: HTMLTextAreaElement | HTMLInputElement, text: string) {
  el.value = text
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe.skipIf(typeof document === 'undefined')('积木与代码使用同一份剧本草稿', () => {
  it('两侧逐次输入同步，代码保留用户格式与光标，未知字段和扩展指令保留', async () => {
    const { area, code, panel, model, control } = await setup()
    click(area, '台词')
    expect(area.querySelector<HTMLButtonElement>('.editor-handle')!.draggable).toBe(true)
    const text = area.querySelector('textarea')!
    text.focus()
    input(text, '第一句')
    expect(document.activeElement).toBe(text)
    expect(model().nodes.start.body[0].args.text).toBe('第一句')
    const graph = model()
    graph.nodes.start.body.unshift({ op: 'demo:extra', args: { safe: [1, null] }, optional: true })
    graph.nodes.start.body[1].args.text = '第二句'
    graph.extra = { keep: true }
    click(panel, '并排')
    code.focus()
    const raw = JSON.stringify(graph) + '  '
    input(code, raw)
    expect(code.value).toBe(raw)
    expect(document.activeElement).toBe(code)
    expect(area.querySelector('textarea')!.value).toBe('第二句')
    click(panel, '积木'); click(area.querySelector('.editor-block')!, '下移')
    click(panel, '代码')
    expect(model().nodes.start.body[1]).toEqual(graph.nodes.start.body[0])
    expect(model().extra).toEqual({ keep: true })
    expect(control.snapshot()).toEqual(model())
  })

  it('格式错误和过高版本保留原文，禁止积木覆盖，修正或读回后恢复', async () => {
    const { area, code, panel, control } = await setup()
    click(area, '台词')
    const saved = control.snapshot()
    for (const invalid of ['{', '{"ir":"2.0"}', '[]']) {
      input(code, invalid)
      expect(code.getAttribute('aria-invalid')).toBe('true')
      expect(area.disabled).toBe(true)
      click(area, '删除')
      expect(code.value).toBe(invalid)
      expect(control.snapshot()).toEqual(saved)
      click(panel, '读回当前草稿')
      expect(area.disabled).toBe(false)
      expect(JSON.parse(code.value)).toEqual(saved)
    }
    input(code, '{')
    input(code, '{"id":"unfinished"}')
    expect(area.disabled).toBe(false)
    expect(control.snapshot()).toEqual({ id: 'unfinished' })
  })

  it('节点、连线、嵌套条件和分支数组可在两边编辑，移动复制与删除只改所选节点', async () => {
    const { area, code, model } = await setup()
    input(area.querySelector('input[aria-label="新节点名称"]')!, '__proto__')
    click(area, '新建节点')
    click(area, '条件跳转')
    click(area.querySelector('.editor-block')!, '全部满足')
    const condition = model().nodes.__proto__.body[0].args.when
    expect(condition.all).toHaveLength(2)
    click(area, '添加连线')
    click(area, '分支选项')
    const choice = area.querySelectorAll('.editor-block')[1]!
    click(choice, '添加一项')
    expect(model().nodes.__proto__.body[1].args.options).toHaveLength(2)
    click(choice, '复制')
    click(area.querySelector('.editor-block')!, '删除')
    expect(model().nodes.__proto__.body.map((v: {op:string}) => v.op)).toEqual(['core:choice', 'core:choice'])
    expect(model().nodes.start.body).toEqual([])
    expect(model().edges[0].from).toBe('__proto__')
    const next = model()
    next.nodes.start.body = [{ op: 'core:say', args: { text: '另一节点' } }]
    delete next.nodes.__proto__
    input(code, JSON.stringify(next))
    expect(area.querySelector('select')!.value).toBe('start')
    expect(area.querySelector('textarea')!.value).toBe('另一节点')
  })
})

function key(target: EventTarget, value: string) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
}
function template(panel: Element, title: string) {
  const result = [...panel.querySelectorAll<HTMLButtonElement>('.editor-template')].find(item => item.textContent === title)
  if (!result) throw new Error('未找到积木模板 ' + title)
  return result
}
function slot(panel: Element, boundary: number) {
  return panel.querySelector<HTMLButtonElement>('.editor-slot[data-boundary="' + boundary + '"]')!
}
function nativeStart(source: HTMLButtonElement) {
  const dataTransfer = new DataTransfer()
  source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }))
  return dataTransfer
}
function drop(target: HTMLElement, dataTransfer: DataTransfer) {
  target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }))
  target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
}
function story() {
  return { ir: '1.1', id: 'draft:story', entry: 'start', nodes: { start: { body: [
    { op: 'core:say', args: { text: '甲' }, extra: { keep: true } },
    { op: 'core:say', args: { text: '乙' } },
    { op: 'core:say', args: { text: '丙' } },
  ] } }, edges: [], extension: { keep: [1, 2] } }
}

describe.skipIf(typeof document === 'undefined')('积木插槽与完整的拖动交互', () => {
  it('默认显示积木库与脚本栈，库积木可复制到中间和末尾插槽而不修改模板', async () => {
    const { panel, code, area, model, control } = await setup()
    expect(panel.querySelector<HTMLElement>('.editor-code')!.hidden).toBe(true)
    expect(panel.querySelector('.editor-palette')).not.toBeNull()
    input(code, JSON.stringify(story()))
    const before = control.snapshot()
    const first = template(panel, '分支选项')
    const data = nativeStart(first)
    expect(control.snapshot()).toEqual(before)
    drop(slot(panel, 1), data)
    expect(model().nodes.start.body.map((ins: { op: string }) => ins.op)).toEqual(['core:say', 'core:choice', 'core:say', 'core:say'])
    expect(model().nodes.start.body[0].extra).toEqual({ keep: true })
    expect(model().extension).toEqual({ keep: [1, 2] })
    const options = area.querySelectorAll('.editor-block')[1]!
    click(options, '添加一项')
    drop(slot(panel, 4), nativeStart(template(panel, '分支选项')))
    expect(model().nodes.start.body[1].args.options).toHaveLength(2)
    expect(model().nodes.start.body[4].args.options).toHaveLength(1)
    expect(control.snapshot()).toEqual(model())
    expect(document.activeElement).toBe(panel.querySelectorAll('.editor-handle')[4])
  })

  it('工作栈顶部留白吸附到首槽，不把靠近开头的积木追加到末尾', async () => {
    const { panel, code, model } = await setup()
    input(code, JSON.stringify(story()))
    const stack = panel.querySelector<HTMLElement>('.editor-stack')!
    stack.scrollIntoView({ block: 'start' })
    const bounds = stack.getBoundingClientRect()
    const dataTransfer = nativeStart(template(panel, '台词'))
    const point = { bubbles: true, cancelable: true, dataTransfer, clientX: bounds.left + 2, clientY: bounds.top + 2 }
    stack.dispatchEvent(new DragEvent('dragover', point))
    expect(panel.querySelector<HTMLElement>('.editor-slot.is-target')!.dataset.boundary).toBe('0')
    stack.dispatchEvent(new DragEvent('drop', point))
    expect(model().nodes.start.body.map((ins: { args: { text: string } }) => ins.args.text)).toEqual(['', '甲', '乙', '丙'])
  })

  it('栈内移动准确区分前后插槽，既可移到末尾也可回到开头', async () => {
    const { panel, code, model } = await setup()
    input(code, JSON.stringify(story()))
    drop(slot(panel, 3), nativeStart(panel.querySelector<HTMLButtonElement>('.editor-handle')!))
    expect(model().nodes.start.body.map((ins: { args: { text: string } }) => ins.args.text)).toEqual(['乙', '丙', '甲'])
    drop(slot(panel, 0), nativeStart(panel.querySelectorAll<HTMLButtonElement>('.editor-handle')[2]!))
    expect(model()).toEqual(story())
    const unchanged = code.value
    drop(slot(panel, 1), nativeStart(panel.querySelector<HTMLButtonElement>('.editor-handle')!))
    expect(code.value).toBe(unchanged)
  })

  it('空格拾取、方向键选插槽、Enter放置；Esc和Tab取消都保留原草稿', async () => {
    const { panel, code, control, model } = await setup()
    input(code, JSON.stringify(story()))
    let source = template(panel, '台词')
    source.focus()
    key(source, ' ')
    key(source, 'Home')
    expect(control.snapshot()).toEqual(story())
    key(source, 'Enter')
    expect(model().nodes.start.body).toHaveLength(4)
    expect(model().nodes.start.body[0].args.text).toBe('')
    const grip = panel.querySelector<HTMLButtonElement>('.editor-handle')!
    key(grip, ' ')
    key(grip, 'ArrowDown')
    key(grip, 'Enter')
    expect(model().nodes.start.body[0].args.text).toBe('甲')
    expect(model().nodes.start.body[1].args.text).toBe('')
    const saved = control.snapshot()
    source = template(panel, '台词')
    key(source, ' '); key(source, 'End'); key(source, 'Escape')
    expect(control.snapshot()).toEqual(saved)
    key(source, ' '); key(source, 'Tab')
    expect(control.snapshot()).toEqual(saved)
    expect(panel.querySelector('.editor-slot.is-target')).toBeNull()
  })

  it('触控拖入指定插槽并可取消，不依赖原生HTML拖放', async () => {
    const { panel, code, model, control } = await setup()
    input(code, JSON.stringify(story()))
    const source = template(panel, '台词')
    const sourceBounds = source.getBoundingClientRect()
    const destination = slot(panel, 1)
    destination.scrollIntoView({ block: 'nearest' })
    const bounds = destination.getBoundingClientRect()
    const pointer = (target: EventTarget, type: string, x: number, y: number) =>
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 71,
        pointerType: 'touch', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }))
    pointer(source, 'pointerdown', sourceBounds.x + 10, sourceBounds.y + 10)
    pointer(document, 'pointermove', bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    expect(panel.querySelector<HTMLElement>('.editor-stack')!.dataset.placing).toBe('pointer')
    expect(panel.querySelector<HTMLElement>('.editor-slot.is-target')!.dataset.boundary).toBe('1')
    pointer(document, 'pointerup', bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    expect(model().nodes.start.body.map((ins: { args: { text: string } }) => ins.args.text)).toEqual(['甲', '', '乙', '丙'])
    expect(panel.querySelector('.editor-drag-ghost')).toBeNull()
    const saved = control.snapshot()
    const grip = panel.querySelector<HTMLButtonElement>('.editor-handle')!
    pointer(grip, 'pointerdown', 20, 20)
    pointer(document, 'pointermove', 70, 70)
    pointer(document, 'pointercancel', 70, 70)
    expect(control.snapshot()).toEqual(saved)
    expect(panel.querySelector('.editor-slot.is-target')).toBeNull()
  })

  it('无效JSON、切换节点和切换视图撤销拖动，外部载荷不能改写草稿', async () => {
    const { panel, code, area, control } = await setup()
    input(code, JSON.stringify(story()))
    const saved = control.snapshot()
    let data = nativeStart(template(panel, '台词'))
    input(code, '{')
    drop(slot(panel, 0), data)
    expect(code.value).toBe('{')
    expect(control.snapshot()).toEqual(saved)
    expect(area.disabled).toBe(true)
    expect(panel.querySelector('.editor-slot.is-target')).toBeNull()
    click(panel, '读回当前草稿')
    const external = new DataTransfer()
    external.setData('text/plain', '{"op":"core:end"}')
    external.setData('application/x-weftale-block', 'foreign')
    drop(slot(panel, 0), external)
    expect(control.snapshot()).toEqual(saved)
    data = nativeStart(template(panel, '台词'))
    click(panel, '代码')
    drop(slot(panel, 0), data)
    expect(control.snapshot()).toEqual(saved)
    click(panel, '积木')
    data = nativeStart(template(panel, '台词'))
    input(area.querySelector('input[aria-label="新节点名称"]')!, 'next')
    click(area, '新建节点')
    drop(slot(panel, 0), data)
    expect((control.snapshot()!.nodes as Record<string, { body: unknown[] }>).next!.body).toEqual([])
  })
  it('折叠工作台或分类、隐藏面板后确认键不会修改不可见草稿', async () => {
    const { panel, code, control } = await setup()
    input(code, JSON.stringify(story()))
    const saved = control.snapshot()
    const source = template(panel, '台词')
    key(source, ' ')
    panel.open = false
    key(document, 'Enter')
    expect(control.snapshot()).toEqual(saved)
    expect(panel.querySelector('.editor-slot.is-target')).toBeNull()
    panel.open = true
    key(source, ' ')
    panel.hidden = true
    key(document, 'Enter')
    expect(control.snapshot()).toEqual(saved)
    panel.hidden = false
    key(source, ' ')
    source.closest('details')!.open = false
    key(document, 'Enter')
    expect(control.snapshot()).toEqual(saved)
    expect(panel.querySelector('.editor-slot.is-target')).toBeNull()
  })

})
