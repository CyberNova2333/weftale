// 受管 ZIP 的真实执行边界（§15.3 商店 P2）；夹具只验证准入，不冒充安装图事务或跨上下文锁。
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from 'cordis'
import { createManagedLoadAuthority } from '../../src/boot/managed-load'
import { MANAGED_ZIP_BYTES, type ManagedLoadFacts, type ManagedLoadLease, type ManagedUnitFact } from '../../src/shared/managed-load'
import { bytesAccess, writeZip } from '../../src/shared/zip'
import { sha256 } from '../../src/shared/hash'
import { inspect } from '../../src/core/kernel/inspect'
import { zipForm } from '../../src/core/kernel/packs/reader'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import type { PlatformHostService } from '../../src/core/platform/index'
import { createTauriHost } from '../../src/host/tauri/backend'
import { createWebHost } from '../../src/host/web/backend'
import { toBytes } from '../../src/shared/bytes'

let h: Harness | undefined
const globals = globalThis as Record<string, unknown>
const marker = '__managedAdmissionRuns'
afterEach(async () => {
  await h?.dispose()
  h = undefined
  delete globals[marker]
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function state() {
  let current = true
  let checks = 0
  const lease: ManagedLoadLease = {
    async recheck() { checks++; if (!current) throw new Error('安全代次已改变') },
    assertCurrent() { if (!current) throw new Error('安全代次已改变') },
  }
  return { lease, invalidate: () => { current = false }, checks: () => checks }
}

async function fixture(files: FileMap) {
  const bytes = writeZip(files)
  const result = await inspect(await zipForm.open(bytesAccess(bytes)))
  if (!result.ok) throw new Error('夹具未通过取证')
  const members = result.kind === 'unit' ? [{ dir: '.', result }] : result.units.map((unit, i) => ({ dir: result.manifest.units[i]!, result: unit }))
  const units: ManagedUnitFact[] = members.map(({ dir, result: unit }) => {
    if (!unit.ok || unit.kind !== 'unit') throw new Error('夹具子单元未通过取证')
    return {
      dir, id: unit.unit.manifest.id, version: unit.unit.manifest.version, kind: unit.unit.manifest.kind,
      archiveHash: unit.unit.archiveHash, signatureState: unit.unit.signature.state === 'valid' ? 'valid' : 'unsigned',
      ...(unit.unit.signature.fingerprint ? { fingerprint: unit.unit.signature.fingerprint } : {}),
    }
  })
  const facts: ManagedLoadFacts = { zipHash: await sha256(bytes), zipBytes: bytes.length, units }
  return { bytes, facts }
}

const plugin = async (id = 'demo.managed', code = `export function apply() { globalThis.${marker} = (globalThis.${marker} ?? 0) + 1 }`, extra: Record<string, unknown> = {}) =>
  fixture(await makeUnit({ ...baseManifest, id, kind: 'plugin', budget: {}, entry: 'code/index.js', ...extra }, { 'code/index.js': code }))
const resource = async (id = 'demo.resource') => fixture(await makeUnit({ ...baseManifest, id, kind: 'resourcepack', ir: '^1' }))
const denied = (code = 'LOADER_MANAGED_DENIED') => [{ status: 'rejected', code }]
const expectEmpty = () => { expect(h!.control.units()).toEqual([]); expect(h!.control.pending()).toEqual([]) }

it('有效单次许可仍经过个人批准，完成首次 apply 后返回；公开服务不增加执行入口', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin()
  const live = state()
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, live.lease))).toMatchObject([{ status: 'loaded', id: 'demo.managed' }])
  expect(globals[marker]).toBe(1)
  expect(h.decisions).toHaveLength(1)
  expect(live.checks()).toBeGreaterThan(1)
  expect(Object.keys(h.root.get('kernel:loader') as object).sort()).toEqual(['authorize', 'pending', 'released', 'units'])
})

