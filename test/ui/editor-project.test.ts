// SPDX-License-Identifier: AGPL-3.0-only
// 编辑器整项目多图多章节工作台、全项目同构试玩与 bundle 导出读回界面测试（设计文稿 doc-v1.147.0 / Q126）。
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as asset from '../../src/core/asset/index'
import * as audio from '../../src/core/audio/index'
import * as author from '../../src/core/author/index'
import * as scriptplay from '../../src/core/scriptplay/index'
import * as stage from '../../src/core/stage/index'
import * as textModule from '../../src/core/text/index'
import { editorPlayback } from '../../src/boot/editor-playback'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import type { PackPicker } from '../../src/shell/index'
import { toBase64, toBytes } from '../../src/shared/bytes'
import type { ScriptGraph } from '../../src/shared/ir'
import { bytesAccess } from '../../src/shared/zip'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { outputStore } from '../helpers/pack-writer'
import { newPublisherKey } from '../helpers/test-keys'

const hosts: Harness[] = []
const cleanup: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) fn()
  for (const h of hosts.splice(0).reverse()) await h.dispose()
  document.querySelector('.editor-workbench')?.remove()
})

const wait = (fn: () => void) => vi.waitFor(fn, { timeout: 5000, interval: 25 })
const clickButton = (root: Element, label: string) => {
  const btn = [...root.querySelectorAll('button')].find((b) => b.textContent === label)
  if (!btn) throw new Error('未找到按钮：' + label)
  btn.click()
}
const fillInput = (root: Element, ariaLabel: string, value: string) => {
  const el = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${ariaLabel}"]`)
  if (!el) throw new Error('未找到输入框：' + ariaLabel)
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
const selectOption = (root: Element, ariaLabel: string, value: string) => {
  const el = root.querySelector<HTMLSelectElement>(`[aria-label="${ariaLabel}"]`)
  if (!el) throw new Error('未找到选择框：' + ariaLabel)
  el.value = value
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe.skipIf(typeof document === 'undefined')('编辑器整项目工作台与全项目试玩界面', () => {
  it('支持多图新建与切换、章节编排、跨图跨章同构试玩与代码错误锁定导出', async () => {
    const store = outputStore()
    let control!: author.AuthorControl
    const editor = await startKernel({
      host: store.host,
      author: true,
      scriptplay: true,
      asset: true,
      text: true,
      audio: true,
      stage: true,
      onAuthorControl: (c) => { control = c },
    })
    hosts.push(editor)

    const playback = editorPlayback(
      editor.root,
      () => new Context(),
      { text: textModule, asset, scriptplay, stage, audio, author },
      editor.control,
    )
    const panel = createEditorDraftPanel(control, playback)
    document.body.append(panel)
    panel.setActive(true)
    cleanup.push(() => { panel.setActive(false); panel.remove() })

    const projectEl = panel.querySelector<HTMLDetailsElement>('.editor-project')!
    projectEl.open = true

    // 声明两个命名空间（包含非当前图前缀 side）
    fillInput(projectEl, '项目旗标命名空间', 'demo, side')

    // 新建两张剧图并移除初始 draft:story
    fillInput(projectEl, '新剧图 ID', 'demo:act1')
    clickButton(projectEl, '新建并切换到该剧图')
    const act1: ScriptGraph = {
      ir: '1.1',
      id: 'demo:act1',
      entry: 'intro',
      nodes: {
        intro: {
          body: [
            { op: 'core:set', args: { ops: [{ flag: 'side:started', op: 'set', value: true }] } },
            { op: 'core:say', args: { text: '第一幕跨图开场。' } },
          ],
        },
      },
      edges: [{ id: 'cross', from: 'intro', to: 'demo:act2#arrival' }],
    }
    fillInput(panel, '剧本代码（IR JSON）', JSON.stringify(act1, null, 2))

    fillInput(projectEl, '新剧图 ID', 'demo:act2')
    clickButton(projectEl, '新建并切换到该剧图')
    const act2: ScriptGraph = {
      ir: '1.1',
      id: 'demo:act2',
      entry: 'ch2Start',
      nodes: {
        arrival: {
          body: [{ op: 'core:say', args: { text: '跨越到第二张图！' } }],
        },
        ch2Start: {
          body: [
            { op: 'core:set', args: { ops: [{ flag: 'demo:finished', op: 'set', value: true }] } },
            { op: 'core:say', args: { text: '第二章开幕。' } },
            { op: 'core:end' },
          ],
        },
        tail: {
          body: [{ op: 'core:end' }],
        },
      },
      edges: [{ id: 'done1', from: 'arrival', to: 'tail' }],
    }
    fillInput(panel, '剧本代码（IR JSON）', JSON.stringify(act2, null, 2))

    // 切回 draft:story 并删除，仅保留 demo:act1 / demo:act2
    selectOption(projectEl, '项目当前剧图', 'draft:story')
    clickButton(projectEl, '移除当前剧图')
    expect(control.listGraphs()).toEqual(['demo:act1', 'demo:act2'])

    // 切换回 demo:act1 验证代码区同步切换
    selectOption(projectEl, '项目当前剧图', 'demo:act1')
    expect(JSON.parse(panel.querySelector<HTMLTextAreaElement>('.editor-source')!.value).id).toBe('demo:act1')

    // 编排两章顺序
    fillInput(projectEl, '章节 ID', 'demo:c1')
    fillInput(projectEl, '章节标题或文本键', '第一章')
    selectOption(projectEl, '章节入口剧图', 'demo:act1')
    selectOption(projectEl, '章节排序关系', '')
    clickButton(projectEl, '保存章节')

    fillInput(projectEl, '章节 ID', 'demo:c2')
    fillInput(projectEl, '章节标题或文本键', '第二章')
    selectOption(projectEl, '章节入口剧图', 'demo:act2')
    selectOption(projectEl, '章节排序关系', 'after')
    fillInput(projectEl, '锚点章节 ID', 'demo:c1')
    clickButton(projectEl, '保存章节')
    expect(control.listChapters().map((c) => c.id)).toEqual(['demo:c1', 'demo:c2'])

    // 从播放器选择第一章运行跨图跨章全项目同构试玩
    const entrySelect = panel.querySelector<HTMLSelectElement>('[aria-label="试玩入口"]')!
    entrySelect.dispatchEvent(new Event('focus'))
    expect([...entrySelect.options].map((o) => o.value)).toContain('demo:c1')
    entrySelect.value = 'demo:c1'
    clickButton(panel, '完整试玩')
    await wait(() => expect(panel.querySelector('.editor-player output')?.textContent).toBe('正在试玩'))

    const advance = async (expectedText: string) => {
      await wait(() => expect(panel.querySelector('.editor-player .adv-dialog-text')?.textContent).toBe(expectedText))
      await new Promise((resolve) => setTimeout(resolve, 250))
      panel.querySelector<HTMLElement>('.editor-player .adv-dialog-view')!.click()
    }
    await advance('第一幕跨图开场。')
    await advance('跨越到第二张图！')
    await advance('第二章开幕。')
    await wait(() => expect(panel.querySelector('.editor-player output')?.textContent).toContain('试玩结束 · demo:act2#ch2Start'))
    expect(panel.querySelectorAll('.editor-play-issues li')).toHaveLength(0)
    clickButton(panel, '退出试玩')

    // 代码区无效 JSON 时禁用整项目导出并给出提示；读回草稿恢复导出按钮
    fillInput(panel, '剧本代码（IR JSON）', '{bad-json')
    const zipBtn = [...projectEl.querySelectorAll('button')].find((b) => b.textContent === '导出整项目 ZIP')!
    const dirBtn = [...projectEl.querySelectorAll('button')].find((b) => b.textContent === '导出整项目目录')!
    expect(zipBtn.disabled).toBe(true)
    expect(dirBtn.disabled).toBe(true)
    expect(projectEl.querySelector('output')?.textContent).toContain('代码区')

    clickButton(panel, '读回当前草稿')
    expect(zipBtn.disabled).toBe(false)
    expect(dirBtn.disabled).toBe(false)
  })

  it('工坊未签名拒接与已签名一键附带、整项目 ZIP/目录导出及读回预览取消零副作用/确认替换全量恢复', async () => {
    const store = outputStore()
    let nextPick: Awaited<ReturnType<PackPicker['pick']>> = null
    const picker: PackPicker = {
      async pick() { return nextPick },
    }
    let control!: author.AuthorControl
    const editor = await startKernel({
      host: store.host,
      author: true,
      scriptplay: true,
      asset: true,
      text: true,
      audio: true,
      stage: true,
      onAuthorControl: (c) => { control = c },
    })
    hosts.push(editor)

    const panel = createEditorDraftPanel(control, undefined, picker)
    document.body.append(panel)
    panel.setActive(true)
    cleanup.push(() => { panel.setActive(false); panel.remove() })

    const projectEl = panel.querySelector<HTMLDetailsElement>('.editor-project')!
    const workshopEl = panel.querySelector<HTMLDetailsElement>('.editor-workshop')!
    const langEl = panel.querySelector<HTMLDetailsElement>('.editor-languages')!
    projectEl.open = workshopEl.open = langEl.open = true

    // 准备双图与一章 + 多语言条目
    fillInput(projectEl, '项目旗标命名空间', 'demo')
    const g1: ScriptGraph = {
      ir: '1.1',
      id: 'demo:main',
      entry: 'start',
      nodes: { start: { body: [{ op: 'core:set', args: { ops: [{ flag: 'demo:ok', op: 'set', value: true }] } }, { op: 'core:end' }] } },
      edges: [],
    }
    fillInput(panel, '剧本代码（IR JSON）', JSON.stringify(g1, null, 2))
    fillInput(projectEl, '新剧图 ID', 'demo:side')
    clickButton(projectEl, '新建并切换到该剧图')
    selectOption(projectEl, '项目当前剧图', 'demo:main')
    selectOption(projectEl, '项目当前剧图', 'draft:story')
    clickButton(projectEl, '移除当前剧图')

    fillInput(projectEl, '章节 ID', 'demo:c1')
    fillInput(projectEl, '章节标题或文本键', '主线')
    selectOption(projectEl, '章节入口剧图', 'demo:main')
    clickButton(projectEl, '保存章节')

    fillInput(langEl, '文本键', 'demo:hello')
    fillInput(langEl, '译文语言', 'zh-Hans')
    fillInput(langEl, '译文', '你好项目')
    clickButton(langEl, '保存译文')

    // 工坊面板生成待签命令插件：先测勾选未签名拒绝，再签出 signature.json 一键附带到项目
    fillInput(workshopEl, '扩展包 ID', 'demo.ui.cmd')
    fillInput(workshopEl, '扩展名称', '界面插件')
    fillInput(workshopEl, '扩展版本', '1.0.0')
    fillInput(workshopEl, '扩展发布者', 'Studio')
    fillInput(workshopEl, '命令命名空间', 'studio')
    fillInput(workshopEl, '命令名', 'hello')
    clickButton(workshopEl, '显示文字')
    fillInput(workshopEl, '动作 1 的值', '工坊来信')
    clickButton(workshopEl, '生成待签单元')
    await wait(() => expect(workshopEl.querySelector('[aria-label="demo.ui.cmd 待签清单"]')).toBeTruthy())

    const unsignedBox = workshopEl.querySelector<HTMLInputElement>('[aria-label="demo.ui.cmd 未签名测试包"]')!
    unsignedBox.checked = true
    unsignedBox.dispatchEvent(new Event('change'))
    clickButton(workshopEl, '加入整项目分发包')
    expect(workshopEl.textContent).toContain('只允许附带已签名命令插件')

    unsignedBox.checked = false
    unsignedBox.dispatchEvent(new Event('change'))
    const manifest = workshopEl.querySelector<HTMLTextAreaElement>('[aria-label="demo.ui.cmd 待签清单"]')!.value
    const keys = await newPublisherKey()
    const sig = await keys.sign(toBytes(manifest))
    fillInput(workshopEl, 'demo.ui.cmd 签名', JSON.stringify({ alg: 'ml-dsa-65', publicKey: toBase64(keys.raw), signature: toBase64(sig) }))
    clickButton(workshopEl, '加入整项目分发包')
    await wait(() => expect(projectEl.querySelector('[aria-label="已附带签名插件"]')?.textContent).toContain('demo.ui.cmd'))

    // 一键导出整项目 ZIP 与目录
    fillInput(projectEl, '项目包 ID', 'studio.ui-proj')
    fillInput(projectEl, '项目包名称', '界面导出测试包')
    fillInput(projectEl, '项目包版本', '1.2.0')
    fillInput(projectEl, '项目包发布者', 'Studio')

    clickButton(projectEl, '导出整项目 ZIP')
    await wait(() => {
      const a = projectEl.querySelector<HTMLAnchorElement>('a[download]')
      expect(a && !a.hidden).toBe(true)
    })
    const link = projectEl.querySelector<HTMLAnchorElement>('a[download]')!
    const zipBytes = new Uint8Array(await (await fetch(link.href)).arrayBuffer())

    clickButton(projectEl, '导出整项目目录')
    await wait(() => expect(store.published.length).toBe(1))
    const dirSource = store.published[0]!

    // 篡改当前工作区状态，验证预览后取消不破坏任何既有内容
    clickButton(projectEl, '移除章节')
    clickButton(projectEl, '移除插件')
    fillInput(projectEl, '新剧图 ID', 'demo:temp')
    clickButton(projectEl, '新建并切换到该剧图')
    expect(control.listGraphs()).toEqual(['demo:main', 'demo:side', 'demo:temp'])
    expect(control.listChapters()).toEqual([])

    nextPick = { label: 'ui-proj.zip', ref: { form: 'zip', source: bytesAccess(zipBytes) } }
    clickButton(projectEl, '选择整项目包 ZIP')
    const importStatus = projectEl.querySelector<HTMLElement>('.editor-project-import [role="status"]')!
    await wait(() => expect(importStatus.textContent).toContain('2 张剧图、1 个章节'))
    expect(importStatus.textContent).toContain('1 个插件')
    clickButton(projectEl, '取消整项目读回')
    expect(control.listGraphs()).toEqual(['demo:main', 'demo:side', 'demo:temp'])
    expect(control.listChapters()).toEqual([])

    // 从目录包预览并确认替换：全部剧图、章节、旗标命名空间、附带插件、多语言与身份完整恢复
    nextPick = { label: 'ui-proj-dir', ref: { form: 'directory', source: dirSource } }
    clickButton(projectEl, '选择整项目包目录')
    await wait(() => expect(importStatus.textContent).toContain('确认后将替换当前全部项目内容'))
    clickButton(projectEl, '确认替换当前项目')
    await wait(() => expect(control.listGraphs()).toEqual(['demo:main', 'demo:side']))
    expect(control.listChapters().map((c) => c.id)).toEqual(['demo:c1'])
    expect(control.projectSnapshot().flagNamespaces).toEqual(['demo'])
    expect(projectEl.querySelector('[aria-label="已附带签名插件"]')?.textContent).toContain('demo.ui.cmd')
    expect(projectEl.querySelector<HTMLInputElement>('[aria-label="项目包 ID"]')?.value).toBe('studio.ui-proj')
    expect(langEl.querySelector('[aria-label="已保存的译文"]')?.textContent).toContain('demo:hello · zh-Hans')
  })
})
