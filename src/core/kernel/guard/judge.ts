// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// guard 判定入口（设计文稿 §15，doc-v1.4.0）：规则管线 + 策略节点树纯函数大脑。
//
// - 纯函数（G3）：输入 RPM + 待装载对象 + 运行时状态 + 信任快照，输出裁决与不可变 UnitPolicyGrant；
//   不持有、不缓存任何运行期状态（运行期代理拦截与缓存由 guard/proxy.ts 承担）。
// - 三态裁决（G7）：允许／拒绝／待用户裁决；挂起与驱动界面归装载器（G8）。
// - fail-closed（G4）：任何意外、参照缺失一律 GUARD_INDETERMINATE。
// - 启动（装载根结构）与运行（装载四类可变单元）走同一个 judge（§15.2）。

import type { TaggedHash } from '../../../shared/hash'
import type { Rpm } from '../../../shared/rpm'
import type { PendingCode, RejectCode } from '../../../shared/codes'
import type {
  CapDescriptor,
  ConsentActionDetail,
  ContentFacts,
  Notice,
  PendingRequest,
  PermissionNode,
  SignatureFacts,
  SigningListView,
  TrustSnapshot,
  UnitPolicyGrant,
} from '../../../shared/guard-types'
import type { UnitManifest } from '../manifest'
import {
  buildPermissionSubject,
  compileUnitGrant,
  DEFAULT_DECODE_PATH_TARGETS,
  DEFAULT_ISOLATED_SLOTS,
} from './policy-tree'
import {
  createGuardPipeline,
  DEFAULT_BUDGET,
  IR_CURRENT,
  type DataWriteFact,
  type GuardEvalContext,
  type GuardRule,
  type RuntimeState,
  type UnitInput,
} from './rules'

export type {
  CapDescriptor,
  ConsentActionDetail,
  ContentFacts,
  Notice,
  PendingRequest,
  PermissionActionRequest,
  PermissionEffect,
  PermissionNode,
  PermissionSubject,
  SignatureFacts,
  SigningListView,
  TrustSnapshot,
  UnitPolicyGrant,
  OfficialPublisher,
  PublisherRecord,
  Sensitivity,
} from '../../../shared/guard-types'
export type { DataWriteFact, GuardEvalContext, GuardRule, RuntimeState, UnitInput } from './rules'
export { DEFAULT_BUDGET, IR_CURRENT, BUILTIN_GUARD_RULES, createGuardPipeline } from './rules'
export {
  buildPermissionSubject,
  compileUnitGrant,
  evaluatePermissionTree,
  formatActionNode,
  matchPermissionNode,
} from './policy-tree'

/** 必须隔离运行的实现位兼容列表（优先由 RPM slot.isolatedOnly 驱动）。 */
export const ISOLATED_SLOTS: readonly string[] = [...DEFAULT_ISOLATED_SLOTS]

/** 构成「解码路径」的落点兼容列表（优先由 RPM slot.decodePath 驱动）。 */
export const DECODE_PATH_TARGETS: readonly string[] = [...DEFAULT_DECODE_PATH_TARGETS]

export interface RootInput {
  target: 'root'
  rpm: Rpm
  id: string
  contract: string
  /** boot 实际读到的入口模块字节的 SHA-256。 */
  actualEntryHash: TaggedHash | undefined
}

export type GuardInput = UnitInput | RootInput

export type Verdict =
  | { decision: 'allow'; classification?: UnitManifest['kind']; grantedCaps: string[]; notices: Notice[] }
  | { decision: 'reject'; code: RejectCode }
  | { decision: 'pending'; codes: PendingCode[]; request: PendingRequest; grantedCaps: string[]; notices: Notice[] }

export interface GuardEvaluation {
  readonly verdict: Verdict
  readonly grant?: UnitPolicyGrant
  readonly consentActions?: readonly ConsentActionDetail[]
  readonly subject?: import('../../../shared/guard-types').PermissionSubject
  readonly publisher?: PendingRequest['publisher']
}

export interface EvaluateOptions {
  readonly pipeline?: readonly GuardRule[]
  readonly extraNodes?: readonly PermissionNode[]
}

/** 扩展版策略求值入口：除兼容三态 Verdict 外，允许放行时一并编译不可变 UnitPolicyGrant。 */
export function evaluateGuard(input: GuardInput, options: EvaluateOptions = {}): GuardEvaluation {
  try {
    if (input.target === 'root') return { verdict: judgeRoot(input) }
    return judgeUnit(input, options)
  } catch {
    return { verdict: reject('GUARD_INDETERMINATE') }
  }
}

export function judge(input: GuardInput): Verdict {
  return evaluateGuard(input).verdict
}

function reject(code: RejectCode): Verdict {
  return { decision: 'reject', code }
}

function judgeRoot(input: RootInput): Verdict {
  const entry = input.rpm.rootPlugins.find((p) => p.id === input.id)
  if (!entry || !input.actualEntryHash) return reject('GUARD_INDETERMINATE')
  if (entry.contract !== input.contract) return reject('GUARD_ROOT_ENTRY_MISMATCH')
  if (entry.entryHash !== input.actualEntryHash) return reject('GUARD_ROOT_ENTRY_MISMATCH')
  return { decision: 'allow', grantedCaps: [], notices: [] }
}

function judgeUnit(input: UnitInput, options: EvaluateOptions): GuardEvaluation {
  const { manifest: m } = input
  const writeTargets = [...m.writes.hooks.map((h) => h.slot), ...m.writes.intercepts, ...m.writes.isolateProvides]
  const ctx: GuardEvalContext = {
    input,
    writeTargets,
    notices: [],
    pending: [],
    request: { publisher: { name: m.publisher, normalized: m.publisher, ascii: true, listed: false } },
    grantedCaps: [],
    consentCaps: [],
    trustedTargets: [],
    consentActions: [],
    inList: false,
    hasPersonalTrust: false,
    subject: buildPermissionSubject(m, input.signature.state, false, false, input.isolated),
  }

  const pipeline = options.pipeline ?? createGuardPipeline()
  for (const rule of pipeline) {
    const code = rule.evaluate(ctx)
    if (code) return { verdict: reject(code) }
  }

  if (ctx.pending.length > 0) {
    return {
      verdict: {
        decision: 'pending',
        codes: ctx.pending,
        request: ctx.request,
        grantedCaps: ctx.grantedCaps,
        notices: ctx.notices,
      },
      ...(ctx.consentActions.length > 0 ? { consentActions: ctx.consentActions } : {}),
    }
  }

  const finalSubject = buildPermissionSubject(
    m,
    input.signature.state,
    ctx.inList,
    ctx.hasPersonalTrust,
    input.isolated,
  )
  const grant = compileUnitGrant(finalSubject, m, input.rpm, {
    approvedActions: input.trust.consent?.archiveHash === input.archiveHash ? input.trust.consent.approvedActions : undefined,
    ...(options.extraNodes ? { extraNodes: options.extraNodes } : {}),
  })
  return {
    verdict: {
      decision: 'allow',
      classification: m.kind,
      grantedCaps: ctx.grantedCaps,
      notices: ctx.notices,
    },
    grant,
    subject: finalSubject,
    publisher: ctx.request.publisher,
  }
}
