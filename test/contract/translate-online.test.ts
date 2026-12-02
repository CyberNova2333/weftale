// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 只用原创微型夹具；同一契约在浏览器与原生 WebView 运行。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import { HOST_CAPABILITIES } from '../../src/host/shared/capabilities'
import { createMemoryOutput } from '../../src/core/translate/memory'
import type { PreparedOnlineTranslation, TranslateControl } from '../../src/core/translate/index'
import type { KernelOnlineSession, LoadOutcome } from '../../src/core/kernel/loader'
import type { DirectorySource } from '../../src/shared/pack-source'
import type { CodecProxy } from '../../src/shared/codec-types'
import type { ImplSlot } from '../../src/shared/slots'
import { toBytes } from '../../src/shared/bytes'

const GIB = 1024 ** 3
const keys = newKeyPair()
let h: Harness | undefined
const prepared = new Set<PreparedOnlineTranslation>()
const sessions = new Set<KernelOnlineSession>()
afterEach(async () => {
  for (const session of sessions) await session.close()
  sessions.clear()
  await h?.dispose()
  h = undefined
  for (const plan of prepared) plan.release()
  prepared.clear()
})

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (out: LoadOutcome[]) => out.map(x => x.status === 'loaded' ? 'loaded:' + x.kind : x.code)
const source = (files: FileMap): DirectorySource => ({
  list: async () => Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.byteLength })),
  read: async path => {
    const bytes = files[path]
    if (!bytes) throw new Error('夹具没有文件：' + path)
    return bytes.slice()
  },
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(yes => { resolve = yes })
  return { promise, resolve }
}
const codecSource = (body?: string) => [
  "globalThis.__onlineCodecExecuted = true",
  "export const formats = ['online-json']",
  "export async function decode(bytes, options) {",
  body ?? `const text = JSON.parse(new TextDecoder().decode(bytes)).line + options.rule.suffix
  return { packs: [
    { manifest: { format: 1, id: 'online.story', version: '1.0.0', name: '原创剧情', publisher: 'Tester', kind: 'datapack', ir: '^1' },
      files: [{ path: 'data/script/graphs/online/scene.json', bytes: new TextEncoder().encode(JSON.stringify({ value: { ir: '1.0', id: 'online:scene', entry: 'start', nodes: { start: { body: [{ op: 'core:say', args: { text } }] } }, edges: [] } })) }] },
    { manifest: { format: 1, id: 'online.media', version: '1.0.0', name: '原创资源', publisher: 'Tester', kind: 'resourcepack', ir: '^1' },
      files: [{ path: 'assets/online/raw/message.txt', bytes: new TextEncoder().encode(text) }] }
  ] }`,
  "}",
].join('\n')
const codecUnit = async (body?: string) => makeUnit({
  ...baseManifest, id: 'online.codec', kind: 'plugin', entry: 'code/index.js', budget: {},
  caps: [{ name: 'caps:raw-bytes' }, { name: 'caps:fs-read' }],
  registers: [{ slot: 'translate:codec@1', name: 'online-demo', formats: ['online-json'] }],
}, { 'code/index.js': codecSource(body) }, await keys)
const rulePack = () => makeUnit({ ...baseManifest, id: 'online.rules', kind: 'datapack', ir: '^1' }, {
  'data/translate/rules/online/basic.json': JSON.stringify({ value: {
    format: 'online-json', entry: 'story.json', detect: { paths: ['story.json'] }, rule: { suffix: '。' },
  } }),
})
const resource = (id = 'online.output', text = '原创资源') => makeUnit({
  ...baseManifest, id, kind: 'resourcepack', ir: '^1',
}, { 'assets/online/raw/message.txt': text })

async function setup(options: Pick<Parameters<typeof startKernel>[0] & {}, 'beforeDecision'> & { body?: string } = {}) {
  let translation!: TranslateControl
  const write = vi.fn(async () => { throw new Error('在线模式不得请求宿主写盘') })
  h = await startKernel({
    translate: true, asset: true, scriptplay: true,
    host: { ...testHost([...HOST_CAPABILITIES]), createPack: write },
    ...(options.beforeDecision ? { beforeDecision: options.beforeDecision } : {}),
    translateConfig: { onControl: value => { translation = value } },
  })
  expect(status(await h.control.load(builtin(await rulePack())))).toEqual(['loaded:datapack'])
  expect(status(await h.control.load(builtin(await codecUnit(options.body))))).toEqual(['loaded:plugin'])
  const plan = async () => {
    const p = await translation.prepareOnline({ input: { source: source({ 'story.json': toBytes(JSON.stringify({ line: '原创台词' })) }) }, rule: 'online:basic' })
    prepared.add(p)
    return p
  }
  const open = async (p?: PreparedOnlineTranslation) => {
    const codecs = h!.root.get('translate:codec@1') as ImplSlot<CodecProxy>
    const session = await h!.control.openOnlineSession({
      jobId: p?.jobId ?? crypto.randomUUID(), codecName: p?.codecName ?? 'online-demo',
      codec: p?.codec ?? codecs.get('online-demo')!, outputBytes: p?.budget.outputBytes ?? GIB,
    })
    sessions.add(session)
    if (p) void session.closed.then(() => p.release())
    return session
  }
  return { h, translation, write, plan, open }
}

