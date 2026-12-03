// SPDX-License-Identifier: AGPL-3.0-only
// 标准槽位的实际生效记账与清理；使用原创计数夹具，不验证同 realm 的任意代码隔离。
import { Context } from 'cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { createGuardedUnitState, KernelGuard, type CreateUnitStateOptions } from '../../src/core/kernel/guard/proxy'
import type { UnitManifest } from '../../src/core/kernel/manifest'
import type { UnitPolicyGrant } from '../../src/shared/guard-types'
import { ImplSlot, MechanismSlot, SlotError, type CallerCtx, type WriteAuthorizer, type WriteRequest } from '../../src/shared/slots'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'

const IMPL = 'counter:impl@1'
const HOOK = 'counter:resolve'
type Phase = 'check' | 'commit' | undefined
type Audit = Parameters<CreateUnitStateOptions['onAudit']>
const cleanups: Array<() => Promise<unknown> | unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function stateFor(id = 'counter.accounting', denied = false, audit: CreateUnitStateOptions['onAudit'] = () => {}) {
  const manifest: UnitManifest = {
    format: 1, kind: 'mod', id, version: '1.0.0', name: '计数单元', publisher: '计数发布者',
    persistence: 'none', files: {}, targets: [], caps: [],
    registers: [{ slot: IMPL, name: 'main' }, { slot: IMPL, name: 'second' }],
    writes: { hooks: [
      { slot: HOOK, phase: 'before' }, { slot: HOOK, phase: 'after' }, { slot: HOOK, phase: 'replace' },
    ], intercepts: [], isolateProvides: [] },
  }
  const actions = [`impl.register:${IMPL}`, ...['before', 'after', 'replace'].map(phase => `mechanism.${phase}:${HOOK}`)]
  const tree = actions.map(node => ({ node, effect: (denied ? 'deny' : 'allow') as 'allow' | 'deny' }))
  const grant: UnitPolicyGrant = Object.freeze({
    unitId: id, trustLevel: 'unsigned', isolated: false, tree,
    allowedWriteTargets: [IMPL, HOOK], trustedTargets: [HOOK], trustedActionNodes: actions.slice(1),
    targetActions: {}, serviceMethods: {}, approvedActions: [], deniedActions: [],
  })
  return {
    tree,
    state: createGuardedUnitState({
      manifest, grant, signatureState: 'unsigned', inOfficialList: false, hasPersonalTrust: false,
      isolated: false, grantedCaps: [], onAudit: audit,
    }),
  }
}

async function fixture(options: { denied?: boolean; builtin?: boolean } = {}) {
  const root = new Context()
  const guard = new KernelGuard()
  const events: Audit[] = []
  let onAudit: CreateUnitStateOptions['onAudit'] = () => {}
  const { state, tree } = stateFor(undefined, options.denied, (...args) => { events.push(args); onAudit(...args) })
  const owner = root.plugin({
    name: 'counter-owner',
    apply(ctx: Context) { ctx.effect(() => guard.installGetHook(root, ctx)) },
  })
  await owner
  guard.registerUnit(state)
  let caller!: Context
  const unit = root.plugin({
    name: 'counter-unit',
    apply(ctx: Context) { caller = guard.createUnitContext(ctx, root, state) },
  })
  await unit
  const performed: string[] = []
  const requests: Array<{ request: WriteRequest; phase: Phase }> = []
  let beforeAuthorize: (phase: Phase, request: WriteRequest) => void = () => {}
  let changed: () => void = () => {}
  const authorizer: WriteAuthorizer = {
    authorize(ctx, request, phase) {
      requests.push({ request, phase })
      beforeAuthorize(phase, request)
      return guard.authorize(ctx, request, phase, key => performed.push(key), state)
    },
    released(ctx, request) { guard.released(ctx, request, state) },
  }
  let selectedAuthorizer = authorizer
  let authorizerReads = 0
  const auth = () => { authorizerReads++; return selectedAuthorizer }
  const impl = new ImplSlot<{ value: number }>({
    name: IMPL, policy: 'public', cardinality: 'single', default: 'builtin', onUnload: 'fallback',
  }, auth, () => changed())
  if (options.builtin) impl.registerBuiltin('main', { value: 0 })
  const hook = new MechanismSlot<number, number>({ name: HOOK, policy: 'trusted' }, auth, () => changed())
  impl.ctx = caller
  hook.ctx = caller
  cleanups.push(async () => {
    guard.unregisterUnit(state)
    try { await unit.dispose() } finally {
      try { await owner.dispose() } finally { await root.fiber.dispose() }
    }
  })
  return {
    root, guard, state, tree, caller, unit, owner, impl, hook, authorizer, requests, performed, events,
    setAudit: (fn: CreateUnitStateOptions['onAudit']) => { onAudit = fn },
    setChanged: (fn: () => void) => { changed = fn },
    setBeforeAuthorize: (fn: typeof beforeAuthorize) => { beforeAuthorize = fn },
    setAuthorizer: (value: WriteAuthorizer) => { selectedAuthorizer = value },
    authorizerReads: () => authorizerReads,
  }
}

