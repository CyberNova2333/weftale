// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 仅使用内存计数、状态与普通 effect；不装载代码包，不调用宿主或持久服务。
import { Context } from 'cordis'
import { describe, expect, it } from 'vitest'
import { createGuardedUnitState, KernelGuard, type CreateUnitStateOptions } from '../../src/core/kernel/guard/proxy'
import type { UnitManifest } from '../../src/core/kernel/manifest'
import type { ServiceMethodPolicyRule, UnitPolicyGrant } from '../../src/shared/guard-types'
import { SlotError } from '../../src/shared/slots'

const SERVICE = 'counter:state'
const WAIT_NODE = 'service.invoke.write:counter:state#wait'
const publicSync: ServiceMethodPolicyRule = { mode: 'write', policy: 'public' }
const publicAsync: ServiceMethodPolicyRule = { ...publicSync, async: true }

interface StateOptions {
  id?: string
  tree?: UnitPolicyGrant['tree']
  approvedActions?: readonly string[]
  decide?: CreateUnitStateOptions['escalateRuntime']
  audit?: CreateUnitStateOptions['onAudit']
}

function stateFor(methods: Readonly<Record<string, ServiceMethodPolicyRule>>, options: StateOptions = {}) {
  const manifest: UnitManifest = {
    format: 1,
    kind: 'plugin',
    id: options.id ?? 'counter.unit',
    version: '1.0.0',
    name: '计数单元',
    publisher: '计数发布者',
    persistence: 'none',
    files: {},
    targets: [],
    caps: [],
    registers: [],
    writes: { hooks: [], intercepts: [], isolateProvides: [] },
  }
  const grant: UnitPolicyGrant = Object.freeze({
    unitId: manifest.id,
    trustLevel: 'unsigned',
    isolated: false,
    tree: options.tree ?? [],
    allowedWriteTargets: [],
    trustedTargets: [],
    trustedActionNodes: [],
    targetActions: {},
    serviceMethods: { [SERVICE]: methods },
    approvedActions: options.approvedActions ?? [],
    deniedActions: [],
  })
  return createGuardedUnitState({
    manifest,
    grant,
    signatureState: 'unsigned',
    inOfficialList: false,
    hasPersonalTrust: false,
    isolated: false,
    grantedCaps: [],
    onAudit: options.audit ?? (() => {}),
    ...(options.decide ? { escalateRuntime: options.decide } : {}),
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

async function ownerFixture(setup?: (ctx: Context) => void) {
  const root = new Context()
  const guard = new KernelGuard()
  const owner = root.plugin({
    name: 'counter-owner',
    apply(ctx: Context) {
      ctx.effect(() => guard.installGetHook(root, ctx))
      setup?.(ctx)
    },
  })
  await owner
  return { root, guard, owner }
}

describe('受控方法的装载实例生命周期', () => {
  it('失活后拒绝已保留的同步方法及描述符方法，撤销该实例的服务代理缓存', () => {
    const guard = new KernelGuard()
    const state = stateFor({ increment: publicSync })
    guard.registerUnit(state)
    let calls = 0
    const source = { increment: () => ++calls }
    const service = guard.wrapService(SERVICE, source, state)
    const held = service.increment
    const descriptorMethod = Object.getOwnPropertyDescriptor(service, 'increment')!.value as () => number
    expect(guard.wrapService(SERVICE, source, state)).toBe(service)
    expect(held()).toBe(1)
    expect(descriptorMethod()).toBe(2)

    guard.unregisterUnit(state)
    expect(() => held()).toThrow(SlotError)
    expect(() => descriptorMethod()).toThrow(SlotError)
    expect(() => service.increment()).toThrow('已失活')
    const later = guard.wrapService(SERVICE, source, state)
    expect(later).not.toBe(service)
    expect(() => later.increment()).toThrow(SlotError)
    expect(calls).toBe(2)
  })

  it('失活后的异步方法返回拒绝的 Promise，不同步抛错或进入方法体', async () => {
    const guard = new KernelGuard()
    const state = stateFor({ increment: publicAsync })
    guard.registerUnit(state)
    let calls = 0
    const service = guard.wrapService(SERVICE, { increment: async () => ++calls }, state)
    const held = service.increment
    expect(await held()).toBe(1)
    guard.unregisterUnit(state)
    let rejected!: Promise<number>
    expect(() => { rejected = held() }).not.toThrow()
    await expect(rejected).rejects.toBeInstanceOf(SlotError)
    expect(calls).toBe(1)
  })

  it.each([false, true])('可调用服务与构造调用失活后拒绝，声明异步=%s', async (asyncRule) => {
    const guard = new KernelGuard()
    const state = stateFor({ $: asyncRule ? publicAsync : publicSync })
    guard.registerUnit(state)
    let calls = 0
    const source = function () {
      const value = { count: ++calls }
      return asyncRule ? Promise.resolve(value) : value
    }
    const service = guard.wrapService(SERVICE, source, state)
    expect(await service()).toEqual({ count: 1 })
    expect(await Reflect.construct(service, [])).toEqual({ count: 2 })
    guard.unregisterUnit(state)
    if (asyncRule) {
      let rejected!: ReturnType<typeof service>
      expect(() => { rejected = service() }).not.toThrow()
      await expect(rejected).rejects.toBeInstanceOf(SlotError)
    } else {
      expect(() => service()).toThrow(SlotError)
    }
    expect(() => Reflect.construct(service, [])).toThrow(SlotError)
    expect(calls).toBe(2)
  })

  it('装载期批准仅属于活动实例，注销不改动批准快照', () => {
    const node = 'service.invoke.write:counter:state#increment'
    const approved = Object.freeze([node])
    const guard = new KernelGuard()
    const state = stateFor({ increment: { mode: 'write', policy: 'trusted' } }, {
      tree: [{ node, effect: 'deny' }],
      approvedActions: approved,
    })
    guard.registerUnit(state)
    let calls = 0
    const service = guard.wrapService(SERVICE, { increment: () => ++calls }, state)
    expect(service.increment()).toBe(1)
    guard.unregisterUnit(state)
    expect(state.approvedActions.size).toBe(0)
    expect(state.grant.approvedActions).toEqual([node])
    expect(approved).toEqual([node])
    expect(() => service.increment()).toThrow('已失活')
    expect(calls).toBe(1)
  })

  it('等待结果只检查原实例，旧请求和旧注销不影响同 ID 后继实例', async () => {
    const decision = deferred<boolean>()
    let requests = 0
    let audits = 0
    let calls = 0
    const guard = new KernelGuard()
    const state = stateFor({ wait: { mode: 'write', policy: 'ask-on-use', async: true } }, {
      tree: [{ node: WAIT_NODE, effect: 'escalate' }],
      decide: () => { requests++; return decision.promise },
      audit: () => { audits++ },
    })
    guard.registerUnit(state)
    const source = { wait: async () => ++calls }
    const old = guard.wrapService(SERVICE, source, state)
    const pendingA = expect(old.wait()).rejects.toBeInstanceOf(SlotError)
    const pendingB = expect(old.wait()).rejects.toBeInstanceOf(SlotError)
    expect(requests).toBe(1)
    expect(state.inflightEscalations.size).toBe(1)

    guard.unregisterUnit(state)
    expect(state.inflightEscalations.size).toBe(0)
    const successor = stateFor({ wait: publicAsync }, { id: state.unitId })
    guard.registerUnit(successor)
    const current = guard.wrapService(SERVICE, source, successor)
    expect(await current.wait()).toBe(1)
    guard.unregisterUnit(state)
    expect(guard.getUnit(state.unitId)).toBe(successor)
    expect(successor.active).toBe(true)

    decision.resolve(true)
    await Promise.all([pendingA, pendingB])
    expect(state.approvedActions.size).toBe(0)
    expect(audits).toBe(0)
    await expect(old.wait()).rejects.toBeInstanceOf(SlotError)
    expect(requests).toBe(1)
    expect(calls).toBe(1)
    expect(await current.wait()).toBe(2)
  })

  it('已确认的内存动作失活后也拒绝，不重新等待或继续计数', async () => {
    let calls = 0
    let requests = 0
    const guard = new KernelGuard()
    const state = stateFor({ wait: { mode: 'write', policy: 'ask-on-use', async: true } }, {
      tree: [{ node: WAIT_NODE, effect: 'escalate' }],
      decide: async () => { requests++; return true },
    })
    guard.registerUnit(state)
    const service = guard.wrapService(SERVICE, { wait: async () => ++calls }, state)
    expect(await service.wait()).toBe(1)
    expect(state.approvedActions.has(WAIT_NODE)).toBe(true)
    expect(await service.wait()).toBe(2)
    guard.unregisterUnit(state)
    await expect(service.wait()).rejects.toBeInstanceOf(SlotError)
    expect(calls).toBe(2)
    expect(requests).toBe(1)
    expect(state.approvedActions.size).toBe(0)
  })

  it('确认通知同步撤销原实例时，不再进入真实方法', async () => {
    let calls = 0
    const guard = new KernelGuard()
    const state = stateFor({ wait: { mode: 'write', policy: 'ask-on-use', async: true } }, {
      tree: [{ node: WAIT_NODE, effect: 'escalate' }],
      decide: async () => true,
      audit: () => guard.unregisterUnit(state),
    })
    guard.registerUnit(state)
    const service = guard.wrapService(SERVICE, { wait: async () => ++calls }, state)
    await expect(service.wait()).rejects.toBeInstanceOf(SlotError)
    expect(state.active).toBe(false)
    expect(state.approvedActions.size).toBe(0)
    expect(calls).toBe(0)
  })

  it('父 effect 回收撤销全部当前实例，重复回收无残留调用许可', async () => {
    const root = new Context()
    const guard = new KernelGuard()
    const dispose = root.effect(() => guard.installGetHook(root))
    try {
      let calls = 0
      const first = stateFor({ increment: publicSync }, { id: 'counter.first' })
      const second = stateFor({ increment: publicSync }, { id: 'counter.second' })
      guard.registerUnit(first)
      guard.registerUnit(second)
      const source = { increment: () => ++calls }
      const a = guard.wrapService(SERVICE, source, first)
      const b = guard.wrapService(SERVICE, source, second)
      expect(a.increment()).toBe(1)
      expect(b.increment()).toBe(2)
      await dispose()
      await dispose()
      expect(first.active).toBe(false)
      expect(second.active).toBe(false)
      expect(guard.getUnit(first.unitId)).toBeUndefined()
      expect(guard.getUnit(second.unitId)).toBeUndefined()
      expect(() => a.increment()).toThrow(SlotError)
      expect(() => b.increment()).toThrow(SlotError)
      expect(calls).toBe(2)
    } finally {
      await dispose()
    }
  })

  it('保留已取得的直接释放闭包，清理时新发起的受控调用仍拒绝', () => {
    const guard = new KernelGuard()
    const state = stateFor({ acquire: publicSync })
    guard.registerUnit(state)
    let leases = 0
    const service = guard.wrapService(SERVICE, {
      acquire() {
        leases++
        return () => { leases-- }
      },
    }, state)
    const release = service.acquire()
    expect(leases).toBe(1)
    guard.unregisterUnit(state)
    release()
    expect(leases).toBe(0)
    expect(() => service.acquire()).toThrow(SlotError)
    expect(leases).toBe(0)
  })

  it('已开始的服务操作按原有 Promise 完成，后续调用失活拒绝', async () => {
    const completion = deferred<number>()
    const guard = new KernelGuard()
    const state = stateFor({ run: publicAsync })
    guard.registerUnit(state)
    let started = 0
    let finished = 0
    const service = guard.wrapService(SERVICE, {
      async run() {
        started++
        const value = await completion.promise
        finished++
        return value
      },
    }, state)
    const pending = service.run()
    expect(started).toBe(1)
    guard.unregisterUnit(state)
    completion.resolve(7)
    await expect(pending).resolves.toBe(7)
    await expect(service.run()).rejects.toBeInstanceOf(SlotError)
    expect(started).toBe(1)
    expect(finished).toBe(1)
  })

  it('无方法规则的旧服务保持普通同步、异步、可调用与构造语义', async () => {
    const guard = new KernelGuard()
    const state = stateFor({})
    guard.registerUnit(state)
    let calls = 0
    const service = guard.wrapService('counter:legacy', {
      sync: () => ++calls,
      asyncCall: async () => ++calls,
    }, state)
    const callable = guard.wrapService('counter:legacy-callable', function () {
      return { count: ++calls }
    }, state)
    guard.unregisterUnit(state)
    expect(service.sync()).toBe(1)
    expect(await service.asyncCall()).toBe(2)
    expect(callable()).toEqual({ count: 3 })
    expect(Reflect.construct(callable, [])).toEqual({ count: 4 })
  })

  it('父 Fiber 开始处置时立即拒绝，先于 Guard 通知的监听器也不能继续调用', async () => {
    const { root, guard, owner } = await ownerFixture()
    const state = stateFor({ increment: publicSync })
    guard.registerUnit(state)
    let calls = 0
    const service = guard.wrapService(SERVICE, { increment: () => ++calls }, state)
    const held = service.increment
    expect(held()).toBe(1)
    let observed: unknown
    const ownerFiber = owner.ctx.fiber
    const off = root.on('internal/plugin', (fiber) => {
      if (fiber !== ownerFiber || fiber.uid !== null) return
      try { held() } catch (error) { observed = error }
    }, { global: true, prepend: true })
    try {
      const disposal = owner.dispose()
      expect(observed).toBeInstanceOf(SlotError)
      expect(() => held()).toThrow(SlotError)
      expect(state.active).toBe(false)
      expect(calls).toBe(1)
      await disposal
    } finally {
      off()
      await owner.dispose()
    }
  })

  it('父 Fiber 等待依赖清理时，旧方法不等到父 effect 执行才停止', async () => {
    const cleanupStarted = deferred<void>()
    const cleanupReleased = deferred<void>()
    let ownerCleaned = false
    const { root, guard, owner } = await ownerFixture((ctx) => {
      ctx.provide('counter:dependency', { value: 1 })
      ctx.effect(() => () => { ownerCleaned = true })
    })
    const dependent = root.plugin({
      name: 'counter-dependent',
      inject: ['counter:dependency'],
      apply(ctx: Context) {
        ctx.effect(() => async () => {
          cleanupStarted.resolve()
          await cleanupReleased.promise
        })
      },
    })
    await dependent
    const state = stateFor({ increment: publicSync })
    guard.registerUnit(state)
    let calls = 0
    const service = guard.wrapService(SERVICE, { increment: () => ++calls }, state)
    expect(service.increment()).toBe(1)
    try {
      const disposal = owner.dispose()
      expect(() => service.increment()).toThrow(SlotError)
      await cleanupStarted.promise
      expect(ownerCleaned).toBe(false)
      expect(() => service.increment()).toThrow(SlotError)
      expect(calls).toBe(1)
      cleanupReleased.resolve()
      await disposal
      expect(ownerCleaned).toBe(true)
    } finally {
      cleanupReleased.resolve()
      await dependent.dispose()
      await owner.dispose()
    }
  })

  it.each(['sync', 'promise', 'iterable', 'async-iterable'] as const)(
    '初始化失败清理前拒绝新调用，保留直接释放闭包：%s',
    async (shape) => {
      const { root, guard, owner } = await ownerFixture()
      const state = stateFor({ increment: publicSync })
      guard.registerUnit(state)
      let calls = 0
      let releases = 0
      let cleanupError: unknown
      const failure = new Error('计数初始化失败')
      const service = guard.wrapService(SERVICE, { increment: () => ++calls }, state)
      const unit = root.plugin({
        name: 'counter-initialization',
        apply(ctx: Context) {
          const local = guard.createUnitContext(ctx, root, state)
          expect(service.increment()).toBe(1)
          local.effect(() => () => {
            releases++
            try { service.increment() } catch (error) { cleanupError = error }
          })
          if (shape === 'sync') throw failure
          if (shape === 'promise') return Promise.reject(failure)
          if (shape === 'iterable') return (function* () {
            yield () => { releases++ }
            throw failure
          })()
          return (async function* () {
            yield () => { releases++ }
            throw failure
          })()
        },
      })
      try {
        await expect(Promise.resolve(unit)).rejects.toBe(failure)
        expect(cleanupError).toBeInstanceOf(SlotError)
        expect(releases).toBe(shape === 'iterable' || shape === 'async-iterable' ? 2 : 1)
        expect(calls).toBe(1)
        expect(state.active).toBe(false)
        expect(() => service.increment()).toThrow(SlotError)
      } finally {
        await unit.dispose()
        await owner.dispose()
      }
    },
  )

  it('普通依赖暂停与等待期间拒绝旧调用，恢复后保留原实例的批准', async () => {
    const { root, guard, owner } = await ownerFixture()
    const provider = root.plugin({
      name: 'counter-provider',
      apply(ctx: Context) { ctx.provide('counter:restart-input', { value: 1 }) },
    })
    await provider
    const node = 'service.invoke.write:counter:state#increment'
    const state = stateFor({ increment: { mode: 'write', policy: 'trusted' } }, {
      tree: [{ node, effect: 'deny' }],
      approvedActions: [node],
    })
    guard.registerUnit(state)
    let calls = 0
    let activations = 0
    const cleanupErrors: unknown[] = []
    const service = guard.wrapService(SERVICE, { increment: () => ++calls }, state)
    const held = service.increment
    const unit = root.plugin({
      name: 'counter-restartable',
      inject: ['counter:restart-input'],
      apply(ctx: Context) {
        const local = guard.createUnitContext(ctx, root, state)
        activations++
        held()
        local.effect(() => () => {
          try { held() } catch (error) { cleanupErrors.push(error) }
        })
      },
    })
    await unit
    let restored: ReturnType<Context['plugin']> | undefined
    try {
      expect(activations).toBe(1)
      expect(calls).toBe(1)
      const pause = provider.dispose()
      expect(() => held()).toThrow(SlotError)
      await pause
      expect(() => held()).toThrow(SlotError)
      expect(state.active).toBe(true)
      expect(state.approvedActions.has(node)).toBe(true)
      expect(cleanupErrors).toHaveLength(1)
      expect(cleanupErrors[0]).toBeInstanceOf(SlotError)
      restored = root.plugin({
        name: 'counter-provider-restored',
        apply(ctx: Context) { ctx.provide('counter:restart-input', { value: 2 }) },
      })
      await restored
      await unit
      expect(activations).toBe(2)
      expect(calls).toBe(2)
      expect(held()).toBe(3)
      expect(state.active).toBe(true)
      expect(state.approvedActions.has(node)).toBe(true)
    } finally {
      await unit.dispose()
      await restored?.dispose()
      await provider.dispose()
      await owner.dispose()
    }
  })
})