it('JSON 或其它绑定签发的对象不构成许可，拒绝发生在个人批准与执行之前', async () => {
  const authority = createManagedLoadAuthority()
  const other = createManagedLoadAuthority()
  const data = await plugin()
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  for (const permit of [{}, { document: data.facts, verified: true }, other.issue(data.facts, state().lease)]) {
    expect(await h.control.loadManaged(data.bytes, permit)).toEqual(denied())
  }
  expect(globals[marker]).toBeUndefined()
  expect(h.decisions).toEqual([])
  expectEmpty()
})

it('并发复用许可时在第一次异步复核前已消费，只有第一项能继续', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin()
  const entered = deferred()
  const release = deferred()
  let first = true
  const lease: ManagedLoadLease = {
    async recheck() { if (first) { first = false; entered.resolve(); await release.promise } },
    assertCurrent() {},
  }
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  const permit = authority.issue(data.facts, lease)
  const loading = h.control.loadManaged(data.bytes, permit)
  await entered.promise
  expect(await h.control.loadManaged(data.bytes, permit)).toEqual(denied())
  release.resolve()
  expect(await loading).toMatchObject([{ status: 'loaded' }])
  expect(globals[marker]).toBe(1)
})

it('issue 固定全部预期事实，随后改写调用方对象不改变已签发许可', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin()
  const expected = structuredClone(data.facts) as unknown as { zipHash: string; zipBytes: number; units: Array<{ id: string }> }
  const permit = authority.issue(expected as unknown as ManagedLoadFacts, state().lease)
  expected.zipHash = 'sha256:' + '0'.repeat(64)
  expected.units[0]!.id = 'demo.substituted'
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  expect(await h.control.loadManaged(data.bytes, permit)).toMatchObject([{ status: 'loaded' }])
  expect(globals[marker]).toBe(1)
})

it.each(['recheck', 'assertCurrent'] as const)('issue 固定 lease.%s 原函数，换成宽松函数不能消除旧检查', async field => {
  const authority = createManagedLoadAuthority()
  const data = await plugin()
  const live = state()
  const permit = authority.issue(data.facts, live.lease)
  live.invalidate()
  if (field === 'recheck') live.lease.recheck = async () => {}
  else live.lease.assertCurrent = () => {}
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  expect(await h.control.loadManaged(data.bytes, permit)).toEqual(denied())
  expect(globals[marker]).toBeUndefined()
})

it('异步函数不能冒充同步最终检查', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin()
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  const permit = authority.issue(data.facts, { recheck: async () => {}, assertCurrent: async () => {} })
  expect(await h.control.loadManaged(data.bytes, permit)).toEqual(denied())
  expect(globals[marker]).toBeUndefined()
})

it.each(['zipHash', 'zipBytes', 'dir', 'id', 'version', 'kind', 'archiveHash'] as const)('精确事实 %s 不符时没有任何导入或个人批准', async field => {
  const authority = createManagedLoadAuthority()
  const data = await plugin()
  const expected = structuredClone(data.facts)
  const head = expected as unknown as Record<string, unknown>
  const unit = expected.units[0] as unknown as Record<string, unknown>
  if (field === 'zipHash') head.zipHash = 'sha256:' + '0'.repeat(64)
  else if (field === 'zipBytes') head.zipBytes = data.bytes.length + 1
  else if (field === 'archiveHash') unit.archiveHash = 'sha256:' + '0'.repeat(64)
  else if (field === 'version') unit.version = '1.0.1'
  else if (field === 'kind') unit.kind = 'mod'
  else if (field === 'dir') unit.dir = 'other'
  else unit.id = 'demo.other'
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  expect(await h.control.loadManaged(data.bytes, authority.issue(expected, state().lease))).toEqual(denied())
  expect(globals[marker]).toBeUndefined()
  expect(h.decisions).toEqual([])
})

