// 大插件契约声明（设计文稿 TBD 5）与命名规范（§21，doc-v1.1.0 起动词限定为 resolve-／filter-／render-／compute-）。
// 每个根插件在 src/core/<id>/contract.ts 里以纯字面量 defineContract({...}) 声明；构建插件据此生成 RPM（TBD 4），
// 内核在运行期据此拒绝越出契约的 provide 与声明（防漂移）。

import type { Policy } from './rpm'
import { parseContract } from './contract'

export interface ServiceDecl {
  name: string
  policy: Policy
}

export interface MechanismSlotDecl {
  name: string
  /** 机制插槽不存在 closed 档（§13.1，P-04）。 */
  policy: 'public' | 'trusted'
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
  /** 弃用但仍可注册（V3）。 */
  deprecated?: true
}

/** 接受数据包写入的 registry（TBD 5，doc-v1.17.0）：以同名服务对外只读（附录 D Q43）。 */
export interface RegistryDecl {
  name: string
  /** 新建条目的缺省 policy；数据条目只取 closed／public（TBD 7）。 */
  policy: 'closed' | 'public'
  /** 条目校验所用 schema 的名字，由所属大插件提供校验函数。 */
  schema?: string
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
const IMPL = new RegExp(`^[a-z][a-z0-9]*:${SEG}@[1-9][0-9]*$`)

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
    if (s.name === CAPS_WILDCARD) continue
    if (!SERVICE.test(s.name) || NOTIFY.test(s.name)) errors.push(`服务名须为 <域>:<名>：${s.name}`)
  }
  for (const s of decl.mechanismSlots) {
    unique(s.name)
    if (!MECHANISM.test(s.name)) errors.push(`机制插槽须为 <域>:<resolve|filter|render|compute>-<对象>：${s.name}`)
    if ((s.policy as string) === 'closed') errors.push(`机制插槽不存在 closed 档：${s.name}`)
  }
  for (const s of decl.notifySlots) {
    unique(s.name)
    if (!NOTIFY.test(s.name)) errors.push(`通知型插槽须为 <域>:on-<事件>：${s.name}`)
  }
  for (const s of decl.implSlots) {
    unique(s.name)
    if (!IMPL.test(s.name)) errors.push(`实现位须为 <域>:<名>@<主版本>：${s.name}`)
    if (s.onUnload === 'fallback' && !s.default) errors.push(`回落默认实现的实现位须声明 default：${s.name}`)
  }
  for (const r of decl.registries ?? []) {
    // registry 可与同名服务并列：服务一项承载其只读查询服务的 policy（§18 Translate：translate:rules 的查询服务为 trusted）
    if (!decl.services.some((s) => s.name === r.name)) unique(r.name)
    if (!SERVICE.test(r.name) || NOTIFY.test(r.name)) errors.push(`registry 名须为 <域>:<名>：${r.name}`)
    if (r.policy !== 'closed' && r.policy !== 'public') errors.push(`registry 条目的 policy 只取 closed 或 public：${r.name}`)
  }
  return errors
}
