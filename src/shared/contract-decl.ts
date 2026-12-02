// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 大插件契约声明（设计文稿 TBD 5）与命名规范（§21，doc-v1.1.0 起动词限定为 resolve-／filter-／render-／compute-）。
// 每个根插件在 src/core/<id>/contract.ts 里以纯字面量 defineContract({...}) 声明；构建插件据此生成 RPM（TBD 4），
// 内核在运行期据此拒绝越出契约的 provide 与声明（防漂移）。

import type { Policy } from './rpm.ts'
import type { MechanismPhase, ServiceAccessMode, ServiceMethodPolicy, ServiceWriteEdge } from './guard-types.ts'
import { isImplSlotName, parseContract } from './contract.ts'

export interface ServiceMethodDecl {
  readonly name: string
  readonly mode: ServiceAccessMode
  readonly policy?: ServiceMethodPolicy
  /** 显式标记为异步 Promise 方法；仅 async: true 的方法才允许声明 policy: 'ask-on-use'。 */
  readonly async?: boolean
}

export interface ServiceDecl {
  name: string
  policy: Policy
  /** 写边细分策略：区分 intercept 与 isolate-provide。 */
  writePolicies?: Partial<Record<ServiceWriteEdge, Policy>>
  /** 调用服务整体的默认策略（默认 public；读/写/管理方法可由 methods[] 细化）。 */
  invokePolicy?: ServiceMethodPolicy
  /** 按方法（或 '$' 表示可调用服务本体）声明读写模式与权限策略。 */
  methods?: readonly ServiceMethodDecl[]
}

export interface MechanismSlotDecl {
  name: string
  /** 机制插槽不存在 closed 档（§13.1，P-04）。 */
  policy: 'public' | 'trusted'
  /** 按挂载阶段（before / after / replace）细分策略。 */
  phasePolicies?: Partial<Record<MechanismPhase, Policy>>
  /** 是否属于解码或资源读取关键路径（数据包与资源包不得写入）。 */
  decodePath?: true
}

export interface NotifySlotDecl {
  name: string
}

export interface ImplSlotDecl {
  name: string
  policy: Policy
  /** single：选择指针，同时只有一个生效；multi：全部生效，按键分派（TBD 5）。 */
  cardinality: 'single' | 'multi'
  /** 生效条目被卸载后：回落默认实现，或该位空缺（L7）。 */
  onUnload: 'fallback' | 'vacant'
  /** 大插件声明的默认条目名（TBD 6 第 ④ 优先级）。 */
  default?: string
  /** 弃用但仍可注册（§14.7 V3、TBD 20）。 */
  deprecated?: true
  /** 建议迁移的替代实现位名（须先标 deprecated: true，且不能指向自身）。 */
  replacedBy?: string
  /** 触发弃用保留窗口的契约版本（如 `<域>@<主版本>`，须先标 deprecated: true）。 */
  deprecatedSince?: string
  /** 仅限隔离环境（如 Worker）单元或经隔离协议登记/调用。 */
  isolatedOnly?: true
  /** 同名实现独占约束。 */
  exclusiveUnit?: true
  /** 是否属于解码或资产读取关键路径（数据包与资源包不得注册）。 */
  decodePath?: true
  /** 代用户选择实现的策略，默认为 never（扩展单元一律不得代选）。 */
  selectPolicy?: 'never' | Policy
}

/** 接受数据包写入的 registry（TBD 5，doc-v1.17.0）：以同名服务对外只读（附录 D Q43）。 */
export interface RegistryDecl {
  name: string
  /** 新建条目的缺省 policy；数据条目只取 closed／public（TBD 7）。 */
  policy: 'closed' | 'public'
  /** 条目校验所用 schema 的名字，由所属大插件提供校验函数。 */
  schema?: string
  /** 覆盖既有条目的策略，默认为 closed（只许新增，不许改写其他单元条目）。 */
  overridePolicy?: Policy
  /** 保护的命名空间前缀列表（如 core、sui）。 */
  protectedNamespaces?: readonly string[]
}