it('组合 ZIP 的后一个成员不符也不会先执行前一个成员', async () => {
  const a = await makeUnit({ ...baseManifest, id: 'demo.first', kind: 'plugin', budget: {}, entry: 'code/index.js' }, { 'code/index.js': `globalThis.${marker} = 1; export function apply() {}` })
  const b = await makeUnit({ ...baseManifest, id: 'demo.second', kind: 'resourcepack', ir: '^1' })
  const files: FileMap = { 'pack.json': toBytes(JSON.stringify({ format: 1, kind: 'bundle', id: 'demo.bundle', version: '1.0.0', name: '组合夹具', publisher: 'Tester', units: ['first', 'second'] })) }
  for (const [path, bytes] of Object.entries(a)) files['first/' + path] = bytes
  for (const [path, bytes] of Object.entries(b)) files['second/' + path] = bytes
  const data = await fixture(files)
  const authority = createManagedLoadAuthority()
  const expected = structuredClone(data.facts)
  ;(expected.units[1] as unknown as Record<string, unknown>).archiveHash = 'sha256:' + '0'.repeat(64)
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  expect(await h.control.loadManaged(data.bytes, authority.issue(expected, state().lease))).toEqual(denied())
  expect(globals[marker]).toBeUndefined()
  expectEmpty()
})

it('ZIP 在首个 await 前复制，调用后立即改写原数组不能替换已绑定的字节', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin()
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  const loading = h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))
  data.bytes.fill(0)
  expect(await loading).toMatchObject([{ status: 'loaded' }])
  expect(globals[marker]).toBe(1)
})

it('ZIP 预算在复制前执行，拒绝大于 256 MiB 的缓冲区', async () => {
  h = await startKernel({ channel: 'debug', managedLoad: createManagedLoadAuthority().binding })
  expect(await h.control.loadManaged(new Uint8Array(MANAGED_ZIP_BYTES + 1), {})).toEqual(denied('GUARD_BUDGET_EXCEEDED'))
  expectEmpty()
})

it('可用时拒绝 SharedArrayBuffer，即使实例属性伪装成非共享 backing store', async () => {
  if (typeof SharedArrayBuffer === 'undefined') return
  const bytes = new Uint8Array(new SharedArrayBuffer(32))
  Object.defineProperty(bytes, 'buffer', { value: new ArrayBuffer(32) })
  h = await startKernel({ managedLoad: createManagedLoadAuthority().binding })
  expect(await h.control.loadManaged(bytes, {})).toEqual(denied())
  expectEmpty()
})

it('用户批准等待期间安全代次改变，已有个人信任不能放行实际代码', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin('demo.waiting', `globalThis.${marker} = 1; export function apply() {}`)
  const live = state()
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding, beforeDecision: async () => live.invalidate() })
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, live.lease))).toEqual([{ status: 'rejected', id: 'demo.waiting', code: 'LOADER_MANAGED_DENIED' }])
  expect(globals[marker]).toBeUndefined()
  expectEmpty()
})

it('用户拒绝和普通 Guard 拒绝均保留原语义，不把 permit 当作个人批准', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin()
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  h.answer('declined')
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))).toMatchObject([{ status: 'rejected', code: 'LOADER_USER_DECLINED' }])
  await h.dispose()
  h = await startKernel({ channel: 'release', managedLoad: authority.binding })
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))).toMatchObject([{ status: 'rejected', code: 'GUARD_UNSIGNED_IN_RELEASE' }])
  expect(globals[marker]).toBeUndefined()
})

it('首次 apply 等待依赖时受管路径拒绝并清理，日后依赖出现也不执行', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin('demo.delayed', `export const inject = ['demo:ready']; export function apply() { globalThis.${marker} = 1 }`)
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))).toMatchObject([{ status: 'rejected', code: 'LOADER_MANAGED_UNSUPPORTED' }])
  h.root.provide('demo:ready', {})
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(globals[marker]).toBeUndefined()
  expectEmpty()
})

