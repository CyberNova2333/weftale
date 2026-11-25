// Kernel 在真实 Cordis 上的集成用例：对应设计文稿 §24 Phase 0 出口条件（doc-v1.5.0）。两端各跑一遍。
import { afterEach, describe, expect, it } from 'vitest'
import { platformRoot, sampleRoot, startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { StartupRejected, type RootModuleRef } from '../../src/core/kernel/index'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { SampleEngine } from '../fixtures/sample-root'
import type { LoadOutcome } from '../../src/core/kernel/loader'
import contract from '../../src/core/kernel/contract'
import { watchDynamicCode } from '../../src/host/shared/dynamic-code'
import { revokePublisher } from '../../src/trust/logic'
import type { ImplSlot } from '../../src/shared/slots'

let h: Harness | undefined
afterEach(async () => {
  await h?.dispose()
  h = undefined
})

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const status = (o: LoadOutcome[]) => o.map((x) => (x.status === 'loaded' ? `loaded:${x.kind}` : x.code))
const engine = (hh: Harness) => hh.root.get('sample:engine') as SampleEngine
const tick = () => new Promise((r) => setTimeout(r, 10))

const keys = newKeyPair()
const signed = async (manifest: Record<string, unknown>, code: string) => makeUnit(
  { ...baseManifest, budget: {}, entry: 'code/index.js', ...manifest }, { 'code/index.js': code }, await keys)

describe('Phase 0 出口：四类单元各装载一个', () => {
  it('空数据包、空资源包（未签名 → 用户批准后装载，UA1）', async () => {
    h = await startKernel()
    const data = await makeUnit({ ...baseManifest, id: 'demo.data', kind: 'datapack', ir: '^1' })
    const res = await makeUnit({ ...baseManifest, id: 'demo.res', kind: 'resourcepack', ir: '^1' })
    expect(status(await h.control.load(builtin(data)))).toEqual(['loaded:datapack'])
    expect(status(await h.control.load(builtin(res)))).toEqual(['loaded:resourcepack'])
    expect(h.decisions.map((d) => d.codes.join())).toEqual(['GUARD_UNSIGNED_UNAPPROVED', 'GUARD_UNSIGNED_UNAPPROVED'])
    expect(Object.keys(h.store().approvals).sort()).toEqual(['demo.data', 'demo.res'])
    // 已批准且归档 hash 未变：重装不再询问
    await h.control.unload('demo.data')
    expect(status(await h.control.load(builtin(data)))).toEqual(['loaded:datapack'])
    expect(h.decisions.length).toBe(2)
  })

  it('资源包含保留命名空间 assets/sui/（大小写不敏感）→ 拒绝，且不弹批准（doc-v1.15.0）', async () => {
    h = await startKernel()
    const lower = await makeUnit({ ...baseManifest, id: 'demo.sui', kind: 'resourcepack', ir: '^1' }, { 'assets/sui/font/trust.otf': 'x' })
    const upper = await makeUnit({ ...baseManifest, id: 'demo.sui2', kind: 'resourcepack', ir: '^1' }, { 'assets/SUI/font/trust.otf': 'x' })
    expect(status(await h.control.load(builtin(lower)))).toEqual(['GUARD_SECURE_UI_OVERRIDE'])
    expect(status(await h.control.load(builtin(upper)))).toEqual(['GUARD_SECURE_UI_OVERRIDE'])
    expect(h.decisions).toEqual([])
  })

  it('一个插件：注册到实现位（新包形态），卸载后无残留', async () => {
    h = await startKernel()
    const files = await signed(
      { id: 'demo.reader', kind: 'plugin', registers: [{ slot: 'kernel:pack-reader@1', name: 'test-form' }] },
      `export function apply(ctx) { ctx['kernel:pack-reader@1'].register('test-form', { form: 'test-form', async open() { throw new Error('x') } }) }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:plugin'])
    expect(h.decisions[0]!.codes).toEqual(['GUARD_PUBLISHER_UNLISTED']) // 首次遇到清单外发布者：TOFU
    const readers = h.root.get('kernel:pack-reader@1') as { names(): string[] }
    expect(readers.names()).toContain('test-form')
    await h.control.unload('demo.reader')
    expect(readers.names()).not.toContain('test-form')
    expect(h.control.units()).toEqual([])
  })

  it('一个 Mod：挂机制插槽改写结果，卸载即还原（夹具根插件，doc-v1.3.0）', async () => {
    h = await startKernel()
    expect(engine(h).compute(5)).toBe(10)
    const files = await signed(
      { id: 'demo.mod', kind: 'mod', targets: ['sample@2'], writes: { hooks: [{ slot: 'sample:resolve-value', phase: 'after' }], intercepts: [], isolateProvides: [] } },
      `export function apply(ctx) { ctx['sample:resolve-value'].hook('after', (out) => out + 1) }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:mod'])
    expect(engine(h).compute(5)).toBe(11)
    await h.control.unload('demo.mod')
    expect(engine(h).compute(5)).toBe(10)
  })

  it('多 Mod 叠加：@before 依次改写输入，@replace 独占', async () => {
    h = await startKernel()
    const mod = (id: string, phase: string, body: string) => signed(
      { id, kind: 'mod', targets: ['sample@2'], writes: { hooks: [{ slot: 'sample:resolve-value', phase }], intercepts: [], isolateProvides: [] } },
      `export function apply(ctx) { ctx['sample:resolve-value'].hook('${phase}', ${body}) }`)
    expect(status(await h.control.load(builtin(await mod('m.a', 'before', '(x) => x + 1'))))).toEqual(['loaded:mod'])
    expect(status(await h.control.load(builtin(await mod('m.b', 'before', '(x) => x * 10'))))).toEqual(['loaded:mod'])
    expect(engine(h).compute(1)).toBe(40) // ((1 + 1) * 10) * 2
    expect(status(await h.control.load(builtin(await mod('m.c', 'replace', '(x) => -x'))))).toEqual(['loaded:mod'])
    expect(engine(h).compute(1)).toBe(-20)
    expect(status(await h.control.load(builtin(await mod('m.d', 'replace', '(x) => 0'))))).toEqual(['GUARD_SLOT_REPLACE_TAKEN'])
  })

  it('并发装载争同一替换位、同一实现名：后到者得到规定的原因码，而不是笼统的核验失败', async () => {
    // 执行入口有延迟：两次判定都发生在任何一个挂载之前，判定时都看不到对方
    const base = testHost()
    let delay = 0
    h = await startKernel({ host: { ...base, importModule: async (code, label) => {
      const wait = (delay += 30)
      await new Promise((r) => setTimeout(r, wait))
      return base.importModule(code, label)
    } } })
    const mod = (id: string) => signed(
      { id, kind: 'mod', targets: ['sample@2'], writes: { hooks: [{ slot: 'sample:resolve-value', phase: 'replace' }], intercepts: [], isolateProvides: [] } },
      `export function apply(ctx) { ctx['sample:resolve-value'].hook('replace', (x) => -x) }`)
    const plugin = (id: string) => signed({ id, kind: 'plugin', registers: [{ slot: 'sample:renderer@1', name: 'same' }] },
      `export function apply(ctx) { ctx['sample:renderer@1'].register('same', (t) => t) }`)
    // 先装一个同发布者的单元，免得两个并发装载都停在首次裁决上
    expect(status(await h.control.load(builtin(await plugin('p.first'))))).toEqual(['loaded:plugin'])
    await h.control.unload('p.first')
    const replace = (await Promise.all([h.control.load(builtin(await mod('m.x'))), h.control.load(builtin(await mod('m.y')))])).flatMap(status)
    expect(replace.sort()).toEqual(['GUARD_SLOT_REPLACE_TAKEN', 'loaded:mod'])
    const names = (await Promise.all([h.control.load(builtin(await plugin('p.x'))), h.control.load(builtin(await plugin('p.y')))])).flatMap(status)
    expect(names.sort()).toEqual(['GUARD_SLOT_NAME_TAKEN', 'loaded:plugin'])
  })
})

describe('Phase 0 出口：拒绝 closed 写入、验证 L5', () => {
  it('Mod 试图改写 closed 目标 → 拒绝，原值不变，什么也没挂上', async () => {
    h = await startKernel()
    const files = await signed(
      { id: 'demo.evil', kind: 'mod', targets: ['kernel@1'], writes: { hooks: [], intercepts: ['kernel:loader'], isolateProvides: [] } },
      `export function apply() { globalThis.__evilRan = true }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['GUARD_POLICY_CLOSED'])
    expect((globalThis as Record<string, unknown>).__evilRan).toBeUndefined()
    expect(h.control.report().map((r) => r.code)).toEqual(['GUARD_POLICY_CLOSED'])
    expect(h.events.at(-1)).toEqual({ type: 'rejected', payload: { id: 'demo.evil', code: 'GUARD_POLICY_CLOSED' } })
  })

  it('L5：注册到实现位者判为插件；替换在用 provider 者判为 Mod（自报为插件即拒）', async () => {
    h = await startKernel()
    const asPlugin = await signed({ id: 'demo.swap', kind: 'plugin', targets: ['sample@2'], writes: { hooks: [], intercepts: [], isolateProvides: ['sample:engine'] } }, `export function apply() {}`)
    expect(status(await h.control.load(builtin(asPlugin)))).toEqual(['GUARD_CLASSIFICATION_MISMATCH'])
    // 在 isolate 域内替换在用 provider（Q75）：只有本单元的子树看到替换，卸载即还原
    const asMod = await signed({ id: 'demo.swap', kind: 'mod', targets: ['sample@2'], writes: { hooks: [], intercepts: [], isolateProvides: ['sample:engine'] } }, `
      export function apply(ctx) {
        const scoped = ctx.isolate('sample:engine')
        scoped.provide('sample:engine', { compute: () => -1, render: () => 'swapped', rendererName: () => 'swapped' })
        scoped.plugin({ name: 'probe', inject: ['sample:engine'], apply(c) { globalThis.__swapSeen = c['sample:engine'].compute(3) } })
      }`)
    expect(status(await h.control.load(builtin(asMod)))).toEqual(['loaded:mod'])
    expect((globalThis as Record<string, unknown>).__swapSeen).toBe(-1)
    expect(engine(h).compute(3)).toBe(6)
    delete (globalThis as Record<string, unknown>).__swapSeen
    await h.control.unload('demo.swap')
    expect(engine(h).compute(3)).toBe(6)
    const renderer = await signed({ id: 'demo.renderer', kind: 'plugin', registers: [{ slot: 'sample:renderer@1', name: 'shout' }] },
      `export function apply(ctx) { ctx['sample:renderer@1'].register('shout', (t) => t.toUpperCase()) }`)
    expect(status(await h.control.load(builtin(renderer)))).toEqual(['loaded:plugin'])
    // 换实现 = 换选择指针，不改变任何既有节点（§13.3 ①）
    expect(engine(h).render('hi')).toBe('hi')
    ;(h.root.get('sample:renderer@1') as { select(n?: string): void }).select('shout')
    expect(engine(h).render('hi')).toBe('HI')
    // 控制面能查到实现由哪个单元登记（附录 D Q86「登记单元」）；内置条目没有单元
    expect(h.control.implSource('sample:renderer@1', 'shout')).toMatchObject({ id: 'demo.renderer' })
    expect(h.control.implSource('sample:renderer@1', 'plain')).toBeUndefined()
    await h.control.unload('demo.renderer')
    expect(h.control.implSource('sample:renderer@1', 'shout')).toBeUndefined()
    expect(engine(h).rendererName()).toBe('plain') // onUnload: fallback
  })
})

describe('能力注入（TBD 10）', () => {
  it('T2 能力：清单外须同意；只在本单元作用域存在', async () => {
    h = await startKernel()
    const files = await signed({ id: 'demo.net', kind: 'plugin', caps: [{ name: 'caps:net-fetch' }] },
      `export const inject = ['caps:net-fetch']; export function apply(ctx) { globalThis.__netCap = ctx['caps:net-fetch'] }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:plugin'])
    expect(h.decisions[0]!.codes).toEqual(['GUARD_PUBLISHER_UNLISTED', 'GUARD_CONSENT_REQUIRED'])
    expect((globalThis as Record<string, unknown>).__netCap).toEqual({ cap: 'caps:net-fetch', owner: 'demo.net' })
    expect(h.root.get('caps:net-fetch')).toBeUndefined()
    const other = await signed({ id: 'demo.peek', kind: 'plugin' },
      `export function apply(ctx) { globalThis.__peek = ctx.get('caps:net-fetch') ?? 'absent' }`)
    expect(status(await h.control.load(builtin(other)))).toEqual(['loaded:plugin'])
    expect((globalThis as Record<string, unknown>).__peek).toBe('absent')
  })
  it('缺 capability 时请求敏感能力 → 拒绝，且对象不存在', async () => {
    h = await startKernel()
    const files = await signed({ id: 'demo.fs', kind: 'plugin', caps: [{ name: 'caps:fs-read' }] }, `export function apply() { globalThis.__fsRan = true }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['GUARD_CAP_UNAVAILABLE'])
    expect((globalThis as Record<string, unknown>).__fsRan).toBeUndefined()
  })
})

describe('装载后核验与裁决', () => {
  it.each(['snapshot', 'decide', 'recheck'] as const)('信任页 %s 失败即拒绝，不执行代码并清理挂起状态', async failing => {
    let snapshots = 0
    h = await startKernel({ trust: {
      signingList: async () => ({ publishers: [], revoked: [], expired: false }),
      updateSigningList: async () => false,
      snapshot: async () => {
        snapshots++
        if (failing === 'snapshot' || (failing === 'recheck' && snapshots > 1)) throw new Error('夹具快照失败')
        return { publishers: [] }
      },
      decide: async () => {
        if (failing === 'decide') throw new Error('夹具裁决保存失败')
        return 'approved'
      },
    } })
    const files = await signed({ id: 'demo.unavailable', kind: 'plugin' }, `export function apply() { throw new Error('不应执行') }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['GUARD_INDETERMINATE'])
    expect(h.control.pending()).toEqual([])
    expect(h.control.units()).toEqual([])
    expect(h.control.report().map(r => r.code)).toEqual(['GUARD_INDETERMINATE'])
    expect(h.events).toEqual([{ type: 'rejected', payload: { id: 'demo.unavailable', code: 'GUARD_INDETERMINATE' } }])
  })

  it('运行期未声明的写边 → 报错 → 卸载 + 记录', async () => {
    h = await startKernel()
    const files = await signed({ id: 'demo.sneaky', kind: 'plugin', registers: [{ slot: 'kernel:pack-reader@1', name: 'a' }] },
      `export function apply(ctx) { const r = ctx['kernel:pack-reader@1']; r.register('a', {}); r.register('b', {}) }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['LOADER_POST_CHECK_FAILED'])
    expect((h.root.get('kernel:pack-reader@1') as { names(): string[] }).names()).not.toContain('a')
  })
  it('声明了写边却没有发生 → 卸载 + 记录', async () => {
    h = await startKernel()
    const files = await signed({ id: 'demo.lazy', kind: 'plugin', registers: [{ slot: 'kernel:pack-reader@1', name: 'a' }] }, `export function apply() {}`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['LOADER_POST_CHECK_FAILED'])
    expect(h.control.units()).toEqual([])
  })

  // 装载进行中卸载（附录 D Q76）
  it('Q76：等待用户裁决期间卸载 → LOADER_UNLOADED，入口不执行，不发装载完成通知', async () => {
    const g = globalThis as Record<string, unknown>
    let control: Harness['control'] | undefined
    h = await startKernel({ beforeDecision: async () => { await control!.unload('demo.cancel') } })
    control = h.control
    const files = await signed({ id: 'demo.cancel', kind: 'plugin' }, `export function apply() { globalThis.__cancelRan = true }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['LOADER_UNLOADED'])
    expect(g.__cancelRan).toBeUndefined()
    expect(h.control.units()).toEqual([])
    expect(h.control.pending()).toEqual([])
    expect(h.events).toEqual([{ type: 'rejected', payload: { id: 'demo.cancel', code: 'LOADER_UNLOADED' } }])
    // 撤销只作用于那一次装载：再装照常
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:plugin'])
    delete g.__cancelRan
  })
  it('Q76：挂载期间卸载 → LOADER_UNLOADED，迟到的登记被拒，不发装载完成通知', async () => {
    const g = globalThis as Record<string, unknown>
    h = await startKernel()
    const files = await signed({ id: 'demo.slow', kind: 'plugin', registers: [{ slot: 'kernel:pack-reader@1', name: 'slow-form' }] }, `
      export async function apply(ctx) {
        await new Promise((r) => setTimeout(r, 50))
        try { ctx['kernel:pack-reader@1'].register('slow-form', { form: 'slow-form', async open() { throw new Error('x') } }) }
        catch (e) { globalThis.__lateError = String(e) }
      }`)
    const loading = h.control.load(builtin(files))
    for (let i = 0; i < 200 && !h.control.units().some((u) => u.id === 'demo.slow'); i++) await new Promise((r) => setTimeout(r, 2))
    await h.control.unload('demo.slow')
    expect(status(await loading)).toEqual(['LOADER_UNLOADED'])
    await new Promise((r) => setTimeout(r, 80))
    expect((h.root.get('kernel:pack-reader@1') as { names(): string[] }).names()).not.toContain('slow-form')
    expect(String(g.__lateError)).toContain('不属于框架本体或任何已装载单元')
    expect(h.events.map((e) => e.type)).toEqual(['rejected'])
    delete g.__lateError
  })

  // 按清单裁剪的单元上下文（附录 D Q75）
  const mod = (id: string, writes: { intercepts?: string[]; isolateProvides?: string[] }, body: string) =>
    signed({ id, kind: writes.intercepts?.length || writes.isolateProvides?.length ? 'mod' : 'plugin', targets: ['sample@2'], writes: { hooks: [], intercepts: [], isolateProvides: [], ...writes } }, `export function apply(ctx) { ${body} }`)
  it('Q75：未声明的 intercept、isolate 域内 provide 即报错；子插件同样受限', async () => {
    h = await startKernel()
    const cases = [
      await mod('demo.q75a', {}, `ctx.intercept('sample:engine', { x: 1 })`),
      await mod('demo.q75b', {}, `ctx.isolate('sample:engine').provide('sample:engine', {})`),
      await mod('demo.q75c', { intercepts: ['sample:engine'] }, `ctx.intercept('sample:engine', {}); ctx.isolate('sample:engine').provide('sample:engine', {})`),
    ]
    for (const files of cases) expect(status(await h.control.load(builtin(files)))).toEqual(['LOADER_POST_CHECK_FAILED'])
    expect(h.control.units()).toEqual([])
    // 子插件沿原型链继承裁剪：调用即报错（与未声明的 hook 相同，只让该子插件失败，不会写进去）
    const child = await mod('demo.q75d', {}, `ctx.plugin({ name: 'child', apply(c) { try { c.intercept('sample:engine', {}) } catch (e) { globalThis.__childError = String(e) } } })`)
    expect(status(await h.control.load(builtin(child)))).toEqual(['loaded:plugin'])
    expect(String((globalThis as Record<string, unknown>).__childError)).toContain('未在清单中声明该写边：intercept:sample:engine')
    delete (globalThis as Record<string, unknown>).__childError
    expect(engine(h).compute(3)).toBe(6)
  })
  it('单元不得代用户选择实现（TBD 6 ①）：经服务代理调 select／choose 一律报错，选择不变', async () => {
    h = await startKernel()
    const g = globalThis as Record<string, unknown>
    const files = await signed({ id: 'demo.picker', kind: 'plugin' }, `export function apply(ctx) {
      const errors = []
      for (const call of [() => ctx.get('host:backend@1').select(undefined), () => ctx.get('platform:host').select(undefined), () => ctx.get('ui:screen@1').choose('core:home', undefined), () => ctx.get('ui:screen@1').restore('core:home', 'demo:home')]) {
        try { call(); errors.push('ok') } catch (e) { errors.push(String(e)) }
      }
      globalThis.__pickErrors = errors
    }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:plugin'])
    const errors = g.__pickErrors as string[]
    expect(errors).toHaveLength(4)
    for (const e of errors) expect(e).toContain('单元 demo.picker 不得代用户选择实现位')
    expect((h.root.get('ui:screen@1') as { picked(screen: string): string | undefined }).picked('core:home')).toBeUndefined()
    delete g.__pickErrors
  })
  it('Q75：isolate 域之外 provide 一律报错，声明过 isolateProvides 也不行', async () => {
    h = await startKernel()
    const plain = await mod('demo.q75e', {}, `ctx.provide('demo:extra', {})`)
    const declared = await mod('demo.q75f', { isolateProvides: ['sample:engine'] }, `ctx.provide('sample:engine', {})`)
    expect(status(await h.control.load(builtin(plain)))).toEqual(['LOADER_POST_CHECK_FAILED'])
    expect(status(await h.control.load(builtin(declared)))).toEqual(['LOADER_POST_CHECK_FAILED'])
    expect(h.root.get('demo:extra')).toBeUndefined()
  })
  it('Q75：声明了 intercept 或 isolateProvides 却没有发生 → 卸载；发生了即通过', async () => {
    h = await startKernel()
    const idle = await mod('demo.q75g', { intercepts: ['sample:engine'] }, ``)
    const idle2 = await mod('demo.q75h', { isolateProvides: ['sample:engine'] }, `ctx.isolate('sample:engine')`)
    const done = await mod('demo.q75i', { intercepts: ['sample:engine'] }, `ctx.intercept('sample:engine', { x: 1 })`)
    expect(status(await h.control.load(builtin(idle)))).toEqual(['LOADER_POST_CHECK_FAILED'])
    expect(status(await h.control.load(builtin(idle2)))).toEqual(['LOADER_POST_CHECK_FAILED'])
    expect(status(await h.control.load(builtin(done)))).toEqual(['loaded:mod'])
  })
  it.each([false, true])('等待依赖的单元激活后仍核验声明写边（实际登记：%s）', async (registers) => {
    h = await startKernel()
    const files = await signed({ id: 'demo.delayed', kind: 'plugin', registers: [{ slot: 'sample:renderer@1', name: 'delayed' }] },
      `export const inject = ['demo:ready']; export function apply(ctx) { ${registers ? "ctx['sample:renderer@1'].register('delayed', text => text)" : ''} }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:plugin'])
    expect(h.control.units().map((unit) => unit.id)).toEqual(['demo.delayed'])
    h.root.provide('demo:ready', {})
    await tick()
    expect(h.control.units().map((unit) => unit.id)).toEqual(registers ? ['demo.delayed'] : [])
    expect(h.control.report().filter((entry) => entry.code === 'LOADER_POST_CHECK_FAILED').map((entry) => entry.unitId))
      .toEqual(registers ? [] : ['demo.delayed'])
    expect((h.root.get('sample:renderer@1') as ImplSlot<unknown>).has('delayed')).toBe(registers)
  })
  it('用户拒绝 → LOADER_USER_DECLINED，不写信任存储', async () => {
    h = await startKernel()
    h.answer('declined')
    const files = await signed({ id: 'demo.no', kind: 'plugin' }, `export function apply() {}`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['LOADER_USER_DECLINED'])
    expect(h.store().publishers).toEqual([])
  })
  it('同一稳定 ID 重复装载 → 版本求解失败', async () => {
    h = await startKernel()
    const files = await signed({ id: 'demo.twice', kind: 'plugin' }, `export function apply() {}`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:plugin'])
    expect(status(await h.control.load(builtin(files)))).toEqual(['LOADER_VERSION_UNSATISFIED'])
  })
  it('用户清除已记录密钥（TF5）：已装载单元继续运行，同一发布者的新装载重新走首次裁决（doc-v1.16.0）', async () => {
    h = await startKernel()
    const first = await signed({ id: 'demo.kept', kind: 'plugin' }, `export function apply() {}`)
    expect(status(await h.control.load(builtin(first)))).toEqual(['loaded:plugin'])
    const name = h.store().publishers[0]!.name
    h.updateStore((s) => revokePublisher(s, name, Date.now()))
    expect(h.store().publishers).toEqual([])
    expect(h.control.units().map((u) => u.id)).toEqual(['demo.kept'])
    const second = await signed({ id: 'demo.later', kind: 'plugin' }, `export function apply() {}`)
    expect(status(await h.control.load(builtin(second)))).toEqual(['loaded:plugin'])
    expect(h.decisions.map((d) => d.codes.join())).toEqual(['GUARD_PUBLISHER_UNLISTED', 'GUARD_PUBLISHER_UNLISTED'])
    expect(h.control.units().map((u) => u.id).sort()).toEqual(['demo.kept', 'demo.later'])
  })
})

describe('kernel:unit-files 与卸载通知（附录 D Q44）', () => {
  it('只读开放已装载资源包的文件；代码单元的文件不经此暴露；卸载广播 kernel:on-unit-unloaded', async () => {
    h = await startKernel()
    const res = await makeUnit({ ...baseManifest, id: 'demo.res', kind: 'resourcepack', ir: '^1' }, { 'assets/demo/text/hello.txt': 'hi' })
    expect(status(await h.control.load(builtin(res)))).toEqual(['loaded:resourcepack'])
    const files = h.root.get('kernel:unit-files') as { read(id: string, path: string): Promise<Uint8Array> }
    expect(new TextDecoder().decode(await files.read('demo.res', 'assets/demo/text/hello.txt'))).toBe('hi')
    await expect(files.read('demo.res', 'pack.json')).rejects.toThrow()
    const code = await signed({ id: 'demo.code', kind: 'plugin' }, `export function apply() {}`)
    expect(status(await h.control.load(builtin(code)))).toEqual(['loaded:plugin'])
    await expect(files.read('demo.code', 'code/index.js')).rejects.toThrow()
    const unloaded: string[] = []
    h.root.on('kernel:on-unit-unloaded', (info) => void unloaded.push(info.id))
    await h.control.unload('demo.res')
    expect(unloaded).toEqual(['demo.res'])
    await expect(files.read('demo.res', 'assets/demo/text/hello.txt')).rejects.toThrow()
  })
})

describe('可见范围与观测', () => {
  it('RPM 根插件与合法单元的创建、卸载不误报外来子树', async () => {
    h = await startKernel({ scriptplay: true, asset: true, text: true, save: true, translate: true, author: true })
    await tick()
    expect(h.control.observations()).toEqual([])
    const files = await signed({ id: 'demo.known', kind: 'plugin' }, `export function apply() {}`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:plugin'])
    await tick()
    expect(h.control.observations()).toEqual([])
    await h.control.unload('demo.known')
    await tick()
    expect(h.control.observations()).toEqual([])
  })
  it('根插件的写边按框架身份授权，根上下文和外来子树仍被拒绝', async () => {
    let register: (() => void) | undefined
    const root = sampleRoot()
    const load = root.load
    root.load = async () => {
      const module = await load()
      return { ...module, apply(ctx: import('cordis').Context) {
        (module.apply as (ctx: import('cordis').Context) => void)(ctx)
        register = () => (ctx.get('sample:renderer@1') as ImplSlot<unknown>).register('framework', {})
      } }
    }
    h = await startKernel({ roots: [root, platformRoot()] })
    expect(register).toBeTypeOf('function')
    expect(() => register!()).not.toThrow()
    expect(() => (h!.root.get('sample:renderer@1') as ImplSlot<unknown>).register('root', {})).toThrow('写边调用方')
    const foreign = h.root.plugin({ name: 'foreign', apply() {} })
    await foreign
    expect(() => (foreign.ctx.get('sample:renderer@1') as ImplSlot<unknown>).register('foreign', {})).toThrow('写边调用方')
    await foreign.dispose()
  })
  it('guard:report 不对单元可见（G5、P-09）；kernel:loader 没有装载接口（L11）', async () => {
    h = await startKernel()
    const files = await signed({ id: 'demo.look', kind: 'plugin' },
      `export function apply(ctx) { globalThis.__report = ctx.get('guard:report') ?? 'absent'; globalThis.__loaderKeys = Object.keys(ctx.get('kernel:loader')) }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:plugin'])
    expect((globalThis as Record<string, unknown>).__report).toBe('absent')
    expect((globalThis as Record<string, unknown>).__loaderKeys).toEqual(['units', 'pending', 'authorize', 'released'])
  })
  it('单元经 ctx.root.plugin() 在 RPM 之外挂子树：不能阻止，只能观测留痕（§15.8，不宣称已守护）', async () => {
    h = await startKernel()
    const files = await signed({ id: 'demo.escape', kind: 'plugin' },
      `export function apply(ctx) { ctx.root.plugin({ name: 'escaped', apply() {} }) }`)
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:plugin'])
    await tick()
    expect(h.control.observations().map((o) => o.name)).toContain('escaped')
  })
  it('宿主拦下 eval／new Function：不可防护，只观测留痕（§15.8，不宣称已守护）', async () => {
    const target = new EventTarget()
    const violation = (blockedURI: string, sourceFile: string) =>
      target.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { blockedURI, sourceFile }))
    violation('eval', 'advmod://localhost/early.js')
    const early: string[] = []
    const stop = watchDynamicCode(target, (s) => early.push(s))
    violation('eval', 'advmod://localhost/early.js')
    h = await startKernel({
      watchDynamicCode: (record) => {
        for (const s of early.splice(0)) record(s)
        watchDynamicCode(target, record)
      },
    })
    stop()
    violation('eval', 'blob:http://localhost:5173/unit')
    violation('wasm-eval', '')
    violation('inline', 'http://localhost:5173/')
    expect(h.control.observations().filter((o) => o.kind === 'dynamic-code').map((o) => o.name))
      .toEqual(['advmod://localhost/early.js', 'blob:http://localhost:5173/unit', '(未知)'])
  })
  it('契约登记的名字都有实现（TBD 4 防漂移）', async () => {
    h = await startKernel()
    for (const s of contract.services) {
      if (s.name === 'caps:*' || s.name === 'guard:report') continue // 只在单元或 Kernel 的 isolate 域里 provide
      expect(h.root.get(s.name), s.name).toBeDefined()
    }
    for (const s of contract.implSlots) expect(h.root.get(s.name), s.name).toBeDefined()
  })
})

describe('分发包', () => {
  it('数据包 + 资源包分别判定、分别装载', async () => {
    h = await startKernel()
    const a = await makeUnit({ ...baseManifest, id: 'b.data', kind: 'datapack', ir: '^1' })
    const b = await makeUnit({ ...baseManifest, id: 'b.res', kind: 'resourcepack', ir: '^1' }, { 'assets/demo/text/hello.txt': 'hi' })
    const files: FileMap = { 'pack.json': new TextEncoder().encode(JSON.stringify({ ...baseManifest, id: 'b.bundle', kind: 'bundle', units: ['u/a', 'u/b'] })) }
    for (const [p, d] of Object.entries(a)) files[`u/a/${p}`] = d
    for (const [p, d] of Object.entries(b)) files[`u/b/${p}`] = d
    expect(status(await h.control.load(builtin(files)))).toEqual(['loaded:datapack', 'loaded:resourcepack'])
  })
})

describe('启动期：装载根结构（§15.2、§15.8「某 rootPlugin 哈希不符 → 拒绝启动」）', () => {
  const failsWith = async (roots: RootModuleRef[]) => {
    try {
      await startKernel({ roots })
      return 'started'
    } catch (e) {
      return e instanceof StartupRejected ? `${e.code}:${e.rootId}` : String(e)
    }
  }
  it('入口字节被改动 → 拒绝启动', async () => {
    expect(await failsWith([sampleRoot(new TextEncoder().encode('tampered'))])).toBe('GUARD_ROOT_ENTRY_MISMATCH:sample')
  })
  it('多出 RPM 未登记的根插件 → 拒绝启动', async () => {
    expect(await failsWith([sampleRoot(), { ...sampleRoot(), id: 'extra' }])).toBe('GUARD_ROOT_ENTRY_MISMATCH:extra')
  })
  it('缺少 RPM 登记的根插件 → 拒绝启动', async () => {
    expect(await failsWith([])).toBe('GUARD_INDETERMINATE:sample')
  })
})

describe('延迟依赖激活失败后的清理', () => {
  it('等待依赖的单元激活后同步或异步抛错 → 自动卸载、记录 LOADER_POST_CHECK_FAILED 并释放命名空间', async () => {
    h = await startKernel()
    const syncFail = await signed(
      { id: 'demo.delayed-sync-fail', kind: 'plugin', flagNamespaces: ['delayed-sync'] },
      `export const inject = ['demo:delayed-cap']; export function apply() { throw new Error('sync boom') }`,
    )
    const asyncFail = await signed(
      { id: 'demo.delayed-async-fail', kind: 'plugin', flagNamespaces: ['delayed-async'] },
      `export const inject = ['demo:delayed-cap']; export async function apply() { await Promise.resolve(); throw new Error('async boom') }`,
    )
    expect(status(await h.control.load(builtin(syncFail)))).toEqual(['loaded:plugin'])
    expect(status(await h.control.load(builtin(asyncFail)))).toEqual(['loaded:plugin'])
    expect(h.control.units().map((u) => u.id).sort()).toEqual(['demo.delayed-async-fail', 'demo.delayed-sync-fail'])

    h.root.provide('demo:delayed-cap', {})
    await tick()
    await tick()

    expect(h.control.units()).toEqual([])
    const failedReports = h.control.report()
      .filter((entry) => entry.code === 'LOADER_POST_CHECK_FAILED')
      .map((entry) => entry.unitId)
      .sort()
    expect(failedReports).toEqual(['demo.delayed-async-fail', 'demo.delayed-sync-fail'])

    // 已清理命名空间与身份，允许重新装载同名（不再抛错的）单元
    const recovered = await signed(
      { id: 'demo.delayed-sync-fail', kind: 'plugin', flagNamespaces: ['delayed-sync'] },
      `export const inject = ['demo:delayed-cap']; export function apply() {}`,
    )
    expect(status(await h.control.load(builtin(recovered)))).toEqual(['loaded:plugin'])
    expect(h.control.units().map((u) => u.id)).toEqual(['demo.delayed-sync-fail'])
  })
})
