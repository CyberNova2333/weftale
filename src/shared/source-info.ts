// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 来源展示事实（TBD 17）：文件系统所有者不等同于签名发布者，不参与内容 hash。
export interface FileOwner {
  kind: 'sid' | 'uid'
  id: string
  /** 查不到名称时缺省，界面显示「未知」；仍保留可查得的系统标识。 */
  name?: string
}

export interface FileSourceInfo {
  owner?: FileOwner
  /** UTC 毫秒；查不到时缺省，不以当前时间替代。 */
  modifiedAt?: number
  /** Phase 5 热更新下载来源 URL（经安全校验、不含凭据；本地导入时缺省）。 */
  url?: string
  /** 仅在底层 TLS 层真实可读出对端证书主体时提供；不可得时省略，绝不猜值。 */
  tlsSubject?: string
}

/** 外部归档文件的信息，与归档内部逐文件的信息分开。 */
export interface SourceInfo {
  archive: FileSourceInfo
}

/** 只复制来源字段，嵌套所有者对象也不与提供方共用。 */
export function copyFileSourceInfo(info: FileSourceInfo): FileSourceInfo {
  return {
    ...(info.owner === undefined ? {} : { owner: { ...info.owner } }),
    ...(info.modifiedAt === undefined ? {} : { modifiedAt: info.modifiedAt }),
    ...(info.url === undefined ? {} : { url: info.url }),
    ...(info.tlsSubject === undefined ? {} : { tlsSubject: info.tlsSubject }),
  }
}

export function copySourceInfo(info: SourceInfo): SourceInfo {
  return { archive: copyFileSourceInfo(info.archive) }
}
