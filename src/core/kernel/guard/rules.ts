// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Guard 可组合规则管线（Rule Pipeline）：把单体 judgeUnit 拆分为有序、可拓展的纯函数规则节点。
// 规则本身不持有状态；契约/RPM 驱动插槽约束，自定义规则可经 LoaderConfig.guardRules 或 evaluateUnit 注入。

import { IR_CURRENT, contractCompatible, majorCompatible, parseContract, parseIrRange } from '../../../shared/contract'
import type { PendingCode, RejectCode } from '../../../shared/codes'
import type {
  CapDescriptor,
  ConsentActionDetail,
  ContentFacts,
  Notice,
  PendingRequest,
  PermissionSubject,
  SignatureFacts,
  SigningListView,
  TrustSnapshot,
} from '../../../shared/guard-types'
import { checkPublisherName, relateNames } from '../../../shared/names'
import { LISTING_LIMIT } from '../../../shared/pack-source'
import type { BuildChannel, Rpm, RpmSlot } from '../../../shared/rpm'
import type { TaggedHash } from '../../../shared/hash'
import type { UnitManifest } from '../manifest'
import {
  DEFAULT_DECODE_PATH_TARGETS,
  DEFAULT_PROTECTED_NAMESPACES,
  effectiveServiceWritePolicy,
  effectiveSlotPolicy,
  formatActionNode,
  isDecodePathSlot,
  isExclusiveUnitSlot,
  isIsolatedOnlySlot,
  mechanismActionKind,
  parseInvokeSpec,
  resolveServiceMethodRule,
  serviceInvokeActionKind,
  serviceWriteActionKind,
} from './policy-tree'

export { IR_CURRENT } from '../../../shared/contract'

/** 预算默认上限（TBD 15，doc-v1.0.0）；单元可声明更小，不可超出。 */
export const DEFAULT_BUDGET = {
  archiveBytes: 1024 * 1024 * 1024,
  fileCount: LISTING_LIMIT,
  fileBytes: 256 * 1024 * 1024,
  ratio: 100,
} as const

export interface RuntimeState {
  hostCaps: readonly CapDescriptor[]
  /** 实现位 → 已注册的实现名。 */
  takenImplNames: ReadonlyMap<string, ReadonlySet<string>>
  /** 已被某个 Mod 以 @replace 占用的机制插槽。 */
  takenReplace: ReadonlySet<string>
  /** 本数据包要写的条目中已存在者的生效 policy，键为「registry#条目 ID」（附录 D Q43）。 */
  registryPolicies?: ReadonlyMap<string, 'closed' | 'public'>
  takenFlagNamespaces?: ReadonlySet<string>
}

/** 数据包要写入的条目（TBD 7、附录 D Q43）。 */
export interface DataWriteFact {
  registry: string
  id: string
  reservedNs: boolean
  namespace?: string
}

export interface UnitInput {
  target: 'unit'
  rpm: Rpm
  channel: BuildChannel
  manifest: UnitManifest
  content: ContentFacts
  signature: SignatureFacts
  archiveHash: TaggedHash
  /** 装载器是否会把它放进隔离 realm 运行。 */
  isolated: boolean
  /** 数据包 data/ 解析出的写入；其他单元为空。 */
  dataWrites?: readonly DataWriteFact[]
  /** 装载器已核对：本单元是 RPM 登记的内置包，且归档 hash 一致（附录 D Q42）。 */
  builtinPack?: boolean
  runtime: RuntimeState
  signingList: SigningListView
  trust: TrustSnapshot
}

export interface GuardEvalContext {
  readonly input: UnitInput
  readonly writeTargets: readonly string[]
  readonly notices: Notice[]
  readonly pending: PendingCode[]
  readonly request: PendingRequest
  readonly grantedCaps: string[]
  readonly consentCaps: string[]
  readonly trustedTargets: string[]
  readonly consentActions: ConsentActionDetail[]
  inList: boolean
  hasPersonalTrust: boolean
  subject: PermissionSubject
}

export interface GuardRule {
  readonly id: string
  readonly order: number
  evaluate(ctx: GuardEvalContext): RejectCode | void
}

function findSlot(rpm: Rpm, id: string, kind?: RpmSlot['kind']): RpmSlot | undefined {
  return rpm.slots.find((s) => s.id === id && (kind === undefined || s.kind === kind))
}

export const channelMatchRule: GuardRule = {
  id: 'guard.channel-match',
  order: 10,
  evaluate(ctx) {
    if (ctx.input.rpm.buildChannel !== ctx.input.channel) return 'GUARD_INDETERMINATE'
  },
}

