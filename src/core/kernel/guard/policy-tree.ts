// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 细粒度权限节点树与策略求值器（Subject × Action × Resource × Condition）。
// 纯函数模块：不持有运行期可变状态，在装载期编译为不可变 UnitPolicyGrant，供 Guard Proxy 做 O(1) 同步判定与按需提权。

import type {
  ActionKind,
  MechanismPhase,
  PermissionActionRequest,
  PermissionCondition,
  PermissionEffect,
  PermissionNode,
  PermissionSubject,
  ServiceAccessMode,
  ServiceMethodPolicy,
  ServiceMethodPolicyRule,
  ServiceWriteEdge,
  UnitPolicyGrant,
} from '../../../shared/guard-types'
import type { Rpm, RpmService, RpmSlot } from '../../../shared/rpm'
import type { UnitManifest } from '../manifest'

/** 旧版精简测试 RPM 未显式标记扩展属性时的兼容约束表（契约声明优先）。 */
export const DEFAULT_ISOLATED_SLOTS: ReadonlySet<string> = new Set(['translate:codec@1'])
export const DEFAULT_EXCLUSIVE_SLOTS: ReadonlySet<string> = new Set(['translate:codec@1'])
export const DEFAULT_DECODE_PATH_TARGETS: ReadonlySet<string> = new Set([
  'asset:decoder@1',
  'asset:variant-producer@1',
  'asset:resolve-decoding',
])
export const DEFAULT_PROTECTED_NAMESPACES: ReadonlySet<string> = new Set(['core', 'sui'])

const PHASE_ACTION: Readonly<Record<MechanismPhase, ActionKind>> = {
  before: 'mechanism.hook.before',
  after: 'mechanism.hook.after',
  replace: 'mechanism.hook.replace',
}

const WRITE_EDGE_ACTION: Readonly<Record<ServiceWriteEdge, ActionKind>> = {
  intercept: 'service.intercept',
  'isolate-provide': 'service.isolate-provide',
}

const INVOKE_MODE_ACTION: Readonly<Record<ServiceAccessMode, ActionKind>> = {
  read: 'service.invoke.read',
  write: 'service.invoke.write',
  admin: 'service.invoke.admin',
}

const EFFECT_PRECEDENCE: Readonly<Record<PermissionEffect, number>> = {
  deny: 3,
  escalate: 2,
  allow: 1,
}

export function mechanismActionKind(phase: MechanismPhase): ActionKind {
  return PHASE_ACTION[phase]
}

export function serviceWriteActionKind(edge: ServiceWriteEdge): ActionKind {
  return WRITE_EDGE_ACTION[edge]
}

export function serviceInvokeActionKind(mode: ServiceAccessMode): ActionKind {
  return INVOKE_MODE_ACTION[mode]
}

/** 把结构化动作请求规范化为权限节点字符串。 */
export function formatActionNode(req: PermissionActionRequest): string {
  switch (req.kind) {
    case 'mechanism.hook.before':
      return `mechanism.before:${req.target}`
    case 'mechanism.hook.after':
      return `mechanism.after:${req.target}`
    case 'mechanism.hook.replace':
      return `mechanism.replace:${req.target}`
    case 'impl.register':
      return `impl.register:${req.target}`
    case 'impl.select':
      return `impl.select:${req.target}`
    case 'registry.create':
      return req.namespace ? `registry.create:${req.target}#${req.namespace}` : `registry.create:${req.target}`
    case 'registry.override':
      return req.namespace ? `registry.override:${req.target}#${req.namespace}` : `registry.override:${req.target}`
    case 'service.intercept':
      return `service.intercept:${req.target}`
    case 'service.isolate-provide':
      return `service.isolate-provide:${req.target}`
    case 'service.invoke.read':
    case 'service.invoke.write':
    case 'service.invoke.admin':
      return `${req.kind}:${req.target}#${req.method ?? '$'}`
    case 'event.emit':
      return `event.emit:${req.target}`
    case 'pack.claim':
      return `pack.claim:${req.target}`
  }
}

