// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Cordis 内核级 Guard Proxy 层（AOP 代理拦截 + 混合按需异步提权）。
//
// - 同步判定零轮询：依托 Phase A 编译好的不可变 UnitPolicyGrant，在 ctx.get / ctx[prop] / intercept /
//   isolate-provide / ImplSlot / MechanismSlot / Registry 及服务方法入口执行 O(1) 同步策略拦截。
// - 混合模式按需提权：仅当契约方法显式声明 async: true 且 policy === 'ask-on-use' 时，悬停返回的 Promise、
//   聚合并发请求并唤醒独立信任页 trust.decide()；同步 API 永不挂起、不用 queueMicrotask 延后。

import type { Context, Fiber } from 'cordis'
import type { AuditCode } from '../../../shared/codes'
import type {
  ActionKind,
  ConsentActionDetail,
  PermissionActionRequest,
  PermissionEffect,
  PermissionSubject,
  ServiceMethodPolicyRule,
  UnitPolicyGrant,
} from '../../../shared/guard-types'
import { SlotError, type CallerCtx, type WriteAuthorizer, type WriteRequest } from '../../../shared/slots'
import type { UnitManifest } from '../manifest'
import {
  buildPermissionSubject,
  evaluatePermissionTree,
  formatActionNode,
  mechanismActionKind,
  serviceInvokeActionKind,
} from './policy-tree'

// 与 Cordis FiberState 对应；核心层只引入类型，不再引入一份运行时。
const FIBER_LOADING = 1
const FIBER_ACTIVE = 2
const FIBER_FAILED = 3
const FIBER_DISPOSED = 4
const FIBER_UNLOADING = 5

const ORIGINAL = Symbol.for('cordis.original')
const ISOLATE = Symbol.for('cordis.isolate')
const SHADOW = Symbol.for('cordis.shadow')
const CORDIS_FILTER = Symbol.for('cordis.filter')
const GUARD_WRAPPED = Symbol('weftale.guard.wrapped')
const BLOCKED_EXTEND_KEYS = new Set<PropertyKey>([
  ISOLATE,
  Symbol.for('cordis.receiver'),
  Symbol.for('cordis.caller'),
  CORDIS_FILTER,
  ORIGINAL,
  Symbol.for('cordis.intercept'),
  'root',
  'fiber',
  'reflect',
  'events',
  'registry',
  'intercept',
  'baseUrl',
  'logger',
  '__proto__',
  'constructor',
  'prototype',
])
const HIDDEN_SERVICE_SYMBOLS = new Set<PropertyKey>([
  SHADOW,
  Symbol.for('cordis.tracker'),
])
const BLOCKED_SERVICE_SYMBOLS = new Set<PropertyKey>([
  Symbol.for('cordis.invoke'),
  Symbol.for('cordis.init'),
  Symbol.for('cordis.check'),
  Symbol.for('cordis.extend'),
  Symbol.for('cordis.resolveConfig'),
  Symbol.for('cordis.caller'),
  Symbol.for('cordis.receiver'),
  Symbol.for('cordis.config'),
  Symbol.for('cordis.metadata'),
  Symbol.for('cordis.initHooks'),
])

const isolateOf = (ctx: unknown): Record<string, symbol | undefined> =>
  ((ctx as Record<symbol, Record<string, symbol | undefined> | undefined>)[ISOLATE]) ?? {}

function assertAllowedUnitEventName(unitId: string, name: unknown, actionDesc = '操作内核内部事件'): void {
  if (typeof name === 'symbol') return
  if (typeof name !== 'string') {
    throw new SlotError(`单元 ${unitId} 的事件名必须为字符串或 Symbol`)
  }
  if (name.startsWith('internal/')) {
    throw new SlotError(`单元 ${unitId} 不得${actionDesc}：${name}`)
  }
}

/** 根 Context → 所属 KernelGuard：保证多个并发/顺序 Kernel 实例之间严格隔离。 */
const rootGuards = new WeakMap<object, KernelGuard>()
/** 已加护的单元/衍生/提供者 Context → 所属 KernelGuard，禁止经可覆写的 .root 反查。 */
const knownContexts = new WeakMap<object, KernelGuard>()
/** 已加护的单元 Fiber → 所属 KernelGuard，作为 Context 原型绕过时的次级私有映射。 */
const knownFibers = new WeakMap<object, KernelGuard>()
/** 单元拿到的 traceable reflect/events/registry 实例 → { guard, state }。 */
const guardedServiceOwners = new WeakMap<object, { guard: KernelGuard; state: GuardedUnitState }>()
/** 本框架安装的受信任 Context.fiber getter（用于零副作用校验，防假 getter 趁 internalFiberDepth>0 窃取）。 */
const trustedFiberGetters = new WeakSet<Function>()
/** 本框架安装的受信任 reflect/events/registry getter。 */
const trustedContextAccessors = new WeakSet<Function>()
/** 本框架安装的只读 [ISOLATE] 代理对象集合。 */
const trustedIsolateProxies = new WeakSet<object>()
/** 单元侧 reflect/events/fiber/registry 防护代理 → 底层 Cordis 原生对象，仅在受控原型/内核内部解包。 */
const guardedProxyTargets = new WeakMap<object, object>()
/** 单元事件派发时包装的 thisArg 代理 → 原始 thisArg，仅在 _resolve 返回前解包以保持 this 语义且隔离 Context.filter。 */
const guardedEventThisArgs = new WeakMap<object, unknown>()
/** 函数形态插件在快照包装 Proxy → 原始函数（供 RegistryProto.resolve 还原 runtime.callback 键）。 */
const guardedPluginTargets = new WeakMap<object, unknown>()

export function unwrapGuardedTarget<T>(obj: T): T {
  return obj && typeof obj === 'object' ? ((guardedProxyTargets.get(obj as object) as T | undefined) ?? obj) : obj
}

function guardEventThisArg(unitId: string, thisArg: unknown): unknown {
  if (thisArg === null || (typeof thisArg !== 'object' && typeof thisArg !== 'function')) return thisArg
  const obj = thisArg as Record<symbol, unknown>
  if (CORDIS_FILTER in obj || obj[CORDIS_FILTER] !== undefined) {
    throw new SlotError(`单元 ${unitId} 不得在事件派发中传入自定义上下文过滤器`)
  }
  const proxy: object = new Proxy(thisArg as object, {
    has(target, prop) {
      if (prop === CORDIS_FILTER) return false
      return Reflect.has(target, prop)
    },
    get(target, prop, receiver) {
      // 入口已阻断一切合法与原型链上的 CORDIS_FILTER；此处直接返回 undefined，避免在 internalEventsDepth > 0 时再次触发目标 getter
      if (prop === CORDIS_FILTER) return undefined
      return Reflect.get(target, prop, receiver === proxy ? target : receiver)
    },
    getOwnPropertyDescriptor(target, prop) {
      if (prop === CORDIS_FILTER) return undefined
      return Reflect.getOwnPropertyDescriptor(target, prop)
    },
  })
  guardedEventThisArgs.set(proxy, thisArg)
  return proxy
}

let protoPatchDepth = 0
let internalGetImplDepth = 0
let oneShotGetImplTokens = 0
let internalEventsDepth = 0
let allowInternalNotifyDepth = 0
let internalFiberDepth = 0
let internalRegistryDepth = 0
let internalRegistryResolveDepth = 0
let internalPluginEventDepth = 0
let internalCordisEventDepth = 0
let internalIsolateDepth = 0
let internalExtendDepth = 0
let activeFiberReadGuard: KernelGuard | undefined
let restorePrototypeHooks: (() => void) | undefined

function runWithZeroedInternalDepths<R>(fn: () => R): R {
  const savedGetImpl = internalGetImplDepth
  const savedTokens = oneShotGetImplTokens
  const savedEvents = internalEventsDepth
  const savedNotify = allowInternalNotifyDepth
  const savedFiber = internalFiberDepth
  const savedRegistry = internalRegistryDepth
  const savedRegistryResolve = internalRegistryResolveDepth
  const savedPluginEvent = internalPluginEventDepth
  const savedCordisEvent = internalCordisEventDepth
  const savedIsolate = internalIsolateDepth
  const savedExtend = internalExtendDepth
  const savedActiveFiberGuard = activeFiberReadGuard
  internalGetImplDepth = 0
  oneShotGetImplTokens = 0
  internalEventsDepth = 0
  allowInternalNotifyDepth = 0
  internalFiberDepth = 0
  internalRegistryDepth = 0
  internalRegistryResolveDepth = 0
  internalPluginEventDepth = 0
  internalCordisEventDepth = 0
  internalIsolateDepth = 0
  internalExtendDepth = 0
  activeFiberReadGuard = undefined
  try {
    return fn()
  } finally {
    activeFiberReadGuard = savedActiveFiberGuard
    internalExtendDepth = savedExtend
    internalIsolateDepth = savedIsolate
    internalCordisEventDepth = savedCordisEvent
    internalPluginEventDepth = savedPluginEvent
    internalRegistryResolveDepth = savedRegistryResolve
    internalRegistryDepth = savedRegistry
    internalFiberDepth = savedFiber
    allowInternalNotifyDepth = savedNotify
    internalEventsDepth = savedEvents
    oneShotGetImplTokens = savedTokens
    internalGetImplDepth = savedGetImpl
  }
}

function wrapUnitConfigSchema(configSchema: unknown): unknown {
  if (!configSchema || typeof configSchema !== 'object') return configSchema
  const std = (configSchema as { '~standard'?: unknown })['~standard']
  if (!std || typeof std !== 'object') return configSchema
  const validate = (std as { validate?: unknown }).validate
  if (typeof validate !== 'function') return configSchema
  const wrappedStd = {
    ...(std as Record<string, unknown>),
    validate(config: unknown) {
      return runWithZeroedInternalDepths(() => (validate as (c: unknown) => unknown).call(std, config))
    },
  }
  return {
    ...(configSchema as Record<string, unknown>),
    '~standard': wrappedStd,
  }
}

function snapshotInjectSpec(inject: unknown): unknown {
  if (!inject || typeof inject !== 'object') return inject
  if (Array.isArray(inject)) return inject.map((x) => x)
  const out = Object.create(null) as Record<PropertyKey, unknown>
  const visited = new Set<object>()
  const collectProtoChain = (obj: object | null): void => {
    if (!obj || obj === Object.prototype || visited.has(obj)) return
    visited.add(obj)
    if (Reflect.has(obj, Symbol.for('cordis.checkProto'))) {
      collectProtoChain(Object.getPrototypeOf(obj) as object | null)
    }
    for (const k of Object.keys(obj)) {
      out[k] = (obj as Record<string, unknown>)[k]
    }
  }
  collectProtoChain(inject)
  return out
}

function canProxyOverrideProp(obj: object, prop: PropertyKey): boolean {
  const desc = Reflect.getOwnPropertyDescriptor(obj, prop)
  return !desc || Boolean(desc.configurable) || ('value' in desc ? Boolean(desc.writable) : typeof desc.get === 'function')
}

function snapshotPluginSpec(plugin: unknown): unknown {
  if (typeof plugin === 'function') {
    const p = plugin as { name?: unknown; Config?: unknown; inject?: unknown; reusable?: unknown; Schema?: unknown }
    const snapName = p.name
    const snapConfig = wrapUnitConfigSchema(p.Config)
    const snapInject = snapshotInjectSpec(p.inject)
    const snapReusable = p.reusable
    const snapSchema = wrapUnitConfigSchema(p.Schema)
    const overrideName = canProxyOverrideProp(plugin, 'name')
    const overrideInject = canProxyOverrideProp(plugin, 'inject')
    const overrideConfig = canProxyOverrideProp(plugin, 'Config')
    const overrideReusable = canProxyOverrideProp(plugin, 'reusable')
    const overrideSchema = canProxyOverrideProp(plugin, 'Schema')
    const fnProxy = new Proxy(plugin, {
      get(target, prop, receiver) {
        if (prop === 'inject' && overrideInject) return snapInject
        if (prop === 'Config' && overrideConfig) return snapConfig
        if (prop === 'name' && overrideName) return snapName
        if (prop === 'reusable' && overrideReusable) return snapReusable
        if (prop === 'Schema' && overrideSchema) return snapSchema
        return Reflect.get(target, prop, receiver)
      },
    })
    guardedPluginTargets.set(fnProxy, plugin)
    return fnProxy
  }
  if (!plugin || typeof plugin !== 'object') return plugin
  const p = plugin as { name?: unknown; apply?: unknown; Config?: unknown; inject?: unknown; reusable?: unknown; Schema?: unknown }
  if (typeof p.apply !== 'function') return plugin
  const out = Object.create(null) as Record<string, unknown>
  out.name = p.name
  out.apply = p.apply
  out.Config = wrapUnitConfigSchema(p.Config)
  out.inject = snapshotInjectSpec(p.inject)
  if ('reusable' in p) out.reusable = p.reusable
  if ('Schema' in p) out.Schema = wrapUnitConfigSchema(p.Schema)
  return out
}

function snapshotEventOptions(options: unknown): Record<string, boolean> | undefined {
  if (options === undefined) return undefined
  if (options === null || typeof options !== 'object') return { prepend: Boolean(options) }
  const src = options as { prepend?: unknown; global?: unknown }
  const out: Record<string, boolean> = { prepend: Boolean(src.prepend) }
  if ('global' in src) out.global = Boolean(src.global)
  return out
}

