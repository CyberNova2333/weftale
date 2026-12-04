// SPDX-License-Identifier: AGPL-3.0-only
import { Context } from 'cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as textModule from '../../src/core/text/index'
import * as asset from '../../src/core/asset/index'
import * as author from '../../src/core/author/index'
import * as audio from '../../src/core/audio/index'
import * as scriptplay from '../../src/core/scriptplay/index'
import * as stage from '../../src/core/stage/index'
import { prepareWorkshop, type WorkshopDraft, type WorkshopUnit } from '../../src/core/author/workshop'
import { commandSource, readCommandSource } from '../../src/core/author/workshop-source'
import { editorPlayback } from '../../src/boot/editor-playback'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import { nodeProgram, playtestProgram } from '../../src/shell/editor-program'
import { bytesAccess } from '../../src/shared/zip'
import { toBase64, toBytes } from '../../src/shared/bytes'
import type { PackOutput } from '../../src/shared/pack-output'
import { newPublisherKey, type TestKeyPair } from '../helpers/test-keys'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { outputStore } from '../helpers/pack-writer'

const hosts: Harness[] = []
afterEach(async () => { for (const host of hosts.splice(0).reverse()) await host.dispose() })
const draft = (): WorkshopDraft => ({
  identity: { id: 'studio.road', name: '路标', publisher: 'Studio', version: '1.0.0' },
  command: { namespace: 'trail', command: 'route', steps: [
    { kind: 'flag', flag: 'demo:crossed' }, { kind: 'edge', parameter: true, value: 'path' },
  ] },
  hints: { title: '沿路标前进', parameters: { path: '本节点的连线名称' } },
})
const asInput = (out: PackOutput) => out.format === 'zip' ? { form: out.format, source: bytesAccess(out.bytes) } : { form: out.format, source: out.source }
async function sign(unit: WorkshopUnit, keys: TestKeyPair) {
  return { mode: 'signed' as const, json: JSON.stringify({ alg: 'ml-dsa-65', publicKey: toBase64(keys.raw),
    signature: toBase64(await keys.sign(toBytes(unit.manifest))) }) }
}
const testOnly = { mode: 'unsigned-test' as const }

