// SPDX-License-Identifier: AGPL-3.0-only
import { Context } from 'cordis'
import { afterEach, describe, it, expect, vi } from 'vitest'
import * as asset from '../../src/core/asset/index'
import * as audio from '../../src/core/audio/index'
import * as author from '../../src/core/author/index'
import * as scriptplay from '../../src/core/scriptplay/index'
import * as stage from '../../src/core/stage/index'
import * as text from '../../src/core/text/index'
import { editorPlayback } from '../../src/boot/editor-playback'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import { createLanguageWorkspace, type LanguageWorkspace } from '../../src/core/author/language-pack'
import type { ScriptGraph } from '../../src/shared/ir'
import type { PackPicker } from '../../src/shell/index'
import type { PackOutput } from '../../src/shared/pack-output'
import { toBytes } from '../../src/shared/bytes'
import { sha256 } from '../../src/shared/hash'
import { canWriteOpfsPacks, createOpfsPack, listOpfsPacks } from '../../src/host/web/pack-writer'
import { bytesAccess } from '../../src/shared/zip'
import { outputStore } from '../helpers/pack-writer'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'

const graph: ScriptGraph = { id: 'demo:walk', ir: '1.1', entry: 'door',
  nodes: { door: { body: [{ op: 'core:say', args: { text: { key: 'demo:hello' } } },
    { op: 'core:choice', args: { options: [{ text: { key: 'demo:enter' }, edge: 'inside' },
      { text: { key: 'demo:absent' }, edge: 'outside' }] } }] },
  garden: { body: [{ op: 'core:end' }] }, street: { body: [{ op: 'core:end' }] } },
  edges: [{ from: 'door', id: 'inside', to: 'garden' }, { from: 'door', id: 'outside', to: 'street' }] }
