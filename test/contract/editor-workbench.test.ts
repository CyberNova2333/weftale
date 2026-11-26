import { afterEach, describe, expect, it } from 'vitest'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import type { AuthorControl } from '../../src/core/author/index'
import { startKernel, type Harness } from '../helpers/kernel-harness'

let harness: Harness
afterEach(async () => { await harness?.dispose(); document.querySelector('.editor-workbench')?.remove() })
async function setup() {
  let control: AuthorControl | undefined
  harness = await startKernel({ author: true, scriptplay: true, onAuthorControl: value => { control = value } })
  if (!control) throw new Error('编辑器未取得控制面')
  const panel = createEditorDraftPanel(control)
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