function assertPair(events: Audit[]) {
  expect(events.map(event => event[0])).toEqual(['AUDIT_TRUSTED_WRITE_ON', 'AUDIT_TRUSTED_WRITE_OFF'])
  expect(events[0]![3]).toBeTruthy()
  expect(events[1]![3]).toBe(events[0]![3])
}

describe('标准槽位实际生效与清理', () => {
  it('无权时先拒绝权限，不读取占用项的选项 getter', async () => {
    const f = await fixture({ denied: true, builtin: true })
    let reads = 0
    expect(() => f.impl.register('main', { value: 1 }, { get tiers(): never { reads++; throw new Error('不应读取') } }))
      .toThrow('未在清单中声明')
    expect(reads).toBe(0)
    expect(f.impl.get('main')).toEqual({ value: 0 })
    expect(f.performed).toEqual([])
    expect(f.state.runtimeWritten).toEqual([])
    expect(f.events).toEqual([])
  })

  it('重复 replace 被拒绝，不增加第二条 ON 或实际写边', async () => {
    const f = await fixture()
    const release = f.hook.hook('replace', () => 11)
    expect(() => f.hook.hook('replace', () => 22)).toThrow('替换位已被占用')
    expect(f.hook.run(0, () => 0)).toBe(11)
    expect(f.performed).toHaveLength(1)
    expect(f.state.runtimeWritten).toHaveLength(1)
    expect(f.events).toHaveLength(1)
    release()
    release()
    assertPair(f.events)
    expect(f.hook.replaced).toBe(false)
  })

  it('重复 register 被拒绝，不重读选项或误删原条目', async () => {
    const f = await fixture()
    const release = f.impl.register('main', { value: 1 })
    let reads = 0
    expect(() => f.impl.register('main', { value: 2 }, { get tiers() { reads++; return ['web'] } })).toThrow('已有实现')
    expect(reads).toBe(0)
    expect(f.impl.get('main')).toEqual({ value: 1 })
    expect(f.performed).toHaveLength(1)
    expect(f.state.runtimeWritten).toHaveLength(1)
    release()
    expect(f.impl.has('main')).toBe(false)
  })

  it('选项 getter 失败时没有条目、实际写边或变更通知', async () => {
    const f = await fixture()
    const failure = new Error('选项读取失败')
    let changes = 0
    f.setChanged(() => { changes++ })
    expect(() => f.impl.register('main', { value: 1 }, { get tiers(): never { throw failure } })).toThrow(failure)
    expect(f.impl.has('main')).toBe(false)
    expect(f.performed).toEqual([])
    expect(f.state.runtimeWritten).toEqual([])
    expect(changes).toBe(0)
  })

  it('选项只读取一次，同一冻结请求完成全部阶段', async () => {
    const f = await fixture()
    let reads = 0
    const release = f.impl.register('main', { value: 1 }, { get tiers() { reads++; return ['web'] } })
    expect(reads).toBe(1)
    expect(f.impl.current('web')?.name).toBe('main')
    expect(f.requests.map(item => item.phase)).toEqual(['check', 'check', 'commit', 'check'])
    expect(new Set(f.requests.map(item => item.request)).size).toBe(1)
    expect(Object.isFrozen(f.requests[0]!.request)).toBe(true)
    release()
  })

  it('getter 同步占位后仅撤销外层失败尝试，保留内层真实条目', async () => {
    const f = await fixture()
    let releaseInner!: () => void
    expect(() => f.impl.register('main', { value: 1 }, {
      get tiers() { releaseInner = f.impl.register('main', { value: 2 }); return ['web'] },
    })).toThrow('已有实现')
    expect(f.impl.get('main')).toEqual({ value: 2 })
    expect(f.performed).toHaveLength(1)
    expect(f.state.runtimeWritten).toHaveLength(1)
    releaseInner()
    expect(f.impl.has('main')).toBe(false)
  })

  it.each(['not-entered', 'throw-before', 'throw-after', 'released-early'] as const)(
    'effect 未成功登记时零入账：%s', async shape => {
      const f = await fixture()
      let effectCalls = 0
      const failedCaller: CallerCtx = {
        effect(execute) {
          effectCalls++
          if (shape === 'not-entered') return () => {}
          if (shape === 'throw-before') throw new Error('登记前失败')
          const cleanup = execute()
          if (shape === 'throw-after') throw new Error('登记后失败')
          cleanup()
          return cleanup
        },
      }
      f.impl.ctx = failedCaller
      const message = shape === 'throw-before' ? '登记前失败' : shape === 'throw-after' ? '登记后失败' : '写边清理未在调用方同步登记'
      expect(() => f.impl.register('main', { value: 1 })).toThrow(message)
      expect(effectCalls).toBe(1)
      expect(f.impl.has('main')).toBe(false)
      expect(f.performed).toEqual([])
      expect(f.state.runtimeWritten).toEqual([])
      expect(f.events).toEqual([])
    },
  )

  it.each(['register', 'hook'] as const)('真实 Cordis 通知抛错后清理 %s，保留原失败', async kind => {
    const f = await fixture()
    const failure = new Error('首个变更通知失败')
    let changes = 0
    f.setChanged(() => { if (++changes === 1) throw failure; throw new Error('清理通知失败') })
    const register = () => kind === 'register' ? f.impl.register('main', { value: 1 }) : f.hook.hook('before', value => value + 1)
    expect(register).toThrow(failure)
    expect(changes).toBe(2)
    expect(f.impl.has('main')).toBe(false)
    expect(f.hook.hooked).toBe(false)
    expect(f.performed).toHaveLength(1)
    if (kind === 'hook') assertPair(f.events)
    await f.unit.dispose()
    expect(f.impl.has('main')).toBe(false)
    expect(f.hook.hooked).toBe(false)
  })

  it('ON 接收器抛错时按本请求配对 OFF，清理异常不遮盖原失败', async () => {
    const f = await fixture()
    const failure = new Error('ON 通知失败')
    f.setAudit(code => { if (code === 'AUDIT_TRUSTED_WRITE_ON') throw failure; throw new Error('OFF 通知失败') })
    expect(() => f.hook.hook('before', value => value + 1)).toThrow(failure)
    expect(f.hook.hooked).toBe(false)
    assertPair(f.events)
    await f.unit.dispose()
    expect(f.events).toHaveLength(2)
  })

  it('ON 通知同步卸载原单元，commit 返回前即清理本次 hook', async () => {
    const f = await fixture()
    let disposal: Promise<void> | undefined
    f.setAudit(code => { if (code === 'AUDIT_TRUSTED_WRITE_ON') disposal = f.unit.dispose() })
    expect(() => f.hook.hook('before', value => value + 1)).toThrow(SlotError)
    expect(f.hook.hooked).toBe(false)
    assertPair(f.events)
    await disposal
    expect(f.events).toHaveLength(2)
  })

  it('变更通知启动父实例卸载时不等 effect 清理才发现失活', async () => {
    const f = await fixture()
    let disposal: Promise<void> | undefined
    f.setChanged(() => { disposal ??= f.owner.dispose() })
    expect(() => f.impl.register('main', { value: 1 })).toThrow(SlotError)
    expect(f.impl.has('main')).toBe(false)
    await disposal
  })

  it('commit 权限拒绝不能 OFF 同动作的另一条已生效 hook', async () => {
    const f = await fixture()
    const release = f.hook.hook('before', value => value + 1)
    const firstKey = f.events[0]![3]
    f.setBeforeAuthorize(phase => {
      if (phase === 'commit') f.tree.find(rule => rule.node === `mechanism.before:${HOOK}`)!.effect = 'deny'
    })
    expect(() => f.hook.hook('before', value => value + 10)).toThrow('未在清单中声明')
    expect(f.hook.run(1, value => value)).toBe(2)
    expect(f.events).toHaveLength(1)
    expect(f.performed).toHaveLength(1)
    release()
    assertPair(f.events)
    expect(f.events[1]![3]).toBe(firstKey)
  })

  it('同动作多条 hook 有独立审计身份，交错释放和重复释放不串账', async () => {
    const f = await fixture()
    const first = f.hook.hook('before', value => value + 1)
    const second = f.hook.hook('before', value => value + 10)
    const firstKey = f.events[0]![3]
    const secondKey = f.events[1]![3]
    expect(firstKey).not.toBe(secondKey)
    expect(f.hook.run(0, value => value)).toBe(11)
    second()
    second()
    expect(f.hook.run(0, value => value)).toBe(1)
    expect(f.events[2]![3]).toBe(secondKey)
    first()
    expect(f.events[3]![3]).toBe(firstKey)
    expect(f.events.map(event => event[0])).toEqual([
      'AUDIT_TRUSTED_WRITE_ON', 'AUDIT_TRUSTED_WRITE_ON', 'AUDIT_TRUSTED_WRITE_OFF', 'AUDIT_TRUSTED_WRITE_OFF',
    ])
    expect(f.hook.hooked).toBe(false)
  })

  it.each(['register', 'hook'] as const)('清理通知重入登记新的 %s，旧释放只处理原条目', async kind => {
    const f = await fixture()
    const first = kind === 'register'
      ? f.impl.register('main', { value: 1 })
      : f.hook.hook('before', value => value + 1)
    let second!: () => void
    let replacing = false
    f.setChanged(() => {
      if (replacing) return
      replacing = true
      second = kind === 'register'
        ? f.impl.register('main', { value: 2 })
        : f.hook.hook('before', value => value + 10)
    })
    first()
    first()
    if (kind === 'register') expect(f.impl.get('main')).toEqual({ value: 2 })
    else expect(f.hook.run(0, value => value)).toBe(10)
    expect(f.performed).toHaveLength(2)
    f.setChanged(() => {})
    second()
    expect(f.impl.has('main')).toBe(false)
    expect(f.hook.hooked).toBe(false)
    if (kind === 'hook') {
      assertPair(f.events.slice(0, 2))
      assertPair(f.events.slice(2, 4))
      expect(f.events[0]![3]).not.toBe(f.events[2]![3])
    }
  })

  it('释放沿用捕获的 authorizer，不再读取可能已更换的服务', async () => {
    const f = await fixture()
    const release = f.hook.hook('before', value => value + 1)
    let wrongRelease = 0
    f.setAuthorizer({ authorize() {}, released() { wrongRelease++ } })
    release()
    expect(f.authorizerReads()).toBe(1)
    expect(wrongRelease).toBe(0)
    assertPair(f.events)
  })

  it('缺少 check、重复 commit 及释放后再用旧路径都明确拒绝', async () => {
    const f = await fixture()
    const missing: WriteRequest = Object.freeze({ kind: 'hook', slot: HOOK, phase: 'before' })
    expect(() => f.authorizer.authorize(f.caller, missing, 'commit')).toThrow('前置校验')
    const release = f.hook.hook('before', value => value + 1)
    const request = f.requests.find(item => item.phase === 'check')!.request
    expect(() => f.authorizer.authorize(f.caller, request, 'commit')).toThrow('只能提交一次')
    release()
    expect(() => f.authorizer.authorize(f.caller, request, 'check')).toThrow(SlotError)
    expect(() => f.authorizer.authorize(f.caller, request)).toThrow('不能改用旧授权路径')
    f.authorizer.released!(f.caller, request)
    assertPair(f.events)
  })

  it('请求不能跨核心授权器重新 check 或释放，原实例仍能取消自己的未提交请求', async () => {
    const f = await fixture()
    const other = new KernelGuard()
    other.registerUnit(f.state)
    const request: WriteRequest = Object.freeze({ kind: 'hook', slot: HOOK, phase: 'before' })
    f.authorizer.authorize(f.caller, request, 'check')
    expect(() => other.authorize(f.caller, request, 'check', undefined, f.state)).toThrow(SlotError)
    expect(() => other.authorize(f.caller, request, 'commit', undefined, f.state)).toThrow(SlotError)
    expect(() => other.released(f.caller, request, f.state)).toThrow(SlotError)
    f.authorizer.released!(f.caller, request)
    f.authorizer.released!(f.caller, request)
    expect(f.events).toEqual([])
    expect(f.performed).toEqual([])
  })

  it('同 ID 后继不能接续旧请求，旧清理不撤销后继状态', async () => {
    const f = await fixture()
    const request: WriteRequest = Object.freeze({ kind: 'hook', slot: HOOK, phase: 'before' })
    f.authorizer.authorize(f.caller, request, 'check')
    const next = stateFor(f.state.unitId).state
    f.guard.registerUnit(next)
    expect(() => f.authorizer.authorize(f.caller, request, 'commit')).toThrow(SlotError)
    f.authorizer.released!(f.caller, request)
    f.guard.unregisterUnit(f.state)
    expect(f.guard.getUnit(next.unitId)).toBe(next)
    expect(next.active).toBe(true)
    expect(f.events).toEqual([])
  })

  it('被修改的请求不得提交，取消仍按原请求身份处理', async () => {
    const f = await fixture()
    const request: WriteRequest = { kind: 'hook', slot: HOOK, phase: 'before' }
    f.authorizer.authorize(f.caller, request, 'check')
    request.phase = 'after'
    expect(() => f.authorizer.authorize(f.caller, request, 'commit')).toThrow('发生变化')
    f.authorizer.released!(f.caller, request)
    expect(f.events).toEqual([])
    expect(f.performed).toEqual([])
  })

  it('旧两参授权保留单阶段记账，不误称为标准槽位精确生效', async () => {
    const f = await fixture()
    const request: WriteRequest = { kind: 'hook', slot: HOOK, phase: 'before' }
    f.authorizer.authorize(f.caller, request)
    expect(f.performed).toHaveLength(1)
    expect(f.state.runtimeWritten).toHaveLength(1)
    expect(f.events[0]![3]).toBe(`hook:${HOOK}@before`)
    f.authorizer.released!(f.caller, { ...request })
    assertPair(f.events)
  })
})

