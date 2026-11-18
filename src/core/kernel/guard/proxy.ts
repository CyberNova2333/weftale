// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// Cordis 内核级 Guard Proxy 层（AOP 代理拦截 + 混合按需异步提权）。
//
// - 同步判定零轮询：依托 Phase A 编译好的不可变 UnitPolicyGrant，在 ctx.get / ctx[prop] / intercept /
//   isolate-provide / ImplSlot / MechanismSlot / Registry 及服务方法入口执行 O(1) 同步策略拦截。
// - 混合模式按需提权：仅当契约方法显式声明 async: true 且 policy === 'ask-on-use' 时，悬停返回的 Promise、
//   聚合并发请求并唤醒独立信任页 trust.decide()；同步 API 永不挂起、不用 queueMicrotask 延后。

import type { Context } from 'cordis'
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

const ORIGINAL = Symbol.for('cordis.original')
const ISOLATE = Symbol.for('cordis.isolate')
const GUARD_WRAPPED = Symbol('weftale.guard.wrapped')
export const GUARD_UNIT_STATE = Symbol('weftale.guard.unit-state')

const isolateOf = (ctx: unknown): Record<string, symbol | undefined> =>
  ((ctx as Record<symbol, Record<string, symbol | undefined> | undefined>)[ISOLATE]) ?? {}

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

export function resolveUnitState(ctx: unknown): GuardedUnitState | undefined {
  if (!ctx || typeof ctx !== 'object') return undefined
  return (ctx as Record<symbol, GuardedUnitState | undefined>)[GUARD_UNIT_STATE]
}

export class KernelGuard implements WriteAuthorizer {
  readonly #byUnit = new Map<string, GuardedUnitState>()
  readonly #proxyCache = new WeakMap<GuardedUnitState, WeakMap<object, Map<string, unknown>>>()

  registerUnit(state: GuardedUnitState): void {
    this.#byUnit.set(state.unitId, state)
  }

  unregisterUnit(unitId: string): void {
    const state = this.#byUnit.get(unitId)
    if (state) {
      state.active = false
      this.#byUnit.delete(unitId)
    }
  }

  getUnit(unitId: string): GuardedUnitState | undefined {
    return this.#byUnit.get(unitId)
  }

  /** 在 root 上安装 Cordis `internal/get` 瀑布拦截器（对所有扩展单元上下文生效）。 */
  installGetHook(root: Context): () => void {
    return root.on('internal/get', ((callerCtx: unknown, prop: string | symbol, _error: unknown, next: () => unknown) => {
      const value = next()
      if (typeof prop !== 'string' || value === undefined || value === null) return value
      const state = resolveUnitState(callerCtx)
      if (!state) return value
      return this.wrapService(prop, value, state)
    }) as never, { global: true })
  }

  /** 为单个扩展单元构建裁剪后的 Cordis 上下文代理层。 */
  createUnitContext(
    ctx: Context,
    base: Context,
    state: GuardedUnitState,
    options: { onPerformed?: (record: RuntimeWrittenRecord, auditKey: string) => void } = {},
  ): Context {
    const baseIsolates = isolateOf(base)
    const guard = this

    const unitCtx: Context = ctx.extend({
      get(this: Context, name: string, strict?: boolean) {
        const original = Reflect.get(Object.getPrototypeOf(unitCtx) as object, 'get', this) as (n: string, s?: boolean) => unknown
        const value = original.call(this, name, strict)
        if (value === undefined || value === null) return value
        return guard.wrapService(name, value, state)
      },
      intercept(this: Context, name: string, config: unknown) {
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
        const original = Reflect.get(Object.getPrototypeOf(unitCtx) as object, 'intercept', this) as (n: string, c: unknown) => Context
        return original.call(this, name, config)
      },
      provide(this: Context, name: string, value: unknown, check?: unknown) {
        if (isolateOf(this)[name] === baseIsolates[name]) {
          throw new SlotError(`单元 ${state.unitId} 不得在 isolate 域之外 provide：${name}`)
        }
        guard.assertWriteAction(
          state,
          { kind: 'service.isolate-provide', target: name },
          () => state.manifest.writes.isolateProvides.includes(name),
          `单元 ${state.unitId} 未在清单中声明该写边：isolate-provide:${name}`,
        )
        const action = `service.isolate-provide:${name}`
        const k = `isolate-provide:${name}`
        const rec: RuntimeWrittenRecord = { kind: 'isolate-provide', target: name, action }
        state.runtimeWritten.push(rec)
        options.onPerformed?.(rec, k)
        const audited = state.grant.trustedActionNodes.includes(action)
        if (audited) state.onAudit('AUDIT_TRUSTED_WRITE_ON', name, action, k)
        const original = Reflect.get(Object.getPrototypeOf(unitCtx) as object, 'provide', this) as (n: string, v: unknown, c?: unknown) => () => Promise<void>
        const dispose = original.call(this, name, value, check)
        if (!audited || typeof dispose !== 'function') return dispose
        return async () => {
          try {
            return await dispose()
          } finally {
            state.onAudit('AUDIT_TRUSTED_WRITE_OFF', name, action, k)
          }
        }
      },
    } as Partial<Context>)

    Object.defineProperty(unitCtx, GUARD_UNIT_STATE, {
      value: state,
      enumerable: false,
      configurable: true,
    })
    return unitCtx
  }