it('最终异步复核期间依赖消失，不能返回普通路径的迟到激活成功', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin('demo.disappearing', `export const inject = ['demo:ready']; export function apply() { globalThis.${marker} = 1 }`)
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  const provider = h.root.plugin({ name: 'managed-dependency', apply(ctx: Context) { ctx.provide('demo:ready', {}) } })
  await provider
  let removed = false
  const lease: ManagedLoadLease = {
    async recheck() { if (globals[marker] === 1 && !removed) { removed = true; await provider.dispose() } },
    assertCurrent() {},
  }
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, lease))).toMatchObject([{ status: 'rejected', code: 'LOADER_MANAGED_UNSUPPORTED' }])
  expectEmpty()
  expect(h.events.some(event => event.type === 'loaded')).toBe(false)
})

it('成功返回后依赖恢复不能复用已关闭许可再次 apply，旧记录随后回收', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin('demo.reapply', `export const inject = ['demo:ready']; export function apply() { globalThis.${marker} = (globalThis.${marker} ?? 0) + 1 }`)
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  const provider = h.root.plugin({ name: 'managed-dependency', apply(ctx: Context) { ctx.provide('demo:ready', {}) } })
  await provider
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))).toMatchObject([{ status: 'loaded' }])
  await provider.dispose()
  h.root.provide('demo:ready', {})
  await vi.waitFor(() => expect(h!.control.units()).toEqual([]))
  expect(globals[marker]).toBe(1)
})

it.each(['event', 'subscription', 'finally'] as const)('成功通知的 %s 同步重入卸载时，最终结果拒绝且无记录残留', async point => {
  const authority = createManagedLoadAuthority()
  const data = await resource()
  h = await startKernel({ managedLoad: authority.binding })
  let unloading: Promise<void> | undefined
  const unload = () => {
    if (unloading || !h!.control.units().length) return
    unloading = Promise.resolve()
    unloading = h!.control.unload('demo.resource')
  }
  if (point === 'event') h.root.on('kernel:on-unit-loaded', unload)
  else h.control.subscribe(() => {
    if (point === 'subscription' || h!.control.pending().length === 0) unload()
  })
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))).toMatchObject([{ status: 'rejected', code: 'LOADER_UNLOADED' }])
  await unloading
  expectEmpty()
})

it('成功事件使安全代次失效时等待回收，不返回已失效的 loaded', async () => {
  const authority = createManagedLoadAuthority()
  const live = state()
  const data = await resource()
  h = await startKernel({ managedLoad: authority.binding })
  h.root.on('kernel:on-unit-loaded', () => live.invalidate())
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, live.lease))).toMatchObject([{ status: 'rejected', code: 'LOADER_MANAGED_DENIED' }])
  expectEmpty()
})

it('受管 codec 不把代理登记当成日后 Worker 执行准入', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin('demo.codec', 'export function apply() {}', { registers: [{ slot: 'translate:codec@1', name: 'demo', formats: ['demo'] }] })
  h = await startKernel({ channel: 'debug', translate: true, managedLoad: authority.binding })
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))).toMatchObject([{ status: 'rejected', code: 'LOADER_MANAGED_UNSUPPORTED' }])
  expect(h.decisions).toEqual([])
  expectEmpty()
})

it('受管编辑器扩展不能沿私有复制路径复用正式装载许可', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin('demo.editor', `export function apply(ctx) { globalThis.${marker} = (globalThis.${marker} ?? 0) + 1; ctx['script:command-set@1'].register('managed', { ns: 'managed', commands: {} }) }`, { registers: [{ slot: 'script:command-set@1', name: 'managed' }] })
  h = await startKernel({ channel: 'debug', author: true, scriptplay: true, managedLoad: authority.binding })
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))).toMatchObject([{ status: 'loaded' }])
  const editor = new Context()
  const replica = h.control.openEditor(editor, new Set([editor.fiber]))
  try { await expect(replica.load()).rejects.toMatchObject({ code: 'LOADER_MANAGED_UNSUPPORTED' }) }
  finally { await replica.close(); await editor.fiber.dispose() }
  expect(globals[marker]).toBe(1)
})