const keys = newKeyPair()
const REAL_HOOK = 'platform:resolve-asset-url'
async function loaderFixture(apply: (ctx: Context) => void, fields: Record<string, unknown> = {}) {
  const host = { ...testHost(), importModule: async () => ({ inject: [REAL_HOOK, 'sample:renderer@1'], apply }) }
  const h = await startKernel({ host })
  cleanups.push(() => h.dispose())
  const files = await makeUnit({
    ...baseManifest, id: 'counter.loader-accounting', kind: 'mod', budget: {}, entry: 'code/index.js',
    targets: ['platform@1'], writes: { hooks: [{ slot: REAL_HOOK, phase: 'before' }], intercepts: [], isolateProvides: [] },
    ...fields,
  }, { 'code/index.js': 'export function apply() {}' }, await keys)
  return { h, load: () => h.control.load({ form: 'builtin', source: { files } }) }
}

describe('真实 Loader 的阶段接线与核验', () => {
  it('重复占位的失败尝试不补第二条 ON，卸载只摘除真实条目', async () => {
    const { h, load } = await loaderFixture(ctx => {
      const slot = ctx.get(REAL_HOOK) as MechanismSlot<number, number>
      slot.hook('replace', () => 1)
      try { slot.hook('replace', () => 2) } catch { /* 保留第一条真实替换。 */ }
    }, { writes: { hooks: [{ slot: REAL_HOOK, phase: 'replace' }], intercepts: [], isolateProvides: [] } })
    expect(await load()).toMatchObject([{ status: 'loaded' }])
    const report = () => h.control.report().filter(entry => entry.code.startsWith('AUDIT_TRUSTED_WRITE_'))
    expect(report().map(entry => entry.code)).toEqual(['AUDIT_TRUSTED_WRITE_ON'])
    await h.control.unload('counter.loader-accounting')
    expect(report().map(entry => entry.code)).toEqual(['AUDIT_TRUSTED_WRITE_ON', 'AUDIT_TRUSTED_WRITE_OFF'])
    expect((h.root.get(REAL_HOOK) as MechanismSlot<unknown, unknown>).hooked).toBe(false)
  })

  it('失败的 register 即使被单元捕获，也不能满足装载后声明核验', async () => {
    const { h, load } = await loaderFixture(ctx => {
      try {
        (ctx.get('sample:renderer@1') as ImplSlot<unknown>).register('failed', {}, { get tiers(): never { throw new Error('选项失败') } })
      } catch { /* apply 正常结束，仍应因缺真实写边拒绝装载。 */ }
    }, { targets: ['sample@2'], kind: 'plugin', registers: [{ slot: 'sample:renderer@1', name: 'failed' }],
      writes: { hooks: [], intercepts: [], isolateProvides: [] } })
    expect(await load()).toMatchObject([{ status: 'rejected', code: 'LOADER_POST_CHECK_FAILED' }])
    expect(h.control.units()).toEqual([])
    expect((h.root.get('sample:renderer@1') as ImplSlot<unknown>).has('failed')).toBe(false)
    expect(h.control.implSource('sample:renderer@1', 'failed')).toBeUndefined()
  })

  it('ON 的 Loader 订阅同步卸载时，报告与条目按原记录配对且无迟到成功', async () => {
    const { h, load } = await loaderFixture(ctx => {
      (ctx.get(REAL_HOOK) as MechanismSlot<number, number>).hook('before', value => value + 1)
    })
    let unloading: Promise<void> | undefined
    const stop = h.control.subscribe(() => {
      if (!unloading && h.control.report().some(entry => entry.code === 'AUDIT_TRUSTED_WRITE_ON')) {
        // 先占据哨兵，防止卸载自身的通知再进入。
        unloading = Promise.resolve()
        unloading = h.control.unload('counter.loader-accounting')
      }
    })
    try {
      expect(await load()).toMatchObject([{ status: 'rejected', code: 'LOADER_UNLOADED' }])
      await unloading
      expect(h.control.units()).toEqual([])
      expect((h.root.get(REAL_HOOK) as MechanismSlot<unknown, unknown>).hooked).toBe(false)
      expect(h.control.report().filter(entry => entry.code.startsWith('AUDIT_TRUSTED_WRITE_')).map(entry => entry.code))
        .toEqual(['AUDIT_TRUSTED_WRITE_ON', 'AUDIT_TRUSTED_WRITE_OFF'])
    } finally { stop() }
  })

  it('编辑器 authorizer 适配器透传 phase，缺 check 的 commit 不走旧框架直通', async () => {
    const h: Harness = await startKernel()
    cleanups.push(() => h.dispose())
    const editorRoot = new Context()
    let editorCtx!: Context
    const owner = editorRoot.plugin({ name: 'counter-editor', apply(ctx: Context) { editorCtx = ctx } })
    await owner
    const replica = h.control.openEditor(editorCtx, new Set([editorCtx.fiber]))
    cleanups.push(async () => { await replica.close(); await owner.dispose(); await editorRoot.fiber.dispose() })
    const request: WriteRequest = Object.freeze({ kind: 'register', slot: IMPL, name: 'main' })
    expect(() => replica.authorize(editorCtx, request, 'commit')).toThrow('前置校验')
    const slot = new ImplSlot<{ value: number }>({ name: IMPL, policy: 'public', cardinality: 'multi', onUnload: 'vacant' }, () => replica)
    slot.ctx = editorCtx
    const release = slot.register('main', { value: 1 })
    expect(slot.get('main')).toEqual({ value: 1 })
    release()
    expect(slot.has('main')).toBe(false)
  })
})
