// SPDX-License-Identifier: AGPL-3.0-only
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as author from '../../src/core/author/index'
import * as scriptplay from '../../src/core/scriptplay/index'
import * as stage from '../../src/core/stage/index'
import * as audio from '../../src/core/audio/index'
import { editorPlayback } from '../../src/boot/editor-playback'
import { playtestProgram } from '../../src/shell/editor-program'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import { canWriteOpfsPacks, createOpfsPack, listOpfsPacks } from '../../src/host/web/pack-writer'
import { bytesAccess, readZipDirectory, readZipEntry } from '../../src/shared/zip'
import { sha256 } from '../../src/shared/hash'
import type { ScriptGraph } from '../../src/shared/ir'
import type { DirectorySource } from '../../src/shared/pack-source'
import type { HostBackend, PackWriter } from '../../src/shared/host-types'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'

const options = { id: 'studio.story', version: '1.0.0', name: '山径', publisher: 'Studio',
  chapter: { id: 'demo:第一章', title: '上山', entry: 'demo:山径' }, flagNamespaces: ['demo'] }
const graph: ScriptGraph = { id: 'demo:山径', ir: '1.1', entry: '叉路',
  nodes: { 叉路: { body: [{ op: 'core:set', args: { ops: [{ flag: 'demo:key', op: 'set', value: true }] } },
    { op: 'core:choice', args: { options: [{ text: '上山', edge: 'hill' }, { text: '渡河', edge: 'river' }] } }] },
  山顶: { body: [{ op: 'core:end' }] }, 河岸: { body: [{ op: 'core:end' }] } },
  edges: [{ id: 'hill', from: '叉路', to: '山顶', when: { flag: 'demo:key', op: 'set' } }, { id: 'river', from: '叉路', to: 'demo:山径#河岸' }] }

const hosts: Harness[] = []
afterEach(async () => { for (const h of hosts.splice(0).reverse()) await h.dispose() })
async function setup(host: HostBackend = testHost()) {
  let control!: author.AuthorControl
  const h = await startKernel({ host, author: true, scriptplay: true, audio: true, stage: true, text: true, onAuthorControl: c => { control = c } })
  hosts.push(h)
  control.load(graph)
  return { h, control }
}

function outputStore() {
  const published: DirectorySource[] = []
  let interrupt = false
  const abort = vi.fn(async () => {})
  const createPack = vi.fn(async (): Promise<PackWriter> => {
    const files = new Map<string, Uint8Array>()
    return {
      async put(path, bytes) {
        if (interrupt && files.size === 1) throw new Error('写出中断')
        files.set(path, bytes.slice())
      },
      async commit() {
        const source = { list: async () => Array.from(files, ([path, bytes]) => ({ path, size: bytes.length })),
          read: async (path: string) => files.get(path)!.slice() }
        published.push(source)
        return source
      },
      abort,
    }
  })
  return { host: { ...testHost(), createPack }, published, abort, interrupt() { interrupt = true } }
}

