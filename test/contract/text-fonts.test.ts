// 台词子集字体（设计文稿附录 D Q67，doc-v1.56.0）：数据包登记 text:fonts，播放一章时 Text 取用子集字体并装入文档。
// 两端各跑一遍：registry 的校验两端都跑；子集化需要隔离环境，只在网页端跑。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import type { FlowService } from '../../src/core/scriptplay/index'
import type { ImplSlot } from '../../src/shared/slots'
import type { HostBackend } from '../../src/shared/host-types'
import type { ScriptGraph } from '../../src/shared/ir'
import fontUrl from '../../src/trust/fonts/SourceCodePro-Regular.otf?url'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const browser = typeof document !== 'undefined' && typeof FontFace === 'function'
const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const keys = newKeyPair()
const entry = (value: unknown) => JSON.stringify({ value })

const graph: ScriptGraph = { ir: '1.0', id: 'demo:ch', entry: 's', nodes: { s: { body: [{ op: 'core:say', args: { speaker: 'Ann', text: 'Hi Bob' } }] } }, edges: [] }

async function setup(font: unknown, host?: HostBackend) {
  h = await startKernel({ text: true, scriptplay: true, ...(host ? { host } : {}) })
  const story = await makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
    'data/script/graphs/demo/ch.json': entry(graph),
    'data/script/chapters/demo/c1.json': entry({ title: '一', entry: 'demo:ch' }),
    'data/text/fonts/demo/main.json': entry(font),
  })
  const outcome = status(await h.control.load(builtin(story)))
  return { h, outcome }
}

/** 载入字体与一个自造的对话渲染器，播放第一章。 */
async function playWithRenderer(h: Harness) {
  const otf = new Uint8Array(await (await fetch(fontUrl)).arrayBuffer())
  await h.control.load(builtin(await makeUnit({ ...baseManifest, id: 'demo.font', kind: 'resourcepack', ir: '^1' }, { 'assets/demo/font/code.otf': otf })))
  const plugin = await makeUnit({
    ...baseManifest, id: 'demo.renderer', kind: 'plugin', entry: 'code/index.js', budget: {},
    registers: [{ slot: 'dialog:renderer@1', name: 'test' }],
  }, {
    'code/index.js': `export const inject = ['dialog:renderer@1', 'text:view']
export function apply(ctx) {
  ctx['dialog:renderer@1'].register('test', { say: async (line) => {
  const el = document.createElement('div')
  el.style.fontFamily = 'serif'
  document.body.append(el)
  await ctx['text:view'].render(line.text, el)
  globalThis.__tf = { family: el.style.fontFamily, text: el.textContent }
  el.remove()
  } })
}`,
  }, await keys)
  expect(status(await h.control.load(builtin(plugin)))).toEqual(['loaded:plugin'])
  ;(h.root.get('dialog:renderer@1') as ImplSlot<unknown>).select('test')
  const flow = h.root.get('script:flow') as FlowService
  await flow.play('demo:c1', 1)
}

describe('text:fonts', () => {
  it('条目校验：asset 须为虚拟路径', async () => {
    expect((await setup({ asset: 'data/x.otf' })).outcome).toEqual(['LOADER_MANIFEST_INVALID'])
  })

  it.skipIf(!browser)('宿主不支持字体安装：不取章节子集字体，台词照常显示，只告警一次（附录 D Q83）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { h } = await setup({ asset: 'assets/demo/font/code.otf' }, { ...testHost(), fonts: undefined })
    await playWithRenderer(h)
    const seen = (globalThis as unknown as { __tf: { family: string; text: string } }).__tf
    expect(seen.text).toBe('Hi Bob')
    // 没有子集字体可写：台词区沿用原有字体族
    expect(seen.family).not.toMatch(/asset-/)
    expect(warn.mock.calls.filter(([m]) => String(m).includes('不支持安装字体'))).toHaveLength(1)
    warn.mockRestore()
  })

  it.skipIf(!browser)('播放一章：取用只含本章字符的子集字体、装入文档，台词区字体族写成「子集字体, 原有字体族」', async () => {
    const { h, outcome } = await setup({ asset: 'assets/demo/font/code.otf' })
    expect(outcome).toEqual(['loaded:datapack'])
    await playWithRenderer(h)
    const seen = (globalThis as unknown as { __tf: { family: string; text: string } }).__tf
    expect(seen.text).toBe('Hi Bob')
    // 合法的标识符会被浏览器序列化成不带引号的形式
    const family = /^"?(asset-[0-9a-f]{12})"?, serif$/.exec(seen.family)?.[1]
    expect(family).toBeDefined()
    const face = [...document.fonts].find((f) => f.family === family || f.family === `"${family}"`)
    expect(face?.status).toBe('loaded')
  })
})
