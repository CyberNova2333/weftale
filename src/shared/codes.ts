// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 装载拒绝原因码（设计文稿 TBD 2，doc-v1.4.0）。
// 被拒单元只拿到码与通用说明（G6）；guard:report 只记「单元 ID + 码 + 时间」，不含参照值。

/** 判定为「拒绝」的码。 */
export const REJECT_CODES = [
  'LOADER_MANIFEST_INVALID',
  'LOADER_VERSION_UNSATISFIED',
  'GUARD_RPM_HASH_MISMATCH',
  'GUARD_ROOT_ENTRY_MISMATCH',
  'GUARD_CONTRACT_INCOMPATIBLE',
  'GUARD_IR_UNSUPPORTED',
  'GUARD_SLOT_UNDECLARED',
  'GUARD_POLICY_CLOSED',
  'GUARD_CLASSIFICATION_MISMATCH',
  'GUARD_CAP_UNAVAILABLE',
  'GUARD_BUDGET_EXCEEDED',
  'GUARD_ISOLATION_REQUIRED',
  'GUARD_SIGNATURE_INVALID',
  'GUARD_UNSIGNED_IN_RELEASE',
  'GUARD_PUBLISHER_REVOKED',
  'GUARD_NAME_FORBIDDEN_CHAR',
  'GUARD_NAME_CONFUSABLE',
  'GUARD_NAME_CHARSET',
  'GUARD_DECODE_PATH_FORBIDDEN',
  'GUARD_SECURE_UI_OVERRIDE',
  'GUARD_SLOT_REPLACE_TAKEN',
  'GUARD_SLOT_NAME_TAKEN',
  'GUARD_INDETERMINATE',
  'LOADER_USER_DECLINED',
  'LOADER_POST_CHECK_FAILED',
  'LOADER_REGISTRY_CYCLE',
  'GUARD_PERSISTENCE_UNDECLARED',
  /** 装载完成前收到同一单元的卸载请求（附录 D Q76）。 */
  'LOADER_UNLOADED',
  /** 受管 ZIP 的一次性许可、精确事实或执行前复核失效（§15.3 商店 P2）。 */
  'LOADER_MANAGED_DENIED',
  /** 当前后端或激活路径不支持受管执行准入。 */
  'LOADER_MANAGED_UNSUPPORTED',
] as const

/** 判定为「待用户裁决」的码（G7）；挂起状态归属装载器（G8）。 */
export const PENDING_CODES = [
  'GUARD_PUBLISHER_UNLISTED',
  'GUARD_PUBLISHER_KEY_CONFLICT',
  'GUARD_UNSIGNED_UNAPPROVED',
  'GUARD_CONSENT_REQUIRED',
] as const

export type RejectCode = (typeof REJECT_CODES)[number]
export type PendingCode = (typeof PENDING_CODES)[number]

/**
 * 审计码（附录 D Q98／Q126、TBD 20）：单元对 trusted 目标的写边及对 deprecated 实现位注册的审计记录，
 * 另带目标名等非敏感元数据。不是拒绝原因，外壳统计「准入拒绝」时不计入。
 */
export const AUDIT_CODES = ['AUDIT_TRUSTED_WRITE_ON', 'AUDIT_TRUSTED_WRITE_OFF', 'AUDIT_DEPRECATED_SLOT'] as const
export type AuditCode = (typeof AUDIT_CODES)[number]
export const AUDIT_MESSAGES: Readonly<Record<AuditCode, string>> = {
  AUDIT_TRUSTED_WRITE_ON: '单元对需更高信任的目标的改写已生效',
  AUDIT_TRUSTED_WRITE_OFF: '单元对需更高信任的目标的改写已摘除',
  AUDIT_DEPRECATED_SLOT: '单元注册了处于弃用保留期的实现位',
}