const identity = { id: 'demo.texts', name: '庭院译文', version: '1.0.0', publisher: 'Studio' }
const chapter = { id: 'demo:opening', title: '庭院', entry: graph.id }
const rows = [
  ['demo:hello', 'zh', '你好'], ['demo:hello', 'en', 'Hello'], ['demo:hello', 'en-GB', 'Good morning'],
  ['demo:enter', 'zh', '进门'], ['demo:enter', 'en', 'Enter'],
] as const
function fill(work: LanguageWorkspace) { for (const [key, tag, value] of rows) work.update(key, tag, value) }
function source(out: PackOutput) {
  return out.format === 'zip' ? { form: out.format, source: bytesAccess(out.bytes) } : { form: out.format, source: out.source }
}
const hosts: Harness[] = []
const cleanup: (() => void)[] = []
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) stop()
  for (const host of hosts.splice(0).reverse()) await host.dispose()
})
async function setup() {
  const store = outputStore()
  let control!: author.AuthorControl
  const editor = await startKernel({ host: store.host, author: true, stage: true, audio: true, text: true, scriptplay: true,
    onAuthorControl: c => { control = c } })
  hosts.push(editor)
  control.load(graph)
  return { store, control, editor }
}
const wait = (test: () => void) => vi.waitFor(test, { timeout: 3500, interval: 25 })
function button(el: Element, name: string) { return [...el.querySelectorAll('button')].find(b => b.textContent === name)! }
const line = (el: Element) => el.querySelector('.adv-dialog-text')?.textContent
const choices = (el: Element) => [...el.querySelectorAll('.adv-choice-label')].map(e => e.textContent)
async function advance(el: Element, selector: string) {
  // 正式播放器会在重绘后短暂屏蔽连击。
  await new Promise(resolve => setTimeout(resolve, 190))
  el.querySelector<HTMLElement>(selector)!.click()
}
describe('多语言文本工作区', () => {
  it('非法键、语言和冲突路径保留上一份表；空译文、自有键、编辑和删除可区分', async () => {
    const work = createLanguageWorkspace()
    work.update('demo:__proto__', 'zh-Hans', '')
    const files = work.files(), path = 'assets/demo/lang/zh-Hans.json'
    const unicodeKey = 'demo:' + '🌱'.repeat(256)
    work.update(unicodeKey, 'en', '芽')
    work.update(unicodeKey, 'en', undefined)
    for (const [key, tag] of [['demo:bad key', 'zh'], ['demo:k', '../en'], ['demo:k', 'zh-hans'], ['sui:k', 'zh'], ['aux:k', 'en']]) {
      expect(() => work.update(key!, tag!, '无效')).toThrow()
    }
    expect(work.entries()).toEqual([{ key: 'demo:__proto__', tag: 'zh-Hans', value: '' }])
    work.update('demo:__proto__', 'zh-Hans', '改写')
    work.update('demo:__proto__', 'zh-Hans', undefined)
    expect(work.files().size).toBe(0)
    expect(await files.get(path)?.text()).toBe('{"__proto__":""}')
  })

  it('目录写出中断保留原包、语言表与剧图，可重新导出 ZIP', async () => {
    const { store, control } = await setup()
    const work = control.createLanguageWorkspace()
    fill(work)
    const draft = control.saveDraft()
    await work.publish(identity, 'directory')
    const [original] = store.published
    const path = 'assets/demo/lang/en.json', before = await original!.read(path)
    const manifest = JSON.parse(new TextDecoder().decode(await original!.read('pack.json')))
    for (const [p, blob] of work.files()) expect(manifest.files[p]).toBe(await sha256(await blob.arrayBuffer()))
    work.update('demo:hello', 'en', 'Welcome')
    store.interrupt()
    await expect(work.publish(identity, 'directory')).rejects.toThrow('中断')
    expect(store.abort).toHaveBeenCalledOnce()
    expect(store.published).toEqual([original])
    expect(await original!.read(path)).toEqual(before)
    expect(await work.files().get(path)?.text()).toContain('Welcome')
    expect(control.saveDraft()).toBe(draft)
    await expect(work.publish(identity, 'zip')).resolves.toMatchObject({ filename: 'demo.texts-1.0.0.zip' })
  })

  it.skipIf(!canWriteOpfsPacks())('写第二张语言表时中断，重新打开网页存储仍只找到原版', async () => {
    const root = await navigator.storage.getDirectory(), name = 'lang-' + crypto.randomUUID()
    const home = await root.getDirectoryHandle(name, { create: true })
    let interrupt = false
    const backend = { ...testHost(), async createPack() {
      const writer = await createOpfsPack(home)
      return { ...writer, async put(path: string, bytes: Uint8Array) {
        await writer.put(path, bytes)
        if (interrupt && path === 'assets/demo/lang/en.json') throw new Error('写出中断')
      } }
    } }
    try {
      const work = createLanguageWorkspace(() => backend)
      fill(work)
      await work.publish(identity, 'directory')
      const [original] = await listOpfsPacks(home)
      work.update('demo:hello', 'en', 'Welcome')
      interrupt = true
      await expect(work.publish(identity, 'directory')).rejects.toThrow('中断')
      const visible = await listOpfsPacks(await root.getDirectoryHandle(name))
      expect(visible.map(p => p.name)).toEqual([original!.name])
      expect(JSON.parse(new TextDecoder().decode(await visible[0]!.source.read('assets/demo/lang/en.json'))).hello).toBe('Hello')
      expect(work.entries()).toContainEqual({ key: 'demo:hello', tag: 'en', value: 'Welcome' })
    } finally { await root.removeEntry(name, { recursive: true }) }
  })

  it.skipIf(typeof document === 'undefined').each([
    { format: 'zip', reopen: false }, { format: 'directory', reopen: false },
    { format: 'zip', reopen: true }, { format: 'directory', reopen: true },
  ] as const)('$format 语言包在独立游戏中的译文、回退及分支（重新打开并换格式导出：$reopen）', async ({ format, reopen }) => {
    const { control } = await setup()
    const work = control.createLanguageWorkspace()
    fill(work)
    work.update('demo:__proto__', 'zh', '')
    let output = await work.publish(identity, format)
    if (reopen) {
      const original = source(output)
      const next = await setup()
      const pack = await next.control.readLanguagePack(original)
      expect(pack).toMatchObject({ identity, languages: ['en', 'en-GB', 'zh'], keyCount: 3 })
      expect(pack.workspace.entries()).toContainEqual({ key: 'demo:__proto__', tag: 'zh', value: '' })
      pack.workspace.update('demo:hello', 'en-GB', 'Welcome back')
      output = await pack.workspace.publish(pack.identity, format === 'zip' ? 'directory' : 'zip')
      expect((await next.control.readLanguagePack(original)).workspace.entries()).toEqual(pack.workspace.entries().map(row =>
        row.key === 'demo:hello' && row.tag === 'en-GB' ? { ...row, value: 'Good morning' } : row))
    }
    const surface = document.createElement('div')
    const game = await startKernel({ scriptplay: true, text: true, surface })
    hosts.push(game)
    for (const out of [output, await control.exportDatapack({ ...identity, id: 'demo.story', chapter }, output.format)]) {
      expect(await game.control.load(source(out))).toMatchObject([{ status: 'loaded' }])
    }
    const language = game.root.get('i18n:runtime') as text.I18nService
    language.setLanguage('en-GB')
    const run = (game.root.get('script:flow') as scriptplay.FlowService).play(chapter.id, 12)
    try {
      await wait(() => expect(line(surface)).toBe(reopen ? 'Welcome back' : 'Good morning'))
      language.setLanguage('zh-Hans-CN')
      await wait(() => expect(line(surface)).toBe('你好'))
      await advance(surface, '.adv-dialog-view')
      await wait(() => expect(choices(surface)).toEqual(['进门', 'demo:absent']))
      language.setLanguage('en-GB')
      await wait(() => expect(choices(surface)).toEqual(['Enter', 'demo:absent']))
      await advance(surface, '.adv-choice-option:last-child')
      expect((await run).result).toMatchObject({ status: 'ended', at: { node: 'street', chapter: chapter.id } })
    } finally { await (game.root.get('script:vm') as scriptplay.VmService).stop(); await run }
  })

  it('清单或表无效、文件多出或缺失、摘要不符和读取中断均保留原表', async () => {
    const { control } = await setup()
    const work = control.createLanguageWorkspace()
    fill(work)
    const out = await work.publish(identity, 'directory')
    if (out.format !== 'directory') throw new Error('需要目录')
    const path = 'assets/demo/lang/en.json', manifest = JSON.parse(new TextDecoder().decode(await out.source.read('pack.json')))
    const original = new Map(await Promise.all((await out.source.list()).map(async f => [f.path, await out.source.read(f.path)] as const)))
    async function reject(files: Map<string, Uint8Array>, message: string, interrupt = false) {
      const ref = { form: 'directory', source: {
        list: async () => Array.from(files, ([path, bytes]) => ({ path, size: bytes.length })),
        read: async (p: string) => {
          if (p === path && interrupt) throw new Error('读取中断')
          return files.get(p)!
        },
      } }
      await expect(control.readLanguagePack(ref)).rejects.toThrow(message)
    }
    const before = work.entries()
    await reject(new Map(original).set('pack.json', toBytes('{')), 'pack.json')
    await reject(new Map(original).set('pack.json', toBytes(JSON.stringify({ ...manifest, ir: '^0' }))), '版本')
    await reject(new Map(original).set(path, toBytes('{}')), '摘要')
    await reject(new Map(original).set('assets/demo/image.png', new Uint8Array()), '文件集合')
    const missing = new Map(original); missing.delete(path)
    await reject(missing, '文件集合')
    for (const [where, raw, message] of [
      [path, '{"text":4}', '必须是文本'], [path, '{"bad key":"无效"}', '文本键'],
      ['assets/demo/not-lang/en.json', '{"text":"x"}', '语言表路径'],
    ] as const) {
      const hash = { ...manifest.files }; delete hash[path]
      hash[where] = await sha256(toBytes(raw))
      const files = new Map(original); files.delete(path); files.set(where, toBytes(raw))
      await reject(files.set('pack.json', toBytes(JSON.stringify({ ...manifest, files: hash }))), message)
    }
    await reject(original, '读取中断', true)
    const zip = await work.publish(identity, 'zip')
    if (zip.format !== 'zip') throw new Error('需要 ZIP')
    await expect(control.readLanguagePack({ form: 'zip', source: bytesAccess(zip.bytes.slice(0, -10)) })).rejects.toThrow()
    expect(work.entries()).toEqual(before)
    expect((await control.readLanguagePack(source(out))).workspace.entries()).toHaveLength(before.length)
  })

  it.skipIf(typeof document === 'undefined')('选包先预览，取消、过期的选择和读取失败保留草稿，仅确认才整包替换', async () => {
    const { control } = await setup()
    const work = control.createLanguageWorkspace()
    fill(work)
    const archive = source(await work.publish(identity, 'zip'))
    const pick = vi.fn<PackPicker['pick']>().mockResolvedValue({ label: identity.name, ref: archive })
    const panel = createEditorDraftPanel(control, undefined, { pick,
      list: async () => [{ label: identity.name, open: async () => archive }] })
    document.body.append(panel); panel.setActive(true)
    cleanup.push(() => { panel.setActive(false); panel.remove() })
    const area = panel.querySelector('.editor-languages')!
    const field = (label: string) => area.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!
    const saved = area.querySelector<HTMLSelectElement>('[aria-label="已保存的译文"]')!
    const status = area.querySelector('[role="status"]')!
    const draft = control.saveDraft()
    field('文本键').value = 'demo:old'; field('译文语言').value = 'zh'; field('译文').value = '原有译文'
    button(area, '保存译文').click()
    field('语言包 ID').value = 'demo.original'
    const select = () => button(area, '选择语言包 ZIP').click()
    const ready = () => wait(() => expect(status.textContent).toContain('2 个文本键'))
    select(); await ready()
    expect(status.textContent).toContain('en、en-GB、zh')
    expect(field('语言包 ID').value).toBe('demo.original')
    expect(saved.options).toHaveLength(2)
    button(area, '取消读回').click()
    expect(button(area, '替换当前译文').hidden).toBe(true)
    let finish!: (result: Awaited<ReturnType<PackPicker['pick']>>) => void
    pick.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    select()
    button(area, '取消读回').click()
    finish({ label: '延迟的选择', ref: archive })
    await Promise.resolve()
    expect(status.textContent).toBe('已取消读回。')
    pick.mockRejectedValueOnce(new Error('读取中断'))
    select(); await wait(() => expect(status.textContent).toContain('读取中断'))
    expect(field('译文').value).toBe('原有译文')
    expect(field('语言包 ID').value).toBe('demo.original')
    button(area, '浏览已保存的包').click()
    await wait(() => expect(status.textContent).toContain('请选择'))
    button(area, '预览所选语言包').click()
    await ready()
    button(area, '替换当前译文').click()
    expect(saved.options).toHaveLength(rows.length + 1)
    expect(saved.textContent).not.toContain('demo:old')
    expect(field('语言包 ID').value).toBe(identity.id)
    expect(control.saveDraft()).toBe(draft)
  })

  it.skipIf(typeof document === 'undefined')('台词和选项定点引用、残缺代码保护，节点预览与完整试玩原地换语言', async () => {
    const { control, editor } = await setup()
    const playerLanguage = editor.root.get('i18n:runtime') as text.I18nService
    playerLanguage.setLanguage('de')
    const source = structuredClone(graph)
    source.nodes.door!.body[0]!.args!.text = '原句'
    const options = source.nodes.door!.body[1]!.args!.options as { text: unknown }[]
    options[0]!.text = '原选项'
    control.load(source)
    const playback = editorPlayback(editor.root, () => new Context(), { text, scriptplay, audio, stage, author, asset }, editor.control)
    const panel = createEditorDraftPanel(control, playback)
    document.body.append(panel)
    panel.setActive(true)
    cleanup.push(() => { panel.setActive(false); panel.remove() })
    const work = panel.querySelector<HTMLDetailsElement>('.editor-languages')!
    work.open = true
    const set = (label: string, value: string) => { work.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!.value = value }
    for (const [key, tag, value] of rows) {
      set('文本键', key); set('译文语言', tag); set('译文', value)
      button(work, '保存译文').click()
    }
    const target = work.querySelector<HTMLSelectElement>('[aria-label="当前节点的台词或选项"]')!
    const bind = button(work, '将文本键用于此处')
    const code = panel.querySelector<HTMLTextAreaElement>('.editor-source')!
    set('文本键', 'bad')
    const original = code.value
    bind.click()
    expect(code.value).toBe(original)
    set('文本键', 'demo:hello'); target.selectedIndex = 0; bind.click()
    set('文本键', 'demo:enter'); target.selectedIndex = 1; bind.click()
    expect(JSON.parse(code.value)).toEqual(graph)
    const fields = [...panel.querySelectorAll<HTMLInputElement>('.editor-stack input')].map(input => input.value)
    expect(fields).toEqual(expect.arrayContaining(['demo:hello', 'demo:enter', 'demo:absent']))
    code.value = '{'; code.dispatchEvent(new Event('input'))
    expect(bind.disabled).toBe(true)
    bind.click()
    expect(code.value).toBe('{')
    button(panel, '读回当前草稿').click()
    const chooseLanguage = (tag: string) => { set('播放语言', tag); button(work, '切换播放语言').click() }
    for (const trial of [false, true]) {
      chooseLanguage('en-GB')
      if (trial) button(panel, '完整试玩').click()
      await wait(() => expect(line(panel)).toBe('Good morning'))
      const region = panel.querySelector('.adv-dialog-view')
      chooseLanguage('zh-Hans-CN')
      await wait(() => expect(line(panel)).toBe('你好'))
      expect(panel.querySelector('.adv-dialog-view')).toBe(region)
      await advance(panel, '.adv-dialog-view')
      await wait(() => expect(choices(panel)).toEqual(['进门', 'demo:absent']))
      const first = panel.querySelector('.adv-choice-option')
      chooseLanguage('en-GB')
      await wait(() => expect(choices(panel)).toEqual(['Enter', 'demo:absent']))
      expect(panel.querySelector('.adv-choice-option')).toBe(first)
      await advance(panel, '.adv-choice-option:last-child')
      await wait(() => expect(panel.querySelector('.editor-player output')?.textContent).toContain(trial ? '试玩结束 · demo:walk#street' : '节点预览结束'))
    }
    expect(control.snapshot()).toEqual(graph)
    expect(playerLanguage.language()).toBe('de')
    expect(await playerLanguage.lookup('demo:hello')).toBeUndefined()
  })
})