describe('我的积木扩展工坊', () => {
  it('模板与单文件源码往返保留参数和文字，错误定位到语句，动作顺序不能使后续动作失效', () => {
    const cmd = draft().command
    cmd.steps.unshift({ kind: 'say', value: '雨停了。\n"出发"', parameter: false })
    const code = commandSource(cmd)
    expect(readCommandSource(code)).toEqual(cmd)
    expect(readCommandSource(code.replace('雨停了', '天晴了')).steps[0]).toMatchObject({ value: '天晴了。\n"出发"' })
    expect(() => readCommandSource(code.replace('vm.flags.apply', 'vm.unknown'))).toThrow('源码第')
    cmd.steps.push({ kind: 'end' })
    expect(() => readCommandSource(commandSource(cmd))).toThrow('放在最后')
  })

  it('准备两个独立清单，仅命令时只生成玩家插件；错签、改稿和异步失败均保留已发布内容', async () => {
    const store = outputStore(), original = draft(), copy = structuredClone(original)
    const [plugin, mod] = await prepareWorkshop(original, store.host)
    const key = await newPublisherKey(), proof = await sign(plugin!, key)
    expect(JSON.parse(mod!.manifest)).toMatchObject({ kind: 'mod', targets: ['author@1'], persistence: 'none' })
    await expect(mod!.publish('directory', proof)).rejects.toThrow('不匹配')
    expect(store.host.createPack).not.toHaveBeenCalled()
    expect(await plugin!.publish('directory', proof)).toMatchObject({ format: 'directory' })
    const bytes = await store.published[0]!.read('pack.json')
    store.interrupt()
    await expect(plugin!.publish('directory', proof)).rejects.toThrow('中断')
    expect(store.abort).toHaveBeenCalledOnce()
    expect(store.published).toHaveLength(1)
    expect(await store.published[0]!.read('pack.json')).toEqual(bytes)
    expect(original).toEqual(copy)
    const [changed] = await prepareWorkshop({ ...original, hints: undefined, identity: { ...original.identity, version: '1.0.1' } })
    await expect(changed!.publish('zip', proof)).rejects.toThrow('不匹配')
    expect(await prepareWorkshop({ ...original, hints: undefined })).toHaveLength(1)
  })

  it('正式渠道拒绝未签名命令，拒绝有效签名的装载请求也不留下登记', async () => {
    const [plugin] = await prepareWorkshop(draft())
    const h = await startKernel({ scriptplay: true }); hosts.push(h)
    expect(await h.control.load(asInput(await plugin!.publish('zip', testOnly)))).toMatchObject([{ code: 'GUARD_UNSIGNED_IN_RELEASE' }])
    h.answer('declined')
    expect(await h.control.load(asInput(await plugin!.publish('zip', await sign(plugin!, await newPublisherKey()))))).toMatchObject([{ status: 'rejected' }])
    expect(h.control.units().map(u => u.id)).not.toContain(plugin!.id)
  })

  it.skipIf(typeof document === 'undefined').each(['zip', 'directory'] as const)('%s 实际扩展在编辑器与独立游戏执行同一命令，提示只影响对应积木且卸载可恢复', async format => {
    const store = outputStore(), keys = await newPublisherKey()
    let control!: author.AuthorControl
    const host = await startKernel({ host: store.host, author: true, scriptplay: true, text: true, stage: true, audio: true,
      onAuthorControl: c => { control = c } }); hosts.push(host)
    const game = await startKernel({ scriptplay: true, text: true }); hosts.push(game)
    const g = { id: 'demo:path', ir: '1.1', entry: 'fork', nodes: {
      fork: { body: [{ op: 'trail:route', args: { path: 'ridge' } }] }, top: { body: [{ op: 'core:end' }] },
    }, edges: [{ id: 'ridge', from: 'fork', to: 'top' }] }
    control.load(g)
    const story = asInput(await control.exportDatapack({ id: 'demo.story', name: '山路', publisher: 'Tales', version: '1.0.0',
      chapter: { id: 'demo:opening', title: '山路', entry: g.id }, flagNamespaces: ['demo'] }, format))
    const [plugin, mod] = await control.prepareWorkshop(draft())
    const cmd = asInput(await plugin!.publish(format, await sign(plugin!, keys)))
    const hints = asInput(await mod!.publish(format, await sign(mod!, keys)))
    for (const h of [host, game]) {
      for (const input of [story, cmd]) expect(await h.control.load(input)).toMatchObject([{ status: 'loaded' }])
    }
    expect(await game.control.load(hints)).toMatchObject([{ status: 'rejected', code: 'GUARD_CONTRACT_INCOMPATIBLE' }])
    expect(await host.control.load(hints)).toMatchObject([{ status: 'loaded' }])
    const input = { graph: g.id, node: 'fork', index: 0, op: 'trail:route', args: { path: 'ridge' } }
    expect(control.resolveBlock(input, '路标')).toEqual({ title: '沿路标前进', parameterHints: { path: '本节点的连线名称' } })
    expect(control.resolveBlock({ ...input, op: 'core:end' }, '结束').title).toBe('结束')
    const original = control.saveDraft()
    const playback = editorPlayback(host.root, () => new Context(), { text: textModule, scriptplay, audio, stage, author, asset }, host.control)
    const play = (program: ReturnType<typeof nodeProgram>) => playback.play(program, document.createElement('div'), new AbortController().signal, () => {}, 31)
    expect(await play(nodeProgram(g, 'fork'))).toMatchObject({ status: 'ended', at: { node: 'fork' } })
    const trial = await play(playtestProgram(control, playback, 'demo:opening'))
    const flow = game.root.get('script:flow') as scriptplay.FlowService
    expect((await flow.play('demo:opening', 31)).result).toEqual(trial)
    expect(trial).toMatchObject({ status: 'ended', at: { node: 'top' } })
    expect(control.saveDraft()).toBe(original)
    expect((host.root.get('state:flags') as { has(key: string): boolean }).has('demo:crossed')).toBe(false)
    await host.control.unload(mod!.id); await host.control.unload(plugin!.id)
    expect(control.resolveBlock(input, '路标')).toEqual({ title: '路标', parameterHints: {} })
    expect(control.inspectBlockPalette().some(b => b.instruction.op === 'trail:route')).toBe(false)
  })

  it.skipIf(typeof document === 'undefined')('工坊中的源码即时回写积木，错误草稿阻止导出，恢复后可准备签名', async () => {
    let control!: author.AuthorControl
    const h = await startKernel({ author: true, onAuthorControl: c => { control = c } }); hosts.push(h)
    const panel = createEditorDraftPanel(control)
    const workshop = panel.querySelector<HTMLElement>('.editor-workshop')!
    const fill = (label: string, value: string) => {
      const el = workshop.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!
      el.value = value; el.dispatchEvent(new Event('input'))
    }
    const button = (s: string) => [...workshop.querySelectorAll('button')].find(b => b.textContent === s)!
    for (const [k, v] of Object.entries({ '扩展包 ID': 'demo.tool', 扩展名称: '示例', 扩展版本: '1.0.0', 扩展发布者: 'Studio', 命令命名空间: 'sample', 命令名: 'say' })) fill(k, v)
    button('显示文字').click(); fill('动作 1 的值', '出发')
    const code = workshop.querySelector<HTMLTextAreaElement>('[aria-label="命令源码"]')!
    expect(code.value).toContain('"出发"')
    button('编辑命令源码').click(); fill('命令源码', code.value.replace('"出发"', '"抵达"'))
    expect(workshop.querySelector<HTMLInputElement>('[aria-label="动作 1 的值"]')!.value).toBe('抵达')
    fill('命令源码', code.value + '…'); expect(button('生成待签单元').disabled).toBe(true)
    button('读回积木源码').click(); expect(code.value).toContain('"抵达"')
    button('生成待签单元').click()
    await vi.waitFor(() => expect(workshop.querySelector('[aria-label="demo.tool 待签清单"]')).toBeTruthy())
    panel.setActive(false)
  })
})