export const secureUiAndFlagsRule: GuardRule = {
  id: 'guard.secure-ui-and-flags',
  order: 20,
  evaluate(ctx) {
    const { manifest: m, content, runtime } = ctx.input
    if (content.hasSecureUiAssets) return 'GUARD_SECURE_UI_OVERRIDE'
    for (const namespace of m.flagNamespaces ?? []) {
      if (DEFAULT_PROTECTED_NAMESPACES.has(namespace)) return 'GUARD_POLICY_CLOSED'
      if (!runtime.takenFlagNamespaces) return 'GUARD_INDETERMINATE'
      if (runtime.takenFlagNamespaces.has(namespace)) return 'LOADER_MANIFEST_INVALID'
    }
  },
}

export const classificationAndDataRule: GuardRule = {
  id: 'guard.classification-and-data',
  order: 30,
  evaluate(ctx) {
    const { rpm, manifest: m, content, runtime } = ctx.input
    const isData = m.kind === 'datapack' || m.kind === 'resourcepack'
    if (isData) {
      const touched = [...m.registers.map((r) => r.slot), ...ctx.writeTargets]
      for (const target of touched) {
        const slot = findSlot(rpm, target)
        if (slot ? isDecodePathSlot(slot) : DEFAULT_DECODE_PATH_TARGETS.has(target)) {
          return 'GUARD_DECODE_PATH_FORBIDDEN'
        }
      }
      if (content.hasCode || touched.length > 0 || (m.writes.invokes?.length ?? 0) > 0 || m.caps.length > 0) return 'GUARD_CLASSIFICATION_MISMATCH'
      if (m.kind === 'datapack' && content.hasAssets) return 'GUARD_CLASSIFICATION_MISMATCH'
      if (m.kind === 'resourcepack' && content.hasData) return 'GUARD_CLASSIFICATION_MISMATCH'
      for (const w of ctx.input.dataWrites ?? []) {
        const reg = rpm.registries.find((r) => r.id === w.registry)
        if (!reg) return 'GUARD_SLOT_UNDECLARED'
        if (w.reservedNs) return 'GUARD_POLICY_CLOSED'
        if (w.namespace && reg.protectedNamespaces?.includes(w.namespace)) return 'GUARD_POLICY_CLOSED'
        const existingPolicy = runtime.registryPolicies?.get(`${w.registry}#${w.id}`)
        if (existingPolicy === 'closed') return 'GUARD_POLICY_CLOSED'
        if (existingPolicy !== undefined && reg.overridePolicy === 'closed') return 'GUARD_POLICY_CLOSED'
        if (reg.policy === 'trusted' || (existingPolicy !== undefined && reg.overridePolicy === 'trusted')) {
          const kind = existingPolicy !== undefined ? 'registry.override' : 'registry.create'
          if (!ctx.trustedTargets.includes(reg.id)) ctx.trustedTargets.push(reg.id)
          ctx.consentActions.push({
            node: formatActionNode({ kind, target: reg.id, ...(w.namespace ? { namespace: w.namespace } : {}) }),
            kind,
            target: reg.id,
            ...(w.namespace ? { namespace: w.namespace } : {}),
          })
        }
      }
      return
    }
    if (content.hasData || content.hasAssets) return 'GUARD_CLASSIFICATION_MISMATCH'
    const computed = ctx.writeTargets.length > 0 ? 'mod' : 'plugin'
    if (computed !== m.kind) return 'GUARD_CLASSIFICATION_MISMATCH'
    if (m.persistence === undefined) return 'GUARD_PERSISTENCE_UNDECLARED'
  },
}

export const compatibilityRule: GuardRule = {
  id: 'guard.compatibility',
  order: 40,
  evaluate(ctx) {
    const { rpm, manifest: m } = ctx.input
    const isData = m.kind === 'datapack' || m.kind === 'resourcepack'
    const rootContracts = rpm.rootPlugins.map((p) => p.contract)
    if (isData) {
      const ir = parseIrRange(m.ir ?? '')
      if (ir === undefined || !majorCompatible(ir, IR_CURRENT)) return 'GUARD_IR_UNSUPPORTED'
    }
    if (!m.targets.every((t) => contractCompatible(t, rootContracts))) return 'GUARD_CONTRACT_INCOMPATIBLE'
  },
}