describe('在线翻译：控制面与会话所有权', () => {
  it('准备冻结选择且不执行 Worker，内存条目不能被全局选中', async () => {
    const t = await setup()
    ;(globalThis as Record<string, unknown>).__onlineCodecExecuted = undefined
    const p = await t.plan()
    expect(p.codecName).toBe('online-demo')
    expect(p.codec).toBe((t.h.root.get('translate:codec@1') as ImplSlot<CodecProxy>).get('online-demo'))
    expect(p.budget.outputBytes).toBe(GIB)
    expect(Object.isFrozen(p.budget)).toBe(true)
    expect((globalThis as Record<string, unknown>).__onlineCodecExecuted).toBeUndefined()
    expect(t.write).not.toHaveBeenCalled()
    const emitters = t.h.root.get('translate:emitter@1') as ImplSlot<unknown>
    expect(emitters.names()).toContain('memory')
    expect(emitters.current()?.name).toBe('directory')
    expect(() => emitters.select('memory')).toThrow('不能全局选用')
    expect((t.h.root.get('kernel:loader') as Record<string, unknown>).openOnlineSession).toBeUndefined()
    p.release()
    await expect(p.run(new AbortController().signal)).rejects.toMatchObject({ reason: 'invalid' })
  })

  it('伪造代理摘要和已卸载的选择均不能取得所有者作用域', async () => {
    const t = await setup()
    const p = await t.plan()
    await expect(t.h.control.openOnlineSession({
      jobId: p.jobId, codecName: p.codecName, codec: { ...p.codec, unit: { id: 'online.codec', version: '1.0.0' } }, outputBytes: GIB,
    })).rejects.toThrow('登记已失效')
    await t.h.control.unload('online.codec')
    await expect(t.open(p)).rejects.toThrow('登记已失效')
    p.release()
  })

  it('未签名产物单独裁决；拒绝不继承 codec 的信任', async () => {
    const t = await setup()
    const session = await t.open()
    const files = await resource()
    const p = { id: 'online.output', kind: 'resourcepack', source: source(files) }
    t.h.answer('declined')
    expect(status(await session.load(p))).toEqual(['LOADER_USER_DECLINED'])
    expect(t.h.decisions.at(-1)?.unit.id).toBe('online.output')
    expect(t.h.control.units().some(u => u.id === p.id)).toBe(false)
    t.h.answer('approved')
    expect(status(await session.load(p))).toEqual(['loaded:resourcepack'])
    expect(t.h.decisions.at(-1)?.codes).toContain('GUARD_UNSIGNED_UNAPPROVED')
    await session.close()
    expect(t.h.control.units().some(u => u.id === p.id)).toBe(false)
  })

  it('正常校验拒绝损坏包、身份不符与代码产物，不制造特例入口', async () => {
    const t = await setup()
    const session = await t.open()
    const files = await resource()
    files['assets/online/raw/message.txt'] = toBytes('被修改')
    expect(status(await session.load({ id: 'online.output', kind: 'resourcepack', source: source(files) }))[0]).not.toMatch(/^loaded:/)
    expect(status(await session.load({ id: 'another', kind: 'resourcepack', source: source(await resource()) }))).toEqual(['LOADER_MANIFEST_INVALID'])
    expect(status(await session.load({ id: 'online.codec', kind: 'plugin', source: source(await codecUnit()) }))).toEqual(['LOADER_MANIFEST_INVALID'])
    expect(t.h.control.units().some(u => u.id === 'online.output')).toBe(false)
  })

  it('伪报大小与两次列举变化都不能绕过在线累计计量', async () => {
    const t = await setup()
    const session = await t.open()
    const files = await resource()
    const real = source(files)
    const understated: DirectorySource = {
      list: async () => (await real.list()).map(file => ({ ...file, size: 0 })),
      read: real.read,
    }
    expect(status(await session.load({ id: 'online.output', kind: 'resourcepack', source: understated }))).toEqual(['LOADER_MANIFEST_INVALID'])
    let calls = 0
    const changing: DirectorySource = {
      list: async () => {
        calls++
        const listing = await real.list()
        return calls === 1 ? listing.filter(file => file.path === 'pack.json') : listing
      },
      read: real.read,
    }
    expect(status(await session.load({ id: 'online.output', kind: 'resourcepack', source: changing }))).toEqual(['LOADER_MANIFEST_INVALID'])
    expect(calls).toBe(2)
    expect(t.h.control.units().some(u => u.id === 'online.output')).toBe(false)
  })

  it('会话预算冻结，同一来源只计一次；拒绝或单包卸载不返还额度', async () => {
    const t = await setup()
    const options = {
      jobId: crypto.randomUUID(), codecName: 'online-demo',
      codec: (t.h.root.get('translate:codec@1') as ImplSlot<CodecProxy>).get('online-demo')!, outputBytes: GIB,
    }
    const session = await t.h.control.openOnlineSession(options)
    sessions.add(session)
    options.outputBytes = Number.POSITIVE_INFINITY
    const files = await makeUnit({ ...baseManifest, id: 'online.output', kind: 'resourcepack', ir: '^1' }, {
      'assets/online/raw/message.txt': '原创资源', 'assets/online/raw/other.txt': '另一份资源',
    })
    const real = source(files)
    const largeListing = async () => (await real.list()).map(file => ({ ...file, size: Math.floor(GIB * 0.2) }))
    const first: DirectorySource = { list: largeListing, read: real.read }
    const pack = { id: 'online.output', kind: 'resourcepack', source: first }
    // 不分配大文件：首次计量后由实际字节不符拒绝；同一个来源应复用已扣额度。
    expect(status(await session.load(pack))).toEqual(['LOADER_MANIFEST_INVALID'])
    await session.unload(pack.id)
    expect(status(await session.load(pack))).toEqual(['LOADER_MANIFEST_INVALID'])
    const another: DirectorySource = { list: largeListing, read: real.read }
    expect(status(await session.load({ ...pack, source: another }))).toEqual(['GUARD_BUDGET_EXCEEDED'])
  })

  it('按实际加载记录逆序卸载，closed 后才释放来源；重复关闭不重复撤销', async () => {
    const t = await setup()
    const session = await t.open()
    const output = createMemoryOutput(() => GIB)
    const a = await output.emit(await resource('online.a'))
    const b = await output.emit(await resource('online.b'))
    const bytes = output.retainedBytes
    const removed: string[] = []
    t.h.root.on('kernel:on-unit-unloaded', info => { removed.push(info.id) })
    void session.closed.then(() => {
      expect(t.h.control.units().some(u => u.id === 'online.a' || u.id === 'online.b')).toBe(false)
      output.release()
    })
    expect(status(await session.load({ id: 'online.a', kind: 'resourcepack', source: a }))).toEqual(['loaded:resourcepack'])
    expect(status(await session.load({ id: 'online.b', kind: 'resourcepack', source: b }))).toEqual(['loaded:resourcepack'])
    expect(output.retainedBytes).toBe(bytes)
    expect(await a.read('pack.json')).toBeInstanceOf(Uint8Array)
    await session.close()
    await session.close()
    expect(removed).toEqual(['online.b', 'online.a'])
    await expect(a.list()).rejects.toThrow('已释放')
    expect(session.signal.aborted).toBe(true)
    expect(status(await session.load({ id: 'online.a', kind: 'resourcepack', source: a }))).toEqual(['LOADER_UNLOADED'])
  })

  it('单包卸载不清零保留字节；相同 ID 外部重装不被旧会话误卸', async () => {
    const t = await setup()
    const session = await t.open()
    const output = createMemoryOutput(() => GIB)
    const first = await output.emit(await resource())
    const bytes = output.retainedBytes
    expect(status(await session.load({ id: 'online.output', kind: 'resourcepack', source: first }))).toEqual(['loaded:resourcepack'])
    await session.unload('online.output')
    expect(output.retainedBytes).toBe(bytes)
    expect(await first.list()).not.toHaveLength(0)
    const replacement = source(await resource('online.output', '后来装载'))
    expect(status(await t.h.control.load({ form: 'directory', source: replacement }))).toEqual(['loaded:resourcepack'])
    await session.close()
    output.release()
    expect(t.h.control.units().some(u => u.id === 'online.output')).toBe(true)
    expect(await replacement.read('assets/online/raw/message.txt')).toEqual(toBytes('后来装载'))
  })

  it('已有同 ID 的冲突拒绝后关闭会话不卸载外部单元', async () => {
    const t = await setup()
    expect(status(await t.h.control.load(builtin(await resource())))).toEqual(['loaded:resourcepack'])
    const session = await t.open()
    expect(status(await session.load({ id: 'online.output', kind: 'resourcepack', source: source(await resource()) }))).toEqual(['LOADER_VERSION_UNSATISFIED'])
    await session.close()
    expect(t.h.control.units().some(u => u.id === 'online.output')).toBe(true)
  })

  it('单包卸载取消 inspect 前的票据，保留同会话其他包和外部同 ID 重装', async () => {
    const t = await setup()
    const session = await t.open()
    expect(status(await session.load({ id: 'online.keep', kind: 'resourcepack', source: source(await resource('online.keep')) }))).toEqual(['loaded:resourcepack'])
    const entered = deferred<void>()
    const resume = deferred<void>()
    const files = await resource()
    const delayed: DirectorySource = {
      list: source(files).list,
      read: async path => {
        if (path === 'pack.json') { entered.resolve(); await resume.promise }
        return files[path]!.slice()
      },
    }
    const loading = session.load({ id: 'online.output', kind: 'resourcepack', source: delayed })
    await entered.promise
    await session.unload('online.output')
    expect(status(await loading)).toEqual(['LOADER_UNLOADED'])
    expect(session.signal.aborted).toBe(false)
    expect(t.h.control.units().some(u => u.id === 'online.keep')).toBe(true)
    expect(status(await t.h.control.load({ form: 'directory', source: source(await resource('online.output', '外部重装')) }))).toEqual(['loaded:resourcepack'])
    resume.resolve()
    await Promise.resolve()
    await session.close()
    expect(t.h.control.units().some(u => u.id === 'online.keep')).toBe(false)
    expect(t.h.control.units().some(u => u.id === 'online.output')).toBe(true)
  })

  it('装载开始后修改调用参数不会替换票据的来源和身份', async () => {
    const t = await setup()
    const session = await t.open()
    const original = source(await resource('online.output', '原始内容'))
    const ready = deferred<void>()
    const snapshot: DirectorySource = { list: async () => { await ready.promise; return original.list() }, read: original.read }
    const pack = { id: 'online.output', kind: 'resourcepack', source: snapshot }
    const loading = session.load(pack)
    pack.id = 'changed'
    pack.kind = 'plugin'
    pack.source = source(await resource('online.output', '修改内容'))
    ready.resolve()
    expect(status(await loading)).toEqual(['loaded:resourcepack'])
    const read = t.h.root.get('kernel:unit-files') as { read(id: string, path: string): Promise<Uint8Array> }
    expect(new TextDecoder().decode(await read.read('online.output', 'assets/online/raw/message.txt'))).toBe('原始内容')
  })

  it('数据层通知重入关闭会话时回滚挂层，不发布 loaded', async () => {
    const t = await setup()
    const session = await t.open()
    const rules = t.h.root.get('translate:rules') as {
      get(id: string): unknown
      subscribe(listener: (ids: readonly string[]) => void): () => void
    }
    let closing: Promise<void> | undefined
    const off = rules.subscribe(ids => {
      if (ids.includes('online:added') && rules.get('online:added')) closing = session.close()
    })
    const loaded: string[] = []
    t.h.root.on('kernel:on-unit-loaded', info => { loaded.push(info.id) })
    const files = await makeUnit({ ...baseManifest, id: 'online.added', kind: 'datapack', ir: '^1' }, {
      'data/translate/rules/online/added.json': JSON.stringify({ value: {
        format: 'online-json', entry: 'story.json', detect: { paths: ['story.json'] }, rule: {},
      } }),
    })
    expect(status(await session.load({ id: 'online.added', kind: 'datapack', source: source(files) }))).toEqual(['LOADER_UNLOADED'])
    await closing
    off()
    expect(session.signal.aborted).toBe(true)
    expect(rules.get('online:added')).toBeUndefined()
    expect(loaded).not.toContain('online.added')
    expect(t.h.control.units().some(u => u.id === 'online.added')).toBe(false)
  })

  it('owner 在 inspect 读取期间卸载，立即关闭并丢弃迟到包', async () => {
    const t = await setup()
    const session = await t.open()
    const entered = deferred<void>()
    const resume = deferred<void>()
    const files = await resource()
    const delayed: DirectorySource = {
      list: source(files).list,
      read: async path => {
        if (path === 'pack.json') { entered.resolve(); await resume.promise }
        return files[path]!.slice()
      },
    }
    const loading = session.load({ id: 'online.output', kind: 'resourcepack', source: delayed })
    await entered.promise
    await t.h.control.unload('online.codec')
    await session.closed
    expect(status(await loading)).toEqual(['LOADER_UNLOADED'])
    resume.resolve()
    await Promise.resolve()
    expect(t.h.control.units().some(u => u.id === 'online.output')).toBe(false)
    expect(t.h.control.pending()).not.toContain('online.output')
  })

  it('owner 在等待信任裁决时卸载不被阻塞，晚到批准不能重新挂载', async () => {
    const entered = deferred<void>()
    const reply = deferred<void>()
    const t = await setup({ beforeDecision: async request => {
      if (request.unit.id === 'online.output') { entered.resolve(); await reply.promise }
    } })
    const session = await t.open()
    const loading = session.load({ id: 'online.output', kind: 'resourcepack', source: source(await resource()) })
    await entered.promise
    expect(t.h.control.pending()).toContain('online.output')
    await t.h.control.unload('online.codec')
    await session.closed
    expect(status(await loading)).toEqual(['LOADER_UNLOADED'])
    expect(t.h.control.pending()).not.toContain('online.output')
    reply.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(t.h.control.units().some(u => u.id === 'online.output')).toBe(false)
  })

  it('prepare 期间取消可结束挂起的输入枚举，迟到目录不启动 Worker', async () => {
    const t = await setup()
    const controller = new AbortController()
    const listing = deferred<[]>()
    const pending = t.translation.prepareOnline({
      input: { source: { list: () => listing.promise, read: async () => new Uint8Array() } },
      rule: 'online:basic', signal: controller.signal,
    })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ reason: 'cancelled' })
    listing.resolve([])
    expect(t.write).not.toHaveBeenCalled()
  })
})