export interface ContractDecl {
  id: string
  contract: string
  services: readonly ServiceDecl[]
  mechanismSlots: readonly MechanismSlotDecl[]
  notifySlots: readonly NotifySlotDecl[]
  implSlots: readonly ImplSlotDecl[]
  registries?: readonly RegistryDecl[]
}

export function defineContract<const T extends ContractDecl>(decl: T): T {
  return decl
}

const SEG = '[a-z][a-z0-9]*(?:-[a-z0-9]+)*'
const SERVICE = new RegExp(`^${'[a-z][a-z0-9]*'}:${SEG}$`)
const CAPS_WILDCARD = 'caps:*'
const NOTIFY = new RegExp(`^[a-z][a-z0-9]*:on-${SEG}$`)
const MECHANISM = new RegExp(`^[a-z][a-z0-9]*:(?:resolve|filter|render|compute)-${SEG}$`)

const VALID_POLICIES: ReadonlySet<string> = new Set(['closed', 'public', 'trusted'])
const VALID_METHOD_POLICIES: ReadonlySet<string> = new Set(['closed', 'public', 'trusted', 'ask-on-use'])
const VALID_MODES: ReadonlySet<string> = new Set(['read', 'write', 'admin'])
const VALID_PHASES: ReadonlySet<string> = new Set(['before', 'after', 'replace'])
const VALID_WRITE_EDGES: ReadonlySet<string> = new Set(['intercept', 'isolate-provide'])