/** 解析 writes.invokes 的字符串项（支持 `<service>` 或 `<service>#<method>`）。 */
export function parseInvokeSpec(spec: string): { service: string; method: string } {
  const hash = spec.indexOf('#')
  if (hash === -1) return { service: spec, method: '$' }
  return { service: spec.slice(0, hash), method: spec.slice(hash + 1) }
}

export function effectiveSlotPolicy(slot: RpmSlot, phase?: MechanismPhase): ServiceMethodPolicy {
  if (slot.kind === 'mechanism' && phase && slot.phasePolicies?.[phase] !== undefined) {
    return slot.phasePolicies[phase]!
  }
  return slot.policy
}

export function effectiveServiceWritePolicy(service: RpmService, edge: ServiceWriteEdge): ServiceMethodPolicy {
  return service.writePolicies?.[edge] ?? service.policy
}

export function resolveServiceMethodRule(service: RpmService, method?: string): ServiceMethodPolicyRule {
  const name = method ?? '$'
  const exact = service.methods?.find((m) => m.name === name)
  if (exact) {
    return {
      policy: exact.policy ?? service.invokePolicy ?? 'public',
      mode: exact.mode,
      ...(exact.async !== undefined ? { async: exact.async } : {}),
    }
  }
  const wildcard = service.methods?.find((m) => m.name === '*')
  if (wildcard) {
    return {
      policy: wildcard.policy ?? service.invokePolicy ?? 'public',
      mode: wildcard.mode,
      ...(wildcard.async !== undefined ? { async: wildcard.async } : {}),
    }
  }
  // 契约未显式收紧调用策略时，保持既有语义：只保护服务被篡改，不阻断普通只读/功能调用
  return {
    policy: service.invokePolicy ?? 'public',
    mode: name === 'select' ? 'admin' : 'read',
  }
}

export function isDecodePathSlot(slot: RpmSlot): boolean {
  return slot.decodePath === true || DEFAULT_DECODE_PATH_TARGETS.has(slot.id)
}

export function isIsolatedOnlySlot(slot: RpmSlot): boolean {
  return slot.isolatedOnly === true || DEFAULT_ISOLATED_SLOTS.has(slot.id)
}

export function isExclusiveUnitSlot(slot: RpmSlot): boolean {
  return slot.exclusiveUnit === true || DEFAULT_EXCLUSIVE_SLOTS.has(slot.id)
}

/**
 * 计算权限模式字符串对目标节点的匹配度；不匹配返回 -1，分数越高越精确。
 * 支持通配符 `*`（例如 `service.invoke.*:save:slots#*`、`mechanism.*:text:resolve-style`、`*`）。
 */
export function matchPermissionNode(pattern: string, targetNode: string): number {
  if (pattern === targetNode) return 10_000 + pattern.length
  if (pattern === '*') return 1

  const pColon = pattern.indexOf(':')
  const tColon = targetNode.indexOf(':')
  if (pColon === -1 || tColon === -1) return -1

  const pAction = pattern.slice(0, pColon).split('.')
  const tAction = targetNode.slice(0, tColon).split('.')
  const actionScore = matchSegments(pAction, tAction)
  if (actionScore < 0) return -1

  const pRes = pattern.slice(pColon + 1)
  const tRes = targetNode.slice(tColon + 1)
  if (pRes === '*') return actionScore + 5

  const pHash = pRes.indexOf('#')
  const tHash = tRes.indexOf('#')
  const pTarget = pHash === -1 ? pRes : pRes.slice(0, pHash)
  const tTarget = tHash === -1 ? tRes : tRes.slice(0, tHash)
  const pSub = pHash === -1 ? undefined : pRes.slice(pHash + 1)
  const tSub = tHash === -1 ? undefined : tRes.slice(tHash + 1)

  const targetScore = pTarget === '*'
    ? 10
    : matchSegments(pTarget.split(':'), tTarget.split(':'))
  if (targetScore < 0) return -1

  if (pSub === undefined && tSub === undefined) return actionScore + targetScore + 50
  if (pSub === undefined || tSub === undefined) {
    return pSub === '*' ? actionScore + targetScore + 5 : -1
  }
  const subScore = pSub === tSub ? 120 : pSub === '*' ? 15 : -1
  if (subScore < 0) return -1
  return actionScore + targetScore + subScore
}