export const slotAndWritePolicyRule: GuardRule = {
  id: 'guard.slot-and-write-policy',
  order: 50,
  evaluate(ctx) {
    const { rpm, manifest: m, runtime } = ctx.input
    const hookedOwners = new Set<string>()
    const replaceSlots = new Set<string>()
    const addTrustedAction = (action: ConsentActionDetail) => {
      if (!ctx.trustedTargets.includes(action.target)) ctx.trustedTargets.push(action.target)
      ctx.consentActions.push(action)
    }

    for (const r of m.registers) {
      const slot = findSlot(rpm, r.slot, 'registry')
      if (!slot) return 'GUARD_SLOT_UNDECLARED'
      if (slot.policy === 'closed') return 'GUARD_POLICY_CLOSED'
      if (slot.policy === 'trusted') {
        addTrustedAction({
          node: formatActionNode({ kind: 'impl.register', target: slot.id }),
          kind: 'impl.register',
          target: slot.id,
        })
      }
      if (runtime.takenImplNames.get(slot.id)?.has(r.name)) return 'GUARD_SLOT_NAME_TAKEN'
      if (isIsolatedOnlySlot(slot) && !ctx.input.isolated) return 'GUARD_ISOLATION_REQUIRED'
      if (isExclusiveUnitSlot(slot) && (m.registers.some((x) => x.slot !== slot.id) || ctx.writeTargets.length > 0)) {
        return 'GUARD_ISOLATION_REQUIRED'
      }
    }

    for (const h of m.writes.hooks) {
      const slot = findSlot(rpm, h.slot, 'mechanism')
      if (!slot) return 'GUARD_SLOT_UNDECLARED'
      const phasePolicy = effectiveSlotPolicy(slot, h.phase)
      if (phasePolicy === 'closed') return 'GUARD_POLICY_CLOSED'
      const kind = mechanismActionKind(h.phase)
      if (phasePolicy === 'trusted') {
        addTrustedAction({
          node: formatActionNode({ kind, target: slot.id, phase: h.phase }),
          kind,
          target: slot.id,
          phase: h.phase,
        })
      }
      if (h.phase === 'replace') {
        if (runtime.takenReplace.has(slot.id) || replaceSlots.has(slot.id)) return 'GUARD_SLOT_REPLACE_TAKEN'
        replaceSlots.add(slot.id)
      }
      hookedOwners.add(slot.owner)
    }

    for (const edge of ['intercept', 'isolate-provide'] as const) {
      const names = edge === 'intercept' ? m.writes.intercepts : m.writes.isolateProvides
      for (const name of names) {
        const service = rpm.services.find((s) => s.id === name)
        if (!service) return 'GUARD_SLOT_UNDECLARED'
        const edgePolicy = effectiveServiceWritePolicy(service, edge)
        if (edgePolicy === 'closed') return 'GUARD_POLICY_CLOSED'
        if (edgePolicy === 'trusted') {
          const kind = serviceWriteActionKind(edge)
          addTrustedAction({
            node: formatActionNode({ kind, target: service.id }),
            kind,
            target: service.id,
          })
        }
        hookedOwners.add(service.owner)
      }
    }

    for (const spec of m.writes.invokes ?? []) {
      const { service: svcId, method } = parseInvokeSpec(spec)
      const service = rpm.services.find((s) => s.id === svcId)
      if (!service) return 'GUARD_SLOT_UNDECLARED'
      const rule = resolveServiceMethodRule(service, method)
      if (rule.policy === 'closed') return 'GUARD_POLICY_CLOSED'
      if (rule.policy === 'trusted') {
        const kind = serviceInvokeActionKind(rule.mode)
        addTrustedAction({
          node: formatActionNode({ kind, target: service.id, method, mode: rule.mode }),
          kind,
          target: service.id,
          method,
          mode: rule.mode,
        })
      }
    }

    for (const owner of hookedOwners) {
      if (!m.targets.some((t) => parseContract(t)?.id === owner)) return 'GUARD_CONTRACT_INCOMPATIBLE'
    }
  },
}

export const capabilityRule: GuardRule = {
  id: 'guard.capability',
  order: 60,
  evaluate(ctx) {
    const { manifest: m, runtime, isolated } = ctx.input
    for (const req of m.caps) {
      const cap = runtime.hostCaps.find((c) => c.name === req.name)
      const usable = !!cap && cap.available && ((cap.sensitivity !== 'T3' && cap.isolatedOnly !== true) || isolated)
      if (!usable) {
        if (req.optional) {
          ctx.notices.push({ kind: 'cap-degraded', cap: req.name })
          continue
        }
        return 'GUARD_CAP_UNAVAILABLE'
      }
      ctx.grantedCaps.push(req.name)
      if (cap.sensitivity === 'T2') ctx.consentCaps.push(req.name)
    }
  },
}

export const budgetRule: GuardRule = {
  id: 'guard.budget',
  order: 70,
  evaluate(ctx) {
    const { manifest: m, content } = ctx.input
    const budget = { ...DEFAULT_BUDGET, ...m.budget }
    for (const k of Object.keys(DEFAULT_BUDGET) as Array<keyof typeof DEFAULT_BUDGET>) {
      if (budget[k] > DEFAULT_BUDGET[k]) return 'GUARD_BUDGET_EXCEEDED'
    }
    if (
      content.totalBytes > budget.archiveBytes
      || content.fileCount > budget.fileCount
      || content.largestFile > budget.fileBytes
      || (content.largestRatio ?? 0) > budget.ratio
    ) {
      return 'GUARD_BUDGET_EXCEEDED'
    }
  },
}

