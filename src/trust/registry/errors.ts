// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Registry 协议与安装事务错误定义（仅暴露公开错误码与有限路径，不回显敏感原文）。

export class RegistryProtocolError extends Error {
  readonly code: string
  readonly path: string

  constructor(code: string, message: string, path = '$') {
    super(String(message).slice(0, 240))
    this.name = 'RegistryProtocolError'
    this.code = String(code).slice(0, 64)
    this.path = String(path).slice(0, 180)
  }
}

export function fail(code: string, message: string, path = '$'): never {
  throw new RegistryProtocolError(code, message, path)
}