function matchSegments(pattern: readonly string[], target: readonly string[]): number {
  if (pattern.length === 1 && pattern[0] === '*') return 10
  let score = 0
  for (let i = 0; i < pattern.length; i++) {
    const seg = pattern[i]!
    if (seg === '*') {
      if (i === pattern.length - 1) return score + 10
      if (i >= target.length) return -1
      score += 10
      continue
    }
    if (i >= target.length || seg !== target[i]) return -1
    score += 100
  }
  return pattern.length === target.length ? score : -1
}

export function matchesCondition(
  condition: PermissionCondition | undefined,
  subject: PermissionSubject,
  request: PermissionActionRequest,
): boolean {
  if (!condition) return true
  if (condition.signedOnly && !subject.signed) return false
  if (condition.officialOnly && subject.verifiedBy !== 'official') return false
  if (condition.isolatedOnly && !subject.isolated) return false
  if (condition.asyncOnly && request.async !== true) return false
  if (condition.namespaces && request.namespace !== undefined && !condition.namespaces.includes(request.namespace)) return false
  return true
}

/** 根据策略树评估单个动作请求，遵循“更精确优先；同精确度 deny > escalate > allow”。 */
export function evaluatePermissionTree(
  tree: readonly PermissionNode[],
  subject: PermissionSubject,
  request: PermissionActionRequest,
  defaultEffect: PermissionEffect = 'deny',
): { effect: PermissionEffect; node: string; matched?: PermissionNode } {
  const node = formatActionNode(request)
  let bestScore = -1
  let bestNode: PermissionNode | undefined
  for (const entry of tree) {
    const score = matchPermissionNode(entry.node, node)
    if (score < 0 || !matchesCondition(entry.condition, subject, request)) continue
    if (
      score > bestScore
      || (score === bestScore && bestNode && EFFECT_PRECEDENCE[entry.effect] > EFFECT_PRECEDENCE[bestNode.effect])
    ) {
      bestScore = score
      bestNode = entry
    }
  }
  return { effect: bestNode?.effect ?? defaultEffect, node, ...(bestNode ? { matched: bestNode } : {}) }
}

export function buildPermissionSubject(
  manifest: UnitManifest,
  signatureState: 'valid' | 'invalid' | 'unsigned',
  inOfficialList: boolean,
  hasPersonalTrust: boolean,
  isolated: boolean,
): PermissionSubject {
  const signed = signatureState === 'valid'
  const verifiedBy = signed ? (inOfficialList ? 'official' : hasPersonalTrust ? 'personal' : undefined) : undefined
  const trustLevel: PermissionSubject['trustLevel'] = !signed
    ? 'unsigned'
    : inOfficialList
      ? 'official'
      : hasPersonalTrust
        ? 'personal-trusted'
        : 'community-signed'
  return Object.freeze({
    unitId: manifest.id,
    kind: manifest.kind,
    tier: 'community',
    signed,
    ...(verifiedBy ? { verifiedBy } : {}),
    trustLevel,
    isolated,
  })
}

export interface CompileGrantOptions {
  readonly approvedActions?: readonly string[]
  readonly deniedActions?: readonly string[]
  readonly extraNodes?: readonly PermissionNode[]
}