function patchPrototypeMethod(
  proto: object,
  prop: string,
  wrap: (orig: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown,
): () => void {
  const prevDesc = Object.getOwnPropertyDescriptor(proto, prop)
  const orig = prevDesc?.value as ((...args: unknown[]) => unknown) | undefined
  if (typeof orig !== 'function') return () => {}
  Object.defineProperty(proto, prop, {
    configurable: true,
    writable: true,
    enumerable: prevDesc?.enumerable ?? false,
    value: wrap(orig),
  })
  return () => {
    if (prevDesc) Object.defineProperty(proto, prop, prevDesc)
    else delete (proto as Record<string, unknown>)[prop]
  }
}

function findGuardForContextObject(caller: object): KernelGuard | undefined {
  let cur: object | null = caller
  while (cur && cur !== Object.prototype) {
    const hit = knownContexts.get(cur)
    if (hit) return hit
    cur = Object.getPrototypeOf(cur) as object | null
  }
  const fiberDesc = readChainPropertyDescriptor(caller, 'fiber')
  if (fiberDesc && !('get' in fiberDesc) && !('set' in fiberDesc)) {
    const rawFiber = unwrapGuardedTarget(fiberDesc.value)
    if (rawFiber && typeof rawFiber === 'object') {
      const hit = knownFibers.get(rawFiber)
      if (hit) return hit
    }
  }
  const rootDesc = readChainPropertyDescriptor(caller, 'root')
  if (rootDesc && !('get' in rootDesc) && !('set' in rootDesc) && rootDesc.value && typeof rootDesc.value === 'object') {
    const hit = rootGuards.get(rootDesc.value)
    if (hit) return hit
  }
  return rootGuards.get(caller)
}

function readChainPropertyDescriptor(obj: object, prop: PropertyKey): PropertyDescriptor | undefined {
  let cur: object | null = obj
  while (cur !== null) {
    const desc = Reflect.getOwnPropertyDescriptor(cur, prop)
    if (desc) return desc
    cur = Object.getPrototypeOf(cur) as object | null
  }
  return undefined
}

function assertChainDataOnly(obj: object, prop: PropertyKey): unknown {
  let cur: object | null = obj
  let found = false
  let nearest: unknown
  while (cur !== null && cur !== Object.prototype) {
    const desc = Reflect.getOwnPropertyDescriptor(cur, prop)
    if (desc) {
      if ('get' in desc || 'set' in desc) {
        throw new SlotError(`不得在受保护上下文属性 ${String(prop)} 上定义自定义访问器`)
      }
      if (!found) {
        found = true
        nearest = desc.value
      }
    }
    cur = Object.getPrototypeOf(cur) as object | null
  }
  return nearest
}

function assertContextSafeForInternalRead(guard: KernelGuard, targetCtx: unknown, expectedState: GuardedUnitState): void {
  const checked = new Set<object>()
  const checkContext = (ctxObj: unknown): void => {
    if (!ctxObj || typeof ctxObj !== 'object') {
      throw new SlotError('无效的上下文读取目标')
    }
    if (checked.has(ctxObj)) return
    checked.add(ctxObj)
    if (guard.resolveStateForContext(ctxObj) !== expectedState) {
      throw new SlotError('上下文权限状态与受保护读取不匹配')
    }
    assertChainDataOnly(ctxObj, Symbol.for('cordis.receiver'))
    const shadow = assertChainDataOnly(ctxObj, SHADOW)

    const fiberDesc = readChainPropertyDescriptor(ctxObj, 'fiber')
    if (!fiberDesc) {
      throw new SlotError('上下文缺少受信任的 fiber 描述符')
    }
    if ('get' in fiberDesc || 'set' in fiberDesc) {
      if (typeof fiberDesc.get !== 'function' || fiberDesc.set !== undefined || !trustedFiberGetters.has(fiberDesc.get)) {
        throw new SlotError('不得在受保护上下文属性 fiber 上定义自定义访问器')
      }
    } else if (!guard.isKnownUnitFiber(fiberDesc.value, expectedState)) {
      throw new SlotError('不得覆写受保护上下文属性 fiber')
    }

    for (const prop of ['events', 'reflect', 'registry'] as const) {
      const desc = readChainPropertyDescriptor(ctxObj, prop)
      if (!desc || !('get' in desc) || desc.set !== undefined || typeof desc.get !== 'function' || !trustedContextAccessors.has(desc.get)) {
        throw new SlotError(`不得篡改或覆写受保护上下文属性：${prop}`)
      }
    }

    const rootVal = assertChainDataOnly(ctxObj, 'root')
    if (rootVal !== undefined && rootVal !== guard.rootContext) {
      throw new SlotError('不得篡改受保护上下文属性：root')
    }

    const iso = assertChainDataOnly(ctxObj, ISOLATE)
    if (iso !== undefined) {
      if (
        typeof iso !== 'object'
        || iso === null
        || (!trustedIsolateProxies.has(iso) && iso !== isolateOf(guard.rootContext))
      ) {
        throw new SlotError('不得篡改受保护上下文隔离表')
      }
    }

    if (shadow !== undefined) {
      if (!shadow || typeof shadow !== 'object' || guard.resolveStateForContext(shadow) !== expectedState) {
        throw new SlotError('上下文阴影目标权限状态不匹配')
      }
      if (shadow !== ctxObj) checkContext(shadow)
    }
  }
  checkContext(targetCtx)
}

function guardFromContext(caller: unknown): { guard: KernelGuard; caller: Context; state: GuardedUnitState } | undefined {
  if (!caller || typeof caller !== 'object') return undefined
  const guard = findGuardForContextObject(caller)
  if (!guard) return undefined
  const state = guard.resolveStateForContext(caller)
  return state ? { guard, caller: caller as Context, state } : undefined
}

function guardFromServiceThis(self: unknown): { guard: KernelGuard; caller: Context; state: GuardedUnitState } | undefined {
  if (!self || typeof self !== 'object') return undefined
  const owner = guardedServiceOwners.get(self) ?? guardedServiceOwners.get(unwrapGuardedTarget(self))
  if (owner) {
    const caller = (self as { ctx?: Context }).ctx ?? (unwrapGuardedTarget(self) as { ctx?: Context }).ctx
    if (caller && typeof caller === 'object' && owner.guard.resolveStateForContext(caller) === owner.state) {
      return { guard: owner.guard, caller, state: owner.state }
    }
    throw new SlotError(`单元 ${owner.state.unitId} 的服务宿主上下文已被篡改`)
  }
  const caller = (self as { ctx?: Context } | undefined)?.ctx
  return guardFromContext(caller)
}

function guardFromFiberThis(self: unknown): { guard: KernelGuard; state: GuardedUnitState } | undefined {
  const raw = unwrapGuardedTarget(self) as { ctx?: unknown } | undefined
  const hit = guardFromContext(raw?.ctx)
  return hit ? { guard: hit.guard, state: hit.state } : undefined
}

function acquirePrototypeGuards(root: Context): () => void {
  if (protoPatchDepth++ === 0) {
    const rawReflect = unwrapCordisOriginal(root.reflect as unknown as object)
    const rawEvents = unwrapCordisOriginal(root.events as unknown as object)
    const rawRegistry = unwrapCordisOriginal(root.registry as unknown as object)
    const reflectProto = Object.getPrototypeOf(rawReflect) as object
    const eventsProto = Object.getPrototypeOf(rawEvents) as object
    const registryProto = Object.getPrototypeOf(rawRegistry) as object
    const fiberProto = Object.getPrototypeOf(unwrapGuardedTarget(root.fiber as unknown as object)) as object
    const contextProto = Object.getPrototypeOf(root as unknown as object) as object
    const reflectHandler = (rawReflect.constructor as { handler?: object } | undefined)?.handler

    const wrapEventsPassThrough = (prop: string) => {
      const isAsync = prop === 'parallel' || prop === 'serial'
      return patchPrototypeMethod(eventsProto, prop, (orig) => function (this: unknown, ...args: unknown[]) {
        try {
          if (internalCordisEventDepth === 0) {
            const hit = guardFromServiceThis(this)
            if (hit) {
              const allowInternalPluginEvent = prop === 'emit'
                && internalPluginEventDepth > 0
                && args[0] === 'internal/plugin'
                && args[1] !== null
                && typeof args[1] === 'object'
                && fiberProto.isPrototypeOf(args[1] as object)
                && !guardedProxyTargets.has(args[1] as object)
              if (!allowInternalPluginEvent) {
                const hasThisArg = args.length > 0 && (typeof args[0] === 'object' || typeof args[0] === 'function')
                const name = hasThisArg ? args[1] : args[0]
                assertAllowedUnitEventName(hit.state.unitId, name, '发送内核内部事件')
                if (hasThisArg) {
                  args[0] = guardEventThisArg(hit.state.unitId, args[0])
                }
              }
            }
          }
          internalEventsDepth++
          try {
            return orig.apply(unwrapGuardedTarget(this), args)
          } finally {
            internalEventsDepth--
          }
        } catch (err) {
          if (isAsync) return Promise.reject(err)
          throw err
        }
      })
    }

    const origRegistryGet = (rawRegistry as { get?: (p: unknown) => unknown }).get
    const lookupRuntime = (target: unknown, plugin: unknown) => {
      if (!origRegistryGet) return undefined
      internalRegistryDepth++
      try {
        return origRegistryGet.call(target, plugin) as { fibers?: Iterable<{ ctx?: unknown }> } | undefined
      } finally {
        internalRegistryDepth--
      }
    }
    const blockRegistryProto = (prop: string) =>
      patchPrototypeMethod(registryProto, prop, (orig) => function (this: unknown, ...args: unknown[]) {
        if (internalRegistryDepth === 0) {
          const hit = guardFromServiceThis(this)
          if (hit) throw new SlotError(`单元 ${hit.state.unitId} 不得访问内部插件注册表：${prop}`)
        }
        return orig.apply(unwrapGuardedTarget(this), args)
      })

    const isCordisSpecial = (prop: unknown) =>
      typeof prop !== 'string' || prop === 'prototype' || prop === 'then' || prop.startsWith('_') || parseInt(prop).toString() === prop

    const restorers: Array<() => void> = [
      ...(reflectHandler
        ? [
            patchPrototypeMethod(reflectHandler, 'get', (orig) => function (this: unknown, target: unknown, prop: unknown, receiver: unknown) {
              const guard = target && typeof target === 'object' ? findGuardForContextObject(target) : undefined
              if (guard && receiver && typeof receiver === 'object' && !isCordisSpecial(prop) && prop !== 'fiber' && !Reflect.has(target as object, prop as string)) {
                const props = (target as { reflect?: { props?: Record<string, { type?: string }> } }).reflect?.props
                if (props?.[prop as string]?.type !== 'accessor') {
                  const unitState = guard.resolveStateForContext(receiver)
                  const directCtx = unitState !== undefined
                  if (unitState) {
                    assertContextSafeForInternalRead(guard, receiver, unitState)
                  }
                  internalCordisEventDepth++
                  const savedActiveGuard = activeFiberReadGuard
                  if (directCtx) {
                    activeFiberReadGuard = guard
                    internalFiberDepth++
                  }
                  try {
                    return orig.call(this, target, prop, receiver)
                  } finally {
                    if (directCtx) {
                      internalFiberDepth--
                      activeFiberReadGuard = savedActiveGuard
                    }
                    internalCordisEventDepth--
                  }
                }
              }
              return orig.call(this, target, prop, receiver)
            }),
            patchPrototypeMethod(reflectHandler, 'set', (orig) => function (this: unknown, target: unknown, prop: unknown, value: unknown, receiver: unknown) {
              if (!isCordisSpecial(prop)) {
                const props = (target as { reflect?: { props?: Record<string, { type?: string }> } }).reflect?.props
                const def = props?.[prop as string]
                if (def && def.type !== 'accessor') {
                  internalCordisEventDepth++
                  try {
                    return orig.call(this, target, prop, value, receiver)
                  } finally {
                    internalCordisEventDepth--
                  }
                }
              }
              return orig.call(this, target, prop, value, receiver)
            }),
          ]
        : []),
      patchPrototypeMethod(contextProto, 'extend', (orig) => function (this: unknown, meta?: unknown) {
        const hit = guardFromContext(this)
        if (hit && internalExtendDepth === 0 && internalIsolateDepth === 0 && meta !== undefined) {
          if (meta === null || typeof meta !== 'object') {
            throw new SlotError(`单元 ${hit.state.unitId} 的 extend 参数必须为普通对象`)
          }
          const ownKeys = Reflect.ownKeys(meta)
          const isInternalShadowMeta = ownKeys.length === 1 && ownKeys[0] === SHADOW && (() => {
            const desc = Reflect.getOwnPropertyDescriptor(meta, SHADOW)
            if (!desc || 'get' in desc || 'set' in desc) return false
            const val = desc.value as unknown
            return val !== null && typeof val === 'object'
              && (val === hit.guard.rootContext || hit.guard.resolveStateForContext(val) === hit.state)
          })()
          if (!isInternalShadowMeta) {
            for (const key of ownKeys) {
              if (key === SHADOW || BLOCKED_EXTEND_KEYS.has(key)) {
                throw new SlotError(`单元 ${hit.state.unitId} 不得经 extend 覆写受保护上下文属性：${String(key)}`)
              }
              const desc = Reflect.getOwnPropertyDescriptor(meta, key)
              if (desc && ('get' in desc || 'set' in desc)) {
                throw new SlotError(`单元 ${hit.state.unitId} 不得经 extend 定义上下文访问器：${String(key)}`)
              }
            }
          }
        }
        const res = orig.call(this, meta) as object
        if (hit && internalIsolateDepth === 0) hit.guard.hardenChildContext(res, hit.state, this as object)
        return res
      }),
      patchPrototypeMethod(contextProto, 'isolate', (orig) => function (this: unknown, name: unknown, label?: unknown) {
        const hit = guardFromContext(this)
        if (hit) {
          if (typeof name !== 'string') {
            throw new SlotError(`单元 ${hit.state.unitId} 的 isolate 服务名必须为字符串`)
          }
          if (
            allowInternalNotifyDepth === 0
            && label !== undefined
            && (typeof label !== 'symbol' || label === hit.guard.rootIsolateOf(name) || label === hit.guard.baseIsolateOf(hit.state, name))
          ) {
            throw new SlotError(`单元 ${hit.state.unitId} 不得复用既有上下文隔离符号：${name}`)
          }
        }
        internalIsolateDepth++
        let res: object
        try {
          res = orig.call(this, name, label) as object
        } finally {
          internalIsolateDepth--
        }
        if (hit && typeof name === 'string') {
          const rawShadow = (res as Record<symbol, Record<string, symbol | undefined> | undefined>)[ISOLATE]
          const sym = rawShadow?.[name]
          if (typeof sym === 'symbol') {
            hit.guard.bindIsolatedChildContext(res, this as object, hit.state, name, sym)
          }
          hit.guard.hardenChildContext(res, hit.state, this as object)
        }
        return res
      }),
      patchPrototypeMethod(reflectProto, 'get', (orig) => function (this: unknown, name: unknown, strict?: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit && typeof name !== 'string') {
          throw new SlotError(`单元 ${hit.state.unitId} 的服务名必须为字符串`)
        }
        const savedTokens = oneShotGetImplTokens
        oneShotGetImplTokens = savedTokens + 1
        let value: unknown
        try {
          value = orig.call(unwrapGuardedTarget(this), name, strict)
        } finally {
          oneShotGetImplTokens = savedTokens
        }
        if (!hit || value === undefined || value === null) return value
        return hit.guard.wrapService(name as string, value, hit.state)
      }),
      patchPrototypeMethod(reflectProto, 'notify', (orig) => function (this: unknown, names: unknown, filter?: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit && (allowInternalNotifyDepth === 0 || filter !== undefined)) {
          throw new SlotError(`单元 ${hit.state.unitId} 不得直接调用内部服务通知接口：notify`)
        }
        internalGetImplDepth++
        internalFiberDepth++
        internalRegistryDepth++
        internalCordisEventDepth++
        try {
          return orig.call(unwrapGuardedTarget(this), names, filter)
        } finally {
          internalCordisEventDepth--
          internalRegistryDepth--
          internalFiberDepth--
          internalGetImplDepth--
        }
      }),
      patchPrototypeMethod(reflectProto, 'provide', (orig) => function (this: unknown, name: unknown, value: unknown, check?: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit && typeof name !== 'string') {
          throw new SlotError(`单元 ${hit.state.unitId} 的服务名必须为字符串`)
        }
        if (!hit) return orig.call(unwrapGuardedTarget(this), name, value, check)
        const safeCheck = typeof check === 'function'
          ? function (this: unknown, ...checkArgs: unknown[]) {
              return runWithZeroedInternalDepths(() => (check as (...x: unknown[]) => unknown).apply(this, checkArgs))
            }
          : check
        return hit.guard.guardedProvide(hit.caller, hit.state, name as string, () => {
          const baseReflect = unwrapGuardedTarget(this) as object
          const rawFiber = unwrapGuardedTarget((hit.caller as { fiber?: unknown }).fiber) as {
            effect?: (fn: () => unknown, label?: string) => unknown
          } | undefined
          if (!rawFiber || typeof rawFiber.effect !== 'function') {
            internalFiberDepth++
            try {
              return orig.call(baseReflect, name, value, safeCheck)
            } finally {
              internalFiberDepth--
            }
          }
          // 私有 providerCtx 仅交付 Cordis provide/cleanup 使用，让异步卸载后 this.ctx.fiber.provisions.delete(impl) 仍能操作原生 Fiber，且不暴露给单元代码
          const providerCtx = Object.create(hit.caller) as object
          Object.defineProperty(providerCtx, 'fiber', {
            value: rawFiber,
            enumerable: false,
            configurable: false,
            writable: false,
          })
          hit.guard.registerProviderContext(providerCtx, hit.state)
          const providerReflect = new Proxy(baseReflect, {
            get(target, prop, receiver) {
              if (prop === 'ctx') return providerCtx
              return Reflect.get(target, prop, receiver === providerReflect ? target : receiver)
            },
          })
          const origEffect = rawFiber.effect
          rawFiber.effect = function (fn: () => unknown, label?: string) {
            return origEffect.call(this, () => {
              // 已处于 ACTIVE 的单元在延迟/异步回调中调用 provide() 时，Cordis 会在 fn() 内同步调用 this.notify([name])
              allowInternalNotifyDepth++
              internalFiberDepth++
              internalRegistryDepth++
              let cleanup: unknown
              try {
                cleanup = fn()
              } finally {
                internalRegistryDepth--
                internalFiberDepth--
                allowInternalNotifyDepth--
              }
              if (typeof cleanup !== 'function') return cleanup
              return function (this: unknown, ...cleanupArgs: unknown[]) {
                allowInternalNotifyDepth++
                internalFiberDepth++
                internalRegistryDepth++
                try {
                  return (cleanup as (...x: unknown[]) => unknown).apply(this, cleanupArgs)
                } finally {
                  internalRegistryDepth--
                  internalFiberDepth--
                  allowInternalNotifyDepth--
                }
              }
            }, label)
          }
          internalFiberDepth++
          try {
            return orig.call(providerReflect, name, value, safeCheck)
          } finally {
            internalFiberDepth--
            rawFiber.effect = origEffect
          }
        })
      }),
      patchPrototypeMethod(reflectProto, 'set', (orig) => function (this: unknown, name: unknown, value: unknown, error?: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit) {
          if (typeof name !== 'string') {
            throw new SlotError(`单元 ${hit.state.unitId} 的服务名必须为字符串`)
          }
          hit.guard.assertIsolateProvide(hit.caller, hit.state, name)
        }
        internalFiberDepth++
        try {
          return orig.call(unwrapGuardedTarget(this), name, value, error)
        } finally {
          internalFiberDepth--
        }
      }),
      patchPrototypeMethod(reflectProto, 'accessor', (orig) => function (this: unknown, name: unknown, options: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit) throw new SlotError(`单元 ${hit.state.unitId} 不得全局修改 ctx.reflect 属性定义：${String(name)}`)
        return orig.call(unwrapGuardedTarget(this), name, options)
      }),
      patchPrototypeMethod(reflectProto, 'mixin', (orig) => function (this: unknown, source: unknown, mixins: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit) throw new SlotError(`单元 ${hit.state.unitId} 不得向全局上下文混入属性：${String(source)}`)
        return orig.call(unwrapGuardedTarget(this), source, mixins)
      }),
      patchPrototypeMethod(reflectProto, '_getImpl', (orig) => function (this: unknown, name: unknown, strict?: unknown) {
        if (internalGetImplDepth === 0 && oneShotGetImplTokens === 0) {
          const hit = guardFromServiceThis(this)
          if (hit) throw new SlotError(`单元 ${hit.state.unitId} 不得直接读取内部服务实现表`)
        }
        if (oneShotGetImplTokens > 0) oneShotGetImplTokens--
        return orig.call(unwrapGuardedTarget(this), name, strict)
      }),
      patchPrototypeMethod(fiberProto, '_checkImpl', (orig) => function (this: unknown, name: unknown) {
        if (guardedProxyTargets.has(this as object)) {
          const hit = guardFromFiberThis(this)
          throw new SlotError(`单元 ${hit?.state.unitId ?? ''} 不得直接调用内部 Fiber 方法：_checkImpl`)
        }
        return runWithZeroedInternalDepths(() => {
          oneShotGetImplTokens = 1
          try {
            return orig.call(this, name)
          } finally {
            oneShotGetImplTokens = 0
          }
        })
      }),
      patchPrototypeMethod(fiberProto, '_updateState', (orig) => function (this: unknown, callback: unknown) {
        if (guardedProxyTargets.has(this as object)) {
          const hit = guardFromFiberThis(this)
          throw new SlotError(`单元 ${hit?.state.unitId ?? ''} 不得直接调用内部 Fiber 方法：_updateState`)
        }
        const wrappedCallback = typeof callback === 'function'
          ? function (this: unknown, ...cbArgs: unknown[]) {
              return runWithZeroedInternalDepths(() => (callback as (...a: unknown[]) => unknown).apply(this, cbArgs))
            }
          : callback
        allowInternalNotifyDepth++
        internalFiberDepth++
        internalCordisEventDepth++
        try {
          return orig.call(this, wrappedCallback)
        } finally {
          internalCordisEventDepth--
          internalFiberDepth--
          allowInternalNotifyDepth--
        }
      }),
      patchPrototypeMethod(fiberProto, '_resolve', (orig) => function (this: unknown, config: unknown) {
        if (guardedProxyTargets.has(this as object)) {
          const hit = guardFromFiberThis(this)
          throw new SlotError(`单元 ${hit?.state.unitId ?? ''} 不得直接调用内部 Fiber 方法：_resolve`)
        }
        internalCordisEventDepth++
        try {
          return orig.call(this, config)
        } finally {
          internalCordisEventDepth--
        }
      }),
      patchPrototypeMethod(fiberProto, 'update', (orig) => function (this: unknown, config: unknown, noSave?: unknown) {
        if (guardedProxyTargets.has(this as object)) {
          const hit = guardFromFiberThis(this)
          throw new SlotError(`单元 ${hit?.state.unitId ?? ''} 不得直接调用内部 Fiber 方法：update`)
        }
        internalCordisEventDepth++
        try {
          return orig.call(this, config, noSave)
        } finally {
          internalCordisEventDepth--
        }
      }),
      patchPrototypeMethod(fiberProto, '_reload', (orig) => function (this: unknown) {
        if (guardedProxyTargets.has(this as object)) {
          const hit = guardFromFiberThis(this)
          throw new SlotError(`单元 ${hit?.state.unitId ?? ''} 不得直接调用内部 Fiber 方法：_reload`)
        }
        internalFiberDepth++
        try {
          return orig.call(this)
        } finally {
          internalFiberDepth--
        }
      }),
      patchPrototypeMethod(fiberProto, '_unload', (orig) => function (this: unknown) {
        if (guardedProxyTargets.has(this as object)) {
          const hit = guardFromFiberThis(this)
          throw new SlotError(`单元 ${hit?.state.unitId ?? ''} 不得直接调用内部 Fiber 方法：_unload`)
        }
        const committed = (this as { committed?: Record<string, { dependents?: Set<unknown>; ctx?: { fiber?: unknown } }> }).committed
        const committedImpls = committed ? Object.values(committed) : []
        const task = orig.call(this) as Promise<unknown>
        return task.finally(() => {
          for (const impl of committedImpls) {
            if (impl.dependents && impl.dependents.size > 0) continue
            const targetFiber = unwrapGuardedTarget(impl.ctx?.fiber) as { _release?: () => void } | undefined
            targetFiber?._release?.()
          }
        })
      }),
      patchPrototypeMethod(fiberProto, '_refresh', (orig) => function (this: unknown) {
        if (guardedProxyTargets.has(this as object)) {
          const hit = guardFromFiberThis(this)
          throw new SlotError(`单元 ${hit?.state.unitId ?? ''} 不得直接调用内部 Fiber 方法：_refresh`)
        }
        return orig.call(this)
      }),
      patchPrototypeMethod(fiberProto, '_setEpoch', (orig) => function (this: unknown, epoch: unknown) {
        if (guardedProxyTargets.has(this as object)) {
          const hit = guardFromFiberThis(this)
          throw new SlotError(`单元 ${hit?.state.unitId ?? ''} 不得直接调用内部 Fiber 方法：_setEpoch`)
        }
        return runWithZeroedInternalDepths(() => orig.call(this, epoch))
      }),
      patchPrototypeMethod(registryProto, 'plugin', (orig) => function (this: unknown, plugin: unknown, config?: unknown, getOuterStack?: unknown) {
        const hit = internalRegistryDepth === 0 ? guardFromServiceThis(this) : undefined
        const safePlugin = hit ? snapshotPluginSpec(plugin) : plugin
        const rawCallerCtx = (unwrapGuardedTarget(this) as { ctx?: { fiber?: unknown } } | undefined)?.ctx
        const parentRawFiber = unwrapGuardedTarget(rawCallerCtx?.fiber) as {
          effect?: (fn: () => unknown, label?: string) => unknown
        } | undefined
        const origEffect = parentRawFiber && typeof parentRawFiber.effect === 'function' ? parentRawFiber.effect : undefined
        if (parentRawFiber && origEffect) {
          parentRawFiber.effect = function (fn: () => unknown, label?: string) {
            if (label !== 'ctx.plugin()') return origEffect.call(this, fn, label)
            return origEffect.call(this, () => {
              const cleanup = fn()
              if (typeof cleanup !== 'function') return cleanup
              return function (this: unknown, ...cleanupArgs: unknown[]) {
                internalRegistryDepth++
                internalPluginEventDepth++
                try {
                  return (cleanup as (...x: unknown[]) => unknown).apply(this, cleanupArgs)
                } finally {
                  internalPluginEventDepth--
                  internalRegistryDepth--
                }
              }
            }, label)
          }
        }
        let wrapped: {
          ctx?: { fiber?: unknown }
          then?: (onFulfilled?: unknown, onRejected?: unknown) => unknown
        }
        internalRegistryResolveDepth++
        internalPluginEventDepth++
        internalExtendDepth++
        try {
          wrapped = orig.call(unwrapGuardedTarget(this), safePlugin, config, getOuterStack) as typeof wrapped
        } finally {
          internalExtendDepth--
          internalPluginEventDepth--
          internalRegistryResolveDepth--
          if (parentRawFiber && origEffect) parentRawFiber.effect = origEffect
        }
        if (!hit || !wrapped || typeof wrapped !== 'object') return wrapped
        const rawChildFiber = unwrapGuardedTarget(wrapped.ctx?.fiber) as { runtime?: object } | undefined
        if (rawChildFiber?.runtime) hit.guard.trackOwnedRuntime(rawChildFiber.runtime, hit.state)
        if (rawChildFiber && typeof rawChildFiber === 'object') {
          const guardedFiber = hit.guard.guardedFiberFor(rawChildFiber, hit.state)
          return hit.guard.wrapPluginHandle(guardedFiber, wrapped)
        }
        return wrapped
      }),
      patchPrototypeMethod(registryProto, 'has', (orig) => function (this: unknown, plugin: unknown) {
        if (internalRegistryDepth === 0) {
          const hit = guardFromServiceThis(this)
          if (hit) {
            const runtime = lookupRuntime(unwrapGuardedTarget(this), plugin)
            if (!runtime) return false
            return hit.guard.hasOwnedRuntimeFiber(runtime, hit.state)
          }
        }
        return orig.call(unwrapGuardedTarget(this), plugin)
      }),
      patchPrototypeMethod(registryProto, 'delete', (orig) => function (this: unknown, plugin: unknown) {
        if (internalRegistryDepth === 0) {
          const hit = guardFromServiceThis(this)
          if (hit) {
            const raw = unwrapGuardedTarget(this)
            const runtime = lookupRuntime(raw, plugin)
            if (!runtime) return undefined
            if (!hit.guard.canDeleteOwnedRuntime(runtime, hit.state)) {
              throw new SlotError(`单元 ${hit.state.unitId} 不得访问内部插件注册表：delete`)
            }
            internalRegistryDepth++
            try {
              orig.call(raw, plugin)
            } finally {
              internalRegistryDepth--
            }
            return undefined
          }
        }
        return orig.call(unwrapGuardedTarget(this), plugin)
      }),
      patchPrototypeMethod(registryProto, 'resolve', (orig) => function (this: unknown, ...args: unknown[]) {
        if (internalRegistryDepth === 0 && internalRegistryResolveDepth === 0) {
          const hit = guardFromServiceThis(this)
          if (hit) throw new SlotError(`单元 ${hit.state.unitId} 不得访问内部插件注册表：resolve`)
        }
        if (args[0] && (typeof args[0] === 'object' || typeof args[0] === 'function') && guardedPluginTargets.has(args[0] as object)) {
          return guardedPluginTargets.get(args[0] as object)
        }
        return runWithZeroedInternalDepths(() => orig.apply(unwrapGuardedTarget(this), args))
      }),
      blockRegistryProto('get'),
      blockRegistryProto('keys'),
      blockRegistryProto('values'),
      blockRegistryProto('entries'),
      blockRegistryProto('forEach'),
      patchPrototypeMethod(eventsProto, 'on', (orig) => function (this: unknown, name: unknown, listener: unknown, options: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit) {
          assertAllowedUnitEventName(hit.state.unitId, name, '监听内核内部事件')
          options = snapshotEventOptions(options)
        }
        internalEventsDepth++
        internalCordisEventDepth++
        try {
          return orig.call(unwrapGuardedTarget(this), name, listener, options)
        } finally {
          internalCordisEventDepth--
          internalEventsDepth--
        }
      }),
      patchPrototypeMethod(eventsProto, 'once', (orig) => function (this: unknown, name: unknown, listener: unknown, options: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit) {
          assertAllowedUnitEventName(hit.state.unitId, name, '监听内核内部事件')
          options = snapshotEventOptions(options)
        }
        internalEventsDepth++
        internalCordisEventDepth++
        try {
          return orig.call(unwrapGuardedTarget(this), name, listener, options)
        } finally {
          internalCordisEventDepth--
          internalEventsDepth--
        }
      }),
      patchPrototypeMethod(eventsProto, 'register', (orig) => function (this: unknown, label: unknown, name: unknown, callback: unknown, options: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit) {
          assertAllowedUnitEventName(hit.state.unitId, name, '注册内核内部事件')
          options = snapshotEventOptions(options)
        }
        internalEventsDepth++
        try {
          return orig.call(unwrapGuardedTarget(this), label, name, callback, options)
        } finally {
          internalEventsDepth--
        }
      }),
      patchPrototypeMethod(eventsProto, 'unregister', (orig) => function (this: unknown, name: unknown, callback: unknown) {
        const hit = guardFromServiceThis(this)
        if (hit) assertAllowedUnitEventName(hit.state.unitId, name, '移除内核内部事件')
        internalEventsDepth++
        try {
          return orig.call(unwrapGuardedTarget(this), name, callback)
        } finally {
          internalEventsDepth--
        }
      }),
      patchPrototypeMethod(eventsProto, '_resolve', (orig) => function (this: unknown, ...args: unknown[]) {
        if (internalEventsDepth === 0) {
          const hit = guardFromServiceThis(this)
          if (hit) throw new SlotError(`单元 ${hit.state.unitId} 不得直接访问内部事件结构：_resolve`)
        }
        internalCordisEventDepth++
        let resolved: unknown
        try {
          resolved = orig.apply(unwrapGuardedTarget(this), args)
        } finally {
          internalCordisEventDepth--
        }
        if (Array.isArray(resolved)) {
          if (resolved[0] && typeof resolved[0] === 'object' && guardedEventThisArgs.has(resolved[0] as object)) {
            resolved[0] = guardedEventThisArgs.get(resolved[0] as object)
          }
          if (Array.isArray(resolved[1])) {
            const callbacks = resolved[1] as Array<(...cbArgs: unknown[]) => unknown>
            // 执行业务事件监听回调时暂停全部内部权限深度，防止回调内反向调用 _resolve / dispatch / notify / fiber
            resolved[1] = callbacks.map((cb) => function (this: unknown, ...cbArgs: unknown[]) {
              return runWithZeroedInternalDepths(() => cb.apply(this, cbArgs))
            })
          }
        }
        return resolved
      }),
      patchPrototypeMethod(eventsProto, 'dispatch', (orig) => function (this: unknown, ...args: unknown[]) {
        if (internalEventsDepth === 0) {
          const hit = guardFromServiceThis(this)
          if (hit) throw new SlotError(`单元 ${hit.state.unitId} 不得直接访问内部事件结构：dispatch`)
        }
        return orig.apply(unwrapGuardedTarget(this), args)
      }),
      wrapEventsPassThrough('emit'),
      wrapEventsPassThrough('waterfall'),
      wrapEventsPassThrough('bail'),
      wrapEventsPassThrough('parallel'),
      wrapEventsPassThrough('serial'),
    ]
    restorePrototypeHooks = () => {
      for (let i = restorers.length - 1; i >= 0; i--) restorers[i]!()
    }
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--protoPatchDepth === 0) {
      restorePrototypeHooks?.()
      restorePrototypeHooks = undefined
    }
  }
}