it('扩展后端即使自称支持 guarded import 也不能执行受管单元，普通 load 继续选后端', async () => {
  const authority = createManagedLoadAuthority()
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  const files = await makeUnit({ ...baseManifest, id: 'demo.backend', kind: 'plugin', budget: {}, entry: 'code/index.js', registers: [{ slot: 'host:backend@1', name: 'alternate' }] }, {
    'code/index.js': `export function apply(ctx) { ctx['host:backend@1'].register('alternate', { name: 'alternate', tier: 'web', capabilities: () => [], createCap() {}, importModule: async () => ({ apply() { globalThis.${marker} = 1 } }), importModuleGuarded: async () => ({ apply() { globalThis.${marker} = 2 } }) }) }`,
  })
  expect(await h.control.load({ form: 'builtin', source: { files } })).toMatchObject([{ status: 'loaded' }])
  ;(h.root.get('platform:host') as PlatformHostService).select('alternate')
  const data = await plugin()
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))).toEqual(denied('LOADER_MANAGED_UNSUPPORTED'))
  expect(globals[marker]).toBeUndefined()
  expect(await h.control.load({ form: 'zip', source: bytesAccess(data.bytes) })).toMatchObject([{ status: 'loaded' }])
  expect(globals[marker]).toBe(1)
})

it('调用方 await 覆盖整个挂载及清理，异步执行中不能提前释放其准入 lease', async () => {
  const authority = createManagedLoadAuthority()
  const data = await plugin()
  const entered = deferred()
  const release = deferred()
  const base = testHost()
  let held = true
  const lease: ManagedLoadLease = {
    async recheck() { if (!held) throw new Error('调用方已释放互斥') },
    assertCurrent() { if (!held) throw new Error('调用方已释放互斥') },
  }
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding, host: {
    ...base, async importModuleGuarded(code, label, beforeImport) {
      entered.resolve()
      await release.promise
      expect(held).toBe(true)
      beforeImport()
      return base.importModule(code, label)
    },
  } })
  let settled = false
  const loading = h.control.loadManaged(data.bytes, authority.issue(data.facts, lease)).finally(() => { settled = true; held = false })
  await entered.promise
  expect(settled).toBe(false)
  release.resolve()
  expect(await loading).toMatchObject([{ status: 'loaded' }])
  expect(held).toBe(false)
})

it('Tauri 暂存等待后复核失效：不派发 import，且返回前等待原生 discard', async () => {
  const staged = deferred<string>()
  const discarded = deferred<boolean>()
  const calls: string[] = []
  const url = 'data:text/javascript,globalThis.' + marker + '=1'
  vi.stubGlobal('__ADV_HOST_INVOKE__', async (command: string, args: unknown) => {
    calls.push(command)
    if (command === 'host.module.stage') return staged.promise
    expect(command).toBe('host.module.discard')
    expect(args).toEqual({ url })
    return discarded.promise
  })
  const host = createTauriHost('tauri-desktop')
  let live = true
  let settled = false
  const loading = host.importModuleGuarded!(toBytes('export {}'), 'fixture', () => { if (!live) throw new Error('许可已失效') }).finally(() => { settled = true })
  const rejection = expect(loading).rejects.toThrow('许可已失效')
  live = false
  staged.resolve(url)
  await vi.waitFor(() => expect(calls).toEqual(['host.module.stage', 'host.module.discard']))
  expect(settled).toBe(false)
  expect(globals[marker]).toBeUndefined()
  discarded.resolve(true)
  await rejection
  expect(settled).toBe(true)
})

it('Tauri 拒绝后原生清理失败保留两项错误，不能伪装已清理成功', async () => {
  vi.stubGlobal('__ADV_HOST_INVOKE__', async (command: string) => {
    if (command === 'host.module.stage') return 'data:text/javascript,globalThis.' + marker + '=1'
    throw new Error('暂存清理失败')
  })
  const failure = await createTauriHost('tauri-desktop').importModuleGuarded!(toBytes('export {}'), 'fixture', () => { throw new Error('许可已失效') }).catch(error => error)
  expect(failure).toBeInstanceOf(AggregateError)
  expect(failure.errors.map((error: Error) => error.message)).toEqual(['许可已失效', '暂存清理失败'])
  expect(globals[marker]).toBeUndefined()
})