/** 为已通过 Phase A 裁决的单元编译不可变运行期权限快照。 */
export function compileUnitGrant(
  subject: PermissionSubject,
  manifest: UnitManifest,
  rpm: Rpm,
  options: CompileGrantOptions = {},
): UnitPolicyGrant {
  const tree: PermissionNode[] = []
  const allowedTargets = new Set<string>()
  const trustedTargets = new Set<string>()
  const trustedActionNodes = new Set<string>()
  const targetActions = new Map<string, Set<ActionKind>>()
  const approvedActions = new Set<string>(options.approvedActions ?? [])
  const deniedActions = new Set<string>(options.deniedActions ?? [])

  const recordWriteAction = (target: string, kind: ActionKind, requiresAudit: boolean) => {
    allowedTargets.add(target)
    const node = formatActionNode({ kind, target })
    if (requiresAudit) {
      trustedTargets.add(target)
      trustedActionNodes.add(node)
    }
    let set = targetActions.get(target)
    if (!set) {
      set = new Set<ActionKind>()
      targetActions.set(target, set)
    }
    set.add(kind)
    tree.push({ node, effect: 'allow' })
  }

  for (const r of manifest.registers) {
    const slot = rpm.slots.find((s) => s.id === r.slot && s.kind === 'registry')
    if (!slot || slot.policy === 'closed') continue
    recordWriteAction(r.slot, 'impl.register', slot.policy === 'trusted')
  }

  for (const h of manifest.writes.hooks) {
    const slot = rpm.slots.find((s) => s.id === h.slot && s.kind === 'mechanism')
    if (!slot) continue
    const policy = effectiveSlotPolicy(slot, h.phase)
    if (policy === 'closed') {
      tree.push({ node: formatActionNode({ kind: PHASE_ACTION[h.phase], target: h.slot }), effect: 'deny' })
      continue
    }
    recordWriteAction(h.slot, PHASE_ACTION[h.phase], policy === 'trusted')
  }

  for (const name of manifest.writes.intercepts) {
    const service = rpm.services.find((s) => s.id === name)
    if (!service) continue
    const policy = effectiveServiceWritePolicy(service, 'intercept')
    if (policy === 'closed') continue
    recordWriteAction(name, 'service.intercept', policy === 'trusted')
  }

  for (const name of manifest.writes.isolateProvides) {
    const service = rpm.services.find((s) => s.id === name)
    if (!service) continue
    const policy = effectiveServiceWritePolicy(service, 'isolate-provide')
    if (policy === 'closed') continue
    recordWriteAction(name, 'service.isolate-provide', policy === 'trusted')
  }

  for (const spec of manifest.writes.invokes ?? []) {
    const parsed = parseInvokeSpec(spec)
    const service = rpm.services.find((s) => s.id === parsed.service)
    if (!service) continue
    const rule = resolveServiceMethodRule(service, parsed.method)
    if (rule.policy === 'trusted') {
      const kind = serviceInvokeActionKind(rule.mode)
      const node = formatActionNode({ kind, target: service.id, method: parsed.method })
      trustedTargets.add(service.id)
      approvedActions.add(node)
      tree.push({ node, effect: 'allow' })
    }
  }

  for (const slot of rpm.slots) {
    if (slot.kind !== 'registry') continue
    const selectPolicy = slot.selectPolicy ?? 'never'
    const node = formatActionNode({ kind: 'impl.select', target: slot.id })
    if (selectPolicy === 'never' || selectPolicy === 'closed') {
      tree.push({ node, effect: 'deny' })
    } else if (selectPolicy === 'public') {
      tree.push({ node, effect: 'allow' })
    } else if (selectPolicy === 'trusted') {
      tree.push({ node, effect: subject.verifiedBy === 'official' || approvedActions.has(node) ? 'allow' : 'deny' })
    }
  }

  for (const reg of rpm.registries) {
    tree.push({ node: `registry.create:${reg.id}`, effect: 'deny' })
    tree.push({ node: `registry.override:${reg.id}`, effect: 'deny' })
    for (const ns of reg.protectedNamespaces ?? [...DEFAULT_PROTECTED_NAMESPACES]) {
      tree.push({ node: `registry.create:${reg.id}#${ns}`, effect: 'deny' })
      tree.push({ node: `registry.override:${reg.id}#${ns}`, effect: 'deny' })
    }
  }

  const serviceMethods: Record<string, Readonly<Record<string, ServiceMethodPolicyRule>>> = {}
  for (const service of rpm.services) {
    const methodMap: Record<string, ServiceMethodPolicyRule> = {}
    const effectiveInvokePolicy =
      service.invokePolicy === undefined
        && (service.methods?.length ?? 0) === 0
        && service.policy === 'closed'
        ? ('closed' as const)
        : service.invokePolicy
    if (effectiveInvokePolicy !== undefined) {
      const wildcardMode = effectiveInvokePolicy === 'closed' ? ('admin' as const) : ('read' as const)
      const wildcardRule: ServiceMethodPolicyRule = { policy: effectiveInvokePolicy, mode: wildcardMode }
      methodMap['*'] = Object.freeze(wildcardRule)
      for (const mode of ['read', 'write', 'admin'] as const) {
        const node = `${INVOKE_MODE_ACTION[mode]}:${service.id}#*`
        const effect = effectForInvokeRule(wildcardRule, node, approvedActions, deniedActions)
        tree.push({ node, effect })
      }
    }
    for (const m of service.methods ?? []) {
      const policy = m.policy ?? effectiveInvokePolicy ?? 'public'
      const rule: ServiceMethodPolicyRule = {
        policy,
        mode: m.mode,
        ...(m.async !== undefined ? { async: m.async } : {}),
      }
      methodMap[m.name] = Object.freeze(rule)
      const kind = INVOKE_MODE_ACTION[m.mode]
      const node = formatActionNode({ kind, target: service.id, method: m.name })
      const effect = effectForInvokeRule(rule, node, approvedActions, deniedActions)
      tree.push({ node, effect, ...(policy === 'ask-on-use' ? { condition: { asyncOnly: true } } : {}) })
    }
    if (Object.keys(methodMap).length > 0) serviceMethods[service.id] = Object.freeze(methodMap)
  }

  for (const node of options.extraNodes ?? []) tree.push(node)

  const normalizedActions: Record<string, readonly ActionKind[]> = {}
  for (const [target, set] of targetActions) normalizedActions[target] = Object.freeze([...set])

  return Object.freeze({
    unitId: subject.unitId,
    trustLevel: subject.trustLevel,
    isolated: subject.isolated,
    tree: Object.freeze(tree),
    allowedWriteTargets: Object.freeze([...allowedTargets]),
    trustedTargets: Object.freeze([...trustedTargets]),
    trustedActionNodes: Object.freeze([...trustedActionNodes]),
    targetActions: Object.freeze(normalizedActions),
    serviceMethods: Object.freeze(serviceMethods),
    approvedActions: Object.freeze([...approvedActions]),
    deniedActions: Object.freeze([...deniedActions]),
  })
}

function effectForInvokeRule(
  rule: ServiceMethodPolicyRule,
  node: string,
  approvedActions: ReadonlySet<string>,
  deniedActions: ReadonlySet<string>,
): PermissionEffect {
  if (deniedActions.has(node)) return 'deny'
  if (rule.policy === 'closed') return 'deny'
  if (rule.policy === 'public') return 'allow'
  if (rule.policy === 'ask-on-use') {
    if (rule.async !== true) return 'deny'
    return approvedActions.has(node) ? 'allow' : 'escalate'
  }
  // trusted 服务调用需在清单 writes.invokes 预声明并经过 Phase A 授权
  return approvedActions.has(node) ? 'allow' : 'deny'
}