/** 运行期码（TBD 11，doc-v1.17.0）：不属装载判定，不记入 guard:report。 */
export const RUNTIME_CODES = ['SCRIPT_UNKNOWN_COMMAND', 'TRANSLATE_BUDGET_EXCEEDED'] as const
export type RuntimeCode = (typeof RUNTIME_CODES)[number]
export const RUNTIME_MESSAGES: Readonly<Record<RuntimeCode, string>> = {
  SCRIPT_UNKNOWN_COMMAND: '剧本用到了没有任何单元提供的指令，已停止',
  TRANSLATE_BUDGET_EXCEEDED: '翻译作业超出本次预算，已中止并清理暂存，可调高预算重试',
}

/** 给被拒单元看的通用说明：只说是哪一类问题，不含任何参照值（G6）。 */
export const GENERIC_MESSAGES: Readonly<Record<RejectCode | PendingCode, string>> = {
  LOADER_MANIFEST_INVALID: '单元清单无法解析或内容与清单不符',
  LOADER_VERSION_UNSATISFIED: '单元清单的格式版本不受支持',
  GUARD_RPM_HASH_MISMATCH: '根插件名单校验失败，拒绝启动',
  GUARD_ROOT_ENTRY_MISMATCH: '根插件身份校验失败，拒绝启动',
  GUARD_CONTRACT_INCOMPATIBLE: '单元声明的契约版本与当前框架不兼容',
  GUARD_IR_UNSUPPORTED: '单元声明的剧本 IR 版本不受支持',
  GUARD_SLOT_UNDECLARED: '单元的落点不在根插件名单声明的范围内',
  GUARD_POLICY_CLOSED: '单元试图写入不开放的目标',
  GUARD_CLASSIFICATION_MISMATCH: '单元的类别与其内容或写边声明不符',
  GUARD_CAP_UNAVAILABLE: '单元所需的能力在当前环境中不存在',
  GUARD_BUDGET_EXCEEDED: '单元超出资源预算',
  GUARD_ISOLATION_REQUIRED: '该类单元必须在隔离环境中运行',
  GUARD_SIGNATURE_INVALID: '签名核验失败：该单元极可能已被第三方改动',
  GUARD_UNSIGNED_IN_RELEASE: '发布构建不接受未签名的代码单元',
  GUARD_PUBLISHER_REVOKED: '该发布者的密钥已被撤销',
  GUARD_NAME_FORBIDDEN_CHAR: '发布者名含有不允许的字符',
  GUARD_NAME_CONFUSABLE: '发布者名与已有发布者视觉上无法区分，或混用了多种文字',
  GUARD_NAME_CHARSET: '发布者名不符合字符集要求',
  GUARD_DECODE_PATH_FORBIDDEN: '数据包与资源包不得影响解码路径',
  GUARD_SECURE_UI_OVERRIDE: '安全关键界面不受资源包影响',
  GUARD_SLOT_REPLACE_TAKEN: '该机制插槽的替换位已被占用',
  GUARD_SLOT_NAME_TAKEN: '实现位中已有同名实现',
  GUARD_INDETERMINATE: '判定条件不完整，按规定拒绝',
  LOADER_USER_DECLINED: '用户拒绝了该单元',
  LOADER_POST_CHECK_FAILED: '装载后核验发现实际行为与声明不符，已卸载',
  LOADER_REGISTRY_CYCLE: '单元写入的条目与既有条目形成循环引用',
  GUARD_PERSISTENCE_UNDECLARED: '代码单元未声明可清理性（persistence）',
  LOADER_UNLOADED: '装载完成前已被卸载，本次装载已撤销',
  LOADER_MANAGED_DENIED: '本次受管装载许可或执行前安全复核已失效',
  LOADER_MANAGED_UNSUPPORTED: '当前后端或激活路径不支持受管装载，需要重新准入',
  GUARD_PUBLISHER_UNLISTED: '发布者不在官方清单内，需要用户确认',
  GUARD_PUBLISHER_KEY_CONFLICT: '同名发布者出现了不同的密钥，需要用户裁决',
  GUARD_UNSIGNED_UNAPPROVED: '未签名单元需要用户批准',
  GUARD_CONSENT_REQUIRED: '单元申请的权限需要用户同意',
}