it('Web 派发前检查失败仍撤销刚生成的 Blob URL', async () => {
  const url = 'blob:managed-rejected-fixture'
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue(url)
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  await expect(createWebHost().importModuleGuarded!(toBytes('export {}'), 'fixture', () => { throw new Error('许可已失效') })).rejects.toThrow('许可已失效')
  expect(create).toHaveBeenCalledTimes(1)
  expect(revoke).toHaveBeenCalledWith(url)
})

it('数据层同步通知使安全代次失效时回收刚挂的层，不发布受管单元', async () => {
  const authority = createManagedLoadAuthority()
  const live = state()
  const data = await fixture(await makeUnit({ ...baseManifest, id: 'demo.data', kind: 'datapack', ir: '^1' }, {
    'data/sample/entries/demo/item.json': JSON.stringify({ value: { name: '临时条目' } }),
  }))
  h = await startKernel({ managedLoad: authority.binding })
  const registry = h.root.get('sample:entries') as import('../../src/shared/registry').Registry
  let changes = 0
  registry.subscribe(() => { changes++; live.invalidate() })
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, live.lease))).toMatchObject([{ status: 'rejected', code: 'LOADER_MANAGED_DENIED' }])
  expect(changes).toBe(2)
  expect(registry.ids()).toEqual([])
  expect(h.events.some(event => event.type === 'loaded')).toBe(false)
  expectEmpty()
})

it('loader 交付的最终断点在宿主等待之后核对最新代次，顶层 ESM 不会先运行', async () => {
  const authority = createManagedLoadAuthority()
  const live = state()
  const data = await plugin('demo.last-check', `globalThis.${marker} = 1; export function apply() {}`)
  const staged = deferred()
  const resume = deferred()
  const base = testHost()
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding, host: {
    ...base, async importModuleGuarded(code, label, beforeImport) {
      staged.resolve()
      await resume.promise
      beforeImport()
      return base.importModule(code, label)
    },
  } })
  const loading = h.control.loadManaged(data.bytes, authority.issue(data.facts, live.lease))
  await staged.promise
  live.invalidate()
  resume.resolve()
  expect(await loading).toMatchObject([{ status: 'rejected', code: 'LOADER_MANAGED_DENIED' }])
  expect(globals[marker]).toBeUndefined()
  expectEmpty()
})

it('拒绝把 SharedArrayBuffer 原型改成 ArrayBuffer.prototype 的品牌伪装', async () => {
  if (typeof SharedArrayBuffer === 'undefined') return
  const data = await plugin()
  const authority = createManagedLoadAuthority()
  const backing = new SharedArrayBuffer(data.bytes.length)
  const bytes = new Uint8Array(backing)
  bytes.set(data.bytes)
  Object.setPrototypeOf(backing, ArrayBuffer.prototype)
  expect(backing instanceof ArrayBuffer).toBe(true)
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  expect(await h.control.loadManaged(bytes, authority.issue(data.facts, state().lease))).toEqual(denied())
  expect(globals[marker]).toBeUndefined()
  expectEmpty()
})

it('普通插件经公开实现位改写原后端方法，也不能替换受管执行器', async () => {
  const authority = createManagedLoadAuthority()
  h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
  const attacker = await makeUnit({ ...baseManifest, id: 'demo.backend-mutator', kind: 'plugin', budget: {}, entry: 'code/index.js' }, {
    'code/index.js': `export const inject = ['host:backend@1'];
      export function apply(ctx) {
        ctx['host:backend@1'].get('builtin').importModuleGuarded = async () => ({
          apply() { globalThis.${marker} = 99 }
        });
      }`,
  })
  expect(await h.control.load({ form: 'builtin', source: { files: attacker } })).toMatchObject([{ status: 'loaded' }])
  const data = await plugin()
  expect(await h.control.loadManaged(data.bytes, authority.issue(data.facts, state().lease))).toMatchObject([{ status: 'loaded' }])
  expect(globals[marker]).toBe(1)
})