  /** WriteAuthorizer 接口：实现位与机制插槽的同步写边授权。 */
  authorize(
    caller: CallerCtx,
    request: WriteRequest,
    onPerformed?: (key: string) => void,
  ): void {
    const state = resolveUnitState(caller)
    if (!state) return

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

  released(caller: CallerCtx, request: WriteRequest): void {
    if (request.kind !== 'hook') return
    const state = resolveUnitState(caller)
    if (!state) return
    const k = `hook:${request.slot}@${request.phase}`
    const action = formatActionNode({ kind: mechanismActionKind(request.phase), target: request.slot, phase: request.phase })
    if (!state.grant.trustedActionNodes.includes(action)) return
    state.onAudit('AUDIT_TRUSTED_WRITE_OFF', request.slot, action, k)
  }

  /** 返回单元运行时授权检查后的服务代理（仅对存在方法级策略或敏感控制面的方法包 Proxy）。 */
  wrapService<T>(serviceName: string, value: T, state: GuardedUnitState): T {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value
    if ((value as Record<symbol, unknown>)[GUARD_WRAPPED] === true) return value
    const methodRules = state.grant.serviceMethods[serviceName]
    if (!methodRules) return value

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
    let wrapped: unknown
    if (typeof value === 'function') {
      const rule = resolveMethodRule(methodRules, '$')
      wrapped = new Proxy(value as (...args: unknown[]) => unknown, {
        get(target, prop, receiver) {
          if (prop === GUARD_WRAPPED) return true
          return Reflect.get(target, prop, receiver)
        },
        apply(target, thisArg, args) {
          return guard.invokeGuardedMethod(state, serviceName, '$', rule, () => Reflect.apply(target, thisArg, args))
        },
      })
    } else {
      wrapped = new Proxy(obj, {
        get(target, prop) {
          if (prop === GUARD_WRAPPED) return true
          if (typeof prop === 'symbol') return Reflect.get(target, prop, target)
          const raw = Reflect.get(target, prop, target)
          if (typeof raw !== 'function') return raw
          const rule = resolveMethodRule(methodRules, prop)
          if (!rule) return raw.bind(target)
          return function (this: unknown, ...args: unknown[]) {
            return guard.invokeGuardedMethod(
              state,
              serviceName,
              prop,
              rule,
              () => Reflect.apply(raw as (...a: unknown[]) => unknown, target, args),
            )
          }
        },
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
  ): unknown {
    if (!rule) return exec()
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
      if (rule.async === true) return Promise.reject(error)
      throw error
    }

    // effect === 'escalate'：仅允许在 async: true 的服务方法上触发混合按需提权
    if (rule.async !== true) {
      throw new SlotError(`同步方法禁止触发按需提权：${serviceName}#${methodName}`)
    }

    return (async () => {
      if (!state.active) {
        throw new SlotError(`单元在等待权限确认前已卸载：${state.unitId}`)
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
      if (!state.active) {
        throw new SlotError(`单元在等待权限确认期间已卸载：${state.unitId}`)
      }
      if (!approved) {
        throw new SlotError(`用户拒绝了单元 ${state.unitId} 调用 ${serviceName}#${methodName}`)
      }
      state.approvedActions.add(node)
      state.onAudit('AUDIT_TRUSTED_WRITE_ON', serviceName, node, node)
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