describe.skipIf(typeof document === 'undefined')('在线翻译：真实隔离与普通准入', () => {
  it('真实 codec 只写内存，作业返回后仍可装载；卸载 codec 后撤销使用再释放', async () => {
    const t = await setup()
    const p = await t.plan()
    const session = await t.open(p)
    const result = await p.run(session.signal)
    expect(result.job).toBe(p.jobId)
    expect(result.packs.map(pack => pack.kind)).toEqual(['datapack', 'resourcepack'])
    expect(t.write).not.toHaveBeenCalled()
    expect(t.h.control.units().some(u => u.id === 'online.story')).toBe(false)
    for (const pack of result.packs) expect(status(await session.load(pack))).toEqual(['loaded:' + pack.kind])
    const acquire = t.h.root.get('asset:acquire') as (path: string, options: { as: string }) => Promise<{ value: string }>
    const handle = await acquire('assets/online/raw/message.txt', { as: 'text' })
    expect(handle.value).toBe('原创台词。')
    ;(t.h.root.get('asset:release') as (handle: unknown) => void)(handle)
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
    expect((await result.packs[0]!.source.list()).length).toBeGreaterThan(1)
    await expect(p.run(session.signal)).rejects.toMatchObject({ reason: 'invalid' })
    await t.h.control.unload('online.codec')
    await session.closed
    expect(t.h.control.units().some(u => u.id === 'online.story' || u.id === 'online.media')).toBe(false)
    await expect(result.packs[0]!.source.read('pack.json')).rejects.toThrow('已释放')
  })

  it('codec 卸载中止真实 Worker，不会生成或加载迟到产物', async () => {
    const t = await setup({ body: 'await new Promise(() => {})' })
    const p = await t.plan()
    const session = await t.open(p)
    const running = p.run(session.signal)
    const rejected = expect(running).rejects.toMatchObject({ reason: 'cancelled' })
    await vi.waitFor(() => expect(document.querySelector('[data-adv-isolation]')).not.toBeNull())
    await t.h.control.unload('online.codec')
    await rejected
    await session.closed
    expect(document.querySelector('[data-adv-isolation]')).toBeNull()
    expect(t.write).not.toHaveBeenCalled()
    expect(t.h.control.units().some(u => u.id.startsWith('online.') && u.id !== 'online.rules')).toBe(false)
  })
})
