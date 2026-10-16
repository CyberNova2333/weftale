// text:view（设计文稿 §18 Text，附录 D Q51，doc-v1.25.1）：只在浏览器里跑。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import type { I18nService, TextViewService } from '../../src/core/text/index'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

describe('text:view', () => {
  it('粗体为字重、语义色为同名色变量、\\n 为换行；只写纯文本节点', async () => {
    h = await startKernel({ text: true })
    const view = h.root.get('text:view') as TextViewService
    const box = document.createElement('div')
    await view.render([{ text: '<b>不解析</b>\n第二行', bold: true, color: 'danger' }, { text: '平' }], box)
    const [first, second] = [...box.children] as HTMLElement[]
    expect(first!.style.fontWeight).toBe('700')
    expect(first!.style.color).toBe('var(--danger)')
    expect(first!.querySelector('b')).toBeNull()
    expect(first!.querySelectorAll('br')).toHaveLength(1)
    expect(first!.textContent).toBe('<b>不解析</b>第二行')
    expect(second!.textContent).toBe('平')
  })

  it('键引用经 i18n:runtime 查表；同一容器先发后至的旧结果不覆盖新结果', async () => {
    h = await startKernel({ text: true })
    ;(h.root.get('i18n:runtime') as I18nService).setLanguage('zh')
    const files = await makeUnit({ ...baseManifest, id: 'demo.lang', kind: 'resourcepack', ir: '^1' }, { 'assets/demo/lang/zh.json': JSON.stringify({ hello: '你好' }) })
    await h.control.load({ form: 'builtin', source: { files } })
    const view = h.root.get('text:view') as TextViewService
    const box = document.createElement('div')
    const slow = view.render({ key: 'demo:hello' }, box)
    await view.render('后来的', box)
    await slow
    expect(box.textContent).toBe('后来的')
    await view.render({ key: 'demo:hello' }, box)
    expect(box.textContent).toBe('你好')
  })
})