export interface RuntimeWrittenRecord {
  readonly kind: 'impl' | 'mechanism' | 'intercept' | 'isolate-provide'
  readonly target: string
  readonly action?: string
}

export interface GuardedUnitState {
  readonly unitId: string
  readonly manifest: UnitManifest
  readonly grant: UnitPolicyGrant
  readonly subject: PermissionSubject
  readonly grantedCaps: readonly string[]
  readonly runtimeWritten: RuntimeWrittenRecord[]
  readonly approvedActions: Set<string>
  readonly inflightEscalations: Map<string, Promise<boolean>>
  active: boolean
  /** 仅标记当前帧或上下文正处于 unit-owned isolate 作用域。 */
  onAudit(code: AuditCode, target: string, action?: string, auditKey?: string): void
  escalateRuntime?(detail: ConsentActionDetail): Promise<boolean>
}

export interface CreateUnitStateOptions {
  readonly manifest: UnitManifest
  readonly grant: UnitPolicyGrant
  readonly signatureState: 'valid' | 'invalid' | 'unsigned'
  readonly inOfficialList: boolean
  readonly hasPersonalTrust: boolean
  readonly isolated: boolean
  readonly grantedCaps: readonly string[]
  readonly onAudit: (code: AuditCode, target: string, action?: string, auditKey?: string) => void
  readonly escalateRuntime?: (detail: ConsentActionDetail) => Promise<boolean>
}