export const publisherAndSignatureRule: GuardRule = {
  id: 'guard.publisher-and-signature',
  order: 80,
  evaluate(ctx) {
    const { input } = ctx
    const { manifest: m, signature: sig, signingList, trust } = input
    const isData = m.kind === 'datapack' || m.kind === 'resourcepack'
    const name = checkPublisherName(m.publisher)
    if (!name.ok) return name.code
    const listed = signingList.publishers
    for (const other of [...listed.map((p) => p.name), ...trust.publishers.map((p) => p.name)]) {
      const o = checkPublisherName(other)
      if (o.ok && relateNames(name, o) === 'confusable') return 'GUARD_NAME_CONFUSABLE'
    }

    ctx.request.publisher = { name: m.publisher, normalized: name.normalized, ascii: name.ascii, listed: false }
    if (sig.state === 'invalid') return 'GUARD_SIGNATURE_INVALID'
    if (sig.state === 'unsigned') {
      if (!isData && input.channel === 'release') return 'GUARD_UNSIGNED_IN_RELEASE'
      ctx.notices.push({ kind: 'unsigned-name-unverified' })
      const approved = trust.approval
      const builtin = input.builtinPack === true && isData
      if (!builtin && (!approved || approved.archiveHash !== input.archiveHash)) {
        ctx.pending.push('GUARD_UNSIGNED_UNAPPROVED')
        ctx.request.approval = { archiveHash: input.archiveHash, ...(approved ? { previousArchiveHash: approved.archiveHash } : {}) }
      }
      return
    }

    const fp = sig.fingerprint
    if (!fp) return 'GUARD_INDETERMINATE'
    if (signingList.revoked.includes(fp)) return 'GUARD_PUBLISHER_REVOKED'
    ctx.request.publisher.fingerprint = fp
    const sameName = (n: string) => {
      const c = checkPublisherName(n)
      return c.ok && relateNames(name, c) === 'same'
    }
    const official = listed.find((p) => sameName(p.name))
    const recorded = trust.publishers.find((p) => sameName(p.name))
    if (official && official.fingerprint === fp) {
      ctx.inList = true
      ctx.request.publisher.listed = true
      if (signingList.expired) ctx.notices.push({ kind: 'signing-list-expired' })
    } else if (official) {
      ctx.pending.push('GUARD_PUBLISHER_KEY_CONFLICT')
      ctx.request.conflict = { fingerprint: official.fingerprint, listed: true }
    } else if (recorded && recorded.fingerprint !== fp) {
      ctx.pending.push('GUARD_PUBLISHER_KEY_CONFLICT')
      ctx.request.conflict = { fingerprint: recorded.fingerprint, recordedAt: recorded.recordedAt, listed: false }
    } else if (!recorded) {
      ctx.pending.push('GUARD_PUBLISHER_UNLISTED')
    } else {
      ctx.hasPersonalTrust = true
    }
  },
}

export const consentRule: GuardRule = {
  id: 'guard.consent',
  order: 90,
  evaluate(ctx) {
    const { input, consentCaps, trustedTargets } = ctx
    const isBuiltinData = input.builtinPack === true && (input.manifest.kind === 'datapack' || input.manifest.kind === 'resourcepack')
    if (!ctx.inList && !isBuiltinData && (consentCaps.length > 0 || trustedTargets.length > 0)) {
      const c = input.trust.consent
      const covered = !!c
        && c.archiveHash === input.archiveHash
        && consentCaps.every((x) => c.caps.includes(x))
        && trustedTargets.every((x) => c.trustedTargets.includes(x))
      if (!covered) {
        ctx.pending.push('GUARD_CONSENT_REQUIRED')
        ctx.request.consent = { caps: consentCaps, trustedTargets }
      }
    }
  },
}

export const BUILTIN_GUARD_RULES: readonly GuardRule[] = Object.freeze([
  channelMatchRule,
  secureUiAndFlagsRule,
  classificationAndDataRule,
  compatibilityRule,
  slotAndWritePolicyRule,
  capabilityRule,
  budgetRule,
  publisherAndSignatureRule,
  consentRule,
])

export function createGuardPipeline(extraRules: readonly GuardRule[] = []): readonly GuardRule[] {
  return [...BUILTIN_GUARD_RULES, ...extraRules].sort((a, b) => a.order - b.order)
}