/** 按 §21 校验一份契约声明，返回中文错误列表（空数组即合格）。 */
export function validateContractDecl(decl: ContractDecl): string[] {
  const errors: string[] = []
  const c = parseContract(decl.contract)
  if (!c || c.id !== decl.id) errors.push(`契约版本须写作 ${decl.id}@<主版本>：${decl.contract}`)
  const seen = new Set<string>()
  const unique = (name: string) => {
    if (seen.has(name)) errors.push(`名字重复：${name}`)
    seen.add(name)
  }
  for (const s of decl.services) {
    unique(s.name)
    if (s.writePolicies) {
      for (const [edge, p] of Object.entries(s.writePolicies)) {
        if (!VALID_WRITE_EDGES.has(edge)) errors.push(`服务的 writePolicies 包含不支持的写边类型：${s.name}.${edge}`)
        if (p !== undefined && !VALID_POLICIES.has(p)) errors.push(`服务的 writePolicies 策略不合法：${s.name}.${edge}`)
      }
    }
    if (s.invokePolicy !== undefined) {
      if ((s.invokePolicy as string) === 'ask-on-use') errors.push(`服务级 invokePolicy 不允许设为 ask-on-use，请在异步方法上声明：${s.name}`)
      else if (!VALID_POLICIES.has(s.invokePolicy)) errors.push(`服务的 invokePolicy 不合法：${s.name}`)
    }
    if (s.methods) {
      const seenMethods = new Set<string>()
      for (const m of s.methods) {
        if (!m.name || typeof m.name !== 'string') errors.push(`服务方法名不能为空：${s.name}`)
        if (seenMethods.has(m.name)) errors.push(`服务方法名重复：${s.name}#${m.name}`)
        seenMethods.add(m.name)
        if (!VALID_MODES.has(m.mode)) errors.push(`服务方法模式须为 read / write / admin：${s.name}#${m.name}`)
        const methodPolicy = m.policy
        if (methodPolicy !== undefined && !VALID_METHOD_POLICIES.has(methodPolicy)) {
          errors.push(`服务方法策略不合法：${s.name}#${m.name}`)
        }
        if (methodPolicy === 'ask-on-use' && m.async !== true) {
          errors.push(`只有显式声明 async: true 的服务方法才允许设为 ask-on-use：${s.name}#${m.name}`)
        }
      }
    }
    if (s.name === CAPS_WILDCARD) continue
    if (!SERVICE.test(s.name) || NOTIFY.test(s.name)) errors.push(`服务名须为 <域>:<名>：${s.name}`)
  }
  for (const s of decl.mechanismSlots) {
    unique(s.name)
    if (!MECHANISM.test(s.name)) errors.push(`机制插槽须为 <域>:<resolve|filter|render|compute>-<对象>：${s.name}`)
    if ((s.policy as string) === 'closed') errors.push(`机制插槽不存在 closed 档：${s.name}`)
    if (s.phasePolicies) {
      for (const [phase, p] of Object.entries(s.phasePolicies)) {
        if (!VALID_PHASES.has(phase)) errors.push(`机制插槽的 phasePolicies 包含未知阶段：${s.name}.${phase}`)
        if (p !== undefined && !VALID_POLICIES.has(p)) errors.push(`机制插槽的 phasePolicies 策略不合法：${s.name}.${phase}`)
      }
    }
  }
  for (const s of decl.notifySlots) {
    unique(s.name)
    if (!NOTIFY.test(s.name)) errors.push(`通知型插槽须为 <域>:on-<事件>：${s.name}`)
  }
  for (const s of decl.implSlots) {
    unique(s.name)
    if (!isImplSlotName(s.name)) errors.push(`实现位须为 <域>:<名>@<主版本>：${s.name}`)
    if (s.onUnload === 'fallback' && !s.default) errors.push(`回落默认实现的实现位须声明 default：${s.name}`)
    if (s.selectPolicy !== undefined && s.selectPolicy !== 'never' && !VALID_POLICIES.has(s.selectPolicy)) {
      errors.push(`实现位的 selectPolicy 不合法：${s.name}`)
    }
    if ((s.replacedBy !== undefined || s.deprecatedSince !== undefined) && s.deprecated !== true) {
      errors.push(`实现位未标记 deprecated: true，不得声明 replacedBy / deprecatedSince：${s.name}`)
    }
    if (s.replacedBy !== undefined) {
      if (!isImplSlotName(s.replacedBy)) errors.push(`实现位的 replacedBy 须为 <域>:<名>@<主版本>：${s.name} -> ${s.replacedBy}`)
      else if (s.replacedBy === s.name) errors.push(`实现位的 replacedBy 不能指向自身：${s.name}`)
    }
    if (s.deprecatedSince !== undefined && !parseContract(s.deprecatedSince)) {
      errors.push(`实现位的 deprecatedSince 须为 <域>@<主版本>：${s.name} -> ${s.deprecatedSince}`)
    }
  }
  for (const r of decl.registries ?? []) {
    // registry 可与同名服务并列：服务一项承载其只读查询服务的 policy（§18 Translate：translate:rules 的查询服务为 trusted）
    if (!decl.services.some((s) => s.name === r.name)) unique(r.name)
    if (!SERVICE.test(r.name) || NOTIFY.test(r.name)) errors.push(`registry 名须为 <域>:<名>：${r.name}`)
    if (r.policy !== 'closed' && r.policy !== 'public') errors.push(`registry 条目的 policy 只取 closed 或 public：${r.name}`)
    if (r.overridePolicy !== undefined && !VALID_POLICIES.has(r.overridePolicy)) {
      errors.push(`registry 的 overridePolicy 不合法：${r.name}`)
    }
    if (r.protectedNamespaces?.some((ns) => typeof ns !== 'string' || !ns)) {
      errors.push(`registry 的 protectedNamespaces 含空命名空间：${r.name}`)
    }
  }
  return errors
}

/** 校验全部已声明实现位中 replacedBy 替代目标的存在性与非弃用状态（§14.7 V3、TBD 20）。 */
export function validateDeprecatedSlotTargets(contracts: readonly ContractDecl[]): string[] {
  const implSlots = new Map<string, ImplSlotDecl>()
  for (const c of contracts) {
    for (const s of c.implSlots) implSlots.set(s.name, s)
  }
  const errors: string[] = []
  for (const c of contracts) {
    for (const s of c.implSlots) {
      if (!s.replacedBy) continue
      const target = implSlots.get(s.replacedBy)
      if (!target) {
        errors.push(`${c.id}：弃用实现位 ${s.name} 的替代目标 ${s.replacedBy} 未声明`)
      } else if (target.deprecated) {
        errors.push(`${c.id}：弃用实现位 ${s.name} 的替代目标 ${s.replacedBy} 自身亦已弃用`)
      }
    }
  }
  return errors
}