describe('剧情数据包导出', () => {
  it('ZIP 与目录条目逐字节一致，UTF-8 名称、CRC、清单和 SHA-256 均可按正式格式读回', async () => {
    const store = outputStore()
    const { control } = await setup(store.host)
    const zip = await control.exportDatapack(options, 'zip')
    const dir = await control.exportDatapack(options, 'directory')
    if (zip.format !== 'zip' || dir.format !== 'directory') throw Error('产物形态错误')
    const source = bytesAccess(zip.bytes)
    const entries = await readZipDirectory(source, { archiveBytes: 100000, fileBytes: 50000, fileCount: 8, ratio: 100 })
    expect(entries.map(e => e.path).sort()).toEqual(['data/script/chapters/demo/第一章.json', 'data/script/graphs/demo/山径.json', 'pack.json'])
    const json = async (path: string) => JSON.parse(new TextDecoder().decode(await dir.source.read(path)))
    const manifest = await json('pack.json')
    for (const e of entries) {
      expect(e.method).toBe(0)
      const bytes = await readZipEntry(source, e)
      expect(bytes).toEqual(await dir.source.read(e.path))
      if (e.path !== 'pack.json') expect(manifest.files[e.path]).toBe(await sha256(bytes))
    }
    expect(manifest).toMatchObject({ kind: 'datapack', id: options.id, ir: '^1', flagNamespaces: ['demo'] })
    expect(await json(entries[0]!.path)).toEqual({ value: graph })
    expect(control.snapshot()).toEqual(graph)
  })

  it('版本、入口、跨图连线、旗标及路径错误均在创建暂存前指出；缺写出能力仍可生成 ZIP', async () => {
    const store = outputStore()
    const { control } = await setup(store.host)
    const publish = () => control.exportDatapack(options, 'directory')
    expect(() => control.load({ ...graph, ir: '2.0' })).toThrow('IR 版本')
    await expect(control.exportDatapack({ ...options, chapter: { ...options.chapter, entry: 'demo:other' } }, 'directory')).rejects.toThrow('demo:other')
    await expect(control.exportDatapack({ ...options, chapter: { ...options.chapter, id: 'demo:../bad' } }, 'directory')).rejects.toThrow('章节 ID')
    await expect(control.exportDatapack({ ...options, flagNamespaces: [] }, 'directory')).rejects.toThrow('叉路 第 1 条')
    for (const target of ['missing', 'demo:missing#河岸', 'demo:山径#missing']) {
      control.load({ ...graph, edges: [{ ...graph.edges[0], to: target }, graph.edges[1]] })
      await expect(publish()).rejects.toThrow('叉路')
    }
    control.load({ ...graph, entry: '缺失' })
    await expect(publish()).rejects.toThrow('缺失')
    expect(store.host.createPack).not.toHaveBeenCalled()
    const other = await setup()
    await expect(other.control.exportDatapack(options, 'directory')).rejects.toThrow('不支持目录写出')
    await expect(other.control.exportDatapack(options, 'zip')).resolves.toMatchObject({ format: 'zip' })
  })

  it('第二次目录写出中断时仍能加载旧包，草稿保持原值，半成品不可见', async () => {
    const store = outputStore()
    const { control } = await setup(store.host)
    await control.exportDatapack(options, 'directory')
    const previous = store.published[0]!
    store.interrupt()
    control.setEntry('河岸')
    const draft = control.saveDraft()
    await expect(control.exportDatapack(options, 'directory')).rejects.toThrow('写出中断')
    expect(store.abort).toHaveBeenCalledOnce()
    expect(store.published).toEqual([previous])
    expect(control.saveDraft()).toBe(draft)
    const game = await startKernel({ scriptplay: true })
    hosts.push(game)
    expect(await game.control.load({ form: 'directory', source: previous })).toMatchObject([{ status: 'loaded' }])
    expect(JSON.parse(new TextDecoder().decode(await previous.read('data/script/graphs/demo/山径.json'))).value.entry).toBe('叉路')
  })

  it.skipIf(!canWriteOpfsPacks())('真实网页目录中止写出，重新打开仍只列出上一次成功的包', async () => {
    const root = await navigator.storage.getDirectory()
    const name = 'export-test-' + crypto.randomUUID()
    const storage = await root.getDirectoryHandle(name, { create: true })
    try {
      let interrupt = false
      const { control } = await setup({ ...testHost(), async createPack() {
        const writer = await createOpfsPack(storage)
        return { ...writer, async put(path, bytes) {
          if (interrupt && path === 'pack.json') throw new Error('模拟写出中断')
          await writer.put(path, bytes)
        } }
      } })
      await control.exportDatapack(options, 'directory')
      const before = await listOpfsPacks(storage)
      expect(before).toHaveLength(1)
      interrupt = true
      const draft = control.saveDraft()
      await expect(control.exportDatapack(options, 'directory')).rejects.toThrow('写出中断')
      expect(control.saveDraft()).toBe(draft)
      const after = await listOpfsPacks(await root.getDirectoryHandle(name))
      expect(after.map(p => p.name)).toEqual(before.map(p => p.name))
      expect(JSON.parse(new TextDecoder().decode(await after[0]!.source.read('pack.json'))).id).toBe(options.id)
    } finally { await root.removeEntry(name, { recursive: true }) }
  })

  it.skipIf(typeof document === 'undefined')('试玩及全新正式游戏从 ZIP 和目录开局，同一种子和选择进入相同结局', async () => {
    const { h, control } = await setup(outputStore().host)
    const playback = editorPlayback(h.root, () => new Context(), { scriptplay, author, stage, audio }, h.control)
    async function choose(el: HTMLElement) {
      await vi.waitFor(() => expect(el.querySelectorAll('.adv-choice-option')).toHaveLength(2))
      await new Promise(resolve => setTimeout(resolve, 180))
      el.querySelectorAll<HTMLButtonElement>('.adv-choice-option')[1]!.click()
    }
    const el = document.createElement('div')
    const trial = playback.play(playtestProgram(control, playback), el, new AbortController().signal, () => {}, 41)
    await choose(el)
    const ending = await trial
    expect(ending).toMatchObject({ status: 'ended', at: { graph: graph.id, node: '河岸' } })
    for (const format of ['zip', 'directory'] as const) {
      const out = await control.exportDatapack(options, format)
      const surface = document.createElement('div')
      const game = await startKernel({ scriptplay: true, text: true, surface })
      hosts.push(game)
      const source = out.format === 'zip' ? { form: out.format, source: bytesAccess(out.bytes) } : { form: out.format, source: out.source }
      expect(await game.control.load(source)).toMatchObject([{ status: 'loaded' }])
      expect(game.decisions.map(d => d.codes)).toContainEqual(['GUARD_UNSIGNED_UNAPPROVED'])
      const flow = game.root.get('script:flow') as scriptplay.FlowService
      const run = flow.play(options.chapter.id, 41)
      await choose(surface)
      expect((await run).result).toMatchObject({ status: ending.status, at: { ...ending.at, chapter: options.chapter.id } })
    }
  })

  it.skipIf(typeof document === 'undefined')('代码未同步时不能导出上一版，读回草稿后恢复导出按钮', async () => {
    const { control } = await setup()
    const panel = createEditorDraftPanel(control)
    const zip = [...panel.querySelectorAll('button')].find(b => b.textContent === '导出 ZIP')!
    const code = panel.querySelector<HTMLTextAreaElement>('.editor-source')!
    code.value = JSON.stringify({ ...graph, ir: '2.0' })
    code.dispatchEvent(new Event('input'))
    expect(zip.disabled).toBe(true)
    expect(panel.textContent).toContain('IR 版本')
    expect(control.snapshot()).toEqual(graph)
    const restore = [...panel.querySelectorAll('button')].find(b => b.textContent === '读回当前草稿')!
    restore.click()
    expect(zip.disabled).toBe(false)
  })
})