export function createGuardedUnitState(opts: CreateUnitStateOptions): GuardedUnitState {
  const subject = buildPermissionSubject(
    opts.manifest,
    opts.signatureState,
    opts.inOfficialList,
    opts.hasPersonalTrust,
    opts.isolated,
  )
  return {
    unitId: opts.manifest.id,
    manifest: opts.manifest,
    grant: opts.grant,
    subject,
    grantedCaps: opts.grantedCaps,
    runtimeWritten: [],
    approvedActions: new Set(opts.grant.approvedActions),
    inflightEscalations: new Map(),
    active: true,
    onAudit: opts.onAudit,
    ...(opts.escalateRuntime ? { escalateRuntime: opts.escalateRuntime } : {}),
  }
}

type SlotWriteRequest = Extract<WriteRequest, { kind: 'register' | 'hook' }>

interface GuardSlotWrite {
  owner: KernelGuard
  caller: CallerCtx
  state: GuardedUnitState
  request: Readonly<SlotWriteRequest>
  phase: 'checked' | 'committing' | 'committed' | 'released'
  audit: 'none' | 'on' | 'off'
  auditKey: string
  auditAction?: string
}

// 请求属于首次校验它的核心实例；弱键终态避免重复释放重新落入旧按动作配对的分支。
const guardSlotWrites = new WeakMap<WriteRequest, GuardSlotWrite>()
let slotWriteSequence = 0

export class KernelGuard implements WriteAuthorizer {
  readonly #byUnit = new Map<string, GuardedUnitState>()
  readonly #byFiber = new WeakMap<object, GuardedUnitState>()
  readonly #byContext = new WeakMap<object, GuardedUnitState>()
  readonly #ownedRuntimes = new WeakMap<object, Set<GuardedUnitState>>()
  readonly #ownedIsolateSyms = new WeakMap<GuardedUnitState, Map<string, Set<symbol>>>()
  readonly #contextIsolateMaps = new WeakMap<object, Record<string, symbol>>()
  #root: Context | undefined
  #rootFiber: object | undefined
  #ownerFiber: Fiber | undefined
  #ownerDisposed = false
  readonly #unitFibers = new WeakMap<GuardedUnitState, Fiber>()
  #origIntercept: Context['intercept'] | undefined
  readonly #unitMeta = new WeakMap<GuardedUnitState, {
    baseIsolates: Readonly<Record<string, symbol | undefined>>
    onPerformed?: (record: RuntimeWrittenRecord, auditKey: string) => void
  }>()
  readonly #proxyCache = new WeakMap<GuardedUnitState, WeakMap<object, Map<string, unknown>>>()
  readonly #reflectProxyCache = new WeakMap<object, object>()
  readonly #eventsProxyCache = new WeakMap<object, object>()
  readonly #registryProxyCache = new WeakMap<object, object>()
  readonly #fiberProxyCache = new WeakMap<object, object>()
  readonly #storeProxyCache = new WeakMap<GuardedUnitState, object>()

  registerUnit(state: GuardedUnitState): void {
    if (!this.#ownerAvailable()) {
      this.unregisterUnit(state)
      return
    }
    this.#byUnit.set(state.unitId, state)
  }

  unregisterUnit(state: GuardedUnitState): void {
    // 释放旧实例时不得误撤销同 ID 的后继实例；旧包装始终持有自己的失活状态。
    state.active = false
    state.approvedActions.clear()
    state.inflightEscalations.clear()
    this.#proxyCache.delete(state)
    this.#storeProxyCache.delete(state)
    if (this.#byUnit.get(state.unitId) === state) this.#byUnit.delete(state.unitId)
  }

  #ownerAvailable(): boolean {
    if (this.#ownerDisposed) return false
    const fiber = this.#ownerFiber
    if (!fiber) return true
    if (fiber.uid === null || fiber.state === FIBER_UNLOADING || fiber.state === FIBER_FAILED || fiber.state === FIBER_DISPOSED) {
      this.#ownerDisposed = true
      return false
    }
    return fiber.state === FIBER_LOADING || fiber.state === FIBER_ACTIVE
  }

  #closeOwner(): void {
    this.#ownerDisposed = true
    for (const state of this.#byUnit.values()) this.unregisterUnit(state)
  }

  #unitAvailable(state: GuardedUnitState): boolean {
    if (!state.active) return false
    if (!this.#ownerAvailable()) {
      this.unregisterUnit(state)
      return false
    }
    const fiber = this.#unitFibers.get(state)
    if (!fiber) return true
    if (fiber.uid === null || fiber.state === FIBER_FAILED || fiber.state === FIBER_DISPOSED) {
      this.unregisterUnit(state)
      return false
    }
    // 依赖变化也会进入回收与暂挂；暂拒新调用，但不撤销可恢复实例的批准。
    return fiber.state === FIBER_LOADING || fiber.state === FIBER_ACTIVE
  }

  getUnit(unitId: string): GuardedUnitState | undefined {
    return this.#byUnit.get(unitId)
  }

  get rootContext(): object | undefined {
    return this.#root as unknown as object | undefined
  }

  isKnownUnitFiber(fiber: unknown, state: GuardedUnitState): boolean {
    return Boolean(fiber && typeof fiber === 'object' && this.#byFiber.get(fiber) === state)
  }

  hasDirectContext(ctx: object): boolean {
    return this.#byContext.has(ctx)
  }

  registerProviderContext(ctx: object, state: GuardedUnitState): void {
    knownContexts.set(ctx, this)
    this.#byContext.set(ctx, state)
  }

  rootIsolateOf(name: string): symbol | undefined {
    return isolateOf(this.#root)[name]
  }

  baseIsolateOf(state: GuardedUnitState, name: string): symbol | undefined {
    return this.#unitMeta.get(state)?.baseIsolates[name]
  }

  #ownIsolateMapOf(ctx: object | undefined): Record<string, symbol> {
    let cur: object | null = ctx ?? null
    while (cur && cur !== (this.#root as unknown as object)) {
      const hit = this.#contextIsolateMaps.get(cur)
      if (hit) return hit
      cur = Object.getPrototypeOf(cur) as object | null
    }
    return Object.create(null) as Record<string, symbol>
  }

  #createReadonlyIsolateProxy(ownMap: Record<string, symbol>): Record<string, symbol | undefined> {
    const guard = this
    const proxy = new Proxy(Object.create(null) as Record<string, symbol | undefined>, {
      getPrototypeOf() { return null },
      setPrototypeOf() { return false },
      preventExtensions() { return false },
      ownKeys() {
        const rootIso = isolateOf(guard.#root)
        return [...new Set([...Reflect.ownKeys(rootIso), ...Reflect.ownKeys(ownMap)])]
      },
      has(_target, prop) {
        if (typeof prop === 'string' && Object.hasOwn(ownMap, prop)) return true
        return Reflect.has(isolateOf(guard.#root), prop)
      },
      getOwnPropertyDescriptor(_target, prop) {
        const rootIso = isolateOf(guard.#root)
        const hasOwnIso = typeof prop === 'string' && Object.hasOwn(ownMap, prop)
        const val = hasOwnIso ? ownMap[prop as string] : Reflect.get(rootIso, prop, rootIso)
        if (val === undefined && !hasOwnIso && !Reflect.has(rootIso, prop)) return undefined
        return { value: val, writable: true, enumerable: true, configurable: true }
      },
      get(_target, prop) {
        if (typeof prop === 'string' && Object.hasOwn(ownMap, prop)) return ownMap[prop]
        const rootIso = isolateOf(guard.#root)
        return Reflect.get(rootIso, prop, rootIso)
      },
      set(_target, prop, value, receiver) {
        if (internalIsolateDepth > 0 && receiver !== proxy && receiver && typeof receiver === 'object') {
          return Reflect.defineProperty(receiver as object, prop, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
          })
        }
        return false
      },
      defineProperty() { return false },
      deleteProperty() { return false },
    })
    trustedIsolateProxies.add(proxy)
    return proxy
  }

  bindIsolatedChildContext(
    ctx: object,
    parentCtx: object,
    state: GuardedUnitState,
    name: string,
    sym: symbol,
  ): void {
    let byName = this.#ownedIsolateSyms.get(state)
    if (!byName) {
      byName = new Map()
      this.#ownedIsolateSyms.set(state, byName)
    }
    let syms = byName.get(name)
    if (!syms) {
      syms = new Set()
      byName.set(name, syms)
    }
    syms.add(sym)

    const merged = Object.create(null) as Record<string, symbol>
    const parentOwn = this.#ownIsolateMapOf(parentCtx)
    for (const k of Object.keys(parentOwn)) merged[k] = parentOwn[k]!
    merged[name] = sym
    this.#contextIsolateMaps.set(ctx, merged)
    Object.defineProperty(ctx, ISOLATE, {
      value: this.#createReadonlyIsolateProxy(merged),
      enumerable: false,
      configurable: false,
      writable: false,
    })
  }

  trackOwnedRuntime(runtime: object, state: GuardedUnitState): void {
    let owners = this.#ownedRuntimes.get(runtime)
    if (!owners) {
      owners = new Set()
      this.#ownedRuntimes.set(runtime, owners)
    }
    owners.add(state)
  }

  hasOwnedRuntimeFiber(runtime: { fibers?: Iterable<{ ctx?: unknown }> }, state: GuardedUnitState): boolean {
    for (const fiber of runtime.fibers ?? []) {
      if (this.resolveStateForContext(fiber?.ctx) === state) {
        this.trackOwnedRuntime(runtime, state)
        return true
      }
    }
    return false
  }

  canDeleteOwnedRuntime(runtime: { fibers?: Iterable<unknown> }, state: GuardedUnitState): boolean {
    if (!this.#ownedRuntimes.get(runtime)?.has(state)) return false
    for (const _ of runtime.fibers ?? []) return false
    return true
  }

  /** 从私有上下文映射、原型链或 Cordis Fiber 父链解析调用方对应的单元权限状态。 */
  resolveStateForContext(ctx: unknown): GuardedUnitState | undefined {
    if (!ctx || typeof ctx !== 'object') return undefined
    const direct = this.#byContext.get(ctx)
    if (direct) return direct
    let proto = Object.getPrototypeOf(ctx) as object | null
    while (proto && proto !== (this.#root as unknown as object)) {
      const protoHit = this.#byContext.get(proto)
      if (protoHit) return protoHit
      proto = Object.getPrototypeOf(proto) as object | null
    }
    let fiber = unwrapGuardedTarget((ctx as { fiber?: unknown }).fiber) as { parent?: { fiber?: unknown } | null } | undefined
    const seen = new Set<object>()
    while (fiber && typeof fiber === 'object' && fiber !== this.#rootFiber && !seen.has(fiber)) {
      seen.add(fiber)
      const hit = this.#byFiber.get(fiber)
      if (hit) return hit
      const parentCtx = fiber.parent
      const parentHit = parentCtx && typeof parentCtx === 'object' ? this.#byContext.get(parentCtx) : undefined
      if (parentHit) return parentHit
      fiber = unwrapGuardedTarget(parentCtx?.fiber) as typeof fiber
    }
    return undefined
  }

  /** 校验当前 isolate 域内 provide / set 权限。 */
  assertIsolateProvide(caller: Context, state: GuardedUnitState, name: string) {
    const meta = this.#unitMeta.get(state)
    const callerSym = isolateOf(caller)[name]
    const rootSym = isolateOf(this.#root)[name]
    const owned = this.#ownedIsolateSyms.get(state)?.get(name)
    if (
      !meta
      || typeof callerSym !== 'symbol'
      || !owned?.has(callerSym)
      || callerSym === meta.baseIsolates[name]
      || callerSym === rootSym
    ) {
      throw new SlotError(`单元 ${state.unitId} 不得在 isolate 域之外 provide：${name}`)
    }
    this.assertWriteAction(
      state,
      { kind: 'service.isolate-provide', target: name },
      () => state.manifest.writes.isolateProvides.includes(name),
      `单元 ${state.unitId} 未在清单中声明该写边：isolate-provide:${name}`,
    )
    return meta
  }

  /** 统一执行单元侧 isolate-provide 的审计记录与释放跟踪。 */
  guardedProvide<R>(caller: Context, state: GuardedUnitState, name: string, exec: () => R): R {
    const meta = this.assertIsolateProvide(caller, state, name)
    const action = `service.isolate-provide:${name}`
    const k = `isolate-provide:${name}`
    const rec: RuntimeWrittenRecord = { kind: 'isolate-provide', target: name, action }
    state.runtimeWritten.push(rec)
    meta.onPerformed?.(rec, k)
    const audited = state.grant.trustedActionNodes.includes(action)
    if (audited) state.onAudit('AUDIT_TRUSTED_WRITE_ON', name, action, k)
    const dispose = exec()
    if (!audited || typeof dispose !== 'function') return dispose
    return (async () => {
      try {
        return await (dispose as () => Promise<unknown>)()
      } finally {
        state.onAudit('AUDIT_TRUSTED_WRITE_OFF', name, action, k)
      }
    }) as unknown as R
  }

  /** 在 root 上安装 Cordis `internal/get`、`internal/listener` 与原型级安全拦截器（对所有扩展单元上下文生效）。 */
  installGetHook(root: Context, owner: Context = root): () => void {
    const guard = this
    this.#root = root
    this.#rootFiber = root.fiber as unknown as object
    this.#ownerFiber = unwrapGuardedTarget(owner.fiber)
    this.#origIntercept = root.intercept
    rootGuards.set(root as unknown as object, this)

    const releaseProto = acquirePrototypeGuards(root)
    const onLifecycle = (fiber: Fiber) => {
      const raw = unwrapGuardedTarget(fiber)
      if (raw === this.#ownerFiber) {
        if (!this.#ownerAvailable()) this.#closeOwner()
        return
      }
      const state = this.#byFiber.get(raw)
      if (state && this.#unitFibers.get(state) === raw
        && (raw.uid === null || raw.state === FIBER_FAILED || raw.state === FIBER_DISPOSED)) {
        this.unregisterUnit(state)
      }
    }
    // 通知用于尽早清缓存；方法入口仍直接核对真实 Fiber，不能依赖监听器顺序。
    const offOwnerPlugin = root.on('internal/plugin', onLifecycle, { global: true, prepend: true })
    const offOwnerStatus = root.on('internal/status', onLifecycle, { global: true, prepend: true })
    const offGetHook = root.on('internal/get', ((callerCtx: unknown, prop: string | symbol, _error: unknown, next: () => unknown) => {
      const state = typeof prop === 'string' ? this.resolveStateForContext(callerCtx) : undefined
      let value: unknown
      if (state) {
        assertContextSafeForInternalRead(this, callerCtx, state)
        const savedActiveGuard = activeFiberReadGuard
        activeFiberReadGuard = this
        internalFiberDepth++
        try {
          value = next()
        } finally {
          internalFiberDepth--
          activeFiberReadGuard = savedActiveGuard
        }
      } else {
        value = next()
      }
      if (typeof prop !== 'string' || value === undefined || value === null || !state) return value
      return this.wrapService(prop, value, state)
    }) as never, { global: true, prepend: true })

    const offListenerHook = root.on('internal/listener', function (this: unknown, name: unknown) {
      const state = guard.resolveStateForContext(this)
      if (state) assertAllowedUnitEventName(state.unitId, name, '监听内核内部事件')
    } as never, { global: true, prepend: true })

    // 若 root.reflect 自身带自有覆盖属性（非标准 Cordis 原型方法），同样加固以防遮蔽原型钩子
    const rawReflect = unwrapCordisOriginal(root.reflect as unknown as object)
    const ownRestorers: Array<() => void> = []
    if (Object.hasOwn(rawReflect, 'get')) {
      ownRestorers.push(patchPrototypeMethod(rawReflect, 'get', (orig) => function (this: unknown, name: unknown, strict?: unknown) {
        const state = guard.resolveStateForContext((this as { ctx?: Context } | undefined)?.ctx)
        if (state && typeof name !== 'string') {
          throw new SlotError(`单元 ${state.unitId} 的服务名必须为字符串`)
        }
        const value = orig.call(unwrapGuardedTarget(this), name, strict)
        if (typeof name !== 'string' || value === undefined || value === null) return value
        return state ? guard.wrapService(name, value, state) : value
      }))
    }
    if (Object.hasOwn(rawReflect, 'provide')) {
      ownRestorers.push(patchPrototypeMethod(rawReflect, 'provide', (orig) => function (this: unknown, name: unknown, value: unknown, check?: unknown) {
        const caller = (this as { ctx?: Context } | undefined)?.ctx
        const state = guard.resolveStateForContext(caller)
        if (state && typeof name !== 'string') {
          throw new SlotError(`单元 ${state.unitId} 的服务名必须为字符串`)
        }
        if (!state || !caller || typeof name !== 'string') return orig.call(unwrapGuardedTarget(this), name, value, check)
        return guard.guardedProvide(caller, state, name, () => orig.call(unwrapGuardedTarget(this), name, value, check))
      }))
    }
    if (Object.hasOwn(rawReflect, 'set')) {
      ownRestorers.push(patchPrototypeMethod(rawReflect, 'set', (orig) => function (this: unknown, name: unknown, value: unknown, error?: unknown) {
        const caller = (this as { ctx?: Context } | undefined)?.ctx
        const state = guard.resolveStateForContext(caller)
        if (state) {
          if (typeof name !== 'string') {
            throw new SlotError(`单元 ${state.unitId} 的服务名必须为字符串`)
          }
          if (caller) guard.assertIsolateProvide(caller, state, name)
        }
        return orig.call(unwrapGuardedTarget(this), name, value, error)
      }))
    }

    return () => {
      // 父作用域开始撤销时，先终止方法调用许可，再恢复内部钩子。
      this.#closeOwner()
      offOwnerPlugin()
      offOwnerStatus()
      offListenerHook()
      offGetHook()
      for (let i = ownRestorers.length - 1; i >= 0; i--) ownRestorers[i]!()
      releaseProto()
      rootGuards.delete(root as unknown as object)
    }
  }

  #filteredStore(state: GuardedUnitState): object {
    const existing = this.#storeProxyCache.get(state)
    if (existing) return existing
    const rawReflect = unwrapCordisOriginal(this.#root!.reflect as unknown as object) as {
      store: Record<PropertyKey, { uid?: unknown; name?: unknown; isolate?: unknown; value?: unknown; ctx?: Context }>
    }
    const isAllowedImpl = (impl: { ctx?: Context } | undefined): boolean =>
      Boolean(impl?.ctx && this.resolveStateForContext(impl.ctx) === state)
    const sanitizeImpl = (impl: { uid?: unknown; name?: unknown; isolate?: unknown; value?: unknown; ctx?: Context }) => {
      if (internalFiberDepth > 0) return impl
      return Object.freeze({ uid: impl.uid, name: impl.name, isolate: impl.isolate, value: impl.value })
    }
    const proxy = new Proxy(rawReflect.store, {
      ownKeys(target) {
        return Reflect.ownKeys(target).filter((k) => isAllowedImpl(Reflect.get(target, k) as { ctx?: Context } | undefined))
      },
      has(target, prop) {
        return isAllowedImpl(Reflect.get(target, prop) as { ctx?: Context } | undefined)
      },
      get(target, prop) {
        const impl = Reflect.get(target, prop) as { uid?: unknown; name?: unknown; isolate?: unknown; value?: unknown; ctx?: Context } | undefined
        return isAllowedImpl(impl) ? sanitizeImpl(impl!) : undefined
      },
      getOwnPropertyDescriptor(target, prop) {
        const desc = Reflect.getOwnPropertyDescriptor(target, prop)
        const impl = desc?.value as { uid?: unknown; name?: unknown; isolate?: unknown; value?: unknown; ctx?: Context } | undefined
        if (!desc || !isAllowedImpl(impl)) return undefined
        return { ...desc, value: sanitizeImpl(impl!) }
      },
      set() { return false },
      defineProperty() { return false },
      deleteProperty() { return false },
    })
    this.#storeProxyCache.set(state, proxy)
    return proxy
  }

  #guardedReflectFor(callerCtx: Context, state: GuardedUnitState): object | undefined {
    if (!this.#root) return undefined
    const cached = this.#reflectProxyCache.get(callerCtx as unknown as object)
    if (cached) return cached
    const traceable = Reflect.get(this.#root, 'reflect', callerCtx) as object
    guardedServiceOwners.set(traceable, { guard: this, state })
    const guard = this
    const proxy = new Proxy(Object.create(null) as object, {
      getPrototypeOf() {
        return null
      },
      setPrototypeOf() {
        return false
      },
      preventExtensions() {
        return false
      },
      ownKeys() {
        return ['ctx', 'store']
      },
      has(_target, prop) {
        if (prop === 'ctx' || prop === 'store') return true
        if (
          prop === 'props'
          || prop === '_implCounter'
          || prop === '_getImpl'
          || prop === 'accessor'
          || prop === 'mixin'
          || prop === 'notify'
          || prop === ORIGINAL
        ) return false
        return Reflect.has(traceable, prop)
      },
      getOwnPropertyDescriptor(_target, prop) {
        if (prop === 'ctx') return { value: callerCtx, writable: false, enumerable: true, configurable: true }
        if (prop === 'store') return { value: guard.#filteredStore(state), writable: false, enumerable: true, configurable: true }
        return undefined
      },
      set() { return false },
      defineProperty() { return false },
      deleteProperty() { return false },
      get(_target, prop, receiver) {
        if (prop === ORIGINAL) return receiver
        if (prop === 'ctx') return callerCtx
        if (prop === 'store') return guard.#filteredStore(state)
        if (prop === '_getImpl') {
          if (internalGetImplDepth > 0 || oneShotGetImplTokens > 0) {
            const val = Reflect.get(traceable, prop, traceable)
            return typeof val === 'function' ? val.bind(traceable) : val
          }
          throw new SlotError(`单元 ${state.unitId} 不得直接读取内部服务实现表`)
        }
        if (prop === 'notify') {
          if (allowInternalNotifyDepth > 0) {
            const val = Reflect.get(traceable, prop, traceable)
            return typeof val === 'function' ? val.bind(traceable) : val
          }
          throw new SlotError(`单元 ${state.unitId} 不得直接调用内部服务通知接口：notify`)
        }
        if (prop === 'accessor' || prop === 'mixin' || prop === 'props' || prop === '_implCounter') {
          throw new SlotError(`单元 ${state.unitId} 不得全局修改或读取 ctx.reflect 属性定义：${String(prop)}`)
        }
        const val = Reflect.get(traceable, prop, traceable)
        return typeof val === 'function' ? val.bind(traceable) : val
      },
    })
    guardedProxyTargets.set(proxy, traceable)
    this.#reflectProxyCache.set(callerCtx as unknown as object, proxy)
    return proxy
  }

  #guardedEventsFor(callerCtx: Context, state: GuardedUnitState): object | undefined {
    if (!this.#root) return undefined
    const cached = this.#eventsProxyCache.get(callerCtx as unknown as object)
    if (cached) return cached
    const traceable = Reflect.get(this.#root, 'events', callerCtx) as object
    guardedServiceOwners.set(traceable, { guard: this, state })
    const proxy = new Proxy(Object.create(null) as object, {
      getPrototypeOf() {
        return null
      },
      setPrototypeOf() {
        return false
      },
      preventExtensions() {
        return false
      },
      ownKeys() {
        return ['ctx']
      },
      has(_target, prop) {
        if (prop === 'ctx') return true
        if (prop === '_hooks' || prop === '_resolve' || prop === 'dispatch' || prop === ORIGINAL) return false
        return Reflect.has(traceable, prop)
      },
      getOwnPropertyDescriptor(_target, prop) {
        if (prop === 'ctx') return { value: callerCtx, writable: false, enumerable: true, configurable: true }
        return undefined
      },
      set() { return false },
      defineProperty() { return false },
      deleteProperty() { return false },
      get(_target, prop, receiver) {
        if (prop === ORIGINAL) return receiver
        if (prop === 'ctx') return callerCtx
        if (prop === '_hooks' || prop === '_resolve' || prop === 'dispatch') {
          throw new SlotError(`单元 ${state.unitId} 不得直接访问内部事件结构：${String(prop)}`)
        }
        const val = Reflect.get(traceable, prop, traceable)
        return typeof val === 'function' ? val.bind(traceable) : val
      },
    })
    guardedProxyTargets.set(proxy, traceable)
    this.#eventsProxyCache.set(callerCtx as unknown as object, proxy)
    return proxy
  }

  #guardedRegistryFor(callerCtx: Context, state: GuardedUnitState): object | undefined {
    if (!this.#root) return undefined
    const cached = this.#registryProxyCache.get(callerCtx as unknown as object)
    if (cached) return cached
    const traceable = Reflect.get(this.#root, 'registry', callerCtx) as object
    guardedServiceOwners.set(traceable, { guard: this, state })
    const raw = unwrapCordisOriginal(traceable) as { get?: (p: unknown) => unknown }
    const blocked = new Set<PropertyKey>(['_internal', '_counter', 'size', 'resolve', 'get', 'keys', 'values', 'entries', 'forEach'])
    const guard = this
    const proxy = new Proxy(Object.create(null) as object, {
      getPrototypeOf() { return null },
      setPrototypeOf() { return false },
      preventExtensions() { return false },
      ownKeys() { return ['ctx'] },
      has(_target, prop) {
        if (prop === 'ctx') return true
        if (blocked.has(prop) || prop === 'has' || prop === 'delete' || prop === ORIGINAL) return false
        return Reflect.has(traceable, prop)
      },
      getOwnPropertyDescriptor(_target, prop) {
        if (prop === 'ctx') return { value: callerCtx, writable: false, enumerable: true, configurable: true }
        return undefined
      },
      set() { return false },
      defineProperty() { return false },
      deleteProperty() { return false },
      get(_target, prop, receiver) {
        if (prop === ORIGINAL) return receiver
        if (prop === 'ctx') return callerCtx
        if (prop === 'has') {
          return (plugin: unknown) => {
            internalRegistryDepth++
            let runtime: { fibers?: Iterable<{ ctx?: unknown }> } | undefined
            try {
              runtime = raw.get?.(plugin) as { fibers?: Iterable<{ ctx?: unknown }> } | undefined
            } finally {
              internalRegistryDepth--
            }
            return runtime ? guard.hasOwnedRuntimeFiber(runtime, state) : false
          }
        }
        if (prop === 'delete') {
          return (plugin: unknown) => {
            internalRegistryDepth++
            let runtime: { fibers?: Iterable<unknown> } | undefined
            try {
              runtime = raw.get?.(plugin) as { fibers?: Iterable<unknown> } | undefined
            } finally {
              internalRegistryDepth--
            }
            if (!runtime) return undefined
            if (!guard.canDeleteOwnedRuntime(runtime, state)) {
              throw new SlotError(`单元 ${state.unitId} 不得访问内部插件注册表：delete`)
            }
            const del = Reflect.get(traceable, 'delete', traceable) as (p: unknown) => unknown
            internalRegistryDepth++
            try {
              del.call(traceable, plugin)
            } finally {
              internalRegistryDepth--
            }
            return undefined
          }
        }
        if (blocked.has(prop)) {
          throw new SlotError(`单元 ${state.unitId} 不得访问内部插件注册表：${String(prop)}`)
        }
        const val = Reflect.get(traceable, prop, traceable)
        return typeof val === 'function' ? val.bind(traceable) : val
      },
    })
    guardedProxyTargets.set(proxy, traceable)
    this.#registryProxyCache.set(callerCtx as unknown as object, proxy)
    return proxy
  }

  guardedFiberFor(rawFiber: object, state: GuardedUnitState): object {
    const cached = this.#fiberProxyCache.get(rawFiber)
    if (cached) return cached
    const guard = this
    const blocked = new Set<PropertyKey>([
      'committed', '_store', 'provisions', 'runtime', 'config', 'inject',
      '_hooks', '_disposables', '_runner', '_release', '_error', '_revision',
      '_updateState', '_checkImpl', '_refresh', '_setEpoch', '_reload', '_unload',
    ])
    const safeValues = new Set<PropertyKey>(['uid', 'state', 'name'])
    const safeMethods = new Set<PropertyKey>(['dispose', 'assertActive', 'effect', 'restart', 'update', 'getEffects'])
    const ownedParent = (): unknown => {
      const p = (rawFiber as { parent?: unknown }).parent
      return p && guard.resolveStateForContext(p) === state ? p : undefined
    }
    const ownedCtx = (): unknown => {
      const c = (rawFiber as { ctx?: unknown }).ctx
      return c && guard.resolveStateForContext(c) === state ? c : undefined
    }
    const proxy = new Proxy(Object.create(null) as object, {
      getPrototypeOf() { return null },
      setPrototypeOf() { return false },
      preventExtensions() { return false },
      ownKeys() {
        const keys = ['uid', 'state', 'name', 'ctx', 'context']
        if (ownedParent() !== undefined) keys.push('parent')
        return keys
      },
      has(_target, prop) {
        if (prop === 'parent') return ownedParent() !== undefined
        if (prop === 'ctx' || prop === 'context') return ownedCtx() !== undefined
        if (prop === 'await' || safeValues.has(prop) || safeMethods.has(prop)) return true
        return false
      },
      getOwnPropertyDescriptor(_target, prop) {
        if (prop === 'parent') {
          const p = ownedParent()
          return p !== undefined ? { value: p, writable: false, enumerable: true, configurable: true } : undefined
        }
        if (prop === 'ctx' || prop === 'context') {
          const c = ownedCtx()
          return c !== undefined ? { value: c, writable: false, enumerable: true, configurable: true } : undefined
        }
        if (safeValues.has(prop)) {
          return { value: Reflect.get(rawFiber, prop, rawFiber), writable: false, enumerable: true, configurable: true }
        }
        return undefined
      },
      set() { return false },
      defineProperty() { return false },
      deleteProperty() { return false },
      get(_target, prop, receiver) {
        if (prop === ORIGINAL) return receiver
        if (blocked.has(prop)) {
          throw new SlotError(`单元 ${state.unitId} 不得访问内部 Fiber 结构：${String(prop)}`)
        }
        if (prop === 'parent') return ownedParent()
        if (prop === 'ctx' || prop === 'context') return ownedCtx()
        if (prop === 'await') {
          const fn = Reflect.get(rawFiber, 'await', rawFiber)
          return typeof fn === 'function'
            ? async () => {
                await (fn as () => Promise<unknown>).call(rawFiber)
                return proxy
              }
            : undefined
        }
        if (safeValues.has(prop)) return Reflect.get(rawFiber, prop, rawFiber)
        if (safeMethods.has(prop)) {
          const fn = Reflect.get(rawFiber, prop, rawFiber)
          return typeof fn === 'function' ? fn.bind(rawFiber) : undefined
        }
        return undefined
      },
    })
    guardedProxyTargets.set(proxy, rawFiber)
    this.#fiberProxyCache.set(rawFiber, proxy)
    return proxy
  }

  wrapPluginHandle(guardedFiber: object, rawHandle: { then?: (onFulfilled?: unknown, onRejected?: unknown) => unknown }): object {
    const wrappedThen = (onFulfilled?: unknown, onRejected?: unknown) => {
      const guardedPromise = rawHandle.then
        ? Promise.resolve(rawHandle.then(() => guardedFiber))
        : Promise.resolve(guardedFiber)
      return guardedPromise.then(
        typeof onFulfilled === 'function' ? (onFulfilled as (value: unknown) => unknown) : undefined,
        typeof onRejected === 'function' ? (onRejected as (reason: unknown) => unknown) : undefined,
      )
    }
    return new Proxy(Object.create(null) as object, {
      getPrototypeOf() { return null },
      setPrototypeOf() { return false },
      preventExtensions() { return false },
      ownKeys() {
        return ['then', ...Reflect.ownKeys(guardedFiber)]
      },
      has(_target, prop) {
        if (prop === 'then') return true
        return Reflect.has(guardedFiber, prop)
      },
      getOwnPropertyDescriptor(_target, prop) {
        if (prop === 'then') {
          return {
            value: wrappedThen,
            writable: false,
            enumerable: true,
            configurable: true,
          }
        }
        return Reflect.getOwnPropertyDescriptor(guardedFiber, prop)
      },
      set() { return false },
      defineProperty() { return false },
      deleteProperty() { return false },
      get(_target, prop, receiver) {
        if (prop === ORIGINAL) return receiver
        if (prop === 'then') return wrappedThen
        return Reflect.get(guardedFiber, prop, guardedFiber)
      },
    })
  }

  /** 为 unitCtx.extend / isolate / plugin 创建的子上下文继承私有映射与受限 Fiber 访问。 */
  hardenChildContext(ctx: object, state: GuardedUnitState, _parentCtx?: object): void {
    knownContexts.set(ctx, this)
    this.#byContext.set(ctx, state)
    this.#installFiberGetter(ctx, state)
    this.#installContextAccessors(ctx, state)
  }

  #installFiberGetter(ctx: object, state: GuardedUnitState): void {
    const desc = Object.getOwnPropertyDescriptor(ctx, 'fiber')
    if (desc && !desc.configurable) return
    const rawFiber = unwrapGuardedTarget((ctx as { fiber?: unknown }).fiber)
    if (!rawFiber || typeof rawFiber !== 'object' || rawFiber === this.#rootFiber) return
    knownFibers.set(rawFiber, this)
    this.#byFiber.set(rawFiber, state)
    const guard = this
    const fiberGetter = function (this: Context) {
      if (guard.resolveStateForContext(this) !== state) {
        throw new SlotError(`单元 ${state.unitId} 的 fiber 上下文与当前权限状态不匹配`)
      }
      if (internalFiberDepth > 0 && (activeFiberReadGuard === undefined || activeFiberReadGuard === guard)) {
        return rawFiber
      }
      return guard.guardedFiberFor(rawFiber, state)
    }
    trustedFiberGetters.add(fiberGetter)
    Object.defineProperty(ctx, 'fiber', {
      enumerable: true,
      configurable: false,
      get: fiberGetter,
    })
  }

  #installContextAccessors(ctx: object, state: GuardedUnitState): void {
    if (!this.#root) return
    const guard = this
    const installGetter = (prop: 'reflect' | 'events' | 'registry', getterFn: (this: Context) => unknown) => {
      const desc = Object.getOwnPropertyDescriptor(ctx, prop)
      if (desc && !desc.configurable) return
      trustedContextAccessors.add(getterFn)
      Object.defineProperty(ctx, prop, {
        enumerable: true,
        configurable: false,
        get: getterFn,
      })
    }
    installGetter('reflect', function (this: Context) {
      if (guard.resolveStateForContext(this) !== state) {
        throw new SlotError(`单元 ${state.unitId} 的 reflect 上下文与当前权限状态不匹配`)
      }
      return guard.#guardedReflectFor(this, state)
    })
    installGetter('events', function (this: Context) {
      if (guard.resolveStateForContext(this) !== state) {
        throw new SlotError(`单元 ${state.unitId} 的 events 上下文与当前权限状态不匹配`)
      }
      return guard.#guardedEventsFor(this, state)
    })
    installGetter('registry', function (this: Context) {
      if (guard.resolveStateForContext(this) !== state) {
        throw new SlotError(`单元 ${state.unitId} 的 registry 上下文与当前权限状态不匹配`)
      }
      if (internalRegistryDepth > 0) {
        return Reflect.get(guard.#root!, 'registry', this)
      }
      return guard.#guardedRegistryFor(this, state)
    })
  }

  /** 对指定上下文及其 Fiber 施加统一的 Guard 权限绑定与接口裁剪（用于 uctx、unitCtx 与 unit-scope）。 */
  hardenUnitContext(
    ctx: Context,
    base: Context,
    state: GuardedUnitState,
    options: { onPerformed?: (record: RuntimeWrittenRecord, auditKey: string) => void; inheritIsolates?: readonly string[] } = {},
  ): void {
    if (options.inheritIsolates !== undefined && !Object.hasOwn(ctx, ISOLATE)) {
      const baseIso = isolateOf(base)
      const iso = Object.create(null) as Record<string, symbol>
      for (const name of options.inheritIsolates) {
        if (baseIso[name]) iso[name] = baseIso[name]!
      }
      this.#contextIsolateMaps.set(ctx as unknown as object, iso)
      Object.defineProperty(ctx, ISOLATE, {
        value: this.#createReadonlyIsolateProxy(iso),
        enumerable: false,
        configurable: false,
        writable: false,
      })
    }
    if (!this.#unitMeta.has(state)) {
      const rawBaseIso = isolateOf(base)
      const snapBase = Object.create(null) as Record<string, symbol | undefined>
      for (let cur: object | null = rawBaseIso; cur && cur !== Object.prototype; cur = Object.getPrototypeOf(cur) as object | null) {
        for (const k of Object.keys(cur)) {
          if (!(k in snapBase)) snapBase[k] = (cur as Record<string, symbol | undefined>)[k]
        }
      }
      this.#unitMeta.set(state, { baseIsolates: Object.freeze(snapBase), onPerformed: options.onPerformed })
    }
    const rawFiber = unwrapGuardedTarget(ctx.fiber as unknown as object | undefined)
    // 只登记扩展单元自身 Fiber，严禁登记 base（非隔离单元的 scopeCtx 即为 root），以免污染内核根上下文
    if (rawFiber && typeof rawFiber === 'object' && rawFiber !== this.#rootFiber) {
      knownFibers.set(rawFiber, this)
      this.#byFiber.set(rawFiber, state)
    }
    knownContexts.set(ctx as unknown as object, this)
    this.#byContext.set(ctx as unknown as object, state)
    this.#installFiberGetter(ctx as unknown as object, state)
    this.#installContextAccessors(ctx as unknown as object, state)
    if (Object.hasOwn(ctx, 'intercept')) return

    const guard = this
    const origIntercept = this.#origIntercept ?? ctx.intercept
    const guardedIntercept = function (this: Context, name: string, config: unknown) {
      guard.assertWriteAction(
        state,
        { kind: 'service.intercept', target: name },
        () => state.manifest.writes.intercepts.includes(name),
        `单元 ${state.unitId} 未在清单中声明该写边：intercept:${name}`,
      )
      const action = `service.intercept:${name}`
      const k = `intercept:${name}`
      const rec: RuntimeWrittenRecord = { kind: 'intercept', target: name, action }
      state.runtimeWritten.push(rec)
      options.onPerformed?.(rec, k)
      if (state.grant.trustedActionNodes.includes(action)) state.onAudit('AUDIT_TRUSTED_WRITE_ON', name, action, k)
      internalExtendDepth++
      try {
        return origIntercept.call(this, name, config)
      } finally {
        internalExtendDepth--
      }
    }

    Object.defineProperty(ctx, 'intercept', {
      value: guardedIntercept,
      enumerable: true,
      configurable: false,
      writable: false,
    })
  }

  /** 为单个扩展单元构建裁剪后的 Cordis 上下文代理层。 */
  createUnitContext(
    ctx: Context,
    base: Context,
    state: GuardedUnitState,
    options: { onPerformed?: (record: RuntimeWrittenRecord, auditKey: string) => void } = {},
  ): Context {
    const fiber = unwrapGuardedTarget(ctx.fiber)
    if (fiber !== this.#rootFiber) this.#unitFibers.set(state, fiber)
    this.hardenUnitContext(ctx, base, state, options)
    const unitCtx: Context = ctx.extend({})
    this.hardenUnitContext(unitCtx, base, state, options)
    return unitCtx
  }

  /** WriteAuthorizer 接口：实现位与机制插槽的同步写边授权。 */
  authorize(
    caller: CallerCtx,
    request: WriteRequest,
    phase?: 'check' | 'commit',
    onPerformed?: (key: string) => void,
    fallbackState?: GuardedUnitState,
  ): void {
    if (phase !== undefined) {
      this.#authorizeSlotWrite(caller, request, phase, onPerformed, fallbackState)
      return
    }
    if (guardSlotWrites.has(request)) throw new SlotError('两阶段写边请求不能改用旧授权路径')
    const state = this.resolveStateForContext(caller) ?? fallbackState
    if (!state) {
      throw new SlotError('写边调用方缺少有效的单元权限状态')
    }

    if (request.kind === 'select') {
      const evalRes = evaluatePermissionTree(state.grant.tree, state.subject, { kind: 'impl.select', target: request.slot })
      if (evalRes.effect !== 'allow') {
        throw new SlotError(`单元 ${state.unitId} 不得代用户选择实现位：${request.slot}`)
      }
      return
    }

    if (request.kind === 'registry') {
      throw new SlotError(`单元 ${state.unitId} 不得在运行期直接写入 registry：${request.registry}`)
    }

    if (request.kind === 'register') {
      const actionReq: PermissionActionRequest = { kind: 'impl.register', target: request.slot }
      this.assertWriteAction(
        state,
        actionReq,
        () => state.manifest.registers.some((r) => r.slot === request.slot && r.name === request.name),
        `单元 ${state.unitId} 未在清单中声明该写边：register:${request.slot}#${request.name}`,
      )
      const k = `register:${request.slot}#${request.name}`
      state.runtimeWritten.push({ kind: 'impl', target: request.slot, action: formatActionNode(actionReq) })
      onPerformed?.(k)
      return
    }

    if (request.kind === 'hook') {
      const kind = mechanismActionKind(request.phase)
      const actionReq: PermissionActionRequest = { kind, target: request.slot, phase: request.phase }
      this.assertWriteAction(
        state,
        actionReq,
        () => state.manifest.writes.hooks.some((h) => h.slot === request.slot && h.phase === request.phase),
        `单元 ${state.unitId} 未在清单中声明该写边：hook:${request.slot}@${request.phase}`,
      )
      const k = `hook:${request.slot}@${request.phase}`
      const node = formatActionNode(actionReq)
      state.runtimeWritten.push({ kind: 'mechanism', target: request.slot, action: node })
      onPerformed?.(k)
      if (state.grant.trustedActionNodes.includes(node)) {
        state.onAudit('AUDIT_TRUSTED_WRITE_ON', request.slot, node, k)
      }
    }
  }

  #assertSlotWriteLive(caller: CallerCtx, entry: GuardSlotWrite, fallbackState?: GuardedUnitState): void {
    const state = this.resolveStateForContext(caller) ?? fallbackState
    if (entry.owner !== this || entry.caller !== caller || entry.phase === 'released'
      || state !== entry.state || (fallbackState !== undefined && fallbackState !== entry.state)
      || this.#byUnit.get(entry.state.unitId) !== entry.state || !this.#unitAvailable(entry.state)) {
      throw new SlotError('写边请求的原单元实例已失活或不匹配')
    }
  }

  #checkSlotPermission(state: GuardedUnitState, request: SlotWriteRequest) {
    const actionReq: PermissionActionRequest = request.kind === 'register'
      ? { kind: 'impl.register', target: request.slot }
      : { kind: mechanismActionKind(request.phase), target: request.slot, phase: request.phase }
    const k = request.kind === 'register'
      ? `register:${request.slot}#${request.name}`
      : `hook:${request.slot}@${request.phase}`
    this.assertWriteAction(state, actionReq, () => request.kind === 'register'
      ? state.manifest.registers.some((r) => r.slot === request.slot && r.name === request.name)
      : state.manifest.writes.hooks.some((h) => h.slot === request.slot && h.phase === request.phase),
    `单元 ${state.unitId} 未在清单中声明该写边：${k}`)
    const action = formatActionNode(actionReq)
    const written: RuntimeWrittenRecord = { kind: request.kind === 'register' ? 'impl' : 'mechanism', target: request.slot, action }
    return { key: k, action, written }
  }

  #authorizeSlotWrite(
    caller: CallerCtx,
    request: WriteRequest,
    phase: 'check' | 'commit',
    onPerformed?: (key: string) => void,
    fallbackState?: GuardedUnitState,
  ): void {
    if ((phase !== 'check' && phase !== 'commit') || (request.kind !== 'register' && request.kind !== 'hook')) {
      throw new SlotError('两阶段授权只用于标准槽位登记')
    }
    let entry = guardSlotWrites.get(request)
    if (!entry) {
      if (phase !== 'check') throw new SlotError('写边提交缺少同一授权器的前置校验')
      const state = this.resolveStateForContext(caller) ?? fallbackState
      if (!state) throw new SlotError('写边调用方缺少有效的单元权限状态')
      entry = {
        owner: this, caller, state, request: Object.freeze({ ...request }),
        phase: 'checked', audit: 'none', auditKey: `slot-write:${++slotWriteSequence}`,
      }
      this.#assertSlotWriteLive(caller, entry, fallbackState)
      this.#checkSlotPermission(state, request)
      guardSlotWrites.set(request, entry)
      return
    }
    this.#assertSlotWriteLive(caller, entry, fallbackState)
    const original = entry.request
    if (request.kind !== original.kind || request.slot !== original.slot
      || (request.kind === 'register' && original.kind === 'register' && request.name !== original.name)
      || (request.kind === 'hook' && original.kind === 'hook' && request.phase !== original.phase)) {
      throw new SlotError('写边请求在校验后发生变化')
    }
    const permitted = this.#checkSlotPermission(entry.state, original)
    if (phase === 'check') return
    if (entry.phase !== 'checked') throw new SlotError('同一写边请求只能提交一次')
    entry.phase = 'committing'
    entry.state.runtimeWritten.push(permitted.written)
    onPerformed?.(permitted.key)
    this.#assertSlotWriteLive(caller, entry, fallbackState)
    if (original.kind === 'hook' && entry.state.grant.trustedActionNodes.includes(permitted.action)) {
      // 必须在通知前登记：ON 接收器可能同步卸载，或在写报告后抛错。
      entry.audit = 'on'
      entry.auditAction = permitted.action
      entry.state.onAudit('AUDIT_TRUSTED_WRITE_ON', original.slot, permitted.action, entry.auditKey)
    }
    this.#assertSlotWriteLive(caller, entry, fallbackState)
    entry.phase = 'committed'
  }

  released(caller: CallerCtx, request: WriteRequest, fallbackState?: GuardedUnitState): void {
    const entry = guardSlotWrites.get(request)
    if (entry) {
      if (entry.owner !== this || entry.caller !== caller) throw new SlotError('写边释放与原授权器或调用方不匹配')
      if (entry.phase === 'released') return
      entry.phase = 'released'
      if (entry.audit !== 'on') return
      entry.audit = 'off'
      entry.state.onAudit('AUDIT_TRUSTED_WRITE_OFF', entry.request.slot, entry.auditAction, entry.auditKey)
      return
    }
    if (request.kind !== 'hook') return
    const state = this.resolveStateForContext(caller) ?? fallbackState
    if (!state) return
    const k = `hook:${request.slot}@${request.phase}`
    const action = formatActionNode({ kind: mechanismActionKind(request.phase), target: request.slot, phase: request.phase })
    if (!state.grant.trustedActionNodes.includes(action)) return
    state.onAudit('AUDIT_TRUSTED_WRITE_OFF', request.slot, action, k)
  }

  /** 返回单元运行时代理：统一包裹服务与槽位以封堵 cordis.original 与内部控制 Symbol，并按契约方法表拦截受控调用。 */
  wrapService<T>(serviceName: string, value: T, state: GuardedUnitState): T {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value
    if ((value as Record<symbol, unknown>)[GUARD_WRAPPED] === true) return value
    const methodRules = state.grant.serviceMethods[serviceName]

    const obj = value as unknown as object
    let byObj = this.#proxyCache.get(state)
    if (!byObj) {
      byObj = new WeakMap()
      this.#proxyCache.set(state, byObj)
    }
    let byName = byObj.get(obj)
    if (!byName) {
      byName = new Map()
      byObj.set(obj, byName)
    }
    const cached = byName.get(serviceName)
    if (cached !== undefined) return cached as T

    const guard = this
    const isControlSymbol = (prop: PropertyKey): boolean =>
      prop === ORIGINAL || HIDDEN_SERVICE_SYMBOLS.has(prop) || BLOCKED_SERVICE_SYMBOLS.has(prop)
    const wrapMethod = (prop: string, raw: (...args: unknown[]) => unknown): ((...args: unknown[]) => unknown) => {
      const rule = methodRules ? resolveMethodRule(methodRules, prop) : undefined
      if (!rule) return raw.bind(obj)
      return function (this: unknown, ...args: unknown[]) {
        return guard.invokeGuardedMethod(
          state,
          serviceName,
          prop,
          rule,
          () => Reflect.apply(raw, obj, args),
        )
      }
    }
    const readSymbolOrBlocked = (prop: symbol): unknown => {
      if (HIDDEN_SERVICE_SYMBOLS.has(prop)) return undefined
      if (BLOCKED_SERVICE_SYMBOLS.has(prop)) {
        throw new SlotError(`单元 ${state.unitId} 不得访问服务 ${serviceName} 的内部控制标识：${String(prop)}`)
      }
      return Reflect.get(obj, prop, obj)
    }

    let wrapped: unknown
    if (typeof value === 'function') {
      const rule = methodRules ? resolveMethodRule(methodRules, '$') : undefined
      const facade = function (this: unknown, ...args: unknown[]) {
        return Reflect.apply(value as (...a: unknown[]) => unknown, this, args)
      }
      Object.defineProperty(facade, 'name', {
        value: (value as { name?: string }).name ?? '',
        configurable: true,
      })
      wrapped = new Proxy(facade, {
        getPrototypeOf() { return Reflect.getPrototypeOf(obj) },
        ownKeys(target) {
          const nonConfigurable = Reflect.ownKeys(target).filter(
            (k) => Reflect.getOwnPropertyDescriptor(target, k)?.configurable === false,
          )
          const visible = Reflect.ownKeys(obj).filter((k) => !isControlSymbol(k))
          return [...new Set([...nonConfigurable, ...visible])]
        },
        has(_target, prop) {
          if (isControlSymbol(prop)) return false
          return Reflect.has(obj, prop)
        },
        getOwnPropertyDescriptor(target, prop) {
          if (isControlSymbol(prop)) return undefined
          const targetDesc = Reflect.getOwnPropertyDescriptor(target, prop)
          if (targetDesc && targetDesc.configurable === false) return targetDesc
          const desc = Reflect.getOwnPropertyDescriptor(obj, prop)
          if (!desc) return undefined
          if ('value' in desc && typeof prop === 'string' && typeof desc.value === 'function' && !(prop in Function.prototype)) {
            return { ...desc, value: wrapMethod(prop, desc.value as (...a: unknown[]) => unknown), configurable: true }
          }
          return { ...desc, configurable: true }
        },
        get(target, prop, receiver) {
          if (prop === GUARD_WRAPPED) return true
          if (prop === ORIGINAL) return receiver
          if (prop === 'prototype') return Reflect.get(target, prop, target)
          if (typeof prop === 'symbol') return readSymbolOrBlocked(prop)
          const raw = Reflect.get(obj, prop, obj)
          if (typeof raw !== 'function') return raw
          if (prop in Function.prototype) return raw
          return wrapMethod(prop, raw as (...a: unknown[]) => unknown)
        },
        set() { return false },
        defineProperty() { return false },
        deleteProperty() { return false },
        setPrototypeOf() { return false },
        apply(_target, thisArg, args) {
          if (!rule) return Reflect.apply(value as (...a: unknown[]) => unknown, thisArg, args)
          return guard.invokeGuardedMethod(
            state,
            serviceName,
            '$',
            rule,
            () => Reflect.apply(value as (...a: unknown[]) => unknown, thisArg, args),
          )
        },
        construct(_target, args, newTarget) {
          const targetNew = newTarget === wrapped ? value : newTarget
          if (!rule) {
            return Reflect.construct(value as new (...a: unknown[]) => unknown, args, targetNew as (...a: unknown[]) => unknown) as object
          }
          return guard.invokeGuardedMethod(
            state,
            serviceName,
            '$',
            rule,
            () => Reflect.construct(value as new (...a: unknown[]) => unknown, args, targetNew as (...a: unknown[]) => unknown) as object,
            true,
          ) as object
        },
      })
    } else {
      const facade = Object.create(null) as object
      wrapped = new Proxy(facade, {
        getPrototypeOf() { return Reflect.getPrototypeOf(obj) },
        ownKeys() {
          return Reflect.ownKeys(obj).filter((k) => !isControlSymbol(k))
        },
        has(_target, prop) {
          if (isControlSymbol(prop)) return false
          return Reflect.has(obj, prop)
        },
        getOwnPropertyDescriptor(_target, prop) {
          if (isControlSymbol(prop)) return undefined
          const desc = Reflect.getOwnPropertyDescriptor(obj, prop)
          if (!desc) return undefined
          if ('value' in desc && typeof prop === 'string' && typeof desc.value === 'function') {
            return { ...desc, value: wrapMethod(prop, desc.value as (...a: unknown[]) => unknown), configurable: true }
          }
          return { ...desc, configurable: true }
        },
        get(_target, prop, receiver) {
          if (prop === GUARD_WRAPPED) return true
          if (prop === ORIGINAL) return receiver
          if (typeof prop === 'symbol') return readSymbolOrBlocked(prop)
          const raw = Reflect.get(obj, prop, obj)
          if (typeof raw !== 'function') return raw
          return wrapMethod(prop, raw as (...a: unknown[]) => unknown)
        },
        set() { return false },
        defineProperty() { return false },
        deleteProperty() { return false },
        setPrototypeOf() { return false },
      })
    }
    byName.set(serviceName, wrapped)
    return wrapped as T
  }

  /** 执行同步写边动作校验：必须同时满足清单声明 + 编译后策略树允许。 */
  assertWriteAction(
    state: GuardedUnitState,
    actionReq: PermissionActionRequest,
    manifestDeclared: () => boolean,
    deniedMessage: string,
  ): void {
    if (!manifestDeclared()) throw new SlotError(deniedMessage)
    const evaluated = evaluatePermissionTree(state.grant.tree, state.subject, actionReq, 'deny')
    if (evaluated.effect !== 'allow') throw new SlotError(deniedMessage)
  }

  private invokeGuardedMethod(
    state: GuardedUnitState,
    serviceName: string,
    methodName: string,
    rule: ServiceMethodPolicyRule | undefined,
    exec: () => unknown,
    syncOnly = false,
  ): unknown {
    if (!rule) return exec()
    if (!this.#unitAvailable(state)) {
      const error = new SlotError(`单元已失活或暂不可用，不能调用 ${serviceName}#${methodName}：${state.unitId}`)
      if (rule.async === true && !syncOnly) return Promise.reject(error)
      throw error
    }
    const kind: ActionKind = serviceInvokeActionKind(rule.mode)
    const req: PermissionActionRequest = {
      kind,
      target: serviceName,
      method: methodName,
      mode: rule.mode,
      async: rule.async === true,
    }
    const node = formatActionNode(req)
    let effect: PermissionEffect
    if (state.approvedActions.has(node)) {
      effect = 'allow'
    } else {
      effect = evaluatePermissionTree(state.grant.tree, state.subject, req, 'allow').effect
    }

    if (effect === 'allow') return exec()

    if (effect === 'deny') {
      const error = methodName === 'select'
        ? new SlotError(`单元 ${state.unitId} 不得代用户选择实现位（禁止调用 ${serviceName}#${methodName}）`)
        : new SlotError(`单元 ${state.unitId} 无权调用 ${serviceName}#${methodName}（策略：${rule.policy}）`)
      if (rule.async === true && !syncOnly) return Promise.reject(error)
      throw error
    }

    // effect === 'escalate'：仅允许在 async: true 且非同步 construct 调用时触发混合按需提权
    if (rule.async !== true || syncOnly) {
      throw new SlotError(`同步方法禁止触发按需提权：${serviceName}#${methodName}`)
    }

    return (async () => {
      if (!this.#unitAvailable(state)) {
        throw new SlotError(`单元在等待权限确认前已卸载或暂不可用：${state.unitId}`)
      }
      if (state.approvedActions.has(node)) return exec()
      if (!state.escalateRuntime) {
        throw new SlotError(`当前运行环境未绑定信任裁决器，无法为 ${serviceName}#${methodName} 提权`)
      }

      let inflight = state.inflightEscalations.get(node)
      if (!inflight) {
        const detail: ConsentActionDetail = {
          node,
          kind,
          target: serviceName,
          method: methodName,
          mode: rule.mode,
        }
        inflight = state.escalateRuntime(detail).finally(() => {
          state.inflightEscalations.delete(node)
        })
        state.inflightEscalations.set(node, inflight)
      }

      const approved = await inflight
      if (!this.#unitAvailable(state)) {
        throw new SlotError(`单元在等待权限确认期间已卸载或暂不可用：${state.unitId}`)
      }
      if (!approved) {
        throw new SlotError(`用户拒绝了单元 ${state.unitId} 调用 ${serviceName}#${methodName}`)
      }
      state.approvedActions.add(node)
      state.onAudit('AUDIT_TRUSTED_WRITE_ON', serviceName, node, node)
      // 审计通知可同步触发所属实例的撤销，进入方法体前仍以原实例为准。
      if (!this.#unitAvailable(state)) throw new SlotError(`单元在权限确认后已失活或暂不可用：${state.unitId}`)
      return exec()
    })()
  }
}

function resolveMethodRule(
  methodRules: Readonly<Record<string, ServiceMethodPolicyRule>>,
  method: string,
): ServiceMethodPolicyRule | undefined {
  return methodRules[method] ?? methodRules['*']
}

export function unwrapCordisOriginal<T extends object>(obj: T): T {
  return ((obj as Record<symbol, unknown>)[ORIGINAL] as T | undefined) ?? obj
}
